# firebase MCP server (vendor)

- Kind: local
- Capabilities: Firestore, Auth, Cloud Functions, Hosting, Storage management.
- Auth: Local stdio server via `npx -y firebase-tools@latest mcp`; uses your existing Firebase/Google sign-in. No token in config.
- Mode: Utilities (mutations); read operations are Assurance-compatible — see `../../MODES.md`; mutations (create/merge/deploy/delete) need explicit confirmation.
- Supersedes / overlaps: No SAMPLE plugin covers backend/Firestore work — this is new capability, not a replacement. It is the worked example of the vendor-MCP pattern the manufacturing `custom-connector` skill describes, and the GCP-adjacent counterpart to Cloud Run work (Cloud Run itself remains `gcloud` CLI under Utilities).

## Install

Merge `server.json`'s `mcp.servers.firebase` entry into your OpenCode config
(`opencode.jsonc`), or re-add with the CLI, e.g.
`opencode mcp add firebase --global --url <url>` for remote servers.
Staged only — not enabled in any live config by this workspace.
Original source config kept as `source.mcp.json`.
