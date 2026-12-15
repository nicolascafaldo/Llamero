#!/usr/bin/env python3
"""security-audit MCP server — deterministic stage runner over audit.py (stdio MCP).

Allowlisted stages only, args as array (no shell). Assurance mode: these
stages record/render/triage analysis output; they do not patch code or
post findings anywhere. The vendor sandbox scan entrypoint is not exposed.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STAGES = {
    "surface-start": "Create output dir and record what is analysed.",
    "surface-check": "Compare checkout with what start recorded.",
    "surface-write": "Write attack-surface results from stage records.",
    "render": "Render a scan report from its run directory.",
    "triage": "Finding triage lists/counts/load/report.",
    "meta": "Write scan metadata.",
    "status": "Session status helper.",
}
TOOLS = [
    {"name": "run_stage", "description": "Run a security-audit deterministic stage. Stages: " + ", ".join(sorted(STAGES)),
     "inputSchema": {"type": "object", "required": ["stage"], "properties": {
         "stage": {"type": "string", "enum": sorted(STAGES)},
         "args": {"type": "array", "items": {"type": "string"}}}}},
    {"name": "list_stages", "description": "List available stages with descriptions.", "inputSchema": {"type": "object", "properties": {}}},
]


def call(name, a):
    if name == "list_stages":
        return {"stages": STAGES}
    if name == "run_stage":
        stage = a.get("stage")
        if stage not in STAGES:
            return {"error": f"unknown stage: {stage}", "stages": sorted(STAGES)}
        r = subprocess.run([sys.executable, str(HERE / "audit.py"), stage, *[str(x) for x in a.get("args", [])]],
                           capture_output=True, text=True, timeout=600)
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
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "security-audit", "version": "0.1.0"},
                    "instructions": "Assurance mode: deterministic record/render/triage stages only. No patching, no posting, no sandbox scans via this server."}})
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
