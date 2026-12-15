# codex-tools MCP server

A standalone, dependency-free [MCP](https://modelcontextprotocol.io) stdio server
that exposes this directory's Codex material to any MCP client (OpenCode,
Claude Desktop, Codex, ...):

- the six Codex system skills under `../system` (list, inspect, read, prompts)
- the Codex app-state SQLite database (`../system/sqlite/codex.db`), read-only

It uses only the Python standard library (Python 3.9+) and a single file,
`server.py`. It speaks the classic MCP stdio transport: newline-delimited
JSON-RPC 2.0 on stdin/stdout.

## Run it

```sh
python3 server.py
```

It waits for JSON-RPC on stdin. Quick check:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | python3 server.py
```

## Integrate with OpenCode

OpenCode V2 (global config):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "codex-tools": {
        "type": "local",
        "command": [
          "python3",
          "/home/anon/.opencode_mcps/cleanroom_codex_tools/codex-tools-mcp/server.py"
        ],
        "protocol": "legacy"
      }
    }
  }
}
```

Or add it with the CLI, which preserves unrelated config:

```sh
opencode mcp add codex-tools -- python3 /home/anon/.opencode_mcps/cleanroom_codex_tools/codex-tools-mcp/server.py
opencode mcp list
```

Notes:

- `"protocol": "legacy"` is optional. It skips OpenCode's 2026-07-28
  `server/discover` probe; without it, the probe gets a clean
  `Method not found` and OpenCode falls back to the classic handshake anyway.
- `cwd` defaults to the workspace; this server does not depend on it.
- `codemode` defaults to `true`, so the tools appear under
  `tools.codex_tools.*` in Code Mode. Set `"codemode": false` to expose them
  directly.
- Config changes apply live; no restart is needed.

## Tools

| Tool | Arguments | Purpose |
| --- | --- | --- |
| `list_skills` | none | Skill names, descriptions, UI names, explicit-only flag, file counts |
| `list_skill_files` | `name` | Every file in a skill package with relative path and size |
| `get_skill` | `name`, `path?` | Read a UTF-8 text file from a skill (default `SKILL.md`) |
| `describe_codex_db` | none | Schema version, tables, columns, row counts, indexes, latest migration |
| `query_codex_db` | `sql`, `params?`, `max_rows?` | One read-only `SELECT` / `WITH` / `EXPLAIN` statement |

## Resources

- `skill://<name>/SKILL.md` for each skill
- `codex://database/schema` for the DB schema document

Read them through the client's resource tools (in OpenCode:
`list_mcp_resources` / `read_mcp_resource`).

## Prompts

Each skill is also an MCP prompt named after the skill, with an optional `task`
argument. In OpenCode these become commands such as
`/codex-tools:skill-creator` or `/codex-tools:review-agent fix this diff`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODEX_TOOLS_ROOT` | `../system` relative to `server.py` | Directory holding the skill folders |
| `CODEX_TOOLS_DB` | `<root>/sqlite/codex.db` | Codex state database path |

## Safety

- The database is opened with SQLite URI `mode=ro` plus `PRAGMA query_only=ON`.
- `query_codex_db` accepts a single `SELECT` / `WITH` / `EXPLAIN` statement,
  rejects multi-statement input, caps rows at 1000 (default 100), caps SQL at
  20k characters, and aborts queries after 10 seconds.
- Skill file reads are confined to the resolved skill directory (no absolute
  paths, no `..`, no symlink escapes), limited to 2 MiB, and must decode as
  UTF-8 text. Binary assets are not served.
- Nothing in this server writes to the skills or the database.
