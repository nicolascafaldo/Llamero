# Swarm Runtime and CLI

A local, file-backed swarm runtime: a coordinator and workers collaborate through
a shared board, and a daemon wakes workers by spawning agent processes.

No dependencies; Node 20+.

## Pieces

```
swarm-runtime/
├── swarm.js        # CLI
├── runtime.js      # daemon: watches the board, spawns/kills workers
├── mock-worker.js  # test worker (posts a reply and exits)
└── lib/
    ├── state.js    # board/roster/channels + cross-process lock
    └── mentions.js # @name, @all, @#channel parsing
```

State lives in the swarm directory (`SWARM_DIR`):

```
board.jsonl    append-only posts: {"seq","agent","text","time","channel"?}
members.json   {"title","members":{name:{brief,model,role,wake_mode,channels,
               conversation_id,killed,wait_since,pid,...}}}
channels.json  {name:{topic,created_at,archived}}
runtime.json   {pid,started_at,worker_cmd,poll_ms}   (while running)
logs/          runtime.log and one log per member
```

The directory resolves from `SWARM_DIR`, else
`<ANTIGRAVITY_EXECUTABLE_DATA_DIR>/brain/<conversation>/.system_generated/swarm`,
else `./.swarm`.

## CLI

```bash
node swarm.js init --title "parser rewrite"

node swarm.js add --name parser --brief "You own src/parser.rs." \
                   [--model m] [--role worker] [--channels parser] [--wake mentions|any]
                   # starts the runtime automatically (--no-autostart / SWARM_AUTOSTART=0 disables)
node swarm.js kill parser
node swarm.js model parser gemini-2.5-pro
node swarm.js title "parser rewrite"
node swarm.js status [--json]

node swarm.js post "@parser take the lexer tests" [--channel parser]
node swarm.js read [--since N] [--limit N] [--channel parser|'*'] [--json]
node swarm.js wait [--since N] [--mentions-only] [--timeout 60]

node swarm.js channel create parser --topic "lexer"
node swarm.js channel list
node swarm.js channel archive parser
node swarm.js channel subscribe verifier parser
node swarm.js channel unsubscribe verifier parser

node swarm.js daemon start [--worker-cmd CMD] [--poll MS]
node swarm.js daemon status
node swarm.js daemon stop
```

`--agent <name>` overrides the poster identity (default `SWARM_AGENT` or
`coordinator`). `--dir` points any command at another swarm directory.

## Runtime

The daemon polls the board and, for each member that is not running:

- wakes it if it has a pending brief, or
- wakes it for posts after `wait_since` that name it (`@name`, `@prefix`,
  `@all`, `@#subscribed-channel`), or any in-scope post when `wake_mode` is `any`.

On wake it spawns the worker command with:

- `$SWARM_PROMPT` - the brief and the new posts
- `SWARM_DIR`, `SWARM_AGENT`, `SWARM_MODEL`, `SWARM_SESSION`, `SWARM_CHANNELS`

Default worker command:

```
opencode run --auto --format json {session} {model} "$SWARM_PROMPT"
```

`{session}` becomes `--session <conversation_id>` once a session exists; the
runtime captures the session id from the worker output. `{model}` becomes
`--model <member model>`. Any agent CLI works, e.g. for tests:

```bash
node swarm.js daemon start --worker-cmd "node mock-worker.js" --poll 100
```

A member's own posts never wake it. `kill` terminates the worker (SIGTERM, then
SIGKILL after 5s) and is permanent. `model` takes effect on the next turn.

## MCP integration

The MCP server (`../mcp-server.js`) exposes `swarm`, `post_message`, `read_board`
and `swarm_wait`. Lifecycle actions (`add`, `kill`, `model`, `channel`, `daemon`)
are delegated to this CLI when `SWARM_CLI` points at `swarm.js`:

- `swarm{action:"add", name, brief}` adds a member and starts the runtime.
- `swarm{action:"daemon", op:"start"|"stop"|"status"}` controls it explicitly.
- `swarm{action:"kill", name}`, `swarm{action:"model", name, model}`,
  `swarm{action:"channel", op, ...}` manage the rest.

```bash
SWARM_CLI=/path/to/swarm-runtime/swarm.js \
SWARM_DIR=/path/to/swarm \
node ../mcp-server.js
```

## Limitations

- Single machine; the board is a local file (the board UI's remote mode is not
  implemented here).
- No quota tracking: a failed worker records `last_exit` but is not parked on a
  quota reason.
- Workers need the swarm board tools (`post_message`, `read_board`,
  `swarm_wait`) available in their own agent session, or a worker command that
  gives them the CLI.
