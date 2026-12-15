#!/usr/bin/env python3
"""private-mcp-tunnel MCP server — read-only preflight checks (stdio MCP)."""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOOLS = [
    {"name": "tunnel_preflight", "description": "Check docker/cloudflared/gcloud presence, required env vars set (values never shown), and compose file. Read-only.",
     "inputSchema": {"type": "object", "properties": {
         "compose": {"type": "string"}, "requireEnv": {"type": "array", "items": {"type": "string"}}}}},
]


def call(name, a):
    if name != "tunnel_preflight":
        raise ValueError(f"unknown tool: {name}")
    args = [sys.executable, str(HERE / "check_tunnel.py"), "--json"]
    if a.get("compose"):
        args += ["--compose", a["compose"]]
    if a.get("requireEnv"):
        args += ["--require-env", *a["requireEnv"]]
    r = subprocess.run(args, capture_output=True, text=True, timeout=60)
    try:
        report = json.loads(r.stdout)
    except Exception:
        report = {"raw": r.stdout}
    return {"returncode": r.returncode, "report": report, "stderrTail": r.stderr[-1000:]}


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
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "private-mcp-tunnel", "version": "0.1.0"},
                    "instructions": "Utilities mode: preflight only. Starting/stopping tunnels is a confirmed user action, never done by this server."}})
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
