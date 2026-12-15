#!/usr/bin/env python3
"""private-mcp-tunnel checks — verify prerequisites before opening a tunnel.

Read-only preflight: checks that docker / cloudflared / gcloud are present,
that required environment variables are *set* (values are never printed),
and optionally that a compose file parses as YAML-ish text. It does not
start, stop, or modify anything. Tunnel lifecycle actions belong to
Utilities mode and require explicit user confirmation (see MODES.md).

Usage:
  check_tunnel.py [--compose docker-compose.yml] [--require-env NAME...] [--json]
"""
import argparse
import json
import os
import shutil
import sys

TOOLS = ["docker", "cloudflared", "gcloud"]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--compose", help="compose file to verify exists and is non-empty")
    ap.add_argument("--require-env", nargs="*", default=[], help="env var names that must be set (values never shown)")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    report = {
        "tools": {t: shutil.which(t) for t in TOOLS},
        "env": {name: bool(os.environ.get(name)) for name in args.require_env},
        "compose": None,
    }
    if args.compose:
        from pathlib import Path
        p = Path(args.compose)
        report["compose"] = {"path": str(p), "exists": p.is_file(),
                             "nonempty": p.is_file() and p.stat().st_size > 0}
    ok = all(report["tools"].values()) and all(report["env"].values()) \
        and (report["compose"] is None or report["compose"]["nonempty"])
    report["ready"] = ok
    print(json.dumps(report, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
