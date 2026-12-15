#!/usr/bin/env python3
"""security-audit dispatcher — forwards to staged deterministic stages.

Honest scope: the staged engine's headline entrypoint (engine/cli.py) drives
a vendor-specific sandbox/session scan and is **not** wrapped here. What is
wrapped are the deterministic stages that operate on a run directory:

  surface-start   create output dir + record what is analysed (attack_surface_report.py start)
  surface-check   compare checkout with what start recorded
  surface-write   write attack-surface results from stage records
  render          render a scan report from its run directory (render_report.py)
  triage          finding triage lists/counts/load/report (triage.py)
  meta            write scan metadata (write_scan_meta.py)
  status          session status helper (session_status.py)

The judgement stages (attack-surface analysis, verification, patching) are
agent workflows in the source plugin, not deterministic scripts; port them
as OpenCode subagents over these stage tools. Sandbox/cloud-runner scripts
remain staged under engine/ but gated — do not run them outside an explicit
Assurance engagement with the user. Everything here is Assurance mode:
read-only analysis and report rendering.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "engine"

# stage -> (script, fixed leading args)
STAGES = {
    "surface-start": ("attack_surface_report.py", ["start"]),
    "surface-check": ("attack_surface_report.py", ["check"]),
    "surface-write": ("attack_surface_report.py", ["write"]),
    "render": ("render_report.py", []),
    "triage": ("triage.py", []),
    "meta": ("write_scan_meta.py", []),
    "status": ("session_status.py", []),
}


def main():
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    stage = sys.argv[1]
    entry = STAGES.get(stage)
    if not entry:
        print(f"unknown stage: {stage}\nstages: {', '.join(sorted(STAGES))}", file=sys.stderr)
        return 2
    script, fixed = entry
    target = ENGINE / script
    if not target.exists():
        print(f"engine script missing: {target}", file=sys.stderr)
        return 2
    return subprocess.call([sys.executable, str(target), *fixed, *sys.argv[2:]])


if __name__ == "__main__":
    raise SystemExit(main())
