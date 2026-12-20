# `llamero-store` — Community Extension Registry Guide

Llamero's built-in **Store** (`Tooling -> Store`) lets users discover, security-inspect, install, update, and remove community-built **Plugins (Skills)**, **MCP Servers**, **Custom Tools**, and **Personas** directly from Git-hosted or local `registry.json` feeds.

## Registry Format (`registry.json`)

```json
{
  "schemaVersion": 1,
  "name": "Llamero Community Store",
  "updatedAt": "2026-12-20T00:00:00Z",
  "packages": [
    {
      "id": "my-plugin",
      "kind": "plugin",
      "name": "My Community Plugin",
      "version": "1.0.0",
      "author": "your-github-handle",
      "license": "MIT",
      "description": "Short summary of what the plugin does.",
      "tags": ["review", "workflow"],
      "runtime": "markdown",
      "entrypoint": "SKILL.md",
      "archiveUrl": "https://github.com/<owner>/<repo>/releases/download/v1.0.0/my-plugin.zip",
      "sha256": "<64-char-hex-sha256-of-archive>",
      "sourceUrl": "https://github.com/<owner>/<repo>",
      "verified": false
    }
  ]
}
```

### Supported Artifact Kinds

| `kind` | Local Install Target | Notes |
| --- | --- | --- |
| `plugin` | `extensions/plugins/<id>/` | Must contain `SKILL.md` at package root. |
| `mcp` | `extensions/mcps/<id>/` | Registered in `llamero.jsonc` (`enabled: false` by default unless opted in). |
| `tool` | `extensions/tools/<id>.{mjs,py,sh}` | Executable script receiving JSON args in `LLAMERO_TOOL_ARGS`. |
| `persona` | `.llamad/personas/<id>.json` | Merged into `harness.agents` personas list. |

## Adding Custom or Team Registries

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

Local `file:///path/to/registry.json` URLs are also supported for air-gapped environments and local testing.

## Security & Pre-Install Verification

Every installation goes through `POST /api/store/inspect` before any files touch `extensions/` or `llamero.jsonc`:
1. **Archive & Path Safety**: Zip entries are pre-inspected to reject symlinks, absolute paths, and `..` traversal (zip-slip).
2. **SHA-256 Integrity**: If `sha256` is declared in the manifest, a mismatch blocks installation immediately.
3. **Static Code Audit**: Executable files are scanned for shell spawns, outbound network calls, filesystem writes/deletes, credential paths, and dynamic obfuscation, surfaced in the **Pre-Install Security Review Modal**.
