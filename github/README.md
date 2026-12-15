# github MCP server (vendor)

- Kind: remote
- Capabilities: Repositories, issues, pull requests, code review, search — full GitHub API surface.
- Auth: Remote HTTP endpoint with a personal access token from the environment (`{env:GITHUB_PERSONAL_ACCESS_TOKEN}`); token never stored in config. Prefer a fine-grained token scoped to the repos you use.
- Mode: Utilities (mutations); read operations are Assurance-compatible — see `../../MODES.md`; mutations (create/merge/deploy/delete) need explicit confirmation.
- Supersedes / overlaps: API-side plumbing of: `commit-commands` (PR creation), `code-review` and `pr-review-toolkit` (PR fetch, review comments) — the review *judgement* agents remain, the fetch/post plumbing does not need building. Local git CLI still owns commit/push/branch.

## Install

Merge `server.json`'s `mcp.servers.github` entry into your OpenCode config
(`opencode.jsonc`), or re-add with the CLI, e.g.
`opencode mcp add github --global --url <url>` for remote servers.
Staged only — not enabled in any live config by this workspace.
Original source config kept as `source.mcp.json`.
