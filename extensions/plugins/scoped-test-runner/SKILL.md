---
name: scoped-test-runner
description: Run targeted tests, linters, or builds and extract only actionable failure diagnostics.
---

# Scoped Test & Build Runner

Never run an unfiltered full test suite or dump raw build logs into context.

## Execution Rules
1. **Target narrowly:** Run only the test file or test case matching your change (e.g., `pytest path/test_x.py -k "case_name"`, `vitest run file.test.ts`).
2. **Fail fast:** Use fail-fast flags (`-x`, `--bail`, `--maxfail=1`) so output stops at the first root cause.
3. **Capture, then slice:**
   - Run: `<test_cmd> > /tmp/test.log 2>&1; echo "EXIT:$?"`
   - If `EXIT:0`: Report pass count/summary only. Do not read `/tmp/test.log`.
   - If non-zero: Extract only the failure summary and first stack trace:
     `tail -n 60 /tmp/test.log` or `rg -n -A 15 "FAIL|ERROR|AssertionError" /tmp/test.log | head -n 80`.

## Output Format
- **Command:** `<exact command run>`
- **Status:** `PASS` | `FAIL (exit N)`
- **First Failure:** `file:line` — assertion / error message (max 10 lines)
- **Suspected Cause:** 1–2 sentences based on observed trace
