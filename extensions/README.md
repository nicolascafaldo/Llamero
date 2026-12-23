# Llamero Extensions (`extensions/`)

Drop-in runtime extensions automatically discovered by `server/extensionsStore.ts` and configured via [`../llamero.jsonc`](../llamero.jsonc).

## Directory Layout

| Directory | Format | Purpose |
| --- | --- | --- |
| `extensions/mcps/<id>/` | Local MCP servers (`mcp_server.py` / Node) + vendor metadata (`vendors/`) | Model Context Protocol servers registered under `mcp.servers` in `llamero.jsonc` |
| `extensions/plugins/<name>/SKILL.md` | Folder containing `SKILL.md` with YAML frontmatter | Slash-command plugins (`/<name>`) available in the Workspace Studio |
| `extensions/tools/<name>.{mjs,py,sh}` | Executable script (`chmod +x`) | Custom callable tools governed by permission policies & `PreToolUse` hooks |

## Bundled Suite

- **Local Stdio MCP Servers (5):** `code-safety-scan`, `device-onboarding`, `legacy-modernization`, `manufacturing`, `private-mcp-tunnel`
- **Remote HTTP MCP Servers (3):** `github`, `gitlab`, `onshape`
- **Slash-Command Plugins (22):** `blue-team-practices`, `cad-onshape`, `cloud-run`, `code-review`, `code-simplifier`, `context-handoff`, `feature-development`, `frontend-design`, `git-commands`, `manufacturing`, `math-proof`, `mode-router`, `output-explainer`, `output-learning`, `pr-review`, `project-memory`, `purple-team-practices`, `red-team-practices`, `scoped-edit`, `scoped-test-runner`, `surgical-repo-scout`, `team-adoption`
- **Custom Tools (7):** `apt.mjs`, `dnf.mjs`, `finish.mjs`, `homebrew.mjs`, `pacman.mjs`, `pip.mjs`, `rpm.mjs`

See [`../docs/extensions/SETUP.md`](../docs/extensions/SETUP.md) and [`../README-STORE.md`](../README-STORE.md) for setup details and community store installation.
