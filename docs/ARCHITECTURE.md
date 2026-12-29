# Llamero Architecture

Llamero is a local-first full-stack TypeScript application that combines a config-driven `llama.cpp` model daemon, an OpenAI/Ollama-compatible proxy, a native Electron desktop shell, and an autonomous coding-agent harness into a single self-contained runtime.

---

## 1. Execution Topologies

Llamero supports two isolated runtime modes:

1. **Desktop-First Mode (`npm run desktop`, recommended):**
   - `desktop/main.mjs` spawns the local backend (`server.mjs` in standalone bundles or `tsx server.ts` in dev) bound strictly to an ephemeral loopback port on `127.0.0.1` (`findFreePort(0)`).
   - Every HTTP request from the Electron renderer attaches a per-launch 256-bit `X-Llamero-Desktop-Token` header validated via constant-time comparison (`crypto.timingSafeEqual`).
   - The user-facing web server (`:3000`) stays **OFF** by default and is only started when explicitly toggled on in **Settings → Network & Tunnels**.
2. **Standalone / Headless Web Server Mode (`npm run dev` / `npm run start` / `systemd`):**
   - Runs Express directly on `PORT` (default `3000`) and `LLAMAD_HOST` (default `127.0.0.1` or `0.0.0.0`), serving both the UI and OpenAI-compatible `/v1/*` proxy endpoints.

### App vs. Website Isolation

- `src/` contains the pure application SPA and **never** imports from `website/`.
- `scripts/build-release.mjs` compiles `releases/llamero.zip` with `LLAMERO_BUILD_TARGET=app` and `LLAMERO_STANDALONE_APP="true"`, stripping all public website routes, marketing images, and static HTML pages from the standalone downloadable bundle.

---

## 2. Deterministic App-Root Path Anchoring

`server/appRoot.ts` and `server/loadEnv.ts` anchor all internal Llamero paths to the installation directory (`LLAMERO_APP_ROOT`, e.g. `~/llamero` or repo root) rather than the caller's shell working directory (`process.cwd()`):

- `models.yaml` (`server/configStore.ts`)
- `llamero.jsonc` & `extensions/` (`server/extensionsStore.ts`)
- `.env` (`server/loadEnv.ts`)
- `.llamad/` runtime state: sessions, artifacts, crash logs, KV-cache snapshots, swarm metadata, OAuth tokens, and network configs
- Relative `modelsDir` paths (e.g. `./models`) — resolved relative to `LLAMERO_APP_ROOT`, while `~/...` expands to `$HOME` and absolute paths remain untouched

Launching `node ~/llamero/server.mjs` from `$HOME` or another directory will never create stray `~/models.yaml` or duplicate `~/models` directories.

---

## 3. Model Lifecycle & Hardware-Aware Auto-Tune

### Process Lifecycle (`server/lifecycle.ts`)
- Reads authoritative model aliases, flags, NUMA/taskset wrappers, and idle `keepAliveSec` timeouts from `models.yaml`.
- Serializes model swaps with a transition lock: terminates the previous `llama-server` cleanly via `SIGTERM` (escalating to `SIGKILL` after `gracefulStopTimeoutMs`), verifies the target GGUF path (and runs optional security scanning), spawns the new child process, and polls `/health` until ready.
- Automatically unloads idle models after `keepAliveSec` to reclaim VRAM and system RAM.

### Auto-Tune VRAM Packing (`server/autoTunerService.ts`)
- Inspects live hardware via `telemetry.ts` (`llama-server --list-devices`, `nvidia-smi`, Vulkan/ROCm probes) and filters out low-VRAM integrated GPUs when a discrete GPU is present (pinning `--device` automatically).
- Parses GGUF headers directly (`ggufSecurityScanner.ts` → `readGgufModelMetadata`), summing multi-shard split GGUFs, detecting per-layer KV heads (including hybrid architectures), and measuring MoE expert tensor byte fractions.
- Packs dense models using optimal `-ngl` layer counts and packs oversized MoE models using `-ngl 999` + `--n-cpu-moe` to fill available discrete VRAM cleanly before spilling remaining experts to CPU/RAM.

### Pre-Load GGUF Security Scanner (`server/ggufSecurityScanner.ts`)
- Inspects GGUF magic headers, metadata key/value entries, Jinja chat templates, and trailing file sections for suspicious payload patterns or template injections before `llama-server` loads weights.

---

## 4. Coding-Agent Harness

### Orchestrator & Modes (`server/agentOrchestrator.ts`)
- Supports **Plan** (read-only analysis & structured planning) and **Build** (governed editing & verification) modes, 17 specialist personas, streaming reasoning blocks, and exact KV-cache prompt/context token budgeting (`shared/contextBudget.ts`, `server/kvCacheService.ts`).

### Turn-Level Shadow Git Checkpoints (`server/checkpointService.ts`)
- Before every user turn, snapshots the active workspace into an isolated shadow git tree using a temporary `GIT_INDEX_FILE`.
- Never modifies the user's real `.git/index`, `HEAD`, branches, or stash.
- Enables instant one-click **Chat + Files** or **Chat Only** rewind from any user turn.

### Code Intelligence (`server/codeIntelligenceService.ts`)
- `repo_map`: mtime-cached structural symbol map across TypeScript, JavaScript, Python, Rust, and Go files.
- `find_symbol`: symbol definitions paired with fast ripgrep cross-file references.
- `get_diagnostics`: runs native project checkers (`tsc`, `ruff`, `cargo check`, `go vet`).
- Post-edit fast syntax validation automatically verifies every `write_file` / `patch_file` call (`esbuild`, `node --check`, `py_compile`, JSON).

### Declarative Lifecycle Hooks (`server/hooksService.ts`)
- Executes user-defined shell hooks from `llamero.jsonc` at `PreToolUse`, `PostToolUse`, `SessionStart`, and `TurnComplete`.
- A `PreToolUse` hook exiting with code `2` deterministically blocks the tool call and feeds the stderr explanation back to the model.

---

## 5. Multi-Agent Swarm Orchestration (`server/swarmManager.ts`)

- Launches parallel specialist agents in isolated **git worktrees** branched from the current workspace state (including uncommitted tracked edits via temporary index snapshots).
- Coordinates concurrent inference through a **GPU slot semaphore** and per-slot context budgeting so multiple agents share a single local GPU without OOM thrashing.
- Provides a real-time inter-agent message board, file-change tracking, conflict-safe `--no-ff` worktree merging, and safe cleanup that preserves any branch with unmerged work.

---

## 6. Extensions & `llamero-store`

- **MCP Servers (`server/mcpManager.ts`):** Manages local stdio JSON-RPC processes and remote Streamable HTTP/SSE endpoints with OAuth 2.1 PKCE or Bearer authentication.
- **Slash Plugins & Custom Tools (`server/extensionsStore.ts`):** Hot-loads `extensions/plugins/<name>/SKILL.md` skills and executable scripts in `extensions/tools/`.
- **Marketplace (`server/storeService.ts`):** Fetches federated JSON registries (with offline starter fallback), verifies SHA-256 digests, enforces zip-slip/symlink confinement, runs static security audits, and installs atomically with new MCP servers disabled by default.
