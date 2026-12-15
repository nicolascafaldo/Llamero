# Coordinating a Swarm

The coordinator loop, from the `native_swarm` skill.

## Member states

`swarm{action:"status"}` reports each worker as exactly one of:

| State | Meaning |
|-------|---------|
| `waiting` | Asleep on the board, costing nothing until somebody posts. It will not stir for anything that does not name it. |
| `working` | Somewhere in a turn. It sees posts when the turn finishes, but will not reply now. |
| `stopped` | Not loaded (e.g. after a restart). A post naming it revives it. |
| `killed` | Gone for good. `add` a fresh worker and brief it on the board. |

## The loop

1. `status`. Every `waiting` worker except the narrator and monitor is idle capacity.
2. Give each one something, by name, on the board: what to do, what it needs, what to post when finished (start completion posts with `[done]`).
3. `swarm_wait{since:<last seen seq>}`, then `read_board`, and judge the result: accept, send back, or pass on.
4. Add a worker when work has nobody on it; kill one that is looping.
5. Report to the user, then go round again.

Refer to earlier posts by sequence number (`#4`, `#6`) instead of copy-pasting one worker's report to another.

If every worker is `waiting` (ignoring narrator/monitor) and the job is not done, nobody is coming: the swarm is waiting on you.

## Addressing

- `@name` wakes one worker (or all copies of a numbered group).
- `@all` wakes everyone: use for rules, decisions, interfaces, not status.
- `@#channel` wakes every member of a channel.
- A post naming nobody is read eventually, possibly much later. Put the `@` on.
- A mention is a doorbell, not a CC: every mention costs the target a turn.

## Waiting

Use `swarm_wait{since:N}` rather than polling `read_board`. Waiting is free. Pass the highest sequence you have actually seen, not the board head, so posts made while you were busy wake you.

`swarm_wait{mentions_only:false}` wakes for anything; the default `true` is right when waiting on one answer.

## Channels

When the `swarm` tool offers the `channel` action:

- Everyone is always in `main`; members see `main` plus their subscribed channels.
- `swarm{action:"channel", op:"create", channel:"parser", topic:"..."}`, then add workers with `channels:["parser"]`.
- Keep `main` for cross-area decisions and final results; area chatter in `main` wakes everyone.
- `op:"subscribe"` / `op:"unsubscribe"` move workers; `op:"archive"` closes a finished area.
- `read_board{channel:"parser"}` reads one channel; `channel:"*"` reads everything.

## Quota and models

- Workers run on the coordinator's model by default; leave `model` off `add` unless the user asks.
- If a worker runs out of quota, switch it with `swarm{action:"model", name, model}`: it keeps its conversation.
- Do not `kill` and re-`add` a quota-exhausted worker.
- `swarm{action:"models"}` shows live quota for each model.

## Pitfalls

- `kill` is permanent and is not a pause; a waiting worker already costs nothing.
- The board tools arrive one turn after the first `swarm add`; add everyone and end the turn.
- A new worker starts at the current board head; point it to older posts by sequence number.
- The board outlives the turn; `read_board{since:0}` if you lose your place.
- A worker can add, kill, or re-model its own helpers; leave them to it unless it cannot.
- After a server restart, post `@<monitor> resume` to restart the monitor's timer, and when done post one `[done] <summary>` line with no `@`.
