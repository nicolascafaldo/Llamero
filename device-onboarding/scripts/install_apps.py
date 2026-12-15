#!/usr/bin/env python3
"""Install app .py files onto a provisioned device — dry-run by default.

Mapping (from the playbook): root *.py -> /flash/, apps/*.py -> /flash/apps/.
Execution delegates the serial transfer to `mpremote` (standard MicroPython
tool) rather than hand-rolling paste-mode REPL uploads untested against
hardware. --execute requires --confirm-target matching --port.

A bundle shipping root main.py also needs NVS boot_option=2 set with
set_str (never set_blob) on ESP32-S3 — the playbook explains why; this
script reports when that step is needed but does not set NVS keys itself.
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

from common import fail2


def mapping(src):
    src = Path(src)
    out = []
    for p in sorted(src.glob("*.py")):
        out.append((p, f"/flash/{p.name}"))
    for p in sorted((src / "apps").glob("*.py")) if (src / "apps").is_dir() else []:
        out.append((p, f"/flash/apps/{p.name}"))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", required=True)
    ap.add_argument("--src", required=True, help="directory of .py files (apps/ subdir optional)")
    ap.add_argument("--execute", action="store_true")
    ap.add_argument("--confirm-target", help="must equal --port when executing")
    args = ap.parse_args()

    pairs = mapping(args.src)
    if not pairs:
        return fail2(f"no .py files found under {args.src} (root or apps/)")
    for local, remote in pairs:
        print(f"push {local} -> {remote}")
    if any(Path(r).name == "main.py" for _, r in pairs):
        print("note: bundle ships main.py — ESP32-S3 needs NVS boot_option=2 via set_str (see PLAYBOOK.md); not done here")

    if not args.execute:
        print("dry-run only (pass --execute --confirm-target <port> to push)")
        return 0
    if args.confirm_target != args.port:
        return fail2("--confirm-target does not match --port; refusing")
    if not shutil.which("mpremote"):
        return fail2("mpremote not found on PATH (pip install mpremote); refusing to hand-roll serial transfer")
    for local, remote in pairs:
        cmd = ["mpremote", "connect", args.port, "cp", str(local), f"{remote}:"]
        print("+", " ".join(cmd))
        r = subprocess.run(cmd, capture_output=True, text=True)
        sys.stdout.write(r.stdout); sys.stderr.write(r.stderr)
        if r.returncode != 0:
            return fail2(f"mpremote failed for {remote}")
    print("installed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
