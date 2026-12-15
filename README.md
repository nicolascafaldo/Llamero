# Cleanroom builds — OpenCode tools, skills, MCPs, plugins

Everything built from the `SAMPLE/` corpus (43 source plugins, kept untouched
as provenance) plus `NEW/` vendor MCP configs. Personal-first, publishable
later. **Start with `SETUP.md`** to install any piece into your OpenCode.

| Area | Where | What |
|---|---|---|
| Modes & routing | `MODES.md`, `AGENTS.md`, `.opencode/skills/mode-router/` | Assurance / Cleanroom / Utilities; agent asks before acting in sensitive spaces |
| Decisions | `DECISIONS.md` | Every source plugin → generic target name, shape, language, mode, status |
| Skills (24) | `.opencode/skills/` | Ready to copy into `~/.config/opencode/skills/` |
| Standalone tools (13) | `standalone-tools/` | Engines with CLI + MCP wrapper + root `SKILL.md` each; copy folder to adopt |
| Vendor MCPs (4) | `mcp-servers/` | github, gitlab, firebase, onshape snippets (merge-ready, not enabled) |
| Plugins | `standalone-tools/{guardrails,code-safety-scan,output-explainer,output-learning}/plugin/` | guardrails + safety-scan load-tested live; output styles syntax-checked |
| Config references | `config/` | LSP coverage checklist (all 12 built into OpenCode) + example snippet |
| Sources | `SAMPLE/`, `NEW/` | Original corpus, untouched |

Verified so far: MCP wrappers handshake + live calls for usage-report,
code-safety-scan, guardrails, device-onboarding, private-mcp-tunnel,
skill-development, legacy-modernization, security-audit, plugin-validators,
manufacturing-computes; both guardrail-family plugins load-tested in live
standalone runs; all skill frontmatter passes the staged validator.
Hardware flashing paths are dry-run/gate tested only (no device here).
