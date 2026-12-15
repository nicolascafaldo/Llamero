#!/usr/bin/env python3
"""plugin-validators MCP server — list/run staged validator scripts (stdio MCP).

Only scripts physically staged under this folder's */scripts/ may run, by
relative path, with arg arrays (no shell). These validators target the
source plugin format; treat failures accordingly (see README).
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS = [
    {"name": "list_validators", "description": "List staged validator scripts by relative path.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "run_validator", "description": "Run one staged validator script by relative path (e.g. hook-development/scripts/validate-hook-schema.sh).",
     "inputSchema": {"type": "object", "required": ["script"], "properties": {
         "script": {"type": "string"}, "args": {"type": "array", "items": {"type": "string"}}}}},
]


def find_scripts():
    out = []
    for p in sorted(HERE.rglob("*")):
        if p.is_file() and p.suffix in (".sh", ".py") and "scripts" in p.parts:
            out.append(str(p.relative_to(HERE)))
    return out


def call(name, a):
    if name == "list_validators":
        return {"validators": find_scripts()}
    if name == "run_validator":
        rel = a.get("script", "")
        allowed = find_scripts()
        if rel not in allowed:
            return {"error": f"not a staged validator: {rel}", "available": allowed}
        target = HERE / rel
        cmd = (["bash", str(target)] if target.suffix == ".sh" else [sys.executable, str(target)])
        r = subprocess.run(cmd + [str(x) for x in a.get("args", [])],
                           capture_output=True, text=True, timeout=120, cwd=str(HERE))
        return {"returncode": r.returncode, "stdoutTail": r.stdout[-3000:], "stderrTail": r.stderr[-1000:]}
    raise ValueError(f"unknown tool: {name}")


def send(o):
    sys.stdout.write(json.dumps(o) + "\n"); sys.stdout.flush()


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
        try:
            if method == "initialize":
                send({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": params.get("protocolVersion", "2025-03-26"),
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "plugin-validators", "version": "0.1.0"},
                    "instructions": "Only staged validator scripts under this folder can run. Validators target the source plugin format; adapt expectations to OpenCode."}})
            elif method == "ping":
                send({"jsonrpc": "2.0", "id": mid, "result": {}})
            elif method == "tools/list":
                send({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
            elif method == "tools/call":
                r = call(params.get("name"), params.get("arguments") or {})
                send({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": json.dumps(r)}]}})
            elif mid is not None:
                send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}})
        except Exception as e:  # noqa: BLE001
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(e)}})


if __name__ == "__main__":
    main()
