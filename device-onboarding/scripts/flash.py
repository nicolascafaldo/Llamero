#!/usr/bin/env python3
"""Flash a firmware image with esptool — dry-run by default, Cleanroom-gated.

Safety model (see ../../MODES.md, Cleanroom):
  * Default is a dry run: prints the exact plan and command, writes nothing.
  * --execute additionally requires BOTH --confirm-target <port> matching
    --port AND --confirm-image-sha256 matching the image file's actual hash.
    A mismatch refuses before esptool is invoked.
  * Baud rules from the playbook: 460800 on UART bridges; 115200 with
    --no-stub on native-USB ESP32-S3. Never raised above these.
  * Native-USB boards need a physical button sequence to enter download
    mode — no software path exists; the plan says so.

PASS an explicit --variant; guessing the board variant is how boards get
boot-looped.
"""
import argparse
import shutil
import subprocess
import sys

from common import file_hashes, fail2

BAUD = {"uart": ["460800"], "native": ["115200", "--no-stub"]}


def plan(port, image, variant):
    return ["esptool.py", "--port", port, "--baud", BAUD[variant][0],
            *(["--no-stub"] if variant == "native" else []),
            "write_flash", "0x0", image]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", required=True)
    ap.add_argument("--image", required=True)
    ap.add_argument("--variant", choices=sorted(BAUD), required=True,
                    help="uart = UART-bridge board; native = native-USB ESP32-S3")
    ap.add_argument("--execute", action="store_true", help="actually flash (requires both confirmations)")
    ap.add_argument("--confirm-target", help="must equal --port when executing")
    ap.add_argument("--confirm-image-sha256", help="must equal the image's actual sha256 when executing")
    args = ap.parse_args()

    hashes = file_hashes(args.image)
    cmd = plan(args.port, args.image, args.variant)
    print(f"plan: target={args.port} variant={args.variant} image={args.image}")
    print(f"image sha256={hashes['sha256']} md5={hashes['md5']} size={hashes['size']}")
    print("command:", " ".join(cmd))
    if args.variant == "native":
        print("note: hold BtnG0, tap BtnRST, release BtnRST first, keep holding BtnG0 "
              "until the screen is fully dark — there is no software path into download mode.")
    print("note: do not unplug the device during FLASH.")

    if not args.execute:
        print("dry-run only (pass --execute with both confirmations to flash)")
        return 0
    if args.confirm_target != args.port:
        return fail2("--confirm-target does not match --port; refusing to flash")
    if args.confirm_image_sha256 != hashes["sha256"]:
        return fail2("--confirm-image-sha256 does not match the image hash; refusing to flash")
    if not shutil.which("esptool.py"):
        return fail2("esptool.py not found on PATH; refusing to approximate flashing")

    result = subprocess.run(cmd, capture_output=True, text=True)
    sys.stdout.write(result.stdout)
    sys.stderr.write(result.stderr)
    verified = "Hash of data verified" in result.stdout
    if result.returncode == 0 or verified:
        # Playbook: post-flash watchdog-reset teardown can fail even when the
        # flash itself verified; treat verified hash as success but say so.
        print("flash verified by esptool output" if verified else "flash completed")
        return 0
    return fail2(f"esptool failed (exit {result.returncode}); device state unknown — do not unplug, retry per PLAYBOOK.md")


if __name__ == "__main__":
    raise SystemExit(main())
