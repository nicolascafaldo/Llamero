# gitlab MCP server (vendor)

- Kind: remote
- Capabilities: Repositories, merge requests, CI/CD pipelines, issues, wikis.
- Auth: Remote HTTP endpoint; OpenCode OAuth by default — connect once via `/mcps` and sign in. No token in config.
- Mode: Utilities (mutations); read operations are Assurance-compatible — see `../../MODES.md`; mutations (create/merge/deploy/delete) need explicit confirmation.
- Supersedes / overlaps: GitLab-hosted equivalents of the GitHub items above, plus CI/CD pipeline management, which nothing in SAMPLE covered. Use when the repo lives on GitLab; GitHub MCP covers GitHub-hosted repos.

## Install

Merge `server.json`'s `mcp.servers.gitlab` entry into your OpenCode config
(`opencode.jsonc`), or re-add with the CLI, e.g.
`opencode mcp add gitlab --global --url <url>` for remote servers.
Staged only — not enabled in any live config by this workspace.
Original source config kept as `source.mcp.json`.
