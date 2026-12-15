---
name: project-memory
description: "Maintain project memory files (AGENTS.md and similar) \u2014 audit quality, capture learnings from the current session, fix stale or contradictory instructions. Use when the user asks to update project instructions/memory, or notices the agent keeps missing a project convention."
---

# Project memory

Project memory files (e.g. `AGENTS.md`) are how future sessions inherit
today's hard-won context. Keep them short, current, and true.

## Audit

Read the memory file(s) and compare against the repo as it is now:

- **Stale:** commands, paths, or conventions that no longer exist.
- **Contradictory:** two instructions that cannot both be followed — flag,
  don't silently pick one.
- **Missing:** the build/test commands, the one non-obvious convention,
  where things live. (If it isn't discoverable in seconds from the repo,
  it earns a line.)
- **Bloat:** anything derivable from the code, history, or these docs
  should be deleted, not paraphrased.
- **Unsafe:** secrets, tokens, personal paths, or instructions that tell
  future agents to skip safety checks. Remove and warn.

## Capture learnings

When a session surfaces a durable fact (a gotcha, a convention, a
verification step that saved real time), propose it as a one-line addition
in the right section and get the user's OK before writing. One fact per
line; no session narratives.

## Edit rules

- Preserve the file's existing structure and voice; smallest diff that
  fixes the problem.
- Never invent commands or conventions — verify against the repo
  (`package.json` scripts, CI config, actual paths) before writing them down.
