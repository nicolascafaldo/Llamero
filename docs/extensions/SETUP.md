# Bundled Extensions Setup

Llamero ships with a curated, verified extensions suite stored under `./extensions/` and registered in `./llamero.jsonc`.

---

## 1. Bundled Local Stdio MCP Servers (5)

These local Python 3 MCP servers are pre-configured in `llamero.jsonc` and load automatically:

| Server ID | Entrypoint | Governance Scope | Purpose |
| --- | --- | --- | --- |
| `code-safety-scan` | `extensions/mcps/code-safety-scan/mcp_server.py` | Assurance | Deterministic static safety and crypto pattern scanning |
| `device-onboarding` | `extensions/mcps/device-onboarding/mcp_server.py` | Cleanroom | Hardware discovery & flashing preflight planning (writes stay user-confirmed) |
| `legacy-modernization` | `extensions/mcps/legacy-modernization/mcp_server.py` | Engineering | Structured audit and incremental migration helpers |
| `manufacturing` | `extensions/mcps/manufacturing-computes/mcp_server.py` | Utilities | Deterministic engineering and CAD-adjacent manufacturing calculations |
| `private-mcp-tunnel` | `extensions/mcps/private-mcp-tunnel/mcp_server.py` | Utilities | Tunnel preflight checks and user-confirmed private MCP bridge helpers |

---

## 2. Remote HTTP MCP Servers (3)

Configured in `llamero.jsonc` and authenticated through **Tooling → MCP Servers**:

| Server ID | Endpoint | Authentication |
| --- | --- | --- |
| `github` | `https://api.githubcopilot.com/mcp/` | Bearer token via `GITHUB_PERSONAL_ACCESS_TOKEN` in `.env` |
| `gitlab` | `https://gitlab.com/api/v4/mcp` | Browser-bound OAuth 2.1 PKCE (`Sign in` in Tooling UI) |
| `onshape` | `https://fs-mcp.labs.onshape.app/mcp` | Browser-bound OAuth 2.1 PKCE (`Sign in` in Tooling UI) |

---

## 3. Slash-Command Plugins / Skills (22)

Drop-in folders under `extensions/plugins/<plugin-name>/SKILL.md` are discovered automatically and exposed as `/<plugin-name>` commands in the Workspace Studio.

To add your own plugin, create a new directory containing a `SKILL.md` file with YAML frontmatter (`name`, `description`) and instructions:

```text
extensions/plugins/my-skill/
└── SKILL.md
```

---

## 4. Executable Custom Tools (7)

Executable scripts in `extensions/tools/` (`apt.mjs`, `dnf.mjs`, `finish.mjs`, `homebrew.mjs`, `pacman.mjs`, `pip.mjs`, `rpm.mjs`) are auto-discovered and registered as callable tools subject to Llamero's permission policies and `PreToolUse` hooks.

---

## 5. Installing More Extensions

Open **Tooling → Store** inside Llamero to browse, audit (SHA-256 + static security scan), and install community packages from `llamero-store` (see [`README-STORE.md`](../../README-STORE.md)).
