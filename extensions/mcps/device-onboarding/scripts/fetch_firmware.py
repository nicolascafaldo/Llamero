#!/usr/bin/env python3
"""Download a firmware image from an explicit URL, verify, and cache it.

The source playbook fetched via a vendor manifest API whose endpoint it
does not record; this rebuild takes the URL (and optional expected md5)
explicitly rather than inventing an endpoint. Downloads land in
~/.cache/device-onboarding/ (0700), MD5-verified when --md5 is given and
re-verified on cache hit. Clearing the cache is always safe.

Read-only w.r.t. devices: nothing here opens a serial port.
"""
import argparse
import hashlib
import os
import sys
import urllib.request
from pathlib import Path

from common import fail2


def cache_dir():
    base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "device-onboarding"
    base.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(base, 0o700)
    except OSError:
        pass
    return base


def md5_of(path):
    return hashlib.md5(Path(path).read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--url", required=True)
    ap.add_argument("--name", help="cache filename (default: URL basename)")
    ap.add_argument("--md5", help="expected md5 hex digest")
    args = ap.parse_args()

    name = args.name or Path(args.url.split("?")[0]).name
    if not name:
        return fail2("could not derive a filename from --url; pass --name")
    dest = cache_dir() / name
    if dest.exists():
        digest = md5_of(dest)
        if args.md5 and digest != args.md5:
            return fail2(f"cached file md5 mismatch ({digest} != {args.md5}); delete {dest} and retry")
        print(f"cached: {dest} md5={digest}")
        return 0
    print(f"downloading {args.url} -> {dest}")
    urllib.request.urlretrieve(args.url, dest)
    digest = md5_of(dest)
    if args.md5 and digest != args.md5:
        return fail2(f"downloaded md5 mismatch ({digest} != {args.md5}); quarantined at {dest}, do not flash")
    print(f"downloaded: {dest} md5={digest} size={dest.stat().st_size}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
