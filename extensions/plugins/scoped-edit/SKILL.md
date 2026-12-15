---
name: scoped-edit
description: Make tight, surgical code edits capped around 35–40 lines and stop cleanly near +30 lines to preserve reporting context.
---

# Scoped Edit

Never make sprawling multi-file refactors or edit right up to a truncation/context cliff without a clean boundary.

## Execution Rules
1. **Scope tightly:** Edit only the exact lines or small block needed for the task; avoid touching unrelated code or formatting.
2. **Watch the line budget (~35–40 line max):** Look for a clean stopping point around +30 net/touched lines (statement, function, or logical block boundary) so no edits are left half-finished and context remains for a clear handoff.
3. **Stop and report on cap:** If a change approaches +30 to +40 lines before completion, stop at the nearest clean boundary rather than guessing or leaving broken syntax—report what was finished and what remains.

## Output Format
- **Target:** `file:start_line-end_line`
- **Status:** `DONE` | `STOPPED AT BUDGET (~N lines)`
- **Summary of Changes:** concise description of edits made (max 10 lines)
- **Remaining Work / Handoff:** 1–2 sentences on next steps or unfinished line
