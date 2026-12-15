#!/usr/bin/env python3
"""manufacturing-computes MCP server — dependency-free stdio MCP.

Tools wrap the deterministic plant-pulse scripts:
  pulse_compute(exports, out, ...)  -> every figure the Operations pages print
  render_short(out, ...)            -> the short Operations page from compute output

Writes go only to the caller-supplied --out folder. Mode: Utilities for
anything feeding customer/plant-facing outputs; figures are computed, not
invented — the server returns script output verbatim (tail) plus exit code.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE / "morning-plant-pulse-scripts"

TOOLS = [
    {"name": "pulse_compute", "description": "Run morning plant pulse compute over export files; writes computed figures to out folder.",
     "inputSchema": {"type": "object", "required": ["exports", "out"], "properties": {
         "exports": {"type": "string"}, "out": {"type": "string"},
         "day": {"type": "string"}, "profile": {"type": "string"}, "tz": {"type": "string"}}}},
    {"name": "render_short", "description": "Render the short Operations page from a pulse_compute output folder.",
     "inputSchema": {"type": "object", "required": ["out"], "properties": {
         "out": {"type": "string"}, "day": {"type": "string"}, "fullPageUrl": {"type": "string"}}}},
]


def run(script, args):
    r = subprocess.run([sys.executable, str(SCRIPTS / script), *args],
                       capture_output=True, text=True, timeout=600)
    return {"returncode": r.returncode,
            "stdoutTail": r.stdout[-2000:], "stderrTail": r.stderr[-2000:]}


def call(name, a):
    if name == "pulse_compute":
        args = ["--exports", a["exports"], "--out", a["out"]]
        for k in ("day", "profile", "tz"):
            if a.get(k):
                args += [f"--{k}", str(a[k])]
        return run("pulse_compute.py", args)
    if name == "render_short":
        args = ["--out", a["out"]]
        if a.get("day"):
            args += ["--day", str(a["day"])]
        if a.get("fullPageUrl"):
            args += ["--full-page-url", str(a["fullPageUrl"])]
        return run("render_short.py", args)
    raise ValueError(f"unknown tool: {name}")


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n"); sys.stdout.flush()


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
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "protocolVersion": params.get("protocolVersion", "2025-03-26"),
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "manufacturing-computes", "version": "0.1.0"},
                    "instructions": "Deterministic plant-pulse computes. Report script output faithfully; absent input files are errors to surface, never zeroes to invent."}})
            elif method == "ping":
                send({"jsonrpc": "2.0", "id": mid, "result": {}})
            elif method == "tools/list":
                send({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
            elif method == "tools/call":
                r = call(params.get("name"), params.get("arguments") or {})
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "content": [{"type": "text", "text": json.dumps(r)}]}})
            elif mid is not None:
                send({"jsonrpc": "2.0", "id": mid,
                      "error": {"code": -32601, "message": f"method not found: {method}"}})
        except Exception as e:  # noqa: BLE001
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(e)}})


if __name__ == "__main__":
    main()
