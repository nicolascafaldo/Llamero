# Contributing to Llamero

Thank you for contributing to Llamero. This guide covers local development setup, repository layout conventions, and verification steps required before opening a pull request.

---

## Prerequisites

- **Node.js 20+** and **npm**
- **Python 3** (for bundled local MCP servers and release archive packaging)
- **Git** (used by turn-level shadow checkpoints and multi-agent swarm worktrees)
- Optional: **`llama-server`** from [`llama.cpp`](https://github.com/ggml-org/llama.cpp) on your `PATH` (or built via `./scripts/setup-fedora45.sh`)

---

## Local Development Setup

```bash
git clone https://github.com/nicolascafaldo/llamero.git
cd llamero
npm install
npm run dev
```

- Web UI & API server: `http://127.0.0.1:3000`
- Electron desktop shell: `npm run desktop`

---

## Verification Checklist

Run all verification commands before submitting a pull request:

```bash
npm run lint            # TypeScript type check (tsc --noEmit)
npm run test:unit       # Unit test suite (node --import tsx --test tests/js/*.test.ts)
npm run build           # Build hosted public website bundle (dist/)
npm run build:app       # Build standalone app-only UI (dist-app/)
npm run package:release # Rebuild standalone releases/llamero.zip
```

---

## Key Repository Conventions

- **App vs. Website Isolation:** Code under `src/` must never import from `website/`. Standalone `releases/llamero.zip` bundles exclude all website routes, images, and static HTML pages.
- **Explicit Backend Extensions:** Backend files under `server/` and `server.ts` use explicit `.ts` extensions in relative imports (e.g., `./configStore.ts`).
- **Keep Runtime State Out of Git:** Never commit `.llamad/`, `.env`, `models/*.gguf`, `__pycache__/`, or temporary logs.
- **File Placement:** See [`AGENTS.md`](./AGENTS.md) for the full directory placement table and architectural invariants.

---

## Licensing

By submitting a pull request or contribution, you agree that your contributions will be licensed under the **Apache License, Version 2.0** (see [`LICENSE`](./LICENSE)).
