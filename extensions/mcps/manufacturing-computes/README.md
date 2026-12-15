# manufacturing-computes

Manufacturing shared references (connectors, scheduling, approvals, artifact style) plus deterministic compute scripts (plant pulse, short rendering). CAD-specific skills in the source are Fusion-based; Onshape support is separate new connector work (see DECISIONS.md).

- Mode: Utilities (CAD/cloud ops); Assurance (plant-safety reviews)
- Run: `python3 morning-plant-pulse-scripts/*.py (per-script help); shared/*.md are references`
- Source: SAMPLE/domain-skills/claude-for-manufacturing/{shared,skills/morning-plant-pulse/scripts} (Python + Markdown, kept)
- Staged from the SAMPLE corpus into `standalone-tools/` (see `../README.md`).
