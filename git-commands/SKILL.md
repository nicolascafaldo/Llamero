---
name: git-commands
description: "Git workflow help \u2014 stage and commit changes with a clean message, push, open a pull request, and prune stale local branches. Use when the user asks to commit, push, open a PR, or clean up branches. Utilities mode applies to push/PR actions."
---

# Git commands

Local git operations and, where configured, PR creation via the GitHub or
GitLab MCP servers (see `mcp-servers/`). This is **Utilities** work: routine
inspection is free, state-changing steps need a one-line confirmation of
exactly what will happen (branch, files, message, remote) before running.

## Commit

1. Inspect: `git status --short`, `git diff --stat`, and the diff itself for
   anything staged-adjacent. Never commit secrets, credentials, `.env`
   contents, or generated artifacts — flag them instead.
2. Branch check: committing directly to a protected default branch needs
   explicit user say-so; otherwise work on a topic branch.
3. Stage specific files (not blind `git add -A` when unrelated changes are
   present), then commit with a message matching repo conventions (check
   recent log for style: prefix, tense, length).
4. Run the repo's quick checks if they are fast and already configured;
   report honestly if you skipped them.

## Push and PR

1. Confirm remote/branch/upstream with the user (Utilities confirmation).
2. `git push` (never force-push a shared branch without explicit instruction
   naming the branch and reason).
3. Open the PR via GitHub/GitLab MCP when available, else `gh`/`glab`:
   title from the commit subject, body with what/why/how-tested, linked
   issue if mentioned. Show the user the PR URL.

## Clean stale branches

List local branches merged into the default branch (`git branch --merged`),
show the list, confirm, then delete with `-d` (never `-D` without naming
the branch in your confirmation). Leave branches with unmerged work alone.
