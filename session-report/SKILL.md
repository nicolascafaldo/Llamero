---
name: session-report
description: "Generate an explorable HTML report of local agent session usage (tokens, cache efficiency, subagents, models, expensive tools) from session statistics. Use when the user asks for a session report, usage report, or token/cost summary."
---

# Session report

Produce a self-contained HTML report of session usage. All numbers come from
the deterministic `usage-report` tool — your job is data + narrative, not
arithmetic.

## Steps

1. Run the tool (default window last 7 days; honour other ranges the user
   gave: `--days N`, `--year YYYY`, `--all`; `--project .` for current only):

   ```sh
   node standalone-tools/usage-report/src/cli.mjs --days 7 --json > /tmp/session-report.json
   node standalone-tools/usage-report/src/cli.mjs --days 7 --html=session-report.html
   ```

2. Read the JSON. Skim `tokens`, `models`, `tools.usage`, `findings`.

3. The HTML is already rendered deterministically. If you add narrative,
   keep it terse and tied to rows in the JSON. Do not invent figures:
   percentages are shares of measured totals; cost appears only as
   "reported locally" and may not match an actual bill.

4. Report the saved file path. Do not open or render it.

This is General work (read-only reporting) — no mode question is needed.
