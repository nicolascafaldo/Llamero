---
name: agent-setup
description: "Analyse a codebase and recommend tailored agent automations \u2014 skills, subagents, commands, hooks/plugins, MCP servers, and LSP configuration \u2014 for OpenCode. Use when the user asks to set up or improve their agent configuration for a project."
---

# Agent setup recommender

Read-only analysis first; recommendations only become changes with the
user's approval per item. Tailor to *this* repo's evidence, not generic
best practice.

## Gather evidence

- Languages/frameworks and their entry points; how tests/lint/typecheck run
  (scripts, CI config).
- Repo shape: monorepo/polyglot? generated code? large binary/assets?
- Hosting/automation already present: CI provider, PR conventions, deploy
  targets (e.g. Cloud Run), CAD/data workflows if any.
- Friction signals: `AGENTS.md` gaps, repeated manual steps in recent
  history/issues, heavyweight commands that should be one command.

## Recommend, mapped to OpenCode mechanisms

For each friction point pick the smallest mechanism that fits:

- **Skill** (`.opencode/skills/<id>/SKILL.md`) — reusable judgement-heavy
  workflow instructions.
- **Subagent** — a scoped reviewer/explorer persona worth isolating.
- **Command** — a user-invoked shortcut (commit, review, report).
- **Plugin** — only when behaviour must trigger on events (tool-call
  guardrails, session hooks, output transforms).
- **MCP server** — when a deterministic engine or external system should be
  a tool: vendor servers first (`mcp-servers/` in the workspace:
  GitHub/GitLab/Firebase), custom stdio servers only when wrapping a real
  local engine (see `standalone-tools/` patterns).
- **LSP config** — language-server coverage gaps only; OpenCode has
  built-in servers for most languages.
- **Hook/guardrail** — deterministic checks that must not rely on the
  model remembering (see `standalone-tools/guardrails/`).

Present: observations → recommendations (each with mechanism, why, and the
exact files it would create) → ask which to implement. Never write config
in the same pass as recommending it.
