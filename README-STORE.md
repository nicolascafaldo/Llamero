# `llamero-store` — Community Extension Store

`llamero-store` is Llamero's local-first, security-verified community marketplace for discovering, inspecting, installing, updating, and removing community-built **Plugins (Skills)**, **MCP Servers**, **Custom Tools**, and **Personas** — with zero telemetry and no mandatory cloud accounts.

---

## Quick Start

1. Open Llamero and navigate to **Tooling → Store**.
2. Browse or search packages by category (`All`, `Plugins`, `MCPs`, `Tools`, `Personas`, `Installed`).
3. Click **Inspect & Install** on any package to run the **Pre-Install Security Review**:
   - Verifies archive/file SHA-256 integrity
   - Checks all extracted paths for zip-slip (`..`), absolute paths, and symlinks
   - Runs a static security audit for shell spawns, outbound network calls, filesystem writes/deletes, credential paths, and dynamic obfuscation
   - Displays exact install paths and byte sizes before writing anything to disk
4. Click **Confirm & Install**. Llamero installs the package atomically and hot-reloads extensions immediately.

> **Safe Default for MCPs**: Newly installed MCP servers are registered in `llamero.jsonc` with `"enabled": false` unless you explicitly check *"Enable MCP server immediately"* in the review modal.

---

## Security & Install Pipeline

```mermaid
flowchart LR
    Feed["Registry Index (HTTPS / file:// / Built-in Fallback)"] --> Fetch["Download Archive to Staging Temp Dir"]
    Fetch --> Integrity["Verify SHA-256 Digest"]
    Integrity --> SafeExtract["Zip-Slip, Absolute Path & Symlink Check"]
    SafeExtract --> Audit["Static Security Audit (Shell / Network / FS / Credentials)"]
    Audit --> Modal["User Pre-Install Review Modal"]
    Modal -->|"Cancel"| Cleanup["Delete Staging Temp Dir"]
    Modal -->|"Confirm & Install"| Commit["Atomic Move to Target Dir + Hot-Reload"]
    Commit --> Note["MCP Servers Default to enabled: false"]
```

## Supported Package Kinds & Install Tree

| Kind | Install Location | Registration |
| --- | --- | --- |
| `plugin` | `extensions/plugins/<id>/` | Auto-loaded via `SKILL.md` (slash commands & skills) |
| `mcp` | `extensions/mcps/<id>/` | Registered under `mcp.<id>` in `llamero.jsonc` |
| `tool` | `extensions/tools/<id>.{mjs,py,sh}` | Auto-loaded as executable custom tool (`chmod 0755`) |
| `persona` | `.llamad/personas/<id>.json` | Merged into `harness.agents` personas list |

```text
Llamero/
├── llamero.jsonc                 # Store registries, MCP server entries & disabled tools
├── extensions/
│   ├── plugins/<id>/SKILL.md     # Installed slash-command plugins & skills
│   ├── mcps/<id>/                # Installed MCP servers (disabled by default until enabled)
│   └── tools/<id>.{mjs,py,sh}    # Installed executable custom tools (chmod 0755)
└── .llamad/
    ├── personas/<id>.json        # Installed community personas
    └── store/installed.json      # Local install ledger (version, SHA-256, source registry)
```

---

## Federated & Custom Registries

By default, `llamero-store` fetches the official community index:

```
https://raw.githubusercontent.com/nicolascafaldo/llamero-store/main/registry.json
```

If you are offline or the remote index is unreachable, Llamero falls back gracefully to a built-in curated starter catalog so you can still test and install starter packages immediately.

### Adding Team or Private Registries

Open **Tooling → Store → Registries** (or edit `"registries"` in `llamero.jsonc`):

```jsonc
{
  "registries": [
    {
      "id": "llamero-official",
      "name": "Llamero Community Store",
      "url": "https://raw.githubusercontent.com/nicolascafaldo/llamero-store/main/registry.json",
      "enabled": true,
      "official": true
    },
    {
      "id": "team-internal",
      "name": "Internal Team Extensions",
      "url": "https://intranet.example.com/llamero/registry.json",
      "enabled": true
    }
  ]
}
```

Both `https://` / `http://` and local `file:///path/to/registry.json` feeds are supported.

---

## Publishing a Community Package

A registry index (`registry.json`) follows this schema:

```json
{
  "schemaVersion": 1,
  "name": "Llamero Community Store",
  "updatedAt": "2026-12-20T00:00:00Z",
  "packages": [
    {
      "id": "my-extension",
      "kind": "plugin",
      "name": "My Extension",
      "version": "1.0.0",
      "author": "your-github-handle",
      "license": "MIT",
      "description": "Concise summary of what this package provides.",
      "tags": ["workflow", "audit"],
      "runtime": "markdown",
      "entrypoint": "SKILL.md",
      "archiveUrl": "https://github.com/<owner>/<repo>/releases/download/v1.0.0/my-extension.zip",
      "sha256": "<64-char-lowercase-hex-sha256>",
      "sourceUrl": "https://github.com/<owner>/<repo>",
      "verified": false
    }
  ]
}
```

### Submission Checklist
- Package `id` is lowercase alphanumeric with `-` or `_` (max 48 chars).
- Valid SPDX license (`MIT`, `Apache-2.0`, `BSD-3-Clause`, etc.).
- Plugins include a root `SKILL.md` with YAML frontmatter (`name`, `description`).
- Archives contain no symlinks, absolute paths, or `..` traversal segments, and match the declared `sha256`.
- Permissions (`network`, `env`, `filesystem`, `shell`) are accurately declared in the manifest.

---

## API Reference

All store operations are exposed under `/api/store/*`:

- `GET /api/store/catalog` — Merged catalog with installed/update badges (`?refresh=true` to bypass ETag cache)
- `POST /api/store/refresh` — Force-refresh all enabled registries
- `POST /api/store/inspect` — Stage package, verify SHA-256, and return static security audit report
- `POST /api/store/install` — Commit staged install and hot-reload extensions
- `POST /api/store/update/:id` — Update an installed package to the latest version
- `DELETE /api/store/installed/:id` — Uninstall package and clean up files/config
- `GET /api/store/registries` & `PUT /api/store/registries` — Read/update federated registry list

For additional schema details, see [docs/LLAMERO_STORE.md](docs/LLAMERO_STORE.md).
