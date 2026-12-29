# Llamero

Local-first `llama.cpp` model daemon, OpenAI-compatible API proxy, native Electron desktop app, and autonomous coding-agent harness — built for privacy, speed, and full local control.

[Downloads Portal](./docs/downloads.html) · [Installation Guide](./docs/INSTALLATION.md) · [Architecture](./docs/ARCHITECTURE.md) · [Configuration](./docs/CONFIGURATION.md) · [Extension Store](./README-STORE.md) · [License (Apache 2.0)](./LICENSE) · [Terms of Service](./TERMS_OF_SERVICE.md) · [Security](./SECURITY.md)

<p align="center">
  <img src="./docs/screenshots/studio-home.jpg" alt="Llamero Studio Home launcher showing Workspace, Model Config, Hugging Face, Tooling, Settings, and Logs" width="100%" />
</p>

---

## Application Screenshots

| Coding-Agent Workspace | Model Config & Live System Resources |
| --- | --- |
| ![Llamero Coding-Agent Workspace with Build/Plan composer and Files workbench](./docs/screenshots/workspace-studio.jpg) | ![Llamero Model Config and Active Runtime Resources](./docs/screenshots/models-dashboard.jpg) |
| Plan & Build modes, 17 specialist personas, streaming reasoning, shadow git checkpoint rewind, and right-side Files/Changes/Swarm/Stats/Plan/Tasks workbench. | Active `llama-server` runtime status, live RAM/CPU/GPU sparklines, pre-load GGUF security toggle, local `.gguf` folder browser, and swap history. |

| Multi-Agent Swarm Board | Tooling & MCP Server Hub |
| --- | --- |
| ![Llamero Multi-Agent Swarm Board launcher](./docs/screenshots/swarm-board.jpg) | ![Llamero Tooling view with configured MCP servers and llamero.jsonc](./docs/screenshots/tooling-mcps.jpg) |
| Launch `SmolSwarm Peers` or `Coordinator Team` topologies with configurable turn budgets and isolated Git worktrees per coding agent. | Manage all 8 bundled stdio & HTTP MCP servers, 24 built-in/custom tools, 22 `SKILL.md` plugins, and 17 personas backed by `llamero.jsonc`. |

| `llamero-store` Community Extension Catalog |
| --- |
| ![Llamero Community Extension Store inside Tooling](./docs/screenshots/tooling-store.jpg) |
| Inspect and install verified community plugins, MCP servers, custom tools, and personas with SHA-256 checksums, zip-slip checks, and static security auditing. |

---

## Highlights

- **Local Model Daemon & OpenAI Proxy:** Config-driven `llama-server` lifecycle (`models.yaml`) with on-demand model swapping, idle VRAM unloading, exact KV-cache prompt/context token accounting, Hugging Face GGUF pulling, optional pre-load GGUF security scanning, GPU backend rebuilding (Vulkan, CUDA, ROCm, SYCL, Metal, CPU), and optional remote OAuth provider routing.
- **Hardware-Aware Auto-Tune Offloading:** Parses GGUF header metadata (layer count, MoE expert byte fractions, per-layer KV heads, split shards) and live discrete GPU VRAM to maximize GPU utilization before spilling excess layers/experts to system RAM.
- **Coding-Agent Harness & Resizable Workspace:** Plan & Build modes, 17 built-in specialist personas, streaming reasoning thoughts, drag-resizable right-side workbench (embedded Browser preview, Artifacts & Git Diff viewer, Swarm Board), and automatic host-environment discovery.
- **Turn-Level Checkpoints & Instant Rewind:** Automatic zero-side-effect shadow git tree snapshots before every user prompt (never touches your real git index, `HEAD`, or stash) with one-click **Chat + Files** or **Chat Only** rewind from any user turn.
- **Repo Symbol Map & Live Diagnostics:** Built-in `repo_map` (mtime-cached symbol index for TS/JS/Python/Rust/Go), `find_symbol` (definitions + ripgrep references), `get_diagnostics` (`tsc`, `ruff`, `cargo check`, `go vet`), and instant post-edit syntax checks (`esbuild`, `node --check`, `py_compile`, JSON).
- **Native Multi-Agent Swarm:** Parallel worker orchestration in isolated git worktrees with GPU slot semaphore, per-slot context budgeting, and a live Swarm Board UI.
- **Declarative Lifecycle Hooks (`llamero.jsonc`):** Deterministic `PreToolUse` (exit code `2` blocks tool calls), `PostToolUse`, `SessionStart`, and `TurnComplete` shell hooks with glob tool matchers.
- **`llamero-store` Community Marketplace:** Browse, inspect, and install community **Plugins (Skills)**, **MCP Servers**, **Custom Tools**, and **Personas** from **Tooling → Store** with SHA-256 verification, zip-slip protection, and static security auditing (see [`README-STORE.md`](./README-STORE.md)).
- **Desktop-First Isolation & App-Root Anchoring:** In Electron desktop mode (`npm run desktop`), the UI communicates over a private ephemeral loopback bridge protected by a per-launch token, keeping the web server (`:3000`) **OFF** until manually enabled. All config, state, and relative `./models` paths remain anchored to the Llamero install directory regardless of working directory.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients & Entry Points"]
        Desktop["Electron Desktop App (desktop/main.mjs)"]
        WebUI["Optional Web UI (:3000, OFF by default in desktop mode)"]
        API["OpenAI-Compatible API Clients (/v1/*)"]
    end

    subgraph Core["Llamero Backend (server.ts)"]
        Bridge["Private Ephemeral Bridge (127.0.0.1 + Desktop Token)"]
        Express["Express Router + SSE Event Stream"]
    end

    subgraph Runtime["Model & Provider Layer"]
        Lifecycle["llama-server Lifecycle (Swap / Auto-Tune / Idle Unload / KV Accounting)"]
        HF["HF GGUF Puller + Security Scanner + Backend Builder"]
        OAuth["Remote OAuth Provider Router"]
    end

    subgraph Harness["Coding-Agent Harness"]
        Orch["Agent Orchestrator (Plan / Build / Personas)"]
        Checkpoints["Shadow Git Checkpoints (checkpointService)"]
        CodeIntel["Repo Map, Symbol Lookup & Diagnostics"]
        Hooks["Lifecycle Hooks (PreToolUse / PostToolUse / SessionStart / TurnComplete)"]
        HostEnv["Host Environment Discovery (OS / Flatpak / DNF / npm / Containers)"]
    end

    subgraph Extensions["Swarm & Extensions"]
        Swarm["Native Swarm Manager (Git Worktrees + GPU Slot Semaphore)"]
        MCP["MCP Servers, Custom Tools & Slash Plugins"]
        Store["llamero-store Marketplace (SHA-256 + Static Audit)"]
    end

    Desktop -->|"X-Llamero-Desktop-Token"| Bridge
    Bridge --> Express
    WebUI -->|"Manual Start in Settings"| Express
    API --> Express

    Express --> Lifecycle
    Express --> HF
    Express --> OAuth
    Express --> Orch
    Express --> Swarm
    Express --> Store

    Orch --> Checkpoints
    Orch --> CodeIntel
    Orch --> Hooks
    Orch --> HostEnv
    Orch --> MCP
    Orch --> Lifecycle
    Swarm --> Orch
```

## Agent Turn, Safety & Rewind Flow

```mermaid
flowchart TD
    Start["User Sends Prompt"] --> Snap["Capture Shadow Git Checkpoint (Temp GIT_INDEX_FILE)"]
    Snap --> Model["Model Reasoning & Tool Call"]
    Model --> PreHook{"PreToolUse Hook (llamero.jsonc)"}
    PreHook -->|"Exit Code 2"| Blocked["Block Tool Call & Return Reason to Model"]
    Blocked --> Model
    PreHook -->|"Allow / Exit 0"| Policy{"Permission Policy Check"}
    Policy -->|"Ask / Deny"| Approval["User Approval Prompt or Deny"]
    Policy -->|"Allow"| Exec["Execute Tool (Workspace / Code Intel / Shell / MCP / Swarm)"]
    Approval -->|"Approved"| Exec
    Exec --> EditCheck{"Was write_file or patch_file?"}
    EditCheck -->|"Yes"| Syntax["Run Fast Post-Edit Syntax Check (esbuild / node / py_compile / JSON)"]
    EditCheck -->|"No"| PostHook["Run PostToolUse Hooks"]
    Syntax --> PostHook
    PostHook --> MoreTools{"More Tool Calls?"}
    MoreTools -->|"Yes"| Model
    MoreTools -->|"No"| Done["Run TurnComplete Hooks & Stream Final Response"]
    Done -.->|"One-Click Rewind on Any User Turn"| Rewind["Restore Chat + Files (or Chat Only) to Shadow Tree SHA"]
```

---

## Quick Start

### Option 1: Standalone Release Bundle (Fedora 45 / Linux)

Download [`releases/llamero.zip`](./releases/llamero.zip) (or visit the [Downloads Portal](./docs/downloads.html)) and run the automated GPU installer:

```bash
unzip -o llamero.zip -d ~
cd ~/llamero
chmod +x setup-fedora45.sh
./setup-fedora45.sh
```

The installer detects your GPU hardware (NVIDIA CUDA, Vulkan RADV/ANV, AMD ROCm/HIP, Intel SYCL, or CPU + OpenBLAS), compiles `llama.cpp` with clean RPATH isolation, installs minimal runtime dependencies, pins `modelsDir` and `llamaServerBin` in `~/llamero/models.yaml`, and registers the `llamero` desktop launcher.

### Option 2: Run from Source (Desktop App — Recommended)

```bash
npm install
npm run desktop
```

Launches the standalone Electron desktop window over a private ephemeral loopback port. To expose the local web UI or LAN/tunnel access, start the web server manually in **Settings → Network & Tunnels**.

### Option 3: Development Web Server

```bash
npm install
npm run dev
```

Starts the Express API + Vite dev server on `http://127.0.0.1:3000`.

### Common Commands

| Command | Purpose |
| --- | --- |
| `npm run desktop` | Launch the standalone Electron desktop app (`desktop/launch.mjs`) |
| `npm run dev` | Start Express API + Vite dev server on port 3000 (`tsx server.ts`) |
| `npm run start` | Start the production server (`node server.ts`) |
| `npm run lint` | Type-check the TypeScript codebase (`tsc --noEmit`) |
| `npm run test:unit` | Run the backend unit test suite (`tests/js/*.test.ts`) |
| `npm run build` | Build the hosted public website bundle to `dist/` |
| `npm run build:app` | Build the standalone Llamero application UI (no website) to `dist-app/` |
| `npm run package:release` | Package the standalone app-only bundle at `releases/llamero.zip` |
| `./scripts/setup-fedora45.sh` | Detect GPU backend, compile `llama.cpp`, and install Llamero on Fedora 45 |

---

## Bundled Extensions Suite

Llamero ships with a verified, drop-in extensions suite configured via [`llamero.jsonc`](./llamero.jsonc) (see [`extensions/README.md`](./extensions/README.md)):

- **5 Local Stdio MCP Servers:** `code-safety-scan`, `device-onboarding`, `legacy-modernization`, `manufacturing`, `private-mcp-tunnel`
- **3 Remote HTTP MCP Servers:** `github` (PAT Bearer), `gitlab` (OAuth 2.1 PKCE), `onshape` (OAuth 2.1 PKCE)
- **22 Slash-Command Plugins (`SKILL.md`):** Engineering review, refactoring, design, security practices, CAD, manufacturing, math proofs, context handoff, and repo scouting
- **7 Executable Custom Tools:** `apt`, `dnf`, `finish`, `homebrew`, `pacman`, `pip`, `rpm`

---

## Repository Structure

```text
Llamero/
├── server.ts                        # Express entry point (API, OpenAI proxy, SSE, manual web server)
├── models.yaml                      # Authoritative llama-server model registry & presets
├── llamero.jsonc                    # MCP servers, disabled tools, store registries & lifecycle hooks
├── LICENSE                          # Apache License 2.0
├── NOTICE                           # Third-party attribution notices
├── TERMS_OF_SERVICE.md              # Terms of Service for software, downloads & community store
├── SECURITY.md                      # Security architecture & vulnerability disclosure policy
├── CONTRIBUTING.md                  # Development workflow & contribution guide
├── server/                          # Backend services & managers
│   ├── appRoot.ts                   # Install-directory path anchoring & ~/ modelsDir resolution
│   ├── loadEnv.ts                   # App-root .env loader
│   ├── lifecycle.ts                 # llama-server process lifecycle, swapping & idle unloading
│   ├── autoTunerService.ts          # GGUF metadata & GPU VRAM offload auto-tuner
│   ├── agentOrchestrator.ts         # Local coding-agent loop, tool policy, KV accounting
│   ├── checkpointService.ts         # Shadow git tree snapshots & instant rewind
│   ├── codeIntelligenceService.ts   # repo_map, find_symbol, diagnostics & post-edit syntax checks
│   ├── hooksService.ts              # PreToolUse / PostToolUse / SessionStart / TurnComplete runner
│   ├── swarmManager.ts              # Multi-agent swarm with git worktrees & GPU slot semaphore
│   ├── storeService.ts              # llamero-store catalog, SHA-256 verify & static security audit
│   ├── hostEnvironment.ts           # OS, package manager, Flatpak, AppImage & /opt discovery
│   ├── workspaceService.ts          # File tree, git diff/revert & safe workspace file operations
│   ├── browserService.ts            # Embedded headless browser preview & automation
│   ├── extensionsStore.ts           # Drop-in MCP, tool & plugin loader + llamero.jsonc persistence
│   ├── mcpManager.ts                # Stdio & HTTP MCP client lifecycle
│   ├── providerRouter.ts            # Local llama-server + remote OAuth provider routing
│   ├── oauthManager.ts              # OAuth device/PKCE flows for remote providers
│   ├── networkManager.ts            # LAN & tunnel exposure management
│   ├── hfService.ts                 # Hugging Face GGUF search & downloads
│   ├── localScanner.ts              # Local GGUF discovery
│   ├── ggufSecurityScanner.ts       # GGUF metadata & safety inspection
│   ├── backendBuilder.ts            # llama.cpp GPU backend compilation (Vulkan/CUDA/ROCm/CPU)
│   ├── configStore.ts               # models.yaml persistence
│   ├── harnessStore.ts              # .llamad/ session, harness & persona persistence
│   ├── kvCacheService.ts            # Session KV-cache snapshot persistence
│   └── telemetry.ts                 # GPU / VRAM / CPU / RAM telemetry
├── src/                             # Standalone React 19 + Tailwind CSS v4 app (zero website code)
├── shared/                          # Isomorphic TypeScript types & flag builders
├── desktop/                         # Standalone Electron desktop wrapper (see desktop/README.md)
├── extensions/                      # Drop-in MCPs, tools & SKILL.md plugins (see extensions/README.md)
├── website/                         # Separate hosted marketing/docs SPA (excluded from llamero.zip)
├── docs/                            # Technical docs, screenshots & GitHub Pages static site
│   ├── index.html                   # GitHub Pages landing & screenshots showcase
│   ├── downloads.html               # GitHub Pages Downloads Portal with SHA-256 & command builder
│   ├── license.html                 # GitHub Pages Apache 2.0 License page
│   ├── tos.html                     # GitHub Pages Terms of Service page
│   ├── screenshots/                 # Application UI screenshots
│   ├── ARCHITECTURE.md              # Full-stack system architecture guide
│   ├── INSTALLATION.md              # Linux, Fedora 45, macOS & source installation guide
│   ├── CONFIGURATION.md             # models.yaml, llamero.jsonc, hooks & env reference
│   ├── LLAMERO_STORE.md             # llamero-store technical specification
│   └── MODES.md                     # Sensitive-space governance modes
├── downloads.html                   # Root-level GitHub Pages Downloads Portal entrypoint
├── scripts/                         # setup-fedora45.sh & build-release.mjs (see scripts/README.md)
├── tests/                           # Backend unit test suite
└── releases/                        # Packaged app-only archive (llamero.zip)
```

---

## Documentation & Legal

- **[`docs/INSTALLATION.md`](./docs/INSTALLATION.md)** — Standalone bundle, GPU backends, macOS Metal, systemd, and source builds
- **[`docs/CONFIGURATION.md`](./docs/CONFIGURATION.md)** — Complete reference for `models.yaml`, `llamero.jsonc`, `.env`, lifecycle hooks, and permissions
- **[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)** — Subsystem architecture, Auto-Tune math, checkpoints, swarm worktrees, and security boundaries
- **[`README-STORE.md`](./README-STORE.md)** & **[`docs/LLAMERO_STORE.md`](./docs/LLAMERO_STORE.md)** — Community extension store and security audit specification
- **[`docs/MODES.md`](./docs/MODES.md)** — Sensitive-space governance modes (Assurance, Cleanroom, Utilities)
- **[`desktop/README.md`](./desktop/README.md)** · **[`extensions/README.md`](./extensions/README.md)** · **[`scripts/README.md`](./scripts/README.md)** — Module guides
- **[`AGENTS.md`](./AGENTS.md)** — Coding-agent invariants and file placement rules
- **[`LICENSE`](./LICENSE)** · **[`NOTICE`](./NOTICE)** · **[`TERMS_OF_SERVICE.md`](./TERMS_OF_SERVICE.md)** · **[`SECURITY.md`](./SECURITY.md)** · **[`CONTRIBUTING.md`](./CONTRIBUTING.md)**

---

## License

Copyright 2026 Llamero Contributors. Licensed under the **Apache License, Version 2.0**. See [`LICENSE`](./LICENSE) and [`TERMS_OF_SERVICE.md`](./TERMS_OF_SERVICE.md) for details.
