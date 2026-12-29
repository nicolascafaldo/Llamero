# Installation Guide

Llamero runs on Linux (with first-class Fedora 45 automation), macOS (Apple Silicon Metal), and any POSIX workstation with Node.js 20+.

---

## Prerequisites

- **Node.js 20+** and **npm**
- **Git** (required for shadow git checkpoints and multi-agent swarm worktrees)
- **Python 3** (required for bundled local MCP servers)
- **C++ build toolchain (`cmake`, `ninja`, `gcc`/`clang`)** if compiling `llama.cpp` locally

---

## 1. Standalone Release Bundle (Recommended for Linux / Fedora 45)

Download the pre-built standalone archive (`llamero.zip`) from the [Downloads Portal](./downloads.html) or `releases/llamero.zip` in this repository.

### Verify Checksum (Optional but Recommended)

```bash
sha256sum llamero.zip
```

Compare the output against the SHA-256 digest shown on the Downloads Portal.

### Extract & Run the Installer

```bash
unzip -o llamero.zip -d ~
cd ~/llamero
chmod +x setup-fedora45.sh
./setup-fedora45.sh
```

Every file in `llamero.zip` extracts cleanly inside `~/llamero/`. The setup script will:

1. Probe PCI GPUs, Vulkan ICDs, NVIDIA `nvcc`/CUDA, AMD `/dev/kfd` + ROCm, and Intel oneAPI SYCL.
2. Clean up previous conflicting `llama.cpp` shared libraries (`libggml-*.so`) under `~/.local` while preserving your GGUF models and `.llamad/` sessions.
3. Compile `llama-server` and `llama-cli` with isolated `RPATH` linking into `~/.local/bin` and `~/.local/lib64`.
4. Install minimal Node.js runtime dependencies (`express`, `dotenv`, `yaml`, `qrcode`) plus Electron for the desktop shell.
5. Configure `~/llamero/.env` and pin `llamaServerBin` and `modelsDir` inside `~/llamero/models.yaml`.
6. Register the `llamero` CLI launcher (`~/.local/bin/llamero`) and GNOME/KDE Applications menu entry.

### Launching Llamero

```bash
llamero
```

Or open **Llamero** from your desktop Applications menu.

---

## 2. GPU Backend Options (`setup-fedora45.sh`)

By default, `./setup-fedora45.sh` auto-detects the best available backend in priority order: NVIDIA CUDA → Hardware Vulkan (Mesa RADV / Intel ANV / NVIDIA) → Headless AMD ROCm → Intel SYCL → CPU + OpenBLAS.

You can override the backend or customize paths explicitly:

| Flag | Purpose |
| --- | --- |
| `--vulkan` | Force Vulkan backend (default on AMD Mesa RADV and Intel Mesa ANV) |
| `--cuda` | Force NVIDIA CUDA backend (`-DGGML_CUDA=ON`) |
| `--rocm` | Force AMD ROCm/HIP backend (`-DGGML_HIP=ON`) |
| `--rocm-path <dir>` | Link against a custom ROCm stack (e.g. `/opt/rocm-5.7`) via RPATH without installing distro ROCm packages |
| `--rocm-arch <gfx>` | Override AMDGPU target ISA(s), e.g. `gfx1100` or `"gfx900;gfx1100"` |
| `--backend sycl` | Force Intel oneAPI SYCL backend |
| `--cpu` | Force native CPU + OpenBLAS backend |
| `--models-dir <path>` | Store GGUF files in a custom directory (e.g. `/mnt/nvme/models`) |
| `--skip-llama` | Skip compiling `llama.cpp` and reuse an existing `llama-server` on `PATH` |
| `--with-systemd` | Also install and enable a `systemd --user` service (`llamero.service`) |
| `--detect-only` | Print detected hardware and selected backend without modifying anything |
| `--purge-state` | Reset `.llamad/` sessions and regenerate `.env` (preserves `./models`) |

Example with custom models directory and persistent systemd daemon:

```bash
./setup-fedora45.sh --vulkan --models-dir /mnt/nvme/gguf-models --with-systemd
```

---

## 3. macOS (Apple Silicon Metal)

```bash
# 1. Build llama.cpp with Metal acceleration
git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build \
  -DGGML_METAL=ON -DLLAMA_BUILD_SERVER=ON -DLLAMA_BUILD_TESTS=OFF
cmake --build ~/.local/src/llama.cpp/build --config Release --target llama-server -j

# 2. Extract Llamero and install runtime dependencies
unzip -o llamero.zip -d ~
cd ~/llamero
npm install --omit=dev
npm install --no-save electron

# 3. Point llamaServerBin in ~/llamero/models.yaml to your compiled binary, then launch
npm run desktop
```

---

## 4. Building & Running from Source

```bash
git clone https://github.com/nicolascafaldo/llamero.git
cd llamero
npm install

# Launch native desktop app (recommended)
npm run desktop

# Or start dev server with Vite middleware on http://127.0.0.1:3000
npm run dev
```

To build a fresh standalone release archive (`releases/llamero.zip`):

```bash
npm run package:release
```

---

## 5. Adding Your First Model

1. **Pull inside Llamero:** Open the **Hugging Face** tab, search for any GGUF repository, choose a quantization, and pull directly into your configured `modelsDir`.
2. **Drop local `.gguf` files:** Copy `.gguf` files into `~/llamero/models/` (or your custom `modelsDir`), then click **Scan Local GGUFs** in the Models view.
3. **Auto-Tune:** Click **Auto-Tune** in the Model Editor drawer to calculate optimal GPU layer offloading, KV-cache quantization, and context sizing for your hardware.
