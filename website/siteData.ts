import type { ComputeBackendSpec, DocChapter } from './types';

export const SITE_IMAGES = {
  heroWorkstation: '/website/assets/images/hero_baremetal_workstation_1797412704919.jpg',
  philosophyArchitecture: '/website/assets/images/philosophy_sovereign_architecture_1797412702640.jpg',
  computeSilicon: '/website/assets/images/compute_gpu_silicon_1797412703466.jpg',
} as const;

export const COMPUTE_BACKENDS: ComputeBackendSpec[] = [
  {
    id: 'auto',
    name: 'Auto-Detect Workstation Hardware',
    shortLabel: 'Auto',
    flag: '',
    cmakeFlags: 'Probes NVIDIA CUDA -> Vulkan (RADV/ANV) -> ROCm HIP -> SYCL -> OpenBLAS',
    hardware: 'Any Fedora 45 / Linux workstation',
    notes:
      'Inspects PCI GPUs, Vulkan ICDs, nvcc, /dev/kfd, and oneAPI toolchains to choose the fastest verified backend automatically.',
  },
  {
    id: 'vulkan',
    name: 'Vulkan (AMD Mesa RADV · Intel ANV · NVIDIA)',
    shortLabel: 'Vulkan',
    flag: '--vulkan',
    cmakeFlags: '-DGGML_VULKAN=ON',
    hardware: 'AMD Radeon RX, Intel Arc / Xe, NVIDIA GPUs without CUDA SDK',
    notes:
      'Default GPU path on Fedora Linux. Compiles cleanly against distro Mesa Vulkan drivers with broad GPU architecture support.',
  },
  {
    id: 'cuda',
    name: 'NVIDIA CUDA',
    shortLabel: 'CUDA',
    flag: '--cuda',
    cmakeFlags: '-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=native',
    hardware: 'NVIDIA RTX, Ada, Hopper, Ampere, and Turing GPUs',
    notes:
      'Targets native SM architecture via nvcc for maximum prompt evaluation throughput and quantized KV-cache performance.',
  },
  {
    id: 'rocm',
    name: 'AMD ROCm / HIP',
    shortLabel: 'ROCm',
    flag: '--rocm',
    cmakeFlags: '-DGGML_HIP=ON -DAMDGPU_TARGETS=<gfx>',
    hardware: 'AMD Instinct & Radeon GPUs via /dev/kfd (system or custom --rocm-path)',
    notes:
      'Supports both Fedora system ROCm packages and isolated custom ROCm stacks (e.g. /opt/rocm-5.7) linked cleanly via RPATH.',
  },
  {
    id: 'sycl',
    name: 'Intel oneAPI SYCL',
    shortLabel: 'SYCL',
    flag: '--backend sycl',
    cmakeFlags: '-DGGML_SYCL=ON -DCMAKE_C_COMPILER=icx -DCMAKE_CXX_COMPILER=icpx',
    hardware: 'Intel Arc discrete GPUs and Data Center Flex/Max accelerators',
    notes:
      'Sources /opt/intel/oneapi/setvars.sh and compiles ggml SYCL kernels with Intel icx/icpx toolchains.',
  },
  {
    id: 'metal',
    name: 'Apple Silicon Metal',
    shortLabel: 'Metal',
    flag: 'Manual CMake on macOS',
    cmakeFlags: '-DGGML_METAL=ON',
    hardware: 'Apple M1 / M2 / M3 / M4 unified memory systems',
    notes:
      'Build llama.cpp natively on macOS and point models.yaml llamaServerBin to the compiled binary; Llamero orchestrates it identically.',
  },
  {
    id: 'cpu',
    name: 'Native CPU + OpenBLAS',
    shortLabel: 'CPU',
    flag: '--cpu',
    cmakeFlags: '-DGGML_BLAS=ON -DGGML_BLAS_VENDOR=OpenBLAS -DGGML_NATIVE=ON',
    hardware: 'Headless servers, laptops, and NUMA multi-socket workstations',
    notes:
      'Pairs with numactl --interleave=all or taskset core pinning configured per model alias in models.yaml.',
  },
];

export const BUNDLED_MCP_SERVERS = [
  {
    id: 'code-safety-scan',
    transport: 'local · python3',
    scope: 'Assurance',
    summary: 'Deterministic static safety and crypto pattern scanning across workspace files.',
  },
  {
    id: 'device-onboarding',
    transport: 'local · python3',
    scope: 'Cleanroom',
    summary: 'Hardware discovery and flashing preflight planner; writes remain human-gated.',
  },
  {
    id: 'legacy-modernization',
    transport: 'local · python3',
    scope: 'Engineering',
    summary: 'Structured audit and incremental migration helpers for legacy repositories.',
  },
  {
    id: 'manufacturing',
    transport: 'local · python3',
    scope: 'Utilities',
    summary: 'Deterministic engineering and CAD-adjacent manufacturing computation engine.',
  },
  {
    id: 'plugin-validators',
    transport: 'local · python3',
    scope: 'Assurance',
    summary: 'Validates SKILL.md frontmatter, plugin manifests, and extension structure.',
  },
  {
    id: 'private-mcp-tunnel',
    transport: 'local · python3',
    scope: 'Utilities',
    summary: 'Tunnel preflight checks and user-confirmed private MCP bridge management.',
  },
  {
    id: 'swarm',
    transport: 'local · node',
    scope: 'Orchestration',
    summary: 'Multi-agent swarm runtime bridge for coordinated parallel workspace sessions.',
  },
  {
    id: 'system-skills',
    transport: 'local · python3',
    scope: 'Core',
    summary: 'Cleanroom codex utilities and structured skill lookup runtime.',
  },
  {
    id: 'comfyui',
    transport: 'local · python3',
    scope: 'Media',
    summary: 'Local ComfyUI workflow dispatch for on-device image generation pipelines.',
  },
  {
    id: 'firebase',
    transport: 'local · cli',
    scope: 'Utilities',
    summary: 'Local Firebase CLI MCP bridge with extended catalog and execution timeouts.',
  },
  {
    id: 'github',
    transport: 'remote · PAT',
    scope: 'Utilities',
    summary: 'GitHub MCP endpoint authenticated strictly via GITHUB_PERSONAL_ACCESS_TOKEN.',
  },
  {
    id: 'gitlab',
    transport: 'remote · OAuth 2.1',
    scope: 'Utilities',
    summary: 'GitLab MCP endpoint wired to Llamero browser-bound OAuth 2.1 PKCE sign-in.',
  },
  {
    id: 'onshape',
    transport: 'remote · OAuth 2.1',
    scope: 'Utilities',
    summary: 'Onshape CAD MCP integration with explicit document and version-publish confirmation.',
  },
];

export const BUILT_IN_PERSONAS = [
  { name: 'Explore', domain: 'Engineering', focus: 'Fast read-only repository mapping and cross-file dependency tracing.' },
  { name: 'Reviewer', domain: 'Engineering', focus: 'Strict code review for correctness, edge cases, and security regressions.' },
  { name: 'LowLevel', domain: 'Systems', focus: 'C, C++, Rust, assembly, memory layouts, ABI details, and kernel debugging.' },
  { name: 'SysAdmin', domain: 'Systems', focus: 'UNIX & Linux host administration, systemd, storage, shells, and recovery.' },
  { name: 'NetAdmin', domain: 'Systems', focus: 'UNIX-agnostic routing, firewalls, WireGuard, BGP/OSPF, and packet diagnostics.' },
  { name: 'CompEngineer', domain: 'Hardware', focus: 'Digital logic, Verilog/VHDL, CPU architecture, timing, and embedded silicon.' },
  { name: 'FabEngineer', domain: 'Hardware', focus: 'CAD/CAM, CNC metallurgy, 3D printing polymers, tolerances, and injection molding.' },
  { name: 'Phreak', domain: 'Hardware', focus: 'RF engineering, antennas, SDR, link budgets, modulation, and spectrum analysis.' },
  { name: 'Physicist', domain: 'Sciences', focus: 'First-principles mechanics, electromagnetism, thermodynamics, and modeling.' },
  { name: 'Paranoid', domain: 'Reasoning', focus: 'Adversarial threat modeling, trust boundaries, supply-chain hardening, and abuse cases.' },
  { name: 'Skeptic', domain: 'Reasoning', focus: 'Challenges hidden assumptions, tests falsifiability, and audits evidence chains.' },
  { name: 'FreeThinker', domain: 'Reasoning', focus: 'Lateral problem framing, unconventional tradeoffs, and cross-domain synthesis.' },
  { name: 'Tutor', domain: 'Reasoning', focus: 'Step-by-step Socratic explanations that build intuition instead of skipping to answers.' },
  { name: 'GameDev', domain: 'Creative', focus: 'Game loops, shaders, ECS architecture, physics feel, and real-time frame budgets.' },
  { name: 'AudioEngineer', domain: 'Creative', focus: 'DSP pipelines, acoustics, mixing/mastering, synthesis, and low-latency audio.' },
  { name: 'ArtDirector', domain: 'Creative', focus: 'Visual hierarchy, typography, composition, color systems, and art direction.' },
  { name: 'CEO', domain: 'Strategy', focus: 'Product scope, unit economics, prioritization, risk tradeoffs, and execution clarity.' },
] as const;

export const OPERATIONAL_MODES = [
  {
    id: 'assurance',
    index: '01',
    name: 'Assurance Mode',
    posture: 'Read-only · Security & Safety Verification',
    appliesTo:
      'Security audits, safety reviews, vulnerability scanning, code/PR review, firmware analysis (pull, read, hash, disassemble), design review, and compliance checks.',
    rules: [
      'Strictly read-only: no file edits, no device writes, no deploys, and no external PR comments unless explicitly requested.',
      'Evidence first: every finding cites an exact file and line number, cryptographic hash, tool output, or direct measurement.',
      'Unknown is labeled unknown: inferred estimates, safety margins, or projections are never presented as measured results.',
      'Deterministic tools take precedence over model judgment—scanners, linters, and hashers run first and are cited explicitly.',
    ],
  },
  {
    id: 'cleanroom',
    index: '02',
    name: 'Cleanroom Mode',
    posture: 'Human-gated · Hardware, Firmware & Reimplementation',
    appliesTo:
      'Dumping or flashing firmware, reprogramming embedded devices and automotive ECUs, and cleanroom reimplementation from observed behavior and public interface specifications.',
    rules: [
      'Explicit confirmation of exact target device, firmware image hash, and operation before any hardware write.',
      'Backup before overwrite: capture, hash, and verify readability of existing firmware state prior to modification.',
      'Bench safety first: stable power, secured target hardware, hazard review for safety-critical ECUs, and zero unattended flashing.',
      'Read-back verification after every write with hash-for-hash reporting; cleanroom code is authored strictly from specs without copying proprietary source.',
    ],
  },
  {
    id: 'utilities',
    index: '03',
    name: 'Utilities Mode',
    posture: 'Reversible-first · Git, Cloud & CAD Operations',
    appliesTo:
      'Git branch, commit, and pull-request workflows, Cloud Run and infrastructure actions, and Onshape CAD modeling or manufacturing releases.',
    rules: [
      'Routine, reversible inspections proceed directly (git status, diff, log, branch, CAD read, service describe).',
      'State-changing or hard-to-reverse actions (push, merge, PR creation, deploy, delete, CAD version publish) require a one-line confirmation of exact scope.',
      'Secrets are never echoed, logged, or committed—credentials flow solely through environment variables or OS secret stores.',
      'CAD mutations always confirm document, workspace/branch, and whether the action creates a new version or publishes shared geometry.',
    ],
  },
];

export const DOCTRINE_TENETS = [
  {
    index: '01',
    title: 'Plain-Text Truth Over Hidden State',
    summary:
      'Every model alias, llama.cpp runtime flag, MCP server command, and approval rule lives in human-readable files on your filesystem.',
    detail:
      'Llamero refuses opaque SQLite blobs or cloud-synced config registries. models.yaml defines exact llama-server invocations, keep-alive timers, and NUMA wrappers; llamero.jsonc declares every MCP server and disabled tool. You can review changes in git diff, copy configs across machines, or export directly to llama-swap YAML and systemd user units.',
  },
  {
    index: '02',
    title: 'Bare-Metal Sovereignty & Private Tunnels',
    summary:
      'Compile directly for your silicon, bind to loopback by default, and reach your workstation remotely only through encrypted tunnels you control.',
    detail:
      'The Fedora 45 installer probes your PCI bus, Vulkan ICDs, CUDA toolchain, ROCm stacks, and SYCL drivers—then builds llama-server natively with RPATH isolation so backend libraries never clash. Idle VRAM unloads automatically when sessions pause, and built-in WireGuard, Tor, and VPN controls let you access your GPU box remotely without exposing raw ports.',
  },
  {
    index: '03',
    title: 'Deterministic Tools First, Models Second',
    summary:
      'Language models propose and reason; deterministic binaries inspect weights, scan code, hash artifacts, diff patches, and verify outcomes.',
    detail:
      'Before a downloaded GGUF ever enters VRAM, Llamero’s static GGUF security scanner inspects headers, metadata bounds, Jinja chat templates, and file tails for tampering or injection payloads. Across the workspace and bundled MCP suite, static scanners, validators, git diff engines, and manufacturing compute modules execute deterministically before claims are accepted.',
  },
  {
    index: '04',
    title: 'Explicit Human Authority',
    summary:
      'Agents plan before they mutate, pause on sensitive boundaries, and never hold silent root over your repository or bench.',
    detail:
      'Llamero separates Plan mode from Build mode. Implementation plans, task checklists, and walkthroughs are first-class reviewable artifacts with inline comments. Granular read, edit, shell, and MCP permission policies combine with three terminal postures (off, auto, turbo) so you choose exactly where autonomy stops.',
  },
  {
    index: '05',
    title: 'Cleanroom Provenance & Open Extensibility',
    summary:
      'Built under Apache 2.0 with drop-in directories for executable scripts, MCP servers, and Markdown skills.',
    detail:
      'Adding a capability requires no proprietary SDK or marketplace review. Drop a bash, Python, or Node script into ./extensions/tools, place a SKILL.md folder into ./extensions/plugins, or register a stdio/HTTP MCP server in llamero.jsonc. Rescan once and every workspace session discovers it immediately.',
  },
];

export const DOC_CHAPTERS: DocChapter[] = [
  {
    id: 'quickstart',
    index: '01',
    title: 'Quickstart & Installation',
    summary:
      'Install Llamero and compile llama-server natively on macOS, Arch Linux, Debian/Proxmox, openSUSE, RHEL/Fedora, or NixOS.',
    readTime: '7 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'Llamero runs as a single Node.js 20+ server (port 3000 by default) that supervises local llama-server child processes, serves the web studio, exposes an OpenAI- and Ollama-compatible inference proxy, and optionally launches inside an offline Electron desktop window.',
      },
      {
        type: 'heading',
        text: 'Install by Platform (macOS & Linux Distros)',
      },
      {
        type: 'paragraph',
        text: 'Select your operating system or distribution below for native package dependencies, llama-server build or install steps, and Llamero startup commands. Every path points LLAMA_SERVER_BIN (in .env or models.yaml) to a natively accelerated llama-server binary.',
      },
      {
        type: 'tabs',
        title: 'Platform Installation Guide',
        tabs: [
          {
            id: 'macos',
            label: 'macOS',
            meta: 'Apple Silicon (M1–M4) & Intel · Metal Unified Memory · Homebrew',
            summary:
              'On Apple Silicon, llama.cpp uses Apple Metal with unified memory out of the box—no separate VRAM copy required. Install dependencies with Homebrew, use brew’s llama.cpp binary or build from source with -DGGML_METAL=ON, then start Llamero.',
            filename: 'macos-install.sh',
            language: 'bash',
            code: `# 1. Install Xcode Command Line Tools and Homebrew prerequisites
xcode-select --install 2>/dev/null || true
brew install node@22 cmake git python@3.12

# 2A. Fast path: install prebuilt Metal-enabled llama-server via Homebrew
brew install llama.cpp
LLAMA_BIN="$(brew --prefix)/bin/llama-server"

# 2B. Or compile llama-server directly from source with Metal enabled
# git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
# cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build -DGGML_METAL=ON -DLLAMA_BUILD_SERVER=ON
# cmake --build ~/.local/src/llama.cpp/build --config Release --target llama-server -j
# LLAMA_BIN="$HOME/.local/src/llama.cpp/build/bin/llama-server"

# 3. Extract Llamero, point it at llama-server, and launch
unzip -o llamero.zip -d ~
cd ~/llamero
npm install --omit=dev
printf 'PORT=3000\\nLLAMAD_HOST=127.0.0.1\\nLLAMA_SERVER_BIN=%s\\nMODELS_DIR=./models\\n' "$LLAMA_BIN" > .env

# Start Studio + OpenAI proxy at http://127.0.0.1:3000 (or run: npm run desktop)
npm start`,
            notes: [
              'Apple Silicon systems can set ngl: 99 in models.yaml to offload all layers into unified memory.',
              'If macOS Gatekeeper prompts on Electron when running npm run desktop, install Electron locally via npm install --save-dev electron.',
            ],
          },
          {
            id: 'arch',
            label: 'Arch Linux',
            meta: 'pacman · Vulkan (RADV/ANV) · CUDA · ROCm · Rolling Release',
            summary:
              'Install build toolchains and Vulkan/GPU libraries via pacman, compile llama-server cleanly into ~/.local/bin with RPATH isolation (or install a llama.cpp-* package), and run Llamero.',
            filename: 'arch-install.sh',
            language: 'bash',
            code: `# 1. Install base build tools, Node.js, Python, and Vulkan headers
sudo pacman -Syu --needed base-devel cmake git nodejs npm python curl \\
  vulkan-headers vulkan-icd-loader shaderc

# Optional backend extras (pick the one matching your GPU):
#   AMD Vulkan:   sudo pacman -S --needed vulkan-radeon
#   Intel Vulkan: sudo pacman -S --needed vulkan-intel
#   NVIDIA CUDA:  sudo pacman -S --needed cuda
#   AMD ROCm:     sudo pacman -S --needed rocm-hip-sdk rocblas hipblas
#   CPU OpenBLAS: sudo pacman -S --needed openblas

# 2. Build llama-server (swap -DGGML_VULKAN=ON for -DGGML_CUDA=ON or -DGGML_HIP=ON)
git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build \\
  -DCMAKE_BUILD_TYPE=Release -DGGML_VULKAN=ON -DLLAMA_BUILD_SERVER=ON \\
  -DCMAKE_INSTALL_PREFIX="$HOME/.local" -DCMAKE_INSTALL_RPATH='$ORIGIN/../lib'
cmake --build ~/.local/src/llama.cpp/build --target llama-server -j"$(nproc)"
cmake --install ~/.local/src/llama.cpp/build

# 3. Extract and start Llamero
unzip -o llamero.zip -d ~
cd ~/llamero
npm install --omit=dev
printf 'PORT=3000\\nLLAMAD_HOST=127.0.0.1\\nLLAMA_SERVER_BIN=%s/.local/bin/llama-server\\nMODELS_DIR=./models\\n' "$HOME" > .env
npm start`,
            notes: [
              'If you prefer packaged binaries from the extra/AUR repos (such as llama.cpp-vulkan or llama.cpp-cuda), set LLAMA_SERVER_BIN=/usr/bin/llama-server.',
              'Ensure your user belongs to the video and render groups (sudo usermod -aG video,render $USER) for Vulkan or ROCm /dev/kfd access.',
            ],
          },
          {
            id: 'debian-proxmox',
            label: 'Debian / Proxmox',
            meta: 'apt · Debian 12/13 · Ubuntu LTS · Proxmox VE VM & LXC',
            summary:
              'Works identically on Debian Bookworm/Trixie workstations, Ubuntu LTS, and Proxmox VE VMs or GPU-passthrough LXC containers. Keep Llamero bound to 127.0.0.1 and reach headless Proxmox nodes over WireGuard or SSH port forwarding.',
            filename: 'debian-proxmox-install.sh',
            language: 'bash',
            code: `# 1. Install build tools, Python, and Vulkan dev headers (run inside Debian VM/LXC)
sudo apt update
sudo apt install -y git cmake build-essential pkg-config curl unzip \\
  python3 python3-venv libcurl4-openssl-dev libvulkan-dev glslc

# Optional: CPU OpenBLAS or NVIDIA CUDA toolkit
#   CPU:  sudo apt install -y libopenblas-dev
#   CUDA: install cuda-toolkit from NVIDIA's Debian repo

# 2. Install Node.js 22 LTS (skip if Debian Trixie already provides Node 20+)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# 3. Compile llama-server (replace -DGGML_VULKAN=ON with -DGGML_CUDA=ON or -DGGML_BLAS=ON)
git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build \\
  -DCMAKE_BUILD_TYPE=Release -DGGML_VULKAN=ON -DLLAMA_BUILD_SERVER=ON \\
  -DCMAKE_INSTALL_PREFIX="$HOME/.local" -DCMAKE_INSTALL_RPATH='$ORIGIN/../lib'
cmake --build ~/.local/src/llama.cpp/build --target llama-server -j"$(nproc)"
cmake --install ~/.local/src/llama.cpp/build

# 4. Extract and run Llamero
unzip -o llamero.zip -d ~
cd ~/llamero
npm install --omit=dev
printf 'PORT=3000\\nLLAMAD_HOST=127.0.0.1\\nLLAMA_SERVER_BIN=%s/.local/bin/llama-server\\nMODELS_DIR=./models\\n' "$HOME" > .env
npm start`,
            notes: [
              'Proxmox LXC GPU passthrough: add dev0: /dev/dri/renderD128,gid=44 (and /dev/kfd for AMD ROCm or /dev/nvidia* for CUDA) in /etc/pve/lxc/<VMID>.conf, or assign the GPU to a Debian VM via PCIe VFIO.',
              'For headless Proxmox nodes, keep LLAMAD_HOST=127.0.0.1 and connect from your laptop with ssh -L 3000:127.0.0.1:3000 user@proxmox-vm or configure a WireGuard peer in Settings -> Network & Tunnels.',
            ],
          },
          {
            id: 'opensuse',
            label: 'openSUSE',
            meta: 'zypper · Tumbleweed & Leap 15.6+ · Vulkan / CUDA / ROCm',
            summary:
              'Install compilers, Node.js 22, Vulkan headers, and shaderc via zypper, build llama-server natively against system graphics drivers, and launch Llamero.',
            filename: 'opensuse-install.sh',
            language: 'bash',
            code: `# 1. Install build toolchain, Node.js, Python, and Vulkan SDK via zypper
sudo zypper refresh
sudo zypper install -y git cmake gcc-c++ unzip curl python3 \\
  nodejs22 npm22 libcurl-devel vulkan-devel shaderc

# Optional backend packages:
#   CPU OpenBLAS: sudo zypper install -y openblas-devel
#   NVIDIA CUDA:  add NVIDIA openSUSE repo and install cuda-toolkit

# 2. Build llama-server into ~/.local/bin
git clone --depth 1 https://github.com/ggml-org/llama.cpp.git ~/.local/src/llama.cpp
cmake -S ~/.local/src/llama.cpp -B ~/.local/src/llama.cpp/build \\
  -DCMAKE_BUILD_TYPE=Release -DGGML_VULKAN=ON -DLLAMA_BUILD_SERVER=ON \\
  -DCMAKE_INSTALL_PREFIX="$HOME/.local" -DCMAKE_INSTALL_RPATH='$ORIGIN/../lib'
cmake --build ~/.local/src/llama.cpp/build --target llama-server -j"$(nproc)"
cmake --install ~/.local/src/llama.cpp/build

# 3. Extract and launch Llamero
unzip -o llamero.zip -d ~
cd ~/llamero
npm install --omit=dev
printf 'PORT=3000\\nLLAMAD_HOST=127.0.0.1\\nLLAMA_SERVER_BIN=%s/.local/bin/llama-server\\nMODELS_DIR=./models\\n' "$HOME" > .env
npm start`,
            notes: [
              'On openSUSE Leap, if nodejs22 is not in the base repo, use nodejs20 or install via nvm so Node.js >= 20 is active.',
              'If running a firewalld-protected LAN host with WireGuard, allow your WireGuard UDP port rather than opening TCP 3000 directly.',
            ],
          },
          {
            id: 'rhel-fedora',
            label: 'RHEL / Fedora',
            meta: 'dnf5 / dnf · Fedora 45 · RHEL 9+ · Rocky & AlmaLinux',
            summary:
              'Fedora workstations can run the bundled setup-fedora45.sh script for fully automated GPU probing, RPATH-isolated llama-server builds, desktop launchers, and optional systemd setup. On RHEL 9+, Rocky, or AlmaLinux, enable CRB and EPEL first.',
            filename: 'rhel-fedora-install.sh',
            language: 'bash',
            code: `# --- Option A: Fedora 45 (and Fedora 41–44) Automated Installer ---
unzip -o llamero.zip -d ~
cd ~/llamero
chmod +x setup-fedora45.sh

# Preview detected GPUs and backend without making changes
./setup-fedora45.sh --detect-only

# Full automated setup (auto-detects CUDA / Vulkan / ROCm / SYCL / CPU)
./setup-fedora45.sh

# Optional: also install and enable systemd --user background service
./setup-fedora45.sh --with-systemd

# --- Option B: RHEL 9+ / Rocky Linux / AlmaLinux ---
# sudo dnf config-manager --set-enabled crb
# sudo dnf install -y epel-release
# sudo dnf module enable -y nodejs:22
# sudo dnf install -y git cmake gcc-c++ nodejs npm python3 libcurl-devel vulkan-loader-devel vulkan-headers glslc
# ./setup-fedora45.sh --vulkan`,
            notes: [
              'setup-fedora45.sh automatically detects dnf5 or dnf, scrubs stale llama.cpp shared libraries to avoid backend symbol clashes, and supports --cuda, --vulkan, --rocm, --rocm-path, and --cpu overrides.',
              'On SELinux-enforcing RHEL hosts running systemd user units from $HOME, ensure ~/.local/bin/llama-server has standard user_home_t / bin_t execute context (restorecon -Rv ~/.local/bin).',
            ],
          },
          {
            id: 'nixos',
            label: 'NixOS',
            meta: 'Flakes & nix-shell · Declarative llama-cpp Overrides · Reproducible',
            summary:
              'Run Llamero declaratively on NixOS without mutating global libraries. Use nixpkgs’ llama-cpp package with Vulkan, CUDA, or ROCm overrides, or launch immediately inside an ephemeral nix shell.',
            filename: 'nixos-install.sh',
            language: 'bash',
            code: `# --- Option A: Ephemeral nix shell (quick test with Vulkan support) ---
unzip -o llamero.zip -d ~
cd ~/llamero

nix shell nixpkgs#nodejs_22 nixpkgs#python3 \\
  --impure --expr 'let pkgs = import <nixpkgs> {}; in pkgs.llama-cpp.override { vulkanSupport = true; }' \\
  --command bash -c '
    npm install --omit=dev
    printf "PORT=3000\\nLLAMAD_HOST=127.0.0.1\\nLLAMA_SERVER_BIN=%s\\nMODELS_DIR=./models\\n" "$(which llama-server)" > .env
    npm start
  '

# --- Option B: Declarative configuration.nix snippet ---
# { pkgs, ... }: {
#   hardware.graphics.enable = true;
#   environment.systemPackages = with pkgs; [
#     nodejs_22
#     python3
#     git
#     (llama-cpp.override {
#       vulkanSupport = true;   # or cudaSupport = true; / rocmSupport = true;
#     })
#   ];
# }`,
            notes: [
              'For NVIDIA CUDA on NixOS, enable nixpkgs.config.allowUnfree = true and override llama-cpp with cudaSupport = true alongside hardware.nvidia settings.',
              'For Electron desktop mode (npm run desktop) on NixOS, launch via steam-run or pkgs.electron so dynamically linked desktop libraries resolve cleanly.',
            ],
          },
        ],
      },
      {
        type: 'heading',
        text: 'Running From Source (Git Checkout)',
      },
      {
        type: 'code',
        language: 'bash',
        filename: 'terminal',
        text: `npm install
npm run build

# Start web server + OpenAI proxy on http://127.0.0.1:3000
npm run dev

# Or launch the standalone offline Electron desktop GUI
npm install --save-dev electron
npm run desktop`,
      },
      {
        type: 'heading',
        text: 'Prerequisites',
      },
      {
        type: 'list',
        items: [
          'Node.js 20 or newer (npm or bun for dependency installation).',
          'A compiled llama-server binary (built via the platform commands above, Homebrew, Nixpkgs, or setup-fedora45.sh).',
          'Python 3.10+ if enabling the bundled Python MCP servers (code-safety-scan, device-onboarding, manufacturing, system-skills).',
          'Optional HF_TOKEN in .env for gated Hugging Face GGUF repositories.',
        ],
      },
    ],
  },
  {
    id: 'models-yaml',
    index: '02',
    title: 'Model Registry (models.yaml)',
    summary:
      'Declare model aliases, GPU layer offload, KV-cache quantization, context windows, RoPE/YaRN scaling, and idle VRAM unloading in one versionable YAML file.',
    readTime: '6 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'models.yaml is the authoritative manifest read by Llamero’s lifecycle manager. Every alias under models maps directly to a deterministic llama-server command line, optional NUMA/CPU wrapper, and per-model keepAliveSec timer.',
      },
      {
        type: 'code',
        language: 'yaml',
        filename: 'models.yaml',
        text: `version: 1
listenHost: 127.0.0.1
upstreamPort: 8081
llamaServerBin: /home/user/.local/bin/llama-server
modelsDir: ./models
defaultKeepAliveSec: 300
healthCheckTimeoutMs: 120000
healthPollIntervalMs: 250
gracefulStopTimeoutMs: 5000
executionMode: auto

models:
  qwen2.5-coder-32b-q4:
    description: Local Q4_K_M coding model with 32k context and q8_0 KV cache
    source: local
    ggufPath: Qwen2.5-Coder-32B-Instruct-Q4_K_M.gguf
    architecture: Q4_K_M · Local GGUF
    capabilities: [chat, tools]
    keepAliveSec: 600
    wrapper:
      type: numactl-interleave
    llamaArgs:
      ngl: 99
      ctxSize: 32768
      batchSize: 2048
      ubatchSize: 512
      parallel: 1
      flashAttn: true
      cacheTypeK: q8_0
      cacheTypeV: q8_0
      jinja: true
      ropeScaling: none`,
      },
      {
        type: 'heading',
        text: 'Key Runtime Parameters',
      },
      {
        type: 'table',
        headers: ['Field', 'Values / Type', 'Behavior'],
        rows: [
          ['executionMode', 'auto | live | harness', 'Runs real llama-server when found, or falls back cleanly to harness mode when absent.'],
          ['defaultKeepAliveSec', 'seconds (default 300)', 'Idle timeout after the last completed request before SIGTERM unloads VRAM.'],
          ['wrapper.type', 'none | numactl-interleave | taskset', 'Wraps llama-server for multi-socket NUMA interleaving or explicit core pinning.'],
          ['llamaArgs.ngl', 'number | auto | all', 'Number of transformer layers offloaded to GPU VRAM (-ngl).'],
          ['cacheTypeK / V', 'f16 | bf16 | q8_0 | q4_0 | q5_0', 'Quantizes KV cache to fit larger coding contexts inside constrained VRAM.'],
          ['overrideTensors', 'string[]', 'Passes -ot rules to offload MoE expert tensors selectively to CPU RAM.'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Need to migrate your presets to standalone tooling? Llamero exports your live registry on demand via GET /api/config/export/llama-swap and GET /api/config/export/systemd.',
      },
    ],
  },
  {
    id: 'huggingface',
    index: '03',
    title: 'Hugging Face Hub & GGUF Security',
    summary:
      'Search Hugging Face Hub for GGUF repositories, inspect quantization sizes and VRAM fit, pull weights to disk, and run pre-load GGUF security scans.',
    readTime: '4 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'The built-in Hugging Face browser queries Hub GGUF repositories, detects split-shard GGUF files, estimates required VRAM against your host memory, and registers newly pulled weights into models.yaml automatically.',
      },
      {
        type: 'table',
        headers: ['Pull Method', 'Mechanism', 'Best Used For'],
        rows: [
          ['direct-http', 'Streams GGUF straight to modelsDir with live byte progress, cancel, and optional auto-scan', 'Self-contained offline model folders with pre-load GGUF security verification.'],
          ['huggingface-cli', 'Delegates download to host hf/huggingface-cli binary', 'Resumable multi-part transfers and HF transfer acceleration.'],
          ['hf-flag', 'Registers repo/quant for native llama-server -hf loading', 'Zero upfront copy; lets llama.cpp fetch directly into its own cache on first load.'],
        ],
      },
      {
        type: 'heading',
        text: 'Pre-Load GGUF Security Scanner',
      },
      {
        type: 'paragraph',
        text: 'Untrusted model weights can carry malformed GGUF headers, abusive metadata allocations, suspicious Jinja chat templates, or appended tail payloads. Llamero includes a built-in static GGUF inspector (available automatically after Hugging Face downloads and on demand in Model Config -> GGUF Security) that classifies files as Verified, Warning, or Blocked before llama-server loads them.',
      },
      {
        type: 'paragraph',
        text: 'Already have .gguf weights on disk? Point modelsDir to your existing folder—Llamero’s local scanner detects unregistered files, parses quantization tags, estimates VRAM, and lets you inspect and register them in one step.',
      },
    ],
  },
  {
    id: 'api-proxy',
    index: '04',
    title: 'OpenAI & Ollama API Proxy',
    summary:
      'Point any IDE plugin, CLI agent, or SDK at http://127.0.0.1:3000/v1 with automatic on-demand model swapping and zero buffering on SSE streams.',
    readTime: '5 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'When a client sends POST /v1/chat/completions with a model alias defined in models.yaml, Llamero checks whether that alias is already loaded on upstreamPort (default 8081). If another model is resident, it gracefully stops the previous process, starts the requested preset, waits for /health readiness, and pipes the SSE stream directly to the caller.',
      },
      {
        type: 'code',
        language: 'bash',
        filename: 'curl-example.sh',
        text: `# List local models.yaml presets + any connected remote OAuth providers
curl http://127.0.0.1:3000/v1/models

# Stream chat completions (triggers automatic swap if model is idle)
curl http://127.0.0.1:3000/v1/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "qwen2.5-coder-32b-q4",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Audit server.ts for unvalidated path joins." }
    ]
  }'`,
      },
      {
        type: 'heading',
        text: 'Proxy & Compatibility Endpoints',
      },
      {
        type: 'table',
        headers: ['Endpoint', 'Protocol', 'Notes'],
        rows: [
          ['GET /v1/models', 'OpenAI', 'Synthesizes all configured local GGUF presets + connected remote models with ctx_size and capabilities metadata.'],
          ['POST /v1/chat/completions', 'OpenAI', 'Auto-swaps local models or routes provider-prefixed aliases to OAuth providers. Sets X-Llamad-Swapped & X-Llamad-Swap-Ms headers.'],
          ['POST /v1/completions', 'OpenAI', 'Raw text completion proxy with passive tok/s telemetry extraction.'],
          ['POST /v1/embeddings', 'OpenAI', 'Forwards embedding requests to presets with embeddings: true.'],
          ['GET /api/tags & /api/ps', 'Ollama Shim', 'Exposes installed GGUF presets and currently loaded VRAM process + expiration timestamp for Ollama-aware tools.'],
        ],
      },
    ],
  },
  {
    id: 'workspace-modes',
    index: '05',
    title: 'Agent Workspace, Personas & Governance',
    summary:
      'Plan and Build workflows, Mission Control multi-session management, live browser preview, 17 specialist Personas, inline diff comments, and granular tool approvals.',
    readTime: '6 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'Llamero’s built-in Workspace pairs your local (or optional OAuth remote) models with 10 deterministic workspace tools, live git diff tracking, an integrated browser preview panel, Mission Control for parallel sessions, and persistent reviewable artifacts (Task Checklist, Implementation Plan, and Walkthrough).',
      },
      {
        type: 'heading',
        text: 'Plan vs. Build Execution Loop',
      },
      {
        type: 'list',
        items: [
          'Plan Mode restricts the agent to read-only inspection (list-files, read-file, search-files, use-skill) and artifact drafting (save-implementation-plan, update-task-list).',
          'Reviewers attach anchored comments directly to plan sections or git diffs and trigger either Plan Revision or Approve & Build.',
          'Build Mode unlocks write-file, patch-file, and run-command subject to your configured permission matrix (allow, ask, deny) and terminal policy (off, auto, turbo).',
          'Every session tracks exact or estimated context token usage and supports one-click context compaction (/api/sessions/:id/compact) plus AGENTS.md scaffolding.',
        ],
      },
      {
        type: 'heading',
        text: '17 Built-In Specialist Personas (+ Custom Personas)',
      },
      {
        type: 'paragraph',
        text: 'Refine either Plan or Build mode on the fly with Shift+Tab or the Tooling -> Personas tab. Llamero ships with 17 domain-tuned system-prompt personas spanning software, systems, hardware, science, security, and strategy—including Explore, Reviewer, LowLevel, SysAdmin, NetAdmin, CompEngineer, FabEngineer, Phreak, Physicist, Paranoid, Skeptic, FreeThinker, Tutor, GameDev, AudioEngineer, ArtDirector, and CEO—and lets you author custom personas pinned to specific model aliases.',
      },
      {
        type: 'heading',
        text: 'Built-In Workspace Tools',
      },
      {
        type: 'table',
        headers: ['Tool', 'Modes', 'Permission Action', 'Purpose'],
        rows: [
          ['list-files / read-file / search-files', 'plan, build', 'read', 'Inspect directory trees, file contents, and workspace text matches.'],
          ['use-skill', 'plan, build', 'read', 'Load full SKILL.md instructions from ./extensions/plugins on demand.'],
          ['write-file / patch-file', 'build', 'edit', 'Create files or apply exact snippet replacements with live diff preview.'],
          ['run-command', 'build', 'shell', 'Execute workspace shell commands governed by terminal policy and rules.'],
          ['save-implementation-plan / save-walkthrough / update-task-list', 'plan, build', 'none', 'Maintain reviewable markdown plans, walkthrough summaries, and task status.'],
        ],
      },
    ],
  },
  {
    id: 'extensions',
    index: '06',
    title: 'Extensions, MCP & Skills',
    summary:
      'Extend Llamero with zero boilerplate using llamero.jsonc and three drop-in directories: extensions/mcps, extensions/tools, and extensions/plugins.',
    readTime: '5 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'llamero.jsonc is the single source of truth for Model Context Protocol (MCP) servers and disabled tool lists. Comments are supported natively. Local stdio servers and remote HTTP/OAuth 2.1 servers coexist cleanly in the same manifest.',
      },
      {
        type: 'code',
        language: 'jsonc',
        filename: 'llamero.jsonc',
        text: `{
  "mcp": {
    "servers": {
      "code-safety-scan": {
        "type": "local",
        "command": ["python3", "./extensions/mcps/code-safety-scan/mcp_server.py"],
        "enabled": true
      },
      "gitlab": {
        "type": "remote",
        "url": "https://gitlab.com/api/v4/mcp",
        "enabled": true
      }
    }
  },
  "disabledTools": []
}`,
      },
      {
        type: 'heading',
        text: 'Drop-In Extension Directories',
      },
      {
        type: 'table',
        headers: ['Directory', 'Format', 'Discovery'],
        rows: [
          ['./extensions/mcps/', 'Local stdio MCP servers (Python, Node, binaries)', 'Referenced in llamero.jsonc; supports per-server startup, catalog, and execution timeouts.'],
          ['./extensions/tools/', 'Executable .sh, .py, or .js scripts', 'Auto-discovered on startup or Rescan Extensions; invocable directly by agents as custom tools.'],
          ['./extensions/plugins/', 'Folders containing SKILL.md or standalone .md prompt plugins', 'Exposed as slash commands and on-demand skills via use-skill (49 bundled out of the box).'],
        ],
      },
    ],
  },
  {
    id: 'desktop-systemd',
    index: '07',
    title: 'Desktop App & systemd Deployment',
    summary:
      'Run Llamero as an offline native desktop application or as a persistent systemd --user background service.',
    readTime: '3 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'Llamero ships with an Electron desktop shell (desktop/main.mjs + desktop/launch.mjs) that spawns the local server cleanly, binds to loopback, and integrates with GNOME and KDE application menus via desktop/install-fedora-desktop.sh.',
      },
      {
        type: 'code',
        language: 'ini',
        filename: '~/.config/systemd/user/llamero.service',
        text: `[Unit]
Description=Llamero — Local Coding Agent Harness & llama.cpp Model Daemon
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/user/llamero
Environment=NODE_ENV=production
Environment=PORT=3000
Environment=LLAMAD_HOST=127.0.0.1
Environment=LLAMA_SERVER_BIN=/home/user/.local/bin/llama-server
Environment=MODELS_DIR=/home/user/llamero/models
ExecStart=/usr/bin/node /home/user/llamero/server.mjs
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target`,
      },
      {
        type: 'heading',
        text: 'Environment Variables (.env)',
      },
      {
        type: 'table',
        headers: ['Variable', 'Default', 'Description'],
        rows: [
          ['PORT', '3000', 'HTTP port for the Studio UI, Control Plane API, and OpenAI/Ollama proxy.'],
          ['LLAMAD_HOST', '127.0.0.1', 'Bind address (loopback by default for workstation privacy; 0.0.0.0 for LAN).'],
          ['LLAMA_SERVER_BIN', 'llama-server', 'Absolute path or binary name for compiled llama-server.'],
          ['MODELS_DIR', './models', 'Directory scanned for local .gguf files and destination for Hugging Face pulls.'],
          ['HF_TOKEN', '(empty)', 'Optional Hugging Face access token for gated model repositories.'],
          ['ROCM_PATH', '(unset)', 'Optional custom ROCm stack root (e.g. /opt/rocm-5.7) synced automatically by setup-fedora45.sh.'],
        ],
      },
    ],
  },
  {
    id: 'private-networking',
    index: '08',
    title: 'Private Networking (WireGuard, Tor & VPN)',
    summary:
      'Keep your workstation off the public internet while accessing your local GPU Studio and OpenAI proxy securely from laptops or phones.',
    readTime: '4 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'By default, Llamero binds strictly to 127.0.0.1 so nothing on your LAN or the internet can probe your daemon. When you want to reach your home GPU box while traveling—or route outbound Hugging Face weight downloads through privacy infrastructure—Settings -> Network & Tunnels provides built-in encrypted tunnel management.',
      },
      {
        type: 'table',
        headers: ['Transport', 'Capabilities', 'Use Case'],
        rows: [
          ['WireGuard', 'Generates peer keypairs, client configs, and scannable QR codes; manages authorized remote peers', 'Low-latency private access to Llamero Studio and /v1 API from phones and laptops.'],
          ['Tor', 'Manages Tor hidden service / bridge profiles and optional Hugging Face GGUF pull routing', 'Zero-port-forwarding access and privacy-preserving model pulls.'],
          ['VPN Profiles', 'Imports and switches system VPN profiles with route verification', 'Routing outbound model pulls or remote tool calls over a designated VPN exit.'],
        ],
      },
    ],
  },
];

export const CONTROL_PLANE_ENDPOINTS = [
  { method: 'GET', path: '/v1/models', area: 'Proxy', description: 'List configured local GGUF presets and connected OAuth provider models.' },
  { method: 'POST', path: '/v1/chat/completions', area: 'Proxy', description: 'OpenAI streaming/non-streaming chat proxy with automatic model hot-swap.' },
  { method: 'GET', path: '/api/tags · /api/ps', area: 'Ollama Shim', description: 'Ollama-compatible model catalog and active VRAM process inspection.' },
  { method: 'GET', path: '/api/events', area: 'Telemetry SSE', description: 'Live Server-Sent Events stream for status, GPU/RAM telemetry, logs, pulls, and agent deltas.' },
  { method: 'POST', path: '/api/lifecycle/load | unload', area: 'Daemon', description: 'Explicitly load a model alias onto upstreamPort or immediately free VRAM.' },
  { method: 'GET', path: '/api/local-ggufs', area: 'Registry', description: 'Scan modelsDir for local .gguf weights, quant tags, and VRAM estimates.' },
  { method: 'POST', path: '/api/hf/pull', area: 'Hugging Face', description: 'Start a tracked GGUF download or -hf registration job with live byte telemetry and optional security scan.' },
  { method: 'POST', path: '/api/security/gguf/scan', area: 'GGUF Security', description: 'Statically inspect GGUF headers, metadata bounds, Jinja chat templates, and file tails prior to load.' },
  { method: 'POST', path: '/api/runtime/backend/rebuild', area: 'Compute', description: 'Recompile llama-server in place for Vulkan, CUDA, ROCm, SYCL, Metal, or CPU.' },
  { method: 'POST', path: '/api/sessions', area: 'Workspace', description: 'Create, stream, compact, switch Personas, approve plans, and resolve tool approvals for coding sessions.' },
  { method: 'POST', path: '/api/mcp/:id/connect', area: 'Extensions', description: 'Start stdio or OAuth-authenticated HTTP MCP servers and catalog their tools.' },
  { method: 'GET', path: '/api/network/*', area: 'Tunnels', description: 'Manage WireGuard peers & QR configs, Tor bridges, and VPN routing profiles.' },
  { method: 'GET', path: '/api/config/export/llama-swap', area: 'Export', description: 'Export models.yaml presets into llama-swap YAML or systemd unit format.' },
];
