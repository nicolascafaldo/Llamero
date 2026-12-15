This server provides the swarm tools backed by a local swarm board: swarm, post_message, read_board, and swarm_wait.

- Use swarm{action:"status"} to see the roster and board head; title names the swarm.
- Lifecycle actions (add, kill, model, channel, daemon) are delegated to the swarm CLI when SWARM_CLI points at swarm-runtime/swarm.js. Adding a member starts the runtime automatically; use swarm{action:"daemon", op:"start"|"stop"|"status"} to control it explicitly.
- The runtime wakes members by spawning worker sessions (default: opencode run).
- Use post_message to say something on the board; @name wakes that member and @all broadcasts.
- Use read_board{since:<last seen seq>} to read what has been said, and swarm_wait{since:<last seen seq>} instead of polling.
- The board lives in <swarmDir>/board.jsonl, the roster in <swarmDir>/members.json, and channels in <swarmDir>/channels.json. swarmDir comes from SWARM_DIR, or <ANTIGRAVITY_EXECUTABLE_DATA_DIR>/brain/<conversation>/.system_generated/swarm, or ./.swarm.
- The posting agent name is SWARM_AGENT (default "coordinator"). See swarm-runtime/README.md for the CLI and runtime.
