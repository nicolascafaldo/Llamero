# legacy-modernization

Staged legacy-codebase modernization scripts: sharding, rule extraction, comparison, telemetry, report building.

- Mode: Assurance (assessment) → Utilities (transform)
- Run: `see engine/*.py per-script help`
- Source: SAMPLE/code-development/code-modernization/scripts (Python, kept)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).

Run: `python3 modernize.py <stage> …` (dispatcher over engine stages; see modernize.py docstring).
