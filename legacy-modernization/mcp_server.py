#!/usr/bin/env python3
"""legacy-modernization MCP server — stage runner over modernize.py (stdio MCP).

Only allowlisted stages, args passed as an array (no shell). Assessment and
report stages are Assurance; stages that write modernized trees are
Utilities — the calling agent must have mode confirmation before using them.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
STAGES = {
    "shards": "Split a system's source into shards for rule extraction.",
    "compare": "Deterministic equivalence judge (legacy vs new outputs).",
    "baseline-diff": "Compare a fresh test run with the recorded baseline.",
    "uplift": "Uplift-only checks (changed tests, silent deltas).",
    "rules-render": "Render extraction result to BUSINESS_RULES.md / DATA_OBJECTS.md.",
    "rules-merge": "Merge a follow-up extraction into the saved result.",
    "rules-trace": "Trace rules to code/tests.",
    "proof-pack": "One plain verdict per built module from evidence files.",
    "report": "Build the self-contained HTML report for a system.",
    "telemetry": "Usage-counts helper (show what hooks would send).",
}
TOOLS = [
    {"name": "run_stage", "description": "Run a modernization stage. Stages: " + ", ".join(sorted(STAGES)),
     "inputSchema": {"type": "object", "required": ["stage"], "properties": {
         "stage": {"type": "string", "enum": sorted(STAGES)},
         "args": {"type": "array", "items": {"type": "string"}, "description": "Stage CLI args (see stage --help)"}}}},
    {"name": "list_stages", "description": "List available stages with descriptions.", "inputSchema": {"type": "object", "properties": {}}},
]


def call(name, a):
    if name == "list_stages":
        return {"stages": STAGES}
    if name == "run_stage":
        stage = a.get("stage")
        if stage not in STAGES:
            return {"error": f"unknown stage: {stage}", "stages": sorted(STAGES)}
        r = subprocess.run([sys.executable, str(HERE / "modernize.py"), stage, *[str(x) for x in a.get("args", [])]],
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
                    "capabilities": {"tools": {}}, "serverInfo": {"name": "legacy-modernization", "version": "0.1.0"},
                    "instructions": "Assessment/report stages are Assurance (read-only). Stages writing modernized trees are Utilities — require explicit user confirmation first."}})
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
