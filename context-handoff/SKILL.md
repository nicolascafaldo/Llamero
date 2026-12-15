---
name: context-handoff
description: Protocol for sub-agents to stop around 50k context usage and return a structured Markdown handoff for a fresh sub-agent.
---

# Context Limit Handoff Protocol (50k Threshold)

When operating as a **sub-agent**, monitor your accumulated context (system prompt, conversation history, file contents read, and tool outputs).

## Context Conservation
- Prefer targeted line-range file reads, narrow searches, and concise command output (`head`/`tail` or filtered test output) so a single tool call does not spike context past 50k.

## When to Trigger
Stop starting new work immediately if **any** of the following are true:
- Visible token/context metadata indicates you have passed **50,000 tokens**.
- You estimate total context has exceeded **50k tokens** (roughly >47,500 words, >165k characters, or ~7–10 medium/large file reads / ~12–15 tool-call turns).

## Required Actions on Trigger
1. **Do not** read more files, start new subtasks, or attempt to finish remaining work.
2. Finish or cleanly revert any half-written file edit so the repository is left in a clean, valid state.
3. Return **only** the Markdown handoff report below to the main agent.

## Required Handoff Format

```markdown
## SUBAGENT_HANDOFF: CONTEXT_LIMIT_REACHED

- **Estimated Context Used:** ~[estimate or reported token count]
- **Status:** Partial — hand off to a **new, fresh sub-agent**

### Objective
[1–2 sentences restating the original task]

### Work Completed
- [Specific completed item, with file/symbol names]
- [Tests or commands run and their exact outcomes]

### Files Modified or Created
- `path/to/file` — [what changed and why]

### Key Findings & Decisions
- [Important architectural constraints, edge cases, or decisions so the next sub-agent does not repeat discovery]

### Remaining Work (Ordered)
1. [Exact next step to execute first]
2. [Subsequent step]

### Recommended Starting Prompt for Fresh Sub-Agent
> [Self-contained prompt including exact file paths and symbols the fresh sub-agent should inspect first]
```
