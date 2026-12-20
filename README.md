# Llamero

Local-first `llama.cpp` model daemon, OpenAI-compatible API proxy, native Electron desktop app, and autonomous coding-agent harness — built for privacy, speed, and full local control.

## Highlights

- **Local Model Daemon & OpenAI Proxy**: Config-driven `llama-server` lifecycle (`models.yaml`) with on-demand model swapping, idle VRAM unloading, exact KV-cache prompt/context token accounting, Hugging Face GGUF pulling, GGUF security scanning, GPU backend rebuilding (Vulkan, CUDA, ROCm, Metal, CPU), and optional remote OAuth provider routing.
- **Coding-Agent Harness & Resizable Workspace**: Plan & Build modes, switchable personas, streaming reasoning thoughts, drag-resizable right-side workbench (embedded Browser preview, Artifacts & Git Diff viewer, Swarm Board), and automatic host-environment discovery (OS, Flatpak, RPM/DNF, npm, Python, Cargo, containers, AppImages, and `/opt` installs).
- **Turn-Level Checkpoints & Instant Rewind**: Automatic zero-side-effect shadow git tree snapshots before every user prompt (never touches your real git index, `HEAD`, or stash) with one-click **Chat + Files** or **Chat Only** rewind directly from any user message.
- **Repo Symbol Map & Live Diagnostics**: Built-in `repo_map` (mtime-cached symbol index for TS/JS/Python/Rust/Go), `find_symbol` (definitions + ripgrep references), `get_diagnostics` (`tsc`, `ruff`, `cargo check`, `go vet`), and instant post-edit syntax validation (`esbuild`, `node --check`, `py_compile`, JSON) right after `write_file` / `patch_file`.
- **Native Multi-Agent Swarm**: Parallel worker orchestration in isolated git worktrees with GPU slot semaphore, per-slot context budgeting, and a live Swarm Board UI.
- **Declarative Lifecycle Hooks (`llamero.jsonc`)**: Deterministic `PreToolUse` (exit code `2` blocks tool calls), `PostToolUse`, `SessionStart`, and `TurnComplete` shell hooks with glob tool matchers, configurable in **Settings → Policies & Rules**.
- **`llamero-store` Community Marketplace**: Browse, inspect, and install community **Plugins (Skills)**, **MCP Servers**, **Custom Tools**, and **Personas** from **Tooling → Store** with SHA-256 verification, zip-slip protection, and pre-install static security auditing (see [`README-STORE.md`](./README-STORE.md)).
- **Desktop-First Isolation**: In Electron desktop mode (`npm run desktop`), the UI communicates over a private ephemeral loopback bridge authenticated by a per-launch token. The user-facing web server (`:3000`) stays **OFF** by default until manually started in **Settings → Network & Tunnels**.

## Quick Start

### Desktop App (Recommended)

```bash
npm install
npm run desktop
```

Launches the standalone Electron desktop window with the local backend running privately on an ephemeral loopback port. To expose the local web UI or LAN/tunnel access, enable the web server manually in **Settings → Network & Tunnels**.

### Development Web Server

```bash
npm install
npm run dev
```

Starts the Express API + Vite dev server on `http://127.0.0.1:3000` (configured via `.env` / `.env.example`).

### Common Commands

| Command | Purpose |
| --- | --- |
| `npm run desktop` | Launch the standalone Electron desktop app (`desktop/launch.mjs`) |
| `npm run dev` | Start Express API + Vite dev server on port 3000 (`tsx server.ts`) |
| `npm run start` | Start the production server (`node server.ts`) |
| `npm run lint` | Type-check the TypeScript codebase (`tsc --noEmit`) |
| `npm run build` | Build the hosted public website bundle to `dist/` |
| `npm run build:app` | Build the standalone Llamero application UI (no website) to `dist-app/` |
| `npm run package:release` | Package the standalone app-only bundle at `releases/llamero.zip` |
| `./scripts/setup-fedora45.sh` | Detect GPU backend, compile `llama.cpp`, and install Llamero on Fedora 45 |

## Repository Layout

| Path | Purpose |
| --- | --- |
| `server.ts` | Main Express server entry point (API routes, OpenAI proxy, SSE stream, manual web-server control, Vite dev middleware) |
| `server/` | Backend services: `llama.cpp` lifecycle, agent orchestrator, swarm manager, shadow git checkpoints, code intelligence/diagnostics, lifecycle hooks, `llamero-store`, host environment discovery, MCP/OAuth/network managers, GGUF security scanner, HF service, telemetry |
| `src/` | Standalone Llamero React 19 + Tailwind CSS v4 SPA (`src/main.tsx` → `src/App.tsx`, zero website code) |
| `website/` | Separate public marketing/docs website (`website/main.tsx`, pages, images, and `/downloads/*` routes — never packaged in `llamero.zip`) |
| `shared/` | Shared TypeScript types and CLI flag builders (`types.ts`, `harnessTypes.ts`, `swarmTypes.ts`, `storeTypes.ts`, `oauthTypes.ts`, `networkTypes.ts`, `llamaFlags.ts`, `cliArgs.ts`) |
| `desktop/` | Electron desktop launcher (`launch.mjs`, `main.mjs`, `preload.mjs`), icon, and Fedora `.desktop` installer |
| `extensions/` | Drop-in runtime extensions: `mcps/`, `tools/`, and `plugins/` (`<name>/SKILL.md`) |
| `docs/` | Operational mode rules (`docs/MODES.md`), `llamero-store` architecture (`docs/LLAMERO_STORE.md`), and extension-suite docs (`docs/extensions/`) |
| `scripts/` | System setup and release packaging scripts (`setup-fedora45.sh`, `build-release.mjs`) |
| `releases/` | Packaged app-only release archive (`llamero.zip`) served by the website's `/downloads/*` |
| `models.yaml` | Authoritative `llama-server` model registry and runtime presets |
| `llamero.jsonc` | Authoritative manifest for MCP servers, disabled tools, store registries, and lifecycle hooks |
| `.llamad/` | Local runtime harness state (`harness.json`, `sessions/`, `artifacts/`, `personas/`, `desktop-crash.log`) |

## Further Reading

- **[`README-STORE.md`](./README-STORE.md)** — Using and publishing to `llamero-store` (community plugins, MCPs, tools, and personas)
- **[`AGENTS.md`](./AGENTS.md)** — Repository architecture, file placement rules, and invariants for coding agents
- **[`docs/MODES.md`](./docs/MODES.md)** — Sensitive-space governance modes (Assurance, Cleanroom, Utilities)
- **[`docs/LLAMERO_STORE.md`](./docs/LLAMERO_STORE.md)** — `llamero-store` technical specification and security model
- **[`docs/extensions/`](./docs/extensions/)** — Bundled extension-suite decisions and setup notes
