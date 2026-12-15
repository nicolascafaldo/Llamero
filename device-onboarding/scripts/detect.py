#!/usr/bin/env python3
"""Detect candidate USB serial devices. Read-only (Assurance-safe).

Lists likely serial ports and best-effort USB VID:PID. It does not open
ports, probe devices, or distinguish board variants that share a USB
interface — variant choice is a user decision (see PLAYBOOK.md: wrong
variant firmware can boot-loop a board).

Usage: detect.py [--json]   (JSON is the default output)
Exit: 0 = candidates found, 2 = none found.
"""
import argparse
import json

from common import list_ports


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--json", action="store_true", help="JSON output (the default)")
    args = ap.parse_args()
    ports = list_ports()
    print(json.dumps({"candidates": ports, "count": len(ports)}, indent=2))
    return 0 if ports else 2


if __name__ == "__main__":
    raise SystemExit(main())
