# Running a Swarm

A swarm is a set of workers, each its own agent in its own conversation, that collaborate through one shared message board. The user talks to the coordinator; workers talk to the coordinator and each other on the board.

Use it when the work splits into pieces that can proceed at the same time, or when a second pair of eyes should check the first pair's work.

## Size the swarm, then split the task

- Split into pieces that do not collide: one worker per file, per target, or per question.
- Say who owns what before anyone starts. Two workers editing the same file is the failure mode to design out.
- A lean swarm beats a crowded one: every worker costs tokens, and every post is read by all the others.
- Add one verifier for every two to four workers.

## Create it

1. Name it: `swarm{action:"title", title:"the parser rewrite"}`.
2. Add a worker per piece, named for its job (`parser`, `verifier`, `docs`):
   ```
   swarm{action:"add", name:"parser",
         brief:"You own src/parser.rs. Make the three failing cases pass
                without changing the test. Post [done] with the diff summary
                and test output when they pass."}
   ```
3. Add a narrator if the `swarm_narrator` skill is available, and a monitor if `swarm_monitor` is available.
4. End the turn with the `open_board` link from the latest `add` or `status` result so the user can watch.

## The brief

The brief is posted publicly to the board (`@parser <brief>`) and delivered as the worker's first message. It is everything the worker gets: a worker starts fresh and has not seen the conversation, the user's request, or anything the coordinator has read.

State:

- what it owns and what it must not touch
- context it cannot easily find itself
- what "done" looks like

A brief that assumes context the worker has not got produces a worker that invents it.

## Roles

| Role | Job |
|------|-----|
| `coordinator` | You: talk to the user, divide work, judge results, keep the swarm moving |
| `worker` | Does the assigned piece and reports back |
| `verifier` | Checks workers' output and reports what is wrong, by name |
| `narrator` | Maintains the user's Overview in the Swarm UI; never assigned work |
| `monitor` | Wakes when the swarm goes quiet and tells whoever can move it |

The coordinator should not do the technical work itself: an unwatched swarm quietly stops. Reading results and deciding what happens next is the job.

## Naming

Names are short, lowercase, and unique. `all` (broadcast) and `coordinator` are reserved. Killed names cannot be reused; a replacement is `narrator-2`, `monitor-2`, and so on. `add` with `tasks` or `n` spawns numbered groups (`<name>-1`..`<name>-k`).

See `guides/swarm-coordination` for the loop and `guides/swarm-board` for the UI.
