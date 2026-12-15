#!/usr/bin/env python3
"""device-onboarding MCP server — detection and dry-run planning ONLY (stdio MCP).

Deliberately exposes no execute/flash tool: flashing stays a deliberate CLI
act with typed confirmations (Cleanroom mode). Tools here are read-only or
print plans.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE / "scripts"
TOOLS = [
    {"name": "detect_ports", "description": "List candidate USB serial ports with best-effort VID:PID. Read-only.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "flash_plan", "description": "Print the exact esptool plan (dry run) for a port/image/variant. Never flashes.",
     "inputSchema": {"type": "object", "required": ["port", "image", "variant"],
                     "properties": {"port": {"type": "string"}, "image": {"type": "string"},
                                    "variant": {"type": "string", "enum": ["uart", "native"]}}}},
    {"name": "install_plan", "description": "List the file->/flash mapping for an app bundle (dry run). Never pushes.",
     "inputSchema": {"type": "object", "required": ["port", "src"],
                     "properties": {"port": {"type": "string"}, "src": {"type": "string"}}}},
]


def run(script, args):
    r = subprocess.run([sys.executable, str(SCRIPTS / script), *args],
                       capture_output=True, text=True, timeout=60, cwd=str(SCRIPTS))
    return {"returncode": r.returncode, "stdout": r.stdout[-3000:], "stderrTail": r.stderr[-1000:]}


def call(name, a):
    if name == "detect_ports":
        return run("detect.py", [])
    if name == "flash_plan":
        return run("flash.py", ["--port", a["port"], "--image", a["image"], "--variant", a["variant"]])
    if name == "install_plan":
        return run("install_apps.py", ["--port", a["port"], "--src", a["src"]])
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
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "device-onboarding", "version": "0.1.0"},
                    "instructions": "Cleanroom mode: this server only detects and plans. Flashing/pushing requires the CLI with typed confirmations and a human present."}})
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
