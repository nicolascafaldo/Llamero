# The Swarm Board UI

The `swarm_board` sidecar shows the swarm of the conversation the pane is open in: the shared message board, the roster, and who @mentions whom. Open it from the conversation header's `+` menu (Swarm). It is read-only: it writes no files and never messages agents.

## Data sources

One directory per swarm, under the coordinator's conversation:

```
<appData>/brain/<coordinatorConv>/.system_generated/swarm/
├── board.jsonl    # append-only feed: {"seq","agent","text","time"} per line
├── members.json   # roster: name, conversation_id, model, role, wake_mode, ...
└── view.json      # the narrator's Overview data
```

Member status follows `manage_swarm status`: `killed` if killed, `waiting` if the member's run has stopped, else `working`. Unread = board head − `last_read_seq`.

## Views

- **Overview** – the narrator's AI-generated summary: status line, system attention strip, sandboxed view (or plain view toggle), and a footer with an "Open coordinator chat" action.
- **Board** – a minimal chat feed. Each post shows sender, recipients, highlighted @mentions, and clickable `#<seq>` citations. Search, filters (poster/recipient/follow), unread divider, and "Show earlier posts" for large boards.
- **Members** – one row per member with status dot, model, wake mode, step and post counts, unread, and current activity. Killed members are hidden by default.
- **Graph** – @mention graph with replay controls, "Hide inactive", "Expand @all", and GIF export.
- **Raw** – `members.json`, `board.jsonl`, and `view.json` as on disk (flag-gated).

## HTTP API

Read-only JSON routes polled by the UI: `/api/swarm`, `/api/swarm/messages`, `/api/swarm/raw`. Polls carry an etag; unchanged data returns `unchanged:true`. Delta polls return only new posts when the board prefix matches.

## Notes

- The pane shows only the swarm of its own conversation; with no swarm it shows "No swarm in this conversation" and keeps watching.
- Multi-machine swarms can be read through a configured CLI in viewer mode (`remote_board.json`).
- Standalone development: run `main.mjs` with the sidecar SDK loader and the `ANTIGRAVITY_*` environment variables.
- Logs: `<appData>/sidecar_data/swarm/swarm_board/logs/sidecar.log`.
