# Llamero

**Llamero** is an offline-ready local desktop coding agent harness, IDE workbench, and config-driven `llama.cpp` model daemon. It combines a single-workspace agentic coding loop (Plan → Review → Build with inline git diffs, artifacts, and MCP tool plugins) with an OpenAI- and Ollama-compatible local inference proxy that automatically loads, swaps, and unloads GGUF models on demand.

- **Kinetic Slash UI & `free-intelligence` Theme** — Deep charcoal surfaces, racing red and cobalt blue accents, chamfered controls, hover-only highlights, and 100% locally bundled fonts (`Bricolage Grotesque`, `Plus Jakarta Sans`, `JetBrains Mono`) for full air-gapped / offline usability.
- **Zero-Config `llama.cpp` Runtime** — Maps friendly model aliases in `models.yaml` to exact `llama-server` flags (`-ngl`, `-c`, `-fa`, KV cache quantization, `--override-tensor`, NUMA wrappers, speculative draft models, and YaRN RoPE scaling) with idle `keep_alive` VRAM eviction.
- **Built-In Coding Agent Harness** — Multi-session workspace with `Plan` / `Build` / `Explore` / `Reviewer` agents, `@file` context mentions, `/slash` commands, granular permission rules, reviewable Implementation Plans, live Task checklists, inline git diffs, and Model Context Protocol (MCP) server support.

---

## Table of Contents

1. [System Architecture](#system-architecture)
2. [Application UI & Navigation Tree](#application-ui--navigation-tree)
3. [Agentic Execution & Approval Flow](#agentic-execution--approval-flow)
4. [Model Lifecycle & On-Demand Auto-Swap Flow](#model-lifecycle--on-demand-auto-swap-flow)
5. [Repository & Storage Trees](#repository--storage-trees)
6. [How to Use Llamero](#how-to-use-llamero)
   - [Home Launcher](#1-home-launcher)
   - [Workspace (Coding Agent IDE)](#2-workspace-coding-agent-ide)
   - [Model Config (`llama.cpp` Registry)](#3-model-config-llamacpp-registry)
   - [Hugging Face Hub](#4-hugging-face-hub)
   - [Tooling & MCP Plugins](#5-tooling--mcp-plugins)
   - [Settings, Policies & Themes](#6-settings-policies--themes)
7. [API & Live Events Reference](#api--live-events-reference)
8. [Getting Started & Desktop Installation](#getting-started--desktop-installation)

---

## System Architecture

Llamero runs as a unified local stack on **port `3000`**: an Express backend (`server.ts`) serves the React SPA (via Vite middleware in development or `dist/` in production), manages the `llama-server` child process on an internal upstream port (`127.0.0.1:8081` by default), orchestrates multi-step agent sessions, and broadcasts real-time updates to the browser over Server-Sent Events (`GET /api/events`).

```mermaid
flowchart TB
    subgraph Clients["Clients & Integrations"]
        UI["Llamero Web / Electron Desktop UI<br/>(React + Tailwind · Port 3000)"]
        EXT["External OpenAI / Ollama Clients<br/>(curl, IDE extensions, SDKs)"]
    end

    subgraph Server["Llamero Express Daemon (server.ts · :3000)"]
        SSE["SSE Event Bus<br/>(GET /api/events)"]
        PROXY["OpenAI & Ollama Proxy<br/>(/v1/*, /api/tags, /api/ps)"]
        ORCH["Agent Orchestrator<br/>(server/agentOrchestrator.ts)"]
        LIFE["Llama Lifecycle Manager<br/>(server/lifecycle.ts)"]
        CFG["Config & Local Scanner<br/>(configStore.ts · localScanner.ts)"]
        HF["Hugging Face Service<br/>(server/hfService.ts)"]
        MCP["MCP Client Manager<br/>(server/mcpManager.ts)"]
        WS["Workspace & Git Service<br/>(server/workspaceService.ts)"]
        TEL["Host Telemetry Poller<br/>(server/telemetry.ts)"]
    end

    subgraph Runtime["Local Runtime & External Processes"]
        LLAMA["llama-server (or mockLlamaChild.mjs)<br/>(127.0.0.1:8081)"]
        MCPSRV["External MCP Servers<br/>(stdio child processes / HTTP JSON-RPC)"]
        REPO["Active Project Workspace<br/>(Files, AGENTS.md, Git Repo)"]
        HFHUB["Hugging Face Hub API<br/>(Search · Direct GGUF Download · hf-cli)"]
    end

    subgraph Disk["Persistent Local Storage"]
        YAML["models.yaml<br/>(Model Presets & Daemon Settings)"]
        MODELS["./models/*.gguf<br/>(Local GGUF Weights)"]
        STATE[".llamad/<br/>(harness.json, sessions/, artifacts/)"]
    end

    UI <-->|REST + SSE| Server
    EXT -->|HTTP /v1/*| PROXY

    PROXY --> LIFE
    ORCH --> LIFE
    ORCH --> WS
    ORCH --> MCP
    ORCH --> STATE

    LIFE <-->|Spawn / Health / Stream| LLAMA
    LIFE --> CFG
    CFG <--> YAML
    CFG --> MODELS

    HF <--> HFHUB
    HF --> MODELS
    HF --> CFG

    MCP <-->|JSON-RPC 2.0| MCPSRV
    WS <--> REPO

    LIFE --> SSE
    ORCH --> SSE
    MCP --> SSE
    HF --> SSE
    TEL --> SSE
```

### Runtime Modes (`executionMode`)

Llamero supports three runtime modes configured in `models.yaml`:
- **`auto` (default)**: Automatically spawns the real `llama-server` binary if available on `$PATH` (or `LLAMA_SERVER_BIN`) and the target GGUF file exists; otherwise falls back seamlessly to the built-in harness simulator (`server/mockLlamaChild.mjs`) so you can test workflows, tool calling, and UI flows even without a GPU or local weights.
- **`real`**: Strictly requires a real `llama-server` binary and model weights.
- **`simulated`**: Always runs against the lightweight local mock server for offline UI/workflow testing.

---

## Application UI & Navigation Tree

Llamero keeps top-level navigation focused around a clean **Home** hub and five dedicated workspaces accessible from the top navigation bar (and quick-launch cards on Home):

```text
Llamero App (:3000)
├── Home (Launcher Dashboard)
│   ├── Brand Header & Live Runtime Status (Active Model · GPU/VRAM · Active Workspace)
│   ├── Quick Action Cards ──► Workspace / Model Config / Hugging Face / Tooling / Settings
│   ├── Recent Sessions & Workspaces Launcher
│   └── Active Model Quick Controls (Load / Unload / Swap)
│
├── Workspace (Coding Agent IDE)
│   ├── Top Bar (Kinetic Slash accented)
│   │   ├── Workspace Folder Switcher & Agent Selector (Build / Plan / Explore / Reviewer / Custom)
│   │   ├── Active Model Selector & Quick Swap
│   │   ├── Context Token Meter (Exact / Estimated) + /compact trigger
│   │   └── Mission Control Toggle (Multi-session parallel dashboard)
│   ├── Left Sidebar: Session List
│   │   ├── New Session / Delete Session
│   │   └── Session Status Badges (idle · running · awaiting_approval · awaiting_plan_review · error)
│   ├── Center Canvas: Conversation & Composer (Faded Llamero watermark)
│   │   ├── Streaming Assistant Messages & Expandable Tool Call Cards (with inline diffs)
│   │   ├── Interactive Permission Approval Banners (Allow Once · Always Allow · Deny)
│   │   ├── Plan Review Banner (Approve & Switch to Build · Revise Plan)
│   │   └── Prompt Composer (@file autocomplete · /slash command palette · Tab mode switch · Stop)
│   ├── Right Panel: Artifacts Workbench (Kinetic Slash accented)
│   │   ├── Plan        ── Implementation Plan Markdown + inline review comments
│   │   ├── Tasks       ── Live structured task checklist (pending / in_progress / done)
│   │   ├── Files       ── Interactive workspace file tree & read/edit viewer
│   │   ├── Changes     ── Git diff viewer per modified file + one-click Git Revert
│   │   └── Summary     ── Final Walkthrough Markdown + review comments
│   └── Mission Control Overlay
│       └── Parallel view of all sessions, statuses, active approvals, and quick jump
│
├── Model Config (llama.cpp Model Registry)
│   ├── Live Active Model Card (Load / Unload / Telemetry / Swap History)
│   ├── Registered Model Presets Grid (models.yaml aliases)
│   ├── Local GGUF Directory Scanner (./models/*.gguf → one-click import)
│   └── Model Editor Drawer
│       ├── Basic Info, Source (Local GGUF vs HF -hf), Architecture & Keep-Alive Timeout
│       ├── Core Inference Flags (-ngl, -c, -b, -ub, -np, -t, -fa, KV cache types, --jinja)
│       ├── Advanced Tuning (NUMA/Taskset Wrappers, --override-tensor, Speculative Draft Model, YaRN RoPE)
│       └── Live CLI Command Preview (exact llama-server invocation)
│
├── Hugging Face (GGUF Model Discovery & Pull)
│   ├── Hub Search Bar & Quantization Inspector (repo file sizes + quant badges)
│   ├── Pull Strategy Selector
│   │   ├── Instant -hf Alias    (registers repo directly for llama-server -hf auto-cache)
│   │   ├── Direct HTTP Download (streams .gguf into ./models with live progress & cancel)
│   │   └── Hugging Face CLI     (delegates download to local huggingface-cli / hf)
│   └── Active & Completed Pull Queue
│
├── Tooling (Built-In Tools & MCP Plugins)
│   ├── Built-In Agent Tools Toggle Grid (9 tools grouped by category, enable/disable per harness)
│   └── MCP Servers Manager
│       ├── Add / Edit / Delete stdio or HTTP MCP Servers
│       ├── Connect / Disconnect Controls & Live Discovered Tool Catalog
│       └── Diagnostics Drawer (status, exit code, troubleshooting hints, live stderr output)
│
└── Settings (Configuration & Diagnostics)
    ├── Appearance & Themes   ── 7 offline themes (free-intelligence default)
    ├── Policies & Permissions── Plan Review Policy, Terminal Policy, Glob Permission Rules
    ├── Sub-Agents            ── Built-in & custom agent profiles (mode, model override, prompt)
    ├── Slash Commands        ── Custom /command prompt templates
    ├── Daemon & YAML         ── Global daemon settings, raw models.yaml editor, llama-swap & systemd export
    └── Live Logs             ── Streaming llama-server & daemon console with clear/filter
```

---

## Agentic Execution & Approval Flow

Every message sent in a **Workspace** session runs through `server/agentOrchestrator.ts`. The orchestrator injects workspace context (including `AGENTS.md` if present), resolves `@file` attachments and `/slash` commands, streams model output over SSE, and intercepts every tool call through a deterministic safety gate before executing it.

```mermaid
flowchart TD
    START(["User sends prompt in Workspace<br/>(supports @file mentions & /commands)"]) --> PREP["Assemble System Prompt + AGENTS.md<br/>+ Enabled Built-in & MCP Tool Schemas"]
    PREP --> ENSURE["Ensure Session's Model Alias is Loaded<br/>(Auto-swap via LlamaLifecycleManager)"]
    ENSURE --> LLM["Stream Chat Completion from llama-server<br/>(emit session-delta SSE chunks)"]

    LLM --> HAS_TOOLS{"Did model emit<br/>tool_calls?"}
    HAS_TOOLS -->|No| DONE(["Save session & artifacts to .llamad/<br/>Session status -> idle"])

    HAS_TOOLS -->|Yes| CHECK_PLAN{"Tool is<br/>save_implementation_plan?"}
    CHECK_PLAN -->|Yes| PLAN_SAVE["Write Plan Markdown to<br/>artifacts/implementation_plan.md"]
    PLAN_SAVE --> PLAN_POL{"Plan Review Policy"}
    PLAN_POL -->|request_review| WAIT_PLAN["Pause session:<br/>status -> awaiting_plan_review"]
    PLAN_POL -->|always_proceed| LOOP_BACK["Return tool output to model"]
    PLAN_POL -->|agent_decides| WAIT_PLAN

    WAIT_PLAN --> USER_PLAN{"User Decision in UI"}
    USER_PLAN -->|Approve & Build| SWITCH_BUILD["Switch session mode -> build<br/>& continue execution"] --> LLM
    USER_PLAN -->|Revise + Comments| FEED_REV["Inject review comments as feedback"] --> LLM

    CHECK_PLAN -->|No| MODE_GATE{"Allowed in current<br/>Agent Mode & enabled?"}
    MODE_GATE -->|Blocked e.g. write in Plan mode| DENY_TOOL["Return policy denial to model"] --> LLM

    MODE_GATE -->|Allowed| PERM["Evaluate Permission Engine<br/>(server/harnessStore.ts)"]

    subgraph PermEngine["Permission Evaluation Order"]
        P1["1. Glob Rules Table (last matching rule wins)<br/>e.g. read:*.env* -> deny, shell:git status* -> allow"]
        P2["2. Explicit DENY always wins<br/>(cannot be bypassed by Turbo or Session Allow)"]
        P3["3. Session 'Always Allow' override check"]
        P4["4. Terminal Execution Policy (for shell only)<br/>• off   -> always ask<br/>• auto  -> auto-allow safe read/test prefixes<br/>• turbo -> auto-allow non-denied commands"]
        P1 --> P2 --> P3 --> P4
    end

    PERM --> PermEngine
    PermEngine --> DECISION{"Result"}

    DECISION -->|deny| DENY_TOOL
    DECISION -->|ask| WAIT_APPROVAL["Emit approvals-update SSE<br/>status -> awaiting_approval"]
    WAIT_APPROVAL --> USER_APP{"User Action"}
    USER_APP -->|Deny| DENY_TOOL
    USER_APP -->|Allow Once / Always Allow| EXEC
    DECISION -->|allow| EXEC["Execute Tool<br/>(Workspace FS / Shell / Artifacts / MCP Server)"]

    EXEC --> RECORD["Record output, duration & unified diff<br/>Emit session-update SSE"]
    RECORD --> LOOP_BACK --> LLM
```

### Policy Summary

| Policy | Options | Behavior |
| :--- | :--- | :--- |
| **Plan Review Policy** | `request_review` (default) | Always pauses after `save_implementation_plan` so you can read, comment on, revise, or approve before switching to Build mode. |
| | `agent_decides` | Lets the agent decide when a plan warrants pausing for human review. |
| | `always_proceed` | Saves the plan artifact and proceeds immediately without pausing. |
| **Terminal Execution Policy** | `off` | Every shell command requires explicit click-to-approve. |
| | `auto` (default) | Auto-approves safe read/test prefixes (`git status`, `git diff`, `git log`, `git branch`, `ls`, `pwd`, `npm run lint/build`, `npm test`, `pytest`, `cargo check/test`, `go test`); asks for everything else. |
| | `turbo` | Auto-approves all shell commands except those explicitly matching a `deny` rule (such as `git push*` or `rm -rf /*`). |
| **Permission Rules** | `read`, `edit`, `shell`, `mcp` × glob → `allow` / `ask` / `deny` | Evaluated top-to-bottom (**last matching rule wins**). Any explicit `deny` rule (such as `**/.env*`, `git push*`, `rm -rf /*`) can never be overridden by `turbo` mode or session-level `Always Allow`. |

---

## Model Lifecycle & On-Demand Auto-Swap Flow

Llamero exposes an OpenAI-compatible proxy (`/v1/chat/completions`, `/v1/completions`, `/v1/embeddings`) backed by a single active `llama-server` slot managed by `server/lifecycle.ts`. Switching models requires zero manual restarts—simply request any alias defined in `models.yaml` (from the UI or an external tool).

```mermaid
sequenceDiagram
    autonumber
    participant Client as Workspace / OpenAI Client
    participant Proxy as Express Proxy (/v1/*)
    participant Life as LlamaLifecycleManager
    participant Child as llama-server (:8081)

    Client->>Proxy: POST /v1/chat/completions { model: "qwen4-35b-moe", stream: true }
    Proxy->>Life: ensureModelLoaded("qwen4-35b-moe")

    alt Requested model is already running & healthy
        Life-->>Proxy: Ready (reset idle keep_alive timer)
    else Different model running or daemon idle
        opt Another model is currently loaded
            Life->>Child: SIGTERM (gracefulStopTimeoutMs) -> SIGKILL fallback
            Life->>Life: Record swap history & emit SSE status
        end
        Life->>Life: Build exact CLI args from models.yaml (shared/cliArgs.ts)<br/>Optional wrapper: numactl --interleave=all / taskset
        Life->>Child: spawn(llama-server, args) on 127.0.0.1:8081
        loop Poll every healthPollIntervalMs until healthCheckTimeoutMs
            Life->>Child: GET /health
            Child-->>Life: 200 OK { status: "ok" }
        end
        Life-->>Proxy: Model Ready (emit SSE status)
    end

    Proxy->>Child: Forward request body & headers
    Child-->>Proxy: Stream SSE tokens / JSON response
    Proxy-->>Client: Stream tokens directly to client

    Note over Life,Child: After keepAliveSec of inactivity (e.g. 300s or 60s)
    Life->>Child: Auto-unload child process to reclaim VRAM/RAM
```

---

## Repository & Storage Trees

### Source Code Structure

```text
llamero/
├── index.html                        # SPA entry point & document metadata
├── package.json                      # Dependencies & npm scripts (dev, build, start, desktop, lint)
├── vite.config.ts                    # Vite + React + Tailwind v4 configuration
├── tsconfig.json                     # TypeScript compiler configuration
├── models.yaml                       # Active llama.cpp model registry & daemon settings
├── .env.example                      # Optional environment variables (HF_TOKEN, LLAMA_SERVER_BIN, MODELS_DIR)
│
├── server.ts                         # Main Express daemon: OpenAI/Ollama proxy, REST API, SSE bus, Vite/dist host
├── server/
│   ├── agentOrchestrator.ts          # Multi-turn agent loop, tool dispatch, compaction, streaming deltas
│   ├── configStore.ts                # models.yaml load/save, validation, llama-swap & systemd exporters
│   ├── harnessStore.ts               # .llamad/ persistence, built-in agents, glob permission evaluator
│   ├── hfService.ts                  # Hugging Face Hub search, GGUF metadata, -hf/HTTP/hf-cli pull manager
│   ├── lifecycle.ts                  # llama-server process spawning, health polling, auto-swap, keep_alive timer
│   ├── localScanner.ts               # Recursive scanner for local ./models/*.gguf files
│   ├── mcpManager.ts                 # MCP stdio & HTTP JSON-RPC 2.0 client manager + stderr diagnostics
│   ├── mockLlamaChild.mjs            # Lightweight offline llama-server simulator for auto/simulated mode
│   ├── telemetry.ts                  # Host CPU, RAM, and GPU/VRAM (nvidia-smi / sysfs) telemetry poller
│   └── workspaceService.ts           # Safe workspace file tree, read/write/patch, search, unified git diffs & revert
│
├── shared/
│   ├── cliArgs.ts                    # Deterministic llama-server CLI flag & wrapper command builder
│   ├── harnessTypes.ts               # Built-in tool catalog, session, artifact, permission & MCP types
│   └── types.ts                      # Daemon config, model preset, telemetry, pull job & SSE types
│
├── src/
│   ├── main.tsx                      # React root + bundled @fontsource offline fonts
│   ├── App.tsx                       # Top-level shell, SSE client, theme init & view routing
│   ├── index.css                     # Theme variables (free-intelligence + 6 themes) & Kinetic Slash utilities
│   ├── themes/
│   │   └── theme.ts                  # Theme definitions, metadata & localStorage persistence
│   ├── utils/
│   │   └── format.ts                 # Byte, token, duration & timestamp formatters
│   └── components/
│       ├── LlameroMark.tsx           # Kinetic Slash brand mark, icon & diagonal slash motifs
│       ├── HomeView.tsx              # Launcher hub with quick actions, runtime summary & recent sessions
│       ├── ModelConfigView.tsx       # Model presets grid, local GGUF scanner, swap controls & history
│       ├── ModelEditorDrawer.tsx     # Full llama.cpp parameter editor & live CLI command preview
│       ├── HuggingFaceView.tsx       # HF search, quant picker & multi-mode download queue
│       ├── ToolingView.tsx           # Built-in tool toggles & MCP server manager with stderr diagnostics
│       ├── SettingsView.tsx          # Themes, approval policies, sub-agents, slash commands, YAML & logs
│       ├── LogsView.tsx              # Live streaming llama-server & daemon log console
│       ├── YamlConfigView.tsx        # Raw models.yaml editor & llama-swap/systemd export tools
│       ├── MonitorView.tsx           # Hardware & runtime telemetry components
│       ├── ProxyPlaygroundView.tsx   # Direct proxy testing utility
│       ├── RegistryView.tsx          # Registry helper components
│       └── workspace/
│           ├── WorkspaceView.tsx     # Main IDE layout: sessions, chat, @file, /commands, approvals, watermark
│           ├── ArtifactsWorkbench.tsx# Right-hand Plan, Tasks, Files, Changes (git diff) & Summary tabs
│           ├── HarnessDrawers.tsx    # Workspace quick drawers (Policies, Sub-Agents, MCP, Themes)
│           └── MissionControlView.tsx# Multi-session parallel overview & approval inbox
│
└── desktop/
    ├── launch.mjs                    # Builds dist/ if missing & launches Electron desktop wrapper
    ├── main.mjs                      # Electron main process (starts local daemon & opens native window)
    ├── preload.mjs                   # Electron preload bridge
    └── install-fedora-desktop.sh     # Installs a native Linux/Fedora .desktop launcher entry
```

### Persistent Local State Tree

All user configuration, model weights, sessions, and exported Markdown artifacts stay strictly local on disk:

```text
<project-root>/
├── models.yaml                       # Global daemon settings & all registered model aliases
├── models/                           # Local GGUF weights directory (configurable via MODELS_DIR)
│   └── *.gguf
└── .llamad/                          # Auto-created harness state directory
    ├── harness.json                  # Active workspace, policies, permission rules, MCP servers, agents, slash commands
    ├── sessions/
    │   └── <session-id>.json         # Full conversation history, token usage, tool calls & touched files
    └── artifacts/
        └── <session-id>/
            ├── task.md               # Mirrored Markdown task checklist
            ├── implementation_plan.md# Mirrored Implementation Plan artifact
            └── walkthrough.md        # Mirrored final Summary walkthrough
```

---

## How to Use Llamero

### 1. Home Launcher

When you open Llamero, the **Home** screen gives you an immediate overview of your local environment:
- **Runtime Status**: See which GGUF model is currently loaded, VRAM/RAM usage, and the active project directory.
- **Quick Navigation**: Jump straight into **Workspace**, **Model Config**, **Hugging Face**, **Tooling**, or **Settings**.
- **Recent Sessions**: Resume an in-progress coding session or launch a fresh one in any recent repository folder.

---

### 2. Workspace (Coding Agent IDE)

The **Workspace** is where you collaborate with local models to plan, inspect, edit, and verify code.

#### Built-In Agents
Switch agents from the top bar or press **`Tab`** inside the composer to toggle rapidly between **Plan** and **Build** modes:

| Agent | Mode | Allowed Actions | Best Used For |
| :--- | :--- | :--- | :--- |
| **Build** | `build` | `read`, `edit`, `shell`, `mcp` | Implementing features, patching files, running builds/tests, updating walkthroughs. |
| **Plan** | `plan` | `read`, `mcp` | Read-only codebase research and drafting an Implementation Plan for review. |
| **Explore** | `plan` | `read` | Fast read-only discovery with smaller, faster local models. |
| **Reviewer** | `plan` | `read` | Auditing git diffs and highlighting bugs, regressions, or security gaps. |

You can also create custom sub-agents in **Settings → Sub-Agents** with custom system prompts and pinned model aliases.

#### Composer Shortcuts, `@file` Mentions & `/slash` Commands
- **`@path/to/file`**: Type `@` in the composer to fuzzy-search workspace files and attach their contents directly to your turn.
- **`Tab`**: Instantly toggle the active session between **Plan** (read-only) and **Build** (read/write) modes.
- **`Enter` / `Shift+Enter`**: Send prompt / insert newline.
- **Built-in Slash Commands**:

| Command | Action |
| :--- | :--- |
| `/plan` | Switch the current session to read-only **Plan** mode. |
| `/build` | Switch the current session to full-access **Build** mode. |
| `/compact` | Summarize older conversation turns to free context window tokens. |
| `/init` | Scan the repository and generate an `AGENTS.md` project guide file. |
| `/mcps` | Open the MCP Plugins quick drawer. |
| `/agents` | Open the Sub-Agents selector/configuration drawer. |
| `/policies` | Open the Plan Review, Terminal Policy & Permission Rules drawer. |
| `/themes` | Open the Theme switcher drawer. |
| `/mission` | Toggle **Mission Control** to monitor multiple sessions in parallel. |
| `/test`, `/audit`, … | Custom prompt templates defined in **Settings → Slash Commands**. |

#### Right-Hand Artifacts Workbench
- **Plan**: View the agent's Implementation Plan Markdown. Select text or sections to attach inline **Review Comments**, then click **Revise Plan** (sends comments back to the agent) or **Approve & Switch to Build**.
- **Tasks**: Track live progress (`pending`, `in_progress`, `done`) updated automatically via `update_task_list`.
- **Files**: Browse the active project tree, inspect any file, or edit and save files directly.
- **Changes**: Inspect live `git diff` hunks with line counts for modified files and click **Revert** on any file to discard unwanted changes.
- **Summary**: Review the agent's post-implementation walkthrough (`save_walkthrough`) and leave follow-up comments.

#### Context Window Meter
The top bar continuously displays context usage against the active model's `ctxSize` (marked **exact** when `llama-server` reports prompt/completion token counts, or **estimated** otherwise). Run `/compact` or click the compact button when approaching the context ceiling.

---

### 3. Model Config (`llama.cpp` Registry)

Manage every model alias stored in `models.yaml`:
- **Pre-configured Workstation Presets** (included in `models.yaml` out of the box):
  - `qwen4-35b-moe`: Sparse MoE setup with `--n-cpu-moe 24`, `--override-tensor .ffn_.*_exps.=CPU`, and `numactl --interleave=all`.
  - `qwen3-32b-spec`: Dense 32B coder paired with a `0.6B` speculative draft model (`-md`, `--draft-max 16`, `--draft-min 4`, `-ngld 99`).
  - `deepseek-r1-32b-yarn`: Long-context reasoning preset extending native 32K context to 128K via YaRN RoPE scaling (`--rope-scaling yarn`, `--rope-freq-scale 0.25`, `--yarn-orig-ctx 32768`, `q4_0` KV cache).
  - `nomic-embed-v1.5`: Direct Hugging Face `-hf` cached embedding model with a short `60s` idle unload.
- **Local GGUF Scanner**: Click **Scan Local GGUFs** to discover `.gguf` files in `./models` (or `MODELS_DIR`) and register them with a single click.
- **Model Editor Drawer**: Tune GPU layers (`-ngl`), context size (`-c`), batch/ubatch sizes, parallel slots (`-np`), Flash Attention (`-fa`), K/V cache quantization (`f16`, `q8_0`, `q4_0`), Jinja templates, NUMA/taskset wrappers, tensor overrides, speculative draft models, and extra flags while previewing the exact generated `llama-server` command in real time.

---

### 4. Hugging Face Hub

Search Hugging Face GGUF repositories, inspect every available quantization file and byte size, and pull models using three strategies:
1. **Register `-hf` Alias (Instant)**: Saves the `repo:quant` reference into `models.yaml` so `llama-server -hf` downloads and caches it automatically on first use.
2. **Direct HTTP Stream**: Streams the `.gguf` binary directly into `./models/` with live byte progress and cancel support (uses `HF_TOKEN` from `.env` for gated repos).
3. **Hugging Face CLI**: Runs `huggingface-cli` / `hf` locally when installed.

---

### 5. Tooling & MCP Plugins

#### Built-In Agent Tools
Every built-in tool can be individually enabled or disabled in **Tooling**:

| Tool Name | Category | Active Modes | Permission Action | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `list_files` | Workspace Read & Search | `plan`, `build` | `read` | List files and directory hierarchy in the active workspace. |
| `read_file` | Workspace Read & Search | `plan`, `build` | `read` | Read contents of any non-restricted workspace file. |
| `search_files` | Workspace Read & Search | `plan`, `build` | `read` | Search text substrings across workspace source files. |
| `write_file` | File Editing & Shell | `build` | `edit` | Create or overwrite a file with unified diff preview. |
| `patch_file` | File Editing & Shell | `build` | `edit` | Apply an exact snippet replacement inside an existing file. |
| `run_command` | File Editing & Shell | `build` | `shell` | Run a shell command gated by Terminal & Permission policies. |
| `update_task_list` | Planning & Artifacts | `plan`, `build` | `none` | Maintain the structured right-hand Tasks checklist. |
| `save_implementation_plan` | Planning & Artifacts | `plan`, `build` | `none` | Publish or update the Implementation Plan artifact for review. |
| `save_walkthrough` | Planning & Artifacts | `plan`, `build` | `none` | Publish or update the Summary walkthrough after completing work. |

#### MCP (Model Context Protocol) Servers
Connect external tools via either **stdio** (spawns a local command + args + env) or **HTTP** (JSON-RPC endpoint + custom headers):
- Connected server tools are automatically discovered and exposed to agents under the namespace `mcp__<serverId>__<toolName>` (subject to `mcp` permission rules).
- If a server fails to start or connect, **Tooling** surfaces the exact **exit code**, **troubleshooting hint**, and captured **stderr logs** right on the server card so misconfigured paths, missing `npx` binaries, or auth headers are easy to diagnose.

---

### 6. Settings, Policies & Themes

- **Themes (100% Offline)**:
  - **`free-intelligence` (Default)**: Deep charcoal grey surfaces with crisp white typography, racing red primary accents, cobalt blue secondary accents, and tri-stripe Kinetic Slash accents.
  - **`OpenCode Dark`**, **`Antigravity Obsidian`**, **`Catppuccin Mocha`**, **`Tokyo Night`**, **`Gruvbox Dark`**, and **`Llamero Light`**.
- **Policies & Permissions**: Configure Plan Review Policy, Terminal Execution Policy, and add/remove glob-based permission rules (`read`, `edit`, `shell`, `mcp`).
- **Sub-Agents & Slash Commands**: Create custom agent personas (with optional pinned models) and reusable `/command` prompt templates.
- **Daemon & YAML**: Edit global daemon ports/timeouts, hand-edit raw `models.yaml`, or export your configuration to **`llama-swap` YAML** or a **`systemd` user unit file**.
- **Logs**: Inspect live streaming `llama-server` and daemon output.

---

## API & Live Events Reference

Llamero runs on `http://localhost:3000` by default.

### OpenAI-Compatible & Ollama Shim Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/v1/models` | List all configured model aliases in OpenAI format. |
| `POST` | `/v1/chat/completions` | Chat completions proxy with automatic on-demand model swap & SSE streaming. |
| `POST` | `/v1/completions` | Legacy text completions proxy with auto-swap. |
| `POST` | `/v1/embeddings` | Embeddings proxy with auto-swap (e.g., `nomic-embed-v1.5`). |
| `GET` | `/api/tags` | Ollama-compatible list of available models. |
| `GET` | `/api/ps` | Ollama-compatible view of the currently loaded model. |

### Daemon, Model Registry & Hugging Face Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/state` | Full snapshot of daemon config, runtime status, telemetry, logs, pull jobs & swap history. |
| `GET` | `/api/local-ggufs` | Scan `modelsDir` for unregistered `.gguf` files. |
| `POST` | `/api/models` | Create a new model alias preset in `models.yaml`. |
| `PUT` | `/api/models/:alias` | Update an existing model preset. |
| `DELETE` | `/api/models/:alias` | Delete a model preset from `models.yaml`. |
| `POST` | `/api/models/preview-command` | Return the exact `llama-server` CLI command for a draft preset. |
| `PATCH` | `/api/config/settings` | Update global daemon settings (`upstreamPort`, `defaultKeepAliveSec`, `executionMode`, etc.). |
| `PUT` | `/api/config/yaml` | Validate and save raw `models.yaml` text. |
| `GET` | `/api/config/export/llama-swap` | Export current registry as `llama-swap` compatible YAML. |
| `GET` | `/api/config/export/systemd` | Export a ready-to-use `systemd` service unit file. |
| `POST` | `/api/lifecycle/load` | Manually load `{ alias }` into `llama-server`. |
| `POST` | `/api/lifecycle/unload` | Unload the currently running model and release VRAM. |
| `DELETE` | `/api/logs` | Clear the in-memory log buffer. |
| `GET` | `/api/hf/search` | Search Hugging Face GGUF repositories (`?q=...`). |
| `GET` | `/api/hf/files` | List GGUF files and quantizations in a repo (`?repo=...`). |
| `POST` | `/api/hf/pull` | Start a model pull (`-hf`, `direct-http`, or `hf-cli`). |
| `POST` | `/api/hf/pull/:id/cancel` | Cancel an active pull job. |

### Agent Harness, Workspace, Sessions & MCP Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/harness/state` | Snapshot of harness config, sessions, pending approvals, MCP runtimes & git changes. |
| `PATCH` | `/api/harness/config` | Update workspace path, policies, permissions, MCP servers, agents, slash commands or disabled tools. |
| `GET` | `/api/workspace/tree` | Return the directory tree of the active workspace. |
| `GET` | `/api/workspace/file` | Read a workspace file (`?path=...`). |
| `PUT` | `/api/workspace/file` | Save edits to a workspace file. |
| `GET` | `/api/workspace/search` | Search text across workspace files (`?q=...`). |
| `POST` | `/api/workspace/git/revert` | Revert git changes for a specific file (`{ path }`). |
| `POST` | `/api/sessions` | Create a new agent session. |
| `PATCH` | `/api/sessions/:id` | Update session title, agent, mode, or model alias. |
| `DELETE` | `/api/sessions/:id` | Delete a session and its `.llamad/artifacts/<id>` directory. |
| `POST` | `/api/sessions/:id/messages` | Send a user message (with optional `@file` attachments) and trigger an agent turn. |
| `POST` | `/api/sessions/:id/stop` | Abort an in-flight generation or tool turn. |
| `POST` | `/api/sessions/:id/compact` | Compact earlier conversation history to reclaim context tokens. |
| `POST` | `/api/sessions/:id/init-agents` | Generate an `AGENTS.md` file for the active workspace. |
| `POST` | `/api/sessions/:id/comments` | Add a review comment on Plan, Summary, or Diff artifacts. |
| `POST` | `/api/sessions/:id/comments/:commentId/toggle` | Toggle resolved state of a review comment. |
| `POST` | `/api/sessions/:id/plan/approve` | Approve the Implementation Plan and transition the session to `build` mode. |
| `POST` | `/api/sessions/:id/plan/revise` | Send unresolved plan comments back to the agent for revision. |
| `POST` | `/api/approvals/:id` | Resolve a pending tool approval (`allow_once`, `always_allow`, or `deny`). |
| `POST` | `/api/mcp/:id/connect` | Connect an MCP server and discover its tools. |
| `POST` | `/api/mcp/:id/disconnect` | Disconnect a running MCP server. |

### Live SSE Event Stream (`GET /api/events`)

Connect via `EventSource('/api/events')` to receive real-time events:
- **Daemon & Runtime**: `status`, `telemetry`, `log`, `logs-cleared`, `config`, `pull`
- **Agent Harness**: `session-update`, `session-delta`, `session-deleted`, `harness-config`, `approvals-update`, `mcp-update`

---

## Getting Started & Desktop Installation

### Prerequisites
- **Node.js 20+**
- *(Optional)* **`llama-server`** from [`llama.cpp`](https://github.com/ggml-org/llama.cpp) on your `$PATH` (or configured via `LLAMA_SERVER_BIN`) for real local GPU/CPU inference. Without it, `executionMode: auto` runs in simulated harness mode so you can explore every feature immediately.

### Environment Variables (`.env`)

Copy `.env.example` to `.env` if you want to override defaults:

```bash
# Optional Hugging Face access token for gated GGUF repos (e.g. Llama / Gemma)
HF_TOKEN=

# Optional explicit path to llama-server binary (defaults to 'llama-server' on $PATH)
LLAMA_SERVER_BIN=llama-server

# Optional directory for local GGUF weights (defaults to ./models)
MODELS_DIR=./models

# Optional daemon host & port (defaults to 0.0.0.0 and 3000)
LLAMAD_HOST=0.0.0.0
PORT=3000
```

### Run in Development or Production

```bash
# 1. Install dependencies
npm install

# 2. Start in development mode (Express API + Vite frontend on http://localhost:3000)
npm run dev

# 3. Type-check / build production bundle
npm run lint
npm run build

# 4. Run production build
NODE_ENV=production npm start
```

### Automated Fedora 45 Setup (`llama.cpp` + Backend + Build)

On **Fedora 45**, run the included setup script to auto-detect your active GPU & driver stack (`cuda`, `rocm`, `sycl`, `vulkan`, or `cpu`), install DNF5 build dependencies, compile `llama.cpp` (`llama-server` & `llama-cli`) for that backend, build the Llamero production bundle, and configure `.env` and `./models/`:

```bash
chmod +x setup-fedora45.sh
./setup-fedora45.sh --detect-only                            # Preview detected GPU, drivers & backend
./setup-fedora45.sh --with-systemd --with-electron           # Auto-detect (Vulkan default on legacy Vega/gfx900)
./setup-fedora45.sh --rocm --rocm-path /opt/rocm --rocm-arch gfx900  # Force ROCm with a custom ROCm stack
```

Run `./setup-fedora45.sh --help` to see all options (`--backend auto|cuda|rocm|vulkan|sycl|cpu`, `--rocm`, `--vulkan`, `--cuda`, `--rocm-path`, `--rocm-arch`, `--models-dir`, `--skip-llama`, `--port`, etc.).

### Standalone Offline Desktop Mode (Electron)

Llamero includes an Electron wrapper (`desktop/launch.mjs` & `desktop/main.mjs`) that bundles the local daemon and UI into a native desktop window:

```bash
# Install Electron once (optional devDependency)
npm install --save-dev electron

# Build UI bundle if needed and launch standalone desktop app
npm run desktop
```

On **Fedora / Linux**, you can also register a native application launcher entry with:

```bash
bash desktop/install-fedora-desktop.sh
```

### Using Llamero from External OpenAI Tools

Because Llamero exposes an OpenAI-compatible proxy on port `3000`, any CLI, script, or editor extension can talk directly to your `models.yaml` aliases and trigger automatic model swaps:

```bash
curl http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen4-35b-moe",
    "messages": [{"role": "user", "content": "Explain YaRN RoPE scaling in 3 bullet points."}]
  }'
```
