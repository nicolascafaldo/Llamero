---
name: manufacturing
description: "Manufacturing operations workflows: production reporting, quoting, quality/CAPA, breakdowns, suppliers, and plant data. Utilities/CAD actions are mode-gated."
---

# manufacturing

> Staged port from `SAMPLE/domain-skills/claude-for-manufacturing`, genericised (vendor names replaced). Verify paths/commands against OpenCode before relying on details; supporting source material is under `references/` where present.

Manufacturing workflows: plant data consolidation, production reports, quoting (RFQ→quote), quality (NCR/CAPA), breakdown diagnosis, supplier management, and onboarding. Shared references and deterministic computes live in `extensions/mcps/manufacturing-computes/`; CAD support note: source CAD skills are Fusion-based — Onshape goes through the vendor MCP under Utilities mode (see `docs/extensions/DECISIONS.md`).

**Mode gate:** ask via `mode-router` before Utilities actions (CAD publish, ERP writes, customer-facing quotes) or Assurance reviews (safety/quality audits). Sub-guides under `references/`:

- `references/breakdown-diagnosis.md`
- `references/breakdown-to-next-report.md`
- `references/custom-connector.md`
- `references/customer-inquiry-intake.md`
- `references/daily-production-report.md`
- `references/data-consolidate.md`
- `references/design-space-explore.md`
- `references/inspection-to-capa.md`
- `references/morning-plant-pulse.md`
- `references/ncr-writeup.md`
- `references/onboarding.md`
- `references/quote-build.md`
- `references/rfq-to-quote.md`
- `references/root-cause-capa.md`
- `references/supplier-escape-to-alternate-source.md`
- `references/supplier-quote-request.md`
- `references/trade-study-report.md`
