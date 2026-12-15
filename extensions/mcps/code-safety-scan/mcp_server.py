#!/usr/bin/env python3
"""code-safety-scan MCP server — dependency-free stdio MCP (JSON-RPC, newline-delimited).

Tools run the deterministic pattern engine only (no model calls, no edits,
no network). Assurance mode: report findings, change nothing.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from scan import scan_text, scan_diff  # noqa: E402

TOOLS = [
    {"name": "scan_files", "description": "Pattern-scan files for common security mistakes. Returns findings as JSON.",
     "inputSchema": {"type": "object", "required": ["paths"],
                     "properties": {"paths": {"type": "array", "items": {"type": "string"}}}}},
    {"name": "scan_diff", "description": "Pattern-scan a git diff (default against HEAD) or supplied unified diff text.",
     "inputSchema": {"type": "object", "properties": {
         "base": {"type": "string", "description": "Git base ref (default HEAD)"},
         "diff": {"type": "string", "description": "Unified diff text; overrides base"}}}},
]


def call_tool(name, args):
    if name == "scan_files":
        out = []
        for f in args.get("paths", []):
            out.extend(scan_text(f, Path(f).read_text(errors="replace")))
        return {"findings": out, "count": len(out)}
    if name == "scan_diff":
        if args.get("diff"):
            diff = args["diff"]
        else:
            diff = subprocess.run(["git", "diff", args.get("base", "HEAD")],
                                  capture_output=True, text=True, check=True).stdout
        out = scan_diff(diff)
        return {"findings": out, "count": len(out)}
    raise ValueError(f"unknown tool: {name}")


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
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
                    "serverInfo": {"name": "code-safety-scan", "version": "0.1.0"},
                    "instructions": "Assurance mode: read-only pattern scan. Report findings with evidence; do not edit files."}})
            elif method == "ping":
                send({"jsonrpc": "2.0", "id": mid, "result": {}})
            elif method == "tools/list":
                send({"jsonrpc": "2.0", "id": mid, "result": {"tools": TOOLS}})
            elif method == "tools/call":
                r = call_tool(params.get("name"), params.get("arguments") or {})
                send({"jsonrpc": "2.0", "id": mid, "result": {
                    "content": [{"type": "text", "text": json.dumps(r)}]}})
            elif mid is not None:
                send({"jsonrpc": "2.0", "id": mid,
                      "error": {"code": -32601, "message": f"method not found: {method}"}})
        except Exception as e:  # noqa: BLE001
            send({"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(e)}})


if __name__ == "__main__":
    main()
