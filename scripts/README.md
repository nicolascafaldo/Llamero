# Llamero Scripts (`scripts/`)

Automation scripts for workstation GPU setup and standalone release packaging.

## Scripts

### `setup-fedora45.sh`
Auditable Bash installer for Fedora 45 and Linux GPU workstations.
- Probes PCI GPUs, NVIDIA CUDA (`nvcc`), Vulkan ICDs (AMD Mesa RADV, Intel Mesa ANV, NVIDIA), AMD ROCm/HIP (`/dev/kfd` or custom `--rocm-path`), Intel oneAPI SYCL, and CPU OpenBLAS.
- Cleans up stale `llama.cpp` shared libraries under `~/.local` before rebuilding, preserving GGUF models and `.llamad/` sessions.
- Compiles `llama-server` and `llama-cli` with isolated `RPATH` linking.
- Installs minimal runtime dependencies + Electron, pins `llamaServerBin` and `modelsDir` in `models.yaml`, writes `.env`, and installs the `llamero` desktop launcher.

Run `./scripts/setup-fedora45.sh --help` for all options.

### `build-release.mjs`
Builds the standalone downloadable application bundle at `releases/llamero.zip`:
- Compiles the app-only frontend (`LLAMERO_BUILD_TARGET=app`) excluding all public website routes and marketing assets.
- Bundles `server.ts` into a self-contained ESM `server.mjs` with `LLAMERO_STANDALONE_APP="true"`.
- Dynamically derives runtime `package.json` dependencies from esbuild's import metafile.
- Stages `desktop/`, `extensions/`, text docs, legal files (`LICENSE`, `NOTICE`, `TERMS_OF_SERVICE.md`, `SECURITY.md`), starter `models.yaml` / `llamero.jsonc`, and `setup-fedora45.sh` strictly under `llamero/` inside `releases/llamero.zip`.

```bash
npm run package:release
```

### `releaseFingerprint.mjs`
Computes deterministic SHA-256 fingerprints across application source files so hosted downloads know when `releases/llamero.zip` needs refreshing.
