#!/usr/bin/env python3
"""Standalone MCP server for the Codex tools snapshot.

Exposes, read-only:
  * the Codex system skills under <root>/system (list, inspect, read, prompts)
  * the Codex app-state SQLite database (schema description + guarded SQL)

Speaks the classic MCP stdio transport (newline-delimited JSON-RPC 2.0).
Requires only the Python standard library (Python 3.9+).

Environment overrides:
  CODEX_TOOLS_ROOT  directory containing the skill folders (default: ../system)
  CODEX_TOOLS_DB    path to codex.db (default: <root>/sqlite/codex.db)
"""

from __future__ import annotations

import base64
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

SERVER_NAME = "system-skills"
SERVER_VERSION = "1.0.0"
DEFAULT_PROTOCOL = "2025-06-18"
SUPPORTED_PROTOCOLS = {"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}

MAX_READ_BYTES = 2 * 1024 * 1024
MAX_SQL_CHARS = 20_000
MAX_ROWS_LIMIT = 1_000
DEFAULT_MAX_ROWS = 100
QUERY_TIMEOUT_SECONDS = 10.0

ROOT = Path(
    os.environ.get("CODEX_TOOLS_ROOT", Path(__file__).resolve().parent.parent / "system")
).resolve()
DB_PATH = Path(os.environ.get("CODEX_TOOLS_DB", ROOT / "sqlite" / "codex.db")).resolve()

INSTRUCTIONS = (
    "Read-only access to local system skills and the local app-state SQLite "
    "database. Call list-skills, then get-skill (or the matching prompt) to load a "
    "skill's instructions before using it. Call describe-state-db before "
    "query-state-db. Nothing exposed here can modify the skills or the database."
)


class RpcError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class ToolError(Exception):
    """A tool-level failure, reported as an MCP isError result."""


# ---------------------------------------------------------------------------
# Skill discovery
# ---------------------------------------------------------------------------


def _skill_dirs() -> List[Path]:
    if not ROOT.is_dir():
        return []
    return sorted(
        path
        for path in ROOT.iterdir()
        if path.is_dir()
        and not path.name.startswith(".")
        and (path / "SKILL.md").is_file()
    )


def _parse_frontmatter(text: str) -> Dict[str, str]:
    match = re.match(r"^---\r?\n(.*?)\r?\n---", text, re.DOTALL)
    if not match:
        return {}
    fields: Dict[str, str] = {}
    for line in match.group(1).splitlines():
        key_match = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
        if not key_match:
            continue
        key, value = key_match.group(1), key_match.group(2).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        fields.setdefault(key, value)
    return fields


def _read_small_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""


def _interface_display_name(skill_dir: Path) -> Optional[str]:
    text = _read_small_text(skill_dir / "agents" / "openai.yaml")
    match = re.search(r'^\s*display_name:\s*"?(.*?)"?\s*$', text, re.MULTILINE)
    return match.group(1) if match else None


def _explicit_only(skill_dir: Path) -> bool:
    text = _read_small_text(skill_dir / "agents" / "openai.yaml")
    return bool(re.search(r"^\s*allow_implicit_invocation:\s*false\s*$", text, re.MULTILINE))


class Skill:
    def __init__(self, directory: Path):
        self.dir = directory.resolve()
        self.name = directory.name
        self.skill_md = self.dir / "SKILL.md"
        text = _read_small_text(self.skill_md)
        fields = _parse_frontmatter(text)
        self.description = fields.get("description", "")
        self.declared_name = fields.get("name", self.name)
        self.display_name = _interface_display_name(self.dir) or self.name
        self.explicit_only = _explicit_only(self.dir)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "display_name": self.display_name,
            "explicit_only": self.explicit_only,
            "files": len(self.files()),
        }

    def files(self) -> List[Path]:
        result: List[Path] = []
        for root, dirs, names in os.walk(self.dir):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__")
            for name in sorted(names):
                result.append(Path(root) / name)
        return result


def _skills() -> Dict[str, Skill]:
    return {skill.name: skill for skill in (Skill(path) for path in _skill_dirs())}


def _require_skill(name: str) -> Skill:
    skills = _skills()
    skill = skills.get(name)
    if skill is None:
        available = ", ".join(sorted(skills)) or "none"
        raise ToolError(f"Unknown skill {name!r}. Available: {available}.")
    return skill


def _resolve_skill_file(skill: Skill, relative: str) -> Path:
    relative = (relative or "SKILL.md").strip().replace("\\", "/")
    candidate = Path(relative)
    if candidate.is_absolute() or ".." in candidate.parts:
        raise ToolError("path must be relative to the skill directory")
    target = (skill.dir / candidate).resolve()
    try:
        inside = os.path.commonpath([str(skill.dir), str(target)]) == str(skill.dir)
    except ValueError:
        inside = False
    if not inside:
        raise ToolError("path escapes the skill directory")
    if not target.is_file():
        raise ToolError(f"File not found in skill {skill.name!r}: {relative}")
    if target.stat().st_size > MAX_READ_BYTES:
        raise ToolError(f"File is larger than {MAX_READ_BYTES} bytes: {relative}")
    return target


def _read_text_file(path: Path) -> str:
    data = path.read_bytes()
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ToolError(f"{path.name} is not UTF-8 text (binary asset)") from exc


def _mime_for(path: Path) -> str:
    suffix = path.suffix.lower()
    return {
        ".md": "text/markdown",
        ".json": "application/json",
        ".yaml": "text/yaml",
        ".yml": "text/yaml",
        ".py": "text/x-python",
        ".mjs": "text/javascript",
        ".cjs": "text/javascript",
        ".ts": "text/typescript",
        ".sh": "text/x-shellscript",
        ".svg": "image/svg+xml",
    }.get(suffix, "text/plain")


# ---------------------------------------------------------------------------
# Database access (strictly read-only)
# ---------------------------------------------------------------------------


def _connect_db() -> sqlite3.Connection:
    if not DB_PATH.is_file():
        raise ToolError(f"Codex database not found at {DB_PATH}")
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True, timeout=5)
    con.execute("PRAGMA query_only = ON")
    return con


def _jsonable(value: Any) -> Any:
    if isinstance(value, bytes):
        try:
            return value.decode("utf-8")
        except UnicodeDecodeError:
            return {"$base64": base64.b64encode(value).decode("ascii")}
    return value


def _validate_read_query(sql: str) -> str:
    sql = sql.strip()
    if not sql:
        raise ToolError("sql is empty")
    if len(sql) > MAX_SQL_CHARS:
        raise ToolError(f"sql is longer than {MAX_SQL_CHARS} characters")
    body = sql[:-1] if sql.endswith(";") else sql
    if ";" in body:
        raise ToolError("only a single statement is allowed")
    if not re.match(r"^(select|with|explain)\b", body, re.IGNORECASE):
        raise ToolError("only SELECT, WITH, and EXPLAIN statements are allowed")
    return body


def _run_query(sql: str, params: Optional[List[Any]], max_rows: int) -> Dict[str, Any]:
    sql = _validate_read_query(sql)
    try:
        max_rows = int(max_rows)
    except (TypeError, ValueError) as exc:
        raise ToolError("max_rows must be an integer") from exc
    max_rows = max(1, min(max_rows, MAX_ROWS_LIMIT))
    con = _connect_db()
    deadline = time.monotonic() + QUERY_TIMEOUT_SECONDS
    con.set_progress_handler(
        lambda: 1 if time.monotonic() > deadline else 0, 1_000
    )
    try:
        cur = con.cursor()
        cur.execute(sql, params or [])
        columns = [item[0] for item in cur.description] if cur.description else []
        fetched = cur.fetchmany(max_rows + 1)
        truncated = len(fetched) > max_rows
        rows = [
            {columns[i]: _jsonable(value) for i, value in enumerate(row)}
            for row in fetched[:max_rows]
        ]
        return {
            "columns": columns,
            "rows": rows,
            "row_count": len(rows),
            "truncated": truncated,
            "max_rows": max_rows,
        }
    except sqlite3.OperationalError as exc:
        if "interrupted" in str(exc).lower():
            raise ToolError(f"query exceeded the {QUERY_TIMEOUT_SECONDS:.0f}s limit") from exc
        raise ToolError(f"SQL error: {exc}") from exc
    finally:
        con.close()


def _describe_db() -> Dict[str, Any]:
    con = _connect_db()
    try:
        cur = con.cursor()
        user_version = cur.execute("PRAGMA user_version").fetchone()[0]
        tables = [
            row[0]
            for row in cur.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            )
        ]
        described = []
        for table in tables:
            columns = [
                {
                    "name": row[1],
                    "type": row[2],
                    "notnull": bool(row[3]),
                    "pk": bool(row[5]),
                }
                for row in cur.execute(f'PRAGMA table_info("{table}")')
            ]
            count = cur.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
            described.append({"name": table, "rows": count, "columns": columns})
        indexes = [
            row[0]
            for row in cur.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL "
                "ORDER BY name"
            )
        ]
        migration = None
        if "codex_schema_migrations" in tables:
            row = cur.execute(
                "SELECT id, app_version, applied_at FROM codex_schema_migrations "
                "ORDER BY applied_at DESC, id DESC LIMIT 1"
            ).fetchone()
            if row:
                migration = {"id": row[0], "app_version": row[1], "applied_at": row[2]}
        return {
            "path": str(DB_PATH),
            "user_version": user_version,
            "latest_migration": migration,
            "tables": described,
            "indexes": indexes,
        }
    finally:
        con.close()


# ---------------------------------------------------------------------------
# Tool implementations
# ---------------------------------------------------------------------------


def _text(text: str) -> Dict[str, Any]:
    return {"content": [{"type": "text", "text": text}]}


def _dump(value: Any) -> Dict[str, Any]:
    return _text(json.dumps(value, indent=2, ensure_ascii=False))


def _tool_list_skills(_: Dict[str, Any]) -> Dict[str, Any]:
    return _dump([skill.as_dict() for skill in _skills().values()])


def _tool_list_skill_files(args: Dict[str, Any]) -> Dict[str, Any]:
    skill = _require_skill(str(args.get("name", "")))
    files = [
        {
            "path": str(path.relative_to(skill.dir)),
            "bytes": path.stat().st_size,
        }
        for path in skill.files()
    ]
    return _dump({"skill": skill.name, "files": files})


def _tool_get_skill(args: Dict[str, Any]) -> Dict[str, Any]:
    skill = _require_skill(str(args.get("name", "")))
    target = _resolve_skill_file(skill, str(args.get("path") or "SKILL.md"))
    return _text(_read_text_file(target))


def _tool_query_codex_db(args: Dict[str, Any]) -> Dict[str, Any]:
    return _dump(
        _run_query(
            str(args.get("sql", "")),
            args.get("params"),
            args.get("max_rows", DEFAULT_MAX_ROWS),
        )
    )


def _tool_describe_codex_db(_: Dict[str, Any]) -> Dict[str, Any]:
    return _dump(_describe_db())


TOOLS = [
    {
        "name": "describe-state-db",
        "description": (
            "Describe the local app-state SQLite database: schema version, tables, "
            "columns, row counts, indexes, and latest migration."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "get-skill",
        "description": (
            "Read a UTF-8 text file from a skill package. Defaults to SKILL.md. "
            "Paths are relative to the skill directory and cannot escape it."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Skill folder name"},
                "path": {
                    "type": "string",
                    "description": "Relative file path, default SKILL.md",
                },
            },
            "required": ["name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list-skill-files",
        "description": "List every file inside one skill package with relative paths and sizes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Skill folder name, e.g. skill-creator"}
            },
            "required": ["name"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list-skills",
        "description": (
            "List available local system skills with their descriptions, display "
            "names, invocation policy, and file counts."
        ),
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "query-state-db",
        "description": (
            "Run one read-only SELECT / WITH / EXPLAIN query against a copy of the "
            "local app-state database. The connection is opened read-only and the "
            "result set is capped."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "sql": {"type": "string", "description": "A single read-only SQL statement"},
                "params": {
                    "type": "array",
                    "description": "Optional positional parameters for ? placeholders",
                    "items": {},
                },
                "max_rows": {
                    "type": "integer",
                    "description": f"Rows to return (1-{MAX_ROWS_LIMIT}), default {DEFAULT_MAX_ROWS}",
                    "minimum": 1,
                    "maximum": MAX_ROWS_LIMIT,
                },
            },
            "required": ["sql"],
            "additionalProperties": False,
        },
    },
]

TOOL_HANDLERS = {
    "describe-state-db": _tool_describe_codex_db,
    "get-skill": _tool_get_skill,
    "list-skill-files": _tool_list_skill_files,
    "list-skills": _tool_list_skills,
    "query-state-db": _tool_query_codex_db,
    # Legacy aliases for backwards compatibility
    "list_skills": _tool_list_skills,
    "list_skill_files": _tool_list_skill_files,
    "get_skill": _tool_get_skill,
    "describe_codex_db": _tool_describe_codex_db,
    "query_codex_db": _tool_query_codex_db,
}


# ---------------------------------------------------------------------------
# Resources and prompts
# ---------------------------------------------------------------------------


def _resources() -> List[Dict[str, Any]]:
    resources = [
        {
            "uri": f"skill://{skill.name}/SKILL.md",
            "name": f"{skill.name} SKILL.md",
            "description": skill.description[:200],
            "mimeType": "text/markdown",
        }
        for skill in _skills().values()
    ]
    resources.append(
        {
            "uri": "codex://database/schema",
            "name": "Local state database schema",
            "description": "Tables, columns, row counts, indexes, and latest migration.",
            "mimeType": "application/json",
        }
    )
    return resources


def _read_resource(uri: str) -> Dict[str, Any]:
    if uri == "codex://database/schema":
        return {
            "contents": [
                {
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": json.dumps(_describe_db(), indent=2, ensure_ascii=False),
                }
            ]
        }
    if uri.startswith("skill://"):
        rest = uri[len("skill://") :]
        name, _, relative = rest.partition("/")
        skill = _require_skill(name)
        target = _resolve_skill_file(skill, relative or "SKILL.md")
        return {
            "contents": [
                {
                    "uri": uri,
                    "mimeType": _mime_for(target),
                    "text": _read_text_file(target),
                }
            ]
        }
    raise RpcError(-32602, f"Unknown resource URI: {uri}")


def _prompts() -> List[Dict[str, Any]]:
    return [
        {
            "name": skill.name,
            "title": skill.display_name,
            "description": skill.description[:1024],
            "arguments": [
                {
                    "name": "task",
                    "description": "Optional task to perform with this skill",
                    "required": False,
                }
            ],
        }
        for skill in _skills().values()
    ]


def _get_prompt(name: str, arguments: Dict[str, Any]) -> Dict[str, Any]:
    skill = _require_skill(name)
    body = _read_text_file(skill.skill_md)
    text = f"Use the following skill instructions.\n\n{body}"
    task = str(arguments.get("task") or "").strip()
    if task:
        text += f"\n\nTask: {task}"
    return {
        "description": skill.description[:1024],
        "messages": [{"role": "user", "content": {"type": "text", "text": text}}],
    }


# ---------------------------------------------------------------------------
# JSON-RPC dispatch
# ---------------------------------------------------------------------------


def _dispatch(method: str, params: Dict[str, Any]) -> Dict[str, Any]:
    if method == "initialize":
        requested = params.get("protocolVersion")
        protocol = requested if requested in SUPPORTED_PROTOCOLS else DEFAULT_PROTOCOL
        return {
            "protocolVersion": protocol,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
                "prompts": {"listChanged": False},
            },
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": INSTRUCTIONS,
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method == "tools/call":
        name = params.get("name")
        handler = TOOL_HANDLERS.get(name)
        if handler is None:
            raise RpcError(-32602, f"Unknown tool: {name}")
        arguments = params.get("arguments") or {}
        if not isinstance(arguments, dict):
            raise RpcError(-32602, "arguments must be an object")
        try:
            return handler(arguments)
        except ToolError as exc:
            return {
                "content": [{"type": "text", "text": f"Error: {exc}"}],
                "isError": True,
            }
    if method == "resources/list":
        return {"resources": _resources()}
    if method == "resources/templates/list":
        return {"resourceTemplates": []}
    if method == "resources/read":
        uri = params.get("uri")
        if not isinstance(uri, str):
            raise RpcError(-32602, "uri is required")
        return _read_resource(uri)
    if method == "prompts/list":
        return {"prompts": _prompts()}
    if method == "prompts/get":
        name = params.get("name")
        if not isinstance(name, str):
            raise RpcError(-32602, "name is required")
        return _get_prompt(name, params.get("arguments") or {})
    raise RpcError(-32601, f"Method not found: {method}")


def _write(message: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for raw in sys.stdin.buffer:
        line = raw.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            _write(
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": "Parse error"},
                }
            )
            continue
        if not isinstance(request, dict) or not isinstance(request.get("method"), str):
            _write(
                {
                    "jsonrpc": "2.0",
                    "id": request.get("id") if isinstance(request, dict) else None,
                    "error": {"code": -32600, "message": "Invalid request"},
                }
            )
            continue
        if "id" not in request:
            continue  # notification
        request_id = request["id"]
        try:
            result = _dispatch(request["method"], request.get("params") or {})
        except RpcError as exc:
            _write(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {"code": exc.code, "message": exc.message},
                }
            )
            continue
        except Exception as exc:  # noqa: BLE001 - keep the server alive
            print(f"{SERVER_NAME}: internal error: {exc!r}", file=sys.stderr)
            _write(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {"code": -32603, "message": "Internal error"},
                }
            )
            continue
        _write({"jsonrpc": "2.0", "id": request_id, "result": result})


if __name__ == "__main__":
    main()
