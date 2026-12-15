# Swarm Tools

The swarm coordinator's four tools, summarized from the `native_swarm` skill.

## `swarm`

Acts on the swarm itself:

| Action | Purpose |
|--------|---------|
| `status` | Who is waiting, working, stopped, or killed; channels and workspaces |
| `models` | Models available, with live quota |
| `add` | Add a worker (`name`, `brief`, optional `model`, `tasks`, `n`, `channels`, `fork`, `workspace`) |
| `model` | Switch a member's model (keeps its conversation) |
| `kill` | Remove a worker permanently |
| `title` | Name the swarm |
| `channel` | `create`, `subscribe`, `unsubscribe`, `list`, `archive` |

## `post_message`

Posts to the board. This is how work is assigned:

```
post_message{text:"@parser the API you need is in src/api.rs:40"}
```

Optional `channel` targets a channel; without it, the post goes to your default channel.

## `read_board`

Reads what has been said:

```
read_board{since:<last seen seq>}
read_board{channel:"parser"}
read_board{channel:"*"}
```

`since:0` replays from the beginning.

## `swarm_wait`

Sleeps until something is posted. Free while asleep.

```
swarm_wait{since:<last seen seq>}
swarm_wait{since:N, mentions_only:false}
```

## Notes

- `post_message`, `read_board`, and `swarm_wait` appear one turn after the first `swarm add`.
- A mention (`@name`) is what wakes a waiting worker.
- Workers have the same board tools and can add helpers of their own.

See `guides/swarm` and `guides/swarm-coordination`.
