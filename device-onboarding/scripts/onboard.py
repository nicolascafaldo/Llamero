#!/usr/bin/env python3
"""Chain the device-onboarding steps with the same Cleanroom gates.

detect -> fetch firmware -> flash -> install apps. Every step that touches
the device stays dry-run unless --execute is given AND the typed
confirmations match. The orchestrator never relaxes a step's own checks:
it passes them through, and each step re-validates.

Usage:
  onboard.py --port /dev/ttyUSB0 --variant uart --firmware-url URL [--apps DIR]
  onboard.py ... --execute --confirm-target /dev/ttyUSB0 \
      --confirm-image-sha256 <sha> [--confirm-install]

Exit codes: 0 = all requested steps ok (dry-run included), 1 = a step
failed, 2 = refused before acting (bad confirmations / no port).
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def run(script, args):
    cmd = [sys.executable, str(HERE / script), *args]
    print(f"\n$ {' '.join(cmd)}", file=sys.stderr)
    r = subprocess.run(cmd, capture_output=True, text=True)
    out = r.stdout.strip()
    if out:
        print(out)
    if r.stderr.strip():
        print(r.stderr.strip(), file=sys.stderr)
    return r.returncode, out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", required=True)
    ap.add_argument("--variant", required=True, choices=["native", "uart"])
    ap.add_argument("--firmware-url", required=True)
    ap.add_argument("--firmware-md5")
    ap.add_argument("--apps", help="directory of app .py files (optional install step)")
    ap.add_argument("--execute", action="store_true", help="actually flash/install (default: dry run)")
    ap.add_argument("--confirm-target", help="must equal --port when executing")
    ap.add_argument("--confirm-image-sha256", help="must equal the firmware image sha256 when executing")
    ap.add_argument("--confirm-install", action="store_true", help="separate confirmation for pushing apps")
    a = ap.parse_args()

    if a.execute:
        if a.confirm_target != a.port:
            print(json.dumps({"refused": "--execute needs --confirm-target equal to --port"}))
            return 2
        if not a.confirm_image_sha256:
            print(json.dumps({"refused": "--execute needs --confirm-image-sha256 (see dry-run output)"}))
            return 2
        if a.apps and not a.confirm_install:
            print(json.dumps({"refused": "--execute with --apps also needs --confirm-install"}))
            return 2

    # 1. detect (read-only) - warn, don't hard-fail on a missing port listing
    code, out = run("detect.py", [])
    try:
        ports = [c.get("port") for c in json.loads(out).get("candidates", [])]
    except Exception:
        ports = []
    if a.port not in ports:
        print(json.dumps({"warning": f"{a.port} not in detected candidates {ports}; continuing (port may be busy/hidden)"}),
              file=sys.stderr)

    # 2. fetch firmware (read-only w.r.t. device)
    fetch = ["--url", a.firmware_url]
    if a.firmware_md5:
        fetch += ["--md5", a.firmware_md5]
    code, out = run("fetch_firmware.py", fetch)
    if code != 0:
        return 1
    m = re.search(r"^(?:cached|downloaded): (\S+) md5=", out, re.MULTILINE)
    if not m:
        print(json.dumps({"error": f"could not parse fetch_firmware output: {out[:200]}"}), file=sys.stderr)
        return 1
    image = m.group(1)

    # 3. flash (dry-run unless execute + matching confirmations)
    flash = ["--port", a.port, "--image", image, "--variant", a.variant]
    if a.execute:
        flash += ["--execute", "--confirm-target", a.confirm_target,
                  "--confirm-image-sha256", a.confirm_image_sha256]
    code, _ = run("flash.py", flash)
    if code != 0:
        return 1

    # 4. install apps (optional; separate confirmation)
    if a.apps:
        inst = ["--port", a.port, "--src", a.apps]
        if a.execute:
            inst += ["--execute", "--confirm-target", a.confirm_target]
        code, _ = run("install_apps.py", inst)
        if code != 0:
            return 1

    print(json.dumps({"ok": True, "executed": a.execute, "steps": ["detect", "fetch", "flash"] + (["install"] if a.apps else [])}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
