# Llamero

Config-driven `llama.cpp` model daemon, OpenAI-compatible API proxy, and local coding-agent harness with Hugging Face GGUF pulling, GGUF security scanning, on-demand model swapping, idle VRAM unloading, and drop-in MCP/tool/plugin extensions.

## Quick Start

```bash
npm install
npm run dev
```

The server listens on `http://127.0.0.1:3000` (configured via `.env` / `.env.example`).

### Common Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Express API + Vite dev server on port 3000 (`tsx server.ts`) |
| `npm run lint` | Type-check the TypeScript codebase (`tsc --noEmit`) |
| `npm run build` | Build the hosted public website bundle to `dist/` |
| `npm run build:app` | Build the standalone Llamero application UI (no website) to `dist-app/` |
| `npm run package:release` | Package the standalone app-only bundle at `releases/llamero.zip` |
| `npm run start` | Start the production server (`node server.ts`) |
| `npm run desktop` | Launch the standalone Electron desktop wrapper (`desktop/launch.mjs`) |
| `./scripts/setup-fedora45.sh` | Detect GPU backend, compile `llama.cpp`, and install Llamero on Fedora 45 |

## Repository Layout

| Path | Purpose |
| --- | --- |
| `server.ts` | Main Express server entry point (API routes, OpenAI proxy, Vite dev middleware) |
| `server/` | Backend modules: llama.cpp lifecycle, agent orchestrator, MCP/OAuth managers, GGUF scanner, HF service, telemetry |
| `src/` | Standalone Llamero application UI (`src/main.tsx` → `src/App.tsx`, zero website code) |
| `website/` | Separate public marketing/docs website (`website/main.tsx`, pages, images, and `/downloads/*` routes — never packaged in `llamero.zip`) |
| `shared/` | TypeScript types and CLI flag builders shared between `server/` and `src/` |
| `desktop/` | Electron desktop launcher, preload script, icon, and Fedora `.desktop` installer |
| `extensions/` | Drop-in runtime extensions: `mcps/`, `tools/`, and `plugins/` (`<name>/SKILL.md`) |
| `docs/` | Operational mode rules (`docs/MODES.md`) and extension-suite documentation (`docs/extensions/`) |
| `scripts/` | System setup and release packaging scripts (`setup-fedora45.sh`, `build-release.mjs`) |
| `releases/` | Packaged app-only release archive (`llamero.zip`) served by the website's `/downloads/*` |
| `models.yaml` | Authoritative `llama-server` model registry and runtime presets |
| `llamero.jsonc` | Authoritative MCP server registry and disabled-tool manifest |
| `.llamad/` | Local runtime harness state (`harness.json`, `sessions/`, `artifacts/`) |

## Further Reading

- **[`AGENTS.md`](./AGENTS.md)** — Repository guide, conventions, and invariants for coding agents
- **[`docs/MODES.md`](./docs/MODES.md)** — Sensitive-space governance modes (Assurance, Cleanroom, Utilities)
- **[`docs/extensions/`](./docs/extensions/)** — Bundled extension-suite decisions, setup notes, and LSP checklist
