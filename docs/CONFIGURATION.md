# Configuration Reference

Llamero keeps all user-editable configuration in plain-text files anchored to the Llamero installation directory (`~/llamero/` in standalone installs, or the repository root in source checkouts).

---

## 1. Environment Variables (`.env`)

Copy `.env.example` to `.env` (or let `setup-fedora45.sh` generate it). Llamero always loads `.env` from its own installation root (`server/loadEnv.ts`).

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Port for the standalone web server (when running in server mode or manually started from desktop Settings) |
| `LLAMAD_HOST` | `127.0.0.1` | Bind interface for the HTTP server (`127.0.0.1` for local-only, `0.0.0.0` for LAN) |
| `LLAMA_SERVER_BIN` | `llama-server` | Default path or binary name for `llama-server` |
| `MODELS_DIR` | `./models` | Default GGUF directory used when initializing `models.yaml` |
| `HF_TOKEN` | *(empty)* | Optional Hugging Face access token for gated GGUF repositories |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | *(empty)* | Optional PAT used by the bundled `github` remote MCP server |
| `LLAMERO_APP_DIR` | *(auto)* | Optional override for the Llamero install root directory |
| `LLAMERO_EXTENSIONS_DIR` | `<app>/extensions` | Optional override for drop-in MCPs, tools, and plugins |
| `ROCM_PATH` | *(unset)* | Optional custom ROCm stack root when using AMD ROCm |
| `HSA_OVERRIDE_GFX_VERSION` | *(unset)* | Optional ROCm ISA override for AMD GPUs |

---

## 2. Model Registry (`models.yaml`)

`models.yaml` is the single source of truth for daemon settings and model aliases.

```yaml
version: 1
listenHost: 127.0.0.1
upstreamPort: 8081
llamaServerBin: /home/user/.local/bin/llama-server
modelsDir: /home/user/llamero/models
defaultKeepAliveSec: 300
healthCheckTimeoutMs: 120000
healthPollIntervalMs: 250
gracefulStopTimeoutMs: 5000
executionMode: auto
ggufSecurityScan: false
models:
  qwen3-coder:
    alias: qwen3-coder
    source: local
    ggufPath: ./models/qwen3-coder-q4_k_m.gguf
    keepAliveSec: 600
    capabilities: [chat, tools, reasoning]
    wrapper:
      type: none
    llamaArgs:
      ngl: 999
      ctxSize: 32768
      batchSize: 2048
      ubatchSize: 512
      parallel: 1
      flashAttn: on
      cacheTypeK: q8_0
      cacheTypeV: q8_0
      jinja: true
```

### Path Resolution Rules
- Relative paths in `modelsDir` (e.g. `./models`) and `ggufPath` resolve relative to the Llamero installation directory (where `models.yaml` lives), never an unrelated shell working directory.
- Paths prefixed with `~/` expand to your home directory (`$HOME`).
- Absolute paths (e.g. `/mnt/nvme/models`) are used verbatim.

### Execution Modes
- `auto`: Uses live `llama-server` when found on `PATH` or at `llamaServerBin`; falls back gracefully if unavailable.
- `live`: Strictly requires a working `llama-server` binary and fails fast if missing.
- `harness`: Uses the local mock child process (`server/mockLlamaChild.mjs`) for offline UI/workflow testing.

---

## 3. Extensions, Store Registries & Lifecycle Hooks (`llamero.jsonc`)

`llamero.jsonc` supports JSON with comments (`//`, `/* */`) and trailing commas.

```jsonc
{
  "mcp": {
    "servers": {
      "code-safety-scan": {
        "type": "local",
        "command": ["python3", "./extensions/mcps/code-safety-scan/mcp_server.py"],
        "enabled": true
      },
      "github": {
        "type": "remote",
        "url": "https://api.githubcopilot.com/mcp/",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:GITHUB_PERSONAL_ACCESS_TOKEN}"
        },
        "enabled": true
      },
      "gitlab": {
        "type": "remote",
        "url": "https://gitlab.com/api/v4/mcp",
        "enabled": true
      }
    }
  },
  "disabledTools": [],
  "registries": [
    {
      "id": "llamero-official",
      "name": "Llamero Community Store",
      "url": "https://raw.githubusercontent.com/nicolascafaldo/llamero-store/main/registry.json",
      "enabled": true,
      "official": true
    }
  ],
  "hooks": [
    {
      "id": "block-force-push",
      "event": "PreToolUse",
      "matcher": "run_terminal_command",
      "command": "./scripts/check-command.sh",
      "timeoutMs": 5000,
      "enabled": true
    }
  ]
}
```

### Lifecycle Hook Events

| Event | When It Runs | Blocking Semantics |
| --- | --- | --- |
| `SessionStart` | When a new coding session starts | Informational |
| `PreToolUse` | Before any matched tool executes | **Exit code `2` blocks the tool call** and returns `stderr` as the denial reason to the model |
| `PostToolUse` | Immediately after a matched tool finishes | Informational (can log or run checks) |
| `TurnComplete` | When the agent finishes a turn | Informational (e.g. notifications or formatters) |

Hook commands receive structured JSON context on `stdin` and can match tools by exact name or glob pattern (e.g. `write_*`, `mcp__*`, `*`).

---

## 4. Runtime State Directory (`.llamad/`)

Llamero stores mutable local runtime state inside `<app-root>/.llamad/` (git-ignored):

- `.llamad/harness.json` — Workspace preferences, permission rules, and active agent config
- `.llamad/sessions/` — Local chat & tool-call session history
- `.llamad/artifacts/` — Generated workspace artifacts
- `.llamad/kv-cache/` — Saved `llama-server` KV-cache slot snapshots
- `.llamad/swarms/` — Multi-agent swarm metadata and message boards
- `.llamad/personas/` — User-installed community personas
- `.llamad/oauth-tokens.json` — Locally stored OAuth tokens (file permissions restricted)
- `.llamad/network/` — WireGuard/Tor/web-server exposure configuration
- `.llamad/server-crash.log` & `.llamad/desktop-crash.log` — Local diagnostic logs (never uploaded)
