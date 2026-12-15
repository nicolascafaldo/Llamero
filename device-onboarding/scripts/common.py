"""Shared helpers for device-onboarding scripts. Python stdlib only."""
import hashlib
import json
import sys
from pathlib import Path

PORT_PATTERNS = ("/dev/ttyUSB*", "/dev/ttyACM*", "/dev/cu.*", "/dev/tty.*")


def list_ports():
    ports = []
    for pat in PORT_PATTERNS:
        for p in sorted(Path("/").glob(pat.lstrip("/"))):
            name = p.name
            if name.startswith("ttyS") or name in ("tty", "ttys"):
                continue
            entry = {"port": str(p)}
            # Best-effort USB VID/PID from sysfs (Linux).
            dev = Path("/sys/class/tty") / name / "device"
            for ancestor in [dev, *list(dev.parents)[:4]] if dev.exists() else []:
                try:
                    vid = (ancestor / "idVendor").read_text().strip()
                    pid = (ancestor / "idProduct").read_text().strip()
                    entry["vid:pid"] = f"{vid}:{pid}"
                    break
                except OSError:
                    continue
            ports.append(entry)
    return ports


def file_hashes(path):
    data = Path(path).read_bytes()
    return {"sha256": hashlib.sha256(data).hexdigest(), "md5": hashlib.md5(data).hexdigest(), "size": len(data)}


def fail2(msg):
    print(json.dumps({"error": msg}), file=sys.stderr)
    return 2
