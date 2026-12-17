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
    title: 'Bare-Metal Sovereignty',
    summary:
      'Compile directly for your silicon, bind to loopback by default, and keep weights, prompts, and context strictly on hardware you own.',
    detail:
      'The Fedora 45 installer probes your PCI bus, Vulkan ICDs, CUDA toolchain, ROCm stacks, and SYCL drivers—then builds llama-server natively with RPATH isolation so backend libraries never clash. Idle VRAM unloads automatically when sessions pause, returning your GPU to graphics or another workload without manual babysitting.',
  },
  {
    index: '03',
    title: 'Deterministic Tools First, Models Second',
    summary:
      'Language models propose and reason; deterministic binaries scan, hash, diff, lint, and verify.',
    detail:
      'Across the bundled extensions suite, static code safety scanners, plugin frontmatter validators, git diff engines, and manufacturing compute modules execute deterministically before a claim is accepted. When a measurement does not exist, Llamero doctrine requires labeling it unknown rather than fabricating confidence.',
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
      'Go from a fresh Linux workstation or source checkout to a running llama.cpp daemon, OpenAI proxy, and local coding workspace.',
    readTime: '4 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'Llamero runs as a single Node.js 20+ server (port 3000 by default) that supervises local llama-server child processes, serves the web studio, exposes an OpenAI- and Ollama-compatible inference proxy, and optionally launches inside an offline Electron desktop window.',
      },
      {
        type: 'heading',
        text: 'Automated Fedora 45 / Linux GPU Setup',
      },
      {
        type: 'paragraph',
        text: 'The bundled setup-fedora45.sh script probes your GPUs and drivers, scrubs stale llama.cpp shared libraries to avoid backend symbol clashes, compiles llama-server and llama-cli from ggml-org/llama.cpp, configures .env and models.yaml, and installs a GNOME/KDE desktop launcher.',
      },
      {
        type: 'code',
        language: 'bash',
        filename: 'terminal',
        text: `unzip -o llamero.zip -d ~
cd ~/llamero
chmod +x setup-fedora45.sh

# Inspect detected GPU hardware and selected backend without changing anything
./setup-fedora45.sh --detect-only

# Full install with automatic GPU detection + desktop launcher
./setup-fedora45.sh

# Optional: also install and enable the systemd --user background service
./setup-fedora45.sh --with-systemd`,
      },
      {
        type: 'heading',
        text: 'Running From Source (Any OS with Node 20+)',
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
          'A compiled llama-server binary (built automatically by setup-fedora45.sh or compiled via llama.cpp CMake).',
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
    title: 'Hugging Face GGUF Pulling',
    summary:
      'Search Hugging Face Hub for GGUF repositories, inspect quantization sizes and VRAM estimates, and stream weights directly into modelsDir.',
    readTime: '3 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'The built-in Hugging Face browser queries Hub GGUF repositories, detects split-shard GGUF files, estimates required VRAM against your host memory, and registers newly pulled weights into models.yaml automatically.',
      },
      {
        type: 'table',
        headers: ['Pull Method', 'Mechanism', 'Best Used For'],
        rows: [
          ['hf-flag', 'Registers repo/quant for native llama-server -hf loading', 'Zero upfront copy; lets llama.cpp manage its own cache.'],
          ['direct-http', 'Streams GGUF straight to modelsDir with live byte progress & cancel', 'Self-contained offline model folders with explicit local paths.'],
          ['huggingface-cli', 'Delegates download to host hf/huggingface-cli binary', 'Resumable multi-part transfers and HF transfer acceleration.'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Already have .gguf weights on disk? Point modelsDir to your existing folder—Llamero’s local scanner detects unregistered files, parses quantization tags, suggests clean aliases, and registers them in one step.',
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
    title: 'Agent Workspace & Governance',
    summary:
      'Structured Plan and Build workflows, inline diff and artifact comments, AGENTS.md memory, and granular tool approvals.',
    readTime: '5 min read',
    blocks: [
      {
        type: 'paragraph',
        text: 'Llamero’s built-in Workspace pairs your local models with 10 deterministic workspace tools, live git diff tracking, and persistent session artifacts (Task Checklist, Implementation Plan, and Summary Walkthrough).',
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
];

export const CONTROL_PLANE_ENDPOINTS = [
  { method: 'GET', path: '/v1/models', area: 'Proxy', description: 'List configured local GGUF presets and connected OAuth provider models.' },
  { method: 'POST', path: '/v1/chat/completions', area: 'Proxy', description: 'OpenAI streaming/non-streaming chat proxy with automatic model hot-swap.' },
  { method: 'GET', path: '/api/tags · /api/ps', area: 'Ollama Shim', description: 'Ollama-compatible model catalog and active VRAM process inspection.' },
  { method: 'GET', path: '/api/events', area: 'Telemetry SSE', description: 'Live Server-Sent Events stream for status, GPU/RAM telemetry, logs, pulls, and agent deltas.' },
  { method: 'POST', path: '/api/lifecycle/load | unload', area: 'Daemon', description: 'Explicitly load a model alias onto upstreamPort or immediately free VRAM.' },
  { method: 'GET', path: '/api/local-ggufs', area: 'Registry', description: 'Scan modelsDir for local .gguf weights, quant tags, and VRAM estimates.' },
  { method: 'POST', path: '/api/hf/pull', area: 'Hugging Face', description: 'Start a tracked GGUF download or -hf registration job with live byte telemetry.' },
  { method: 'POST', path: '/api/runtime/backend/rebuild', area: 'Compute', description: 'Recompile llama-server in place for Vulkan, CUDA, ROCm, SYCL, Metal, or CPU.' },
  { method: 'POST', path: '/api/sessions', area: 'Workspace', description: 'Create, stream, compact, approve plans, and resolve tool approvals for coding sessions.' },
  { method: 'POST', path: '/api/mcp/:id/connect', area: 'Extensions', description: 'Start stdio or OAuth-authenticated HTTP MCP servers and catalog their tools.' },
  { method: 'GET', path: '/api/config/export/llama-swap', area: 'Export', description: 'Export models.yaml presets into llama-swap YAML or systemd unit format.' },
];
