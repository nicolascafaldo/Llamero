# security-audit

Large staged security-audit engine (inventory, attack-surface, scan orchestration, report rendering). Extraction in progress: deterministic pieces first, agent orchestration on top; sandbox/cloud-runner parts are staged but gated and not part of the default path.

- Mode: Assurance
- Run: `see engine/cli.py and workflows/ (per-script help)`
- Source: SAMPLE/security/claude-security/scripts + workflows (Python, kept)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).

Run: `python3 audit.py <stage> …` (dispatcher over deterministic engine stages; see audit.py docstring for honest scope).
