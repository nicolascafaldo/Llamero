#!/usr/bin/env python3
"""code-safety-scan CLI — deterministic pattern scan over files or a diff.

Wraps the staged pattern engine (`engine/security_reminder_hook.py`,
`check_patterns(path, content)`). Read-only: it never edits files, never
calls a model, never touches the network. Findings are JSON on stdout.

Usage:
  scan.py FILE [FILE...]              scan files
  scan.py --diff [BASE]               scan `git diff [BASE]` (working tree diff)
  scan.py --stdin-diff                scan a unified diff from stdin
  scan.py --json                      (default output is JSON; kept for symmetry)

Exit code: 0 = no findings, 1 = findings, 2 = error.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "engine"))

import security_reminder_hook as hook  # noqa: E402


def scan_text(path, content):
    return [{"rule": rule, "file": path, "warning": msg}
            for rule, msg in hook.check_patterns(path, content)]


def scan_diff(diff):
    findings = []
    current, buf = None, []
    def flush():
        if current:
            findings.extend(scan_text(current, "\n".join(buf)))
    for line in diff.splitlines():
        if line.startswith("+++ b/"):
            flush()
            current = "b/" + line[6:]
            buf = []
        elif current and line.startswith("+") and not line.startswith("+++"):
            buf.append(line[1:])
    flush()
    return findings


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("files", nargs="*", help="files to scan")
    ap.add_argument("--diff", nargs="?", const="HEAD", help="scan git diff against BASE (default HEAD)")
    ap.add_argument("--stdin-diff", action="store_true", help="scan unified diff from stdin")
    ap.add_argument("--json", action="store_true", help="JSON output (the default)")
    args = ap.parse_args()

    findings = []
    try:
        if args.stdin_diff:
            findings = scan_diff(sys.stdin.read())
        elif args.diff:
            diff = subprocess.run(["git", "diff", args.diff], capture_output=True, text=True, check=True).stdout
            findings = scan_diff(diff)
        elif args.files:
            for f in args.files:
                findings.extend(scan_text(f, Path(f).read_text(errors="replace")))
        else:
            ap.error("give files, --diff, or --stdin-diff")
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 2
    print(json.dumps({"findings": findings, "count": len(findings)}, indent=2))
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main())
