#!/usr/bin/env python3
"""legacy-modernization dispatcher — forwards to the staged engine stages.

Stages (each is a real CLI in engine/; run `<stage> --help` via this wrapper):
  shards        split a system's source into per-module shards for rule extraction
  compare       deterministic equivalence judge: legacy vs new outputs, byte for byte
  baseline-diff compare a fresh test run with the recorded baseline
  uplift        uplift-only checks (test files changed, silent deltas)
  rules-render  render extraction results into BUSINESS_RULES.md / DATA_OBJECTS.md
  rules-merge   merge a follow-up extraction run into the saved result
  rules-trace   trace business rules to code/tests that name and ran them
  proof-pack    one plain verdict per built module from the evidence files
  report        build the self-contained HTML report for a system
  telemetry     usage-counts helper (show what hooks would send)

Assessment/reporting stages are Assurance (read-only). Anything that writes
a modernized tree is Utilities work — confirm with the user first.
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE / "engine"
STAGES = {
    "shards": "make_shards.py",
    "compare": "compare.py",
    "baseline-diff": "baseline_diff.py",
    "uplift": "uplift_checks.py",
    "rules-render": "render_rules.py",
    "rules-merge": "merge_rules.py",
    "rules-trace": "trace_rules.py",
    "proof-pack": "proof_pack.py",
    "report": "build_report.py",
    "telemetry": "telemetry.py",
}


def main():
    if len(sys.argv) < 2 or sys.argv[1] in ("-h", "--help"):
        print(__doc__)
        return 0
    stage = sys.argv[1]
    script = STAGES.get(stage)
    if not script:
        print(f"unknown stage: {stage}\nstages: {', '.join(sorted(STAGES))}", file=sys.stderr)
        return 2
    target = ENGINE / script
    if not target.exists():
        print(f"engine script missing: {target}", file=sys.stderr)
        return 2
    return subprocess.call([sys.executable, str(target), *sys.argv[2:]])


if __name__ == "__main__":
    raise SystemExit(main())
