# code-safety-scan

Deterministic security pattern scan over files or git diffs → JSON findings. Read-only; no model calls in pattern mode.

- Mode: Assurance
- Run: `python3 scan.py FILE... | python3 scan.py --diff [BASE] | python3 scan.py --stdin-diff`
- Source: SAMPLE/security/security-guidance/hooks (Python, kept; engine/ + tests/)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).

## OpenCode plugin adapter

`plugin/` contains a V2 plugin (`index.ts`, id `code-safety-scan`) that, after write/edit tool calls, pattern-scans the content via `scan.py` and posts findings into the session as a synthetic warning. Read-only: it never blocks or edits (blocking is the guardrails plugin's job).

Install: copy/symlink `plugin/` to `.opencode/plugins/code-safety-scan/` or reference from `plugins` in opencode.jsonc.

Load-tested live (standalone run in a scratch project): writing a `pickle.loads` file produced the synthetic scan warning in-session.
