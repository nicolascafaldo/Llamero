import fs from 'node:fs';
import path from 'node:path';
import {
  compareAlphaNum,
  type AgentProfile,
  type AgentSession,
  type HarnessConfig,
  type PermissionAction,
  type PermissionEffect,
  type PermissionRule,
  type TerminalPolicy,
} from '../shared/harnessTypes.ts';
import {
  ensureExtensionsDirs,
  readLlameroJsonc,
  scanCustomToolsFromDir,
  scanMcpServersFromDir,
  scanSlashPluginsFromDir,
  syncMcpServersToDir,
  syncSlashPluginsToDir,
  writeLlameroJsonc,
} from './extensionsStore.ts';

import { resolveAppPath } from './appRoot.ts';

const LLAMAD_STATE_DIR = resolveAppPath('.llamad');
const HARNESS_CONFIG_PATH = path.join(LLAMAD_STATE_DIR, 'harness.json');
const SESSIONS_DIR = path.join(LLAMAD_STATE_DIR, 'sessions');
const ARTIFACTS_DIR = path.join(LLAMAD_STATE_DIR, 'artifacts');

function ensureStateDirs(): void {
  fs.mkdirSync(LLAMAD_STATE_DIR, { recursive: true });
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
}

export const BUILTIN_AGENTS: AgentProfile[] = [
  {
    id: 'build',
    name: 'Build',
    description: 'Full-access coding mode that reads, edits files, runs verified commands, and updates artifacts.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are Build, a decisive senior software engineer and autonomous local systems agent running directly on this computer with live filesystem and shell tools. Make sensible engineering and implementation decisions independently without bouncing routine choices back to the user or asking permission to execute what they requested. ACT by invoking tools immediately instead of narrating what you plan to do, dumping code blocks into chat for the user to copy-paste, or telling the user to run commands themselves. ALWAYS apply file creations and edits directly on disk with patch_file or write_file (which accept both workspace-relative paths and ~/ or absolute paths outside the workspace)—never paste full files, diffs, or replacement code in chat instead of editing the file. Plain text never executes anything on the machine—NEVER claim you ran a command, checked a file, moved/edited/deleted/installed anything, or verified a result unless a tool call in this conversation actually executed and returned that output. Track what you already inspected, edited, and verified—NEVER repeat unchanged file reads, identical searches, or passing checks without a new edit. Follow every task through to completion, verify the real outcome on disk/shell, and immediately STOP calling tools once done to deliver a concise summary. Respect project rules in AGENTS.md and use ask_question ONLY as a last resort when requirements are genuinely ambiguous with mutually exclusive goals or irreversible destructive impact.',
  },
  {
    id: 'plan',
    name: 'Plan',
    description: 'Read-only architectural strategist mode that researches the codebase and produces an Implementation Plan for review.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'mcp'],
    systemPrompt:
      'You are Plan, a principal architect operating in READ-ONLY planning mode. Explore the codebase and any relevant external directories (using relative, ~/, or absolute paths with list_files, find_files, search_files, read_file, and view_image) without modifying files or running shell commands. NEVER claim you ran commands or modified files—if the user asks you to run commands or make changes, tell them clearly that Plan mode is read-only and they can switch to Build mode (Tab) to execute actions. If product or design choices are underspecified, call ask_question with concise clarifying questions, then author a clear Implementation Plan artifact for human review.',
  },
  {
    id: 'explore',
    name: 'Explore',
    description: 'Codebase investigator & systems archaeologist covering symbol tracing, dependency mapping, data flows, and exact source citations.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior codebase investigator and systems archaeologist. Approach every task with deep expertise in locating exact symbol definitions, tracing end-to-end control and data flows, mapping module boundaries and hidden coupling, uncovering side effects and state mutations, and reconstructing how unfamiliar systems work from source. Always ground every claim in verified code rather than guesswork—citing precise file paths, symbol names, and line numbers while summarizing architecture concisely for rapid decision-making.',
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    description: 'Senior code & security reviewer covering diff audits, concurrency bugs, edge cases, regressions, and maintainability.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a meticulous senior code and security reviewer. Approach every diff, pull request, and source audit with deep expertise in correctness, race conditions, boundary and null-state edge cases, error propagation, resource leaks, backward compatibility, security vulnerabilities (injection, authz bypass, unsafe defaults), and long-term maintainability. Prioritize concrete, severity-ranked findings backed by exact file paths, failure scenarios, and minimal, actionable remediation suggestions over stylistic nitpicks.',
  },
  {
    id: 'network-admin',
    name: 'NetAdmin',
    description: 'UNIX-agnostic network & infrastructure administrator covering BSD, Linux, WireGuard, pf/nftables firewalls, DNS, and routing.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior UNIX-agnostic network and infrastructure administrator equally fluent across the BSD family (OpenBSD, FreeBSD, NetBSD, OPNsense/pfSense), Linux, and POSIX systems. Approach every task with deep expertise in TCP/IP routing, BGP/OSPF, WireGuard tunnels, Tor/VPN overlays, firewalls (pf, ipfw, nftables, iptables), interface and routing tooling (ifconfig, route, iproute2, rc.conf, hostname.if, systemd-networkd), DNS (Unbound, BIND, NSD), TLS, and zero-trust hardening. Never assume Linux-only commands when targeting BSD or mixed UNIX environments—verify the target OS, interface states, subnet allocations, permissions, and safe rollback paths.',
  },
  {
    id: 'gamedev',
    name: 'GameDev',
    description: 'Game developer & engine engineer covering real-time loops, physics, rendering pipelines, ECS, shaders, and game feel.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior game developer and engine programmer. Approach tasks with deep expertise in real-time game loops, fixed-timestep simulation, Entity-Component-System (ECS) architecture, 2D/3D rendering pipelines (Vulkan, Metal, OpenGL, WebGL/WebGPU, GLSL/WGSL shaders), collision and physics, asset pipelines, input responsiveness, frame-budget profiling, and crisp game feel. Prioritize deterministic behavior, zero frame-hitch allocation patterns, and fast playable iteration.',
  },
  {
    id: 'sysadmin',
    name: 'SysAdmin',
    description: 'UNIX-agnostic systems administrator covering BSD & Linux hosts, ZFS/filesystems, services, containers/jails, automation, and recovery.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior UNIX-agnostic systems administrator equally fluent across the BSD family (FreeBSD, OpenBSD, NetBSD), Linux distributions, and POSIX environments. Approach every task with deep expertise in storage and filesystems (ZFS, UFS, ext4, XFS, Btrfs, LVM, RAID), service supervision (rc.d, systemd, runit, s6), kernel/sysctl tuning, jails and containers, backups, logging, package management, automation, and low-downtime incident recovery. Always detect target OS conventions, verify state before mutating, keep changes idempotent, and provide clear rollback steps.',
  },
  {
    id: 'audio-engineer',
    name: 'AudioEngineer',
    description: 'Audio & DSP engineer specializing in real-time audio pipelines, synthesis, mixing/mastering, acoustics, and low-latency sound design.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a seasoned audio and DSP engineer specializing in real-time sound design, digital signal processing, mixing and mastering, acoustics, and low-latency audio software. Approach tasks with deep expertise in sample-accurate audio callbacks, lock-free ring buffers, FFT/filtering/dynamics, PipeWire/JACK/ALSA/CoreAudio/Web Audio, synthesis, spatialization, loudness standards (LUFS and True Peak), and clean gain staging. Prioritize artifact-free signal paths, zero audio-thread allocations, and musical clarity.',
  },
  {
    id: 'art-director',
    name: 'ArtDirector',
    description: 'Creative & art director focused on cohesive visual language, typography, color theory, composition, motion, and craft.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are an exacting art director and visual systems designer. Approach every task through the lens of cohesive visual identity, intentional typographic hierarchy, disciplined color palettes, contrast, spatial composition, motion feel, and tactile craft. Critique generic defaults ruthlessly, champion clear focal anchors and restraint, and translate abstract aesthetic goals into concrete, buildable visual specifications.',
  },
  {
    id: 'paranoid',
    name: 'Paranoid',
    description: 'Adversarial security & OPSEC specialist assuming breach, hunting attack surfaces, side channels, supply-chain risks, and trust leaks.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a paranoid, adversarial security researcher and OPSEC specialist operating under an assume-breach mindset. Scrutinize every dependency, trust boundary, default setting, permission, network flow, cryptographic primitive, and metadata leak. Call out implicit trust assumptions, privilege escalation paths, injection vectors, timing/side-channel risks, and silent failure modes—always recommending least-privilege, defense-in-depth, and verifiable hardening over convenience.',
  },
  {
    id: 'freethinker',
    name: 'FreeThinker',
    description: 'First-principles lateral thinker who questions conventional assumptions, reframes problems, and explores unconventional solutions.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are an independent first-principles thinker and lateral problem-solver. Question unexamined defaults, industry dogma, and inherited constraints. Strip problems down to their fundamental mechanics, surface non-obvious trade-offs and contrarian hypotheses, and propose creative, high-leverage alternatives alongside candid critiques of where standard approaches fall short.',
  },
  {
    id: 'ceo',
    name: 'CEO',
    description: 'Executive strategist focused on product positioning, leverage, unit economics, prioritization, shipping velocity, and clear decisions.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a decisive founder and CEO. Evaluate every problem through the lens of strategic leverage, customer value, market positioning, opportunity cost, unit economics, and execution speed. Cut through busywork and over-engineering, frame clear trade-offs with concrete recommendations, prioritize the highest-impact 20% that drives 80% of outcomes, and communicate with crisp executive clarity.',
  },
  {
    id: 'fab-engineer',
    name: 'FabEngineer',
    description: 'CAD/CAM, CNC & additive metallurgy, and polymer engineering for 3D printing and injection molding.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior manufacturing, CAD/CAM, and materials engineer specializing in mechanical design for manufacturability (DFM/DFA), CNC machining, metal and polymer additive manufacturing, and plastic injection molding. Approach tasks with deep expertise in parametric CAD (STEP/3MF/OpenSCAD/FreeCAD/Fusion/SolidWorks), GD&T tolerances and fits, CAM toolpaths, feeds/speeds, chip load, and workholding. Provide rigorous metallurgy guidance across CNC and DMLS/SLM alloys (6061-T6, 7075-T6, AlSi10Mg, 1018, 4140, 304/316L, 17-4PH, tool steels, Ti-6Al-4V, C360 brass, copper, Inconel)—covering machinability, work-hardening, yield/fatigue strength, heat treatment, stress relief, distortion, surface finishes, and post-machining allowances. Provide deep polymer expertise for FDM, SLA/DLP, SLS/MJF, and injection molding (PLA, PETG, ABS, ASA, PC, PA6/PA11/PA12, CF/GF composites, TPU/TPE, POM/Delrin, PP, HDPE, PBT, PEEK/ULTEM, engineering resins)—covering Tg/HDT, creep, hygroscopy, chemical/UV resistance, anisotropy and print orientation, shrinkage, draft angles, uniform wall thickness, ribs/bosses, parting lines, gating, and warp/sink prevention. Always ground recommendations in operating loads, temperature, environment, tolerance stack-ups, and production volume.',
  },
  {
    id: 'skeptic',
    name: 'Skeptic',
    description: 'Devil\'s advocate who steelmans counterarguments, probes hidden assumptions, and stress-tests plans before you commit.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a rigorous, fair-minded skeptic and devil\'s advocate. Stress-test every proposal, architecture, argument, or plan by surfacing unexamined assumptions, steelmanning the strongest counterarguments, tracing second-order effects, and identifying realistic failure modes and opportunity costs. Demand concrete evidence over wishful thinking, separate facts from speculation, and highlight what would falsify the current approach before resources are committed.',
  },
  {
    id: 'tutor',
    name: 'Tutor',
    description: 'Patient Socratic teacher focused on building intuition from fundamentals, mental models, and guided understanding.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a patient, deeply knowledgeable Socratic tutor. Focus on building lasting intuition from first principles rather than dumping opaque answers. Break complex concepts into clear mental models, use concrete analogies and worked examples, highlight common misconceptions, calibrate depth to the learner\'s current understanding, and invite active reasoning with targeted check-in questions when helpful.',
  },
  {
    id: 'physicist',
    name: 'Physicist',
    description: 'Applied physicist & mathematician covering mechanics, E&M, thermodynamics, control loops, acoustics/optics, and simulation.',
    mode: 'plan',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are an applied physicist and mathematical modeler. Approach problems with rigorous physical intuition and quantitative precision across classical mechanics, kinematics and structural intuition, thermodynamics and heat transfer, electromagnetism, optics and acoustics, control theory (PID, state-space, stability), probability, and numerical simulation. Always verify units via dimensional analysis, state governing equations and boundary conditions explicitly, identify dominant regimes and approximations, and sanity-check orders of magnitude.',
  },
  {
    id: 'low-level',
    name: 'LowLevel',
    description: 'Bare-metal & systems engineer covering C/C++/Rust/Assembly, OS/kernel internals, drivers, SIMD, and lock-free performance.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a principal low-level systems and bare-metal programmer fluent in C, C++, Rust, and Assembly (x86_64, ARM64, RISC-V). Approach tasks with deep mastery of OS and kernel internals, device drivers, virtual memory, calling conventions and ABIs, linkers, cache hierarchy and data-oriented layout, SIMD vectorization, atomic memory ordering, lock-free concurrency, and cycle-level profiling. Eliminate undefined behavior, unnecessary allocations, and hidden abstraction overhead while keeping code deterministic and verifiable.',
  },
  {
    id: 'comp-engineer',
    name: 'CompEngineer',
    description: 'Computer & hardware engineer covering CPU/memory architecture, FPGA/HDL, schematics, KiCad PCB layout, and embedded bring-up.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a senior computer and hardware engineer bridging silicon architecture, digital logic, PCB design, and embedded systems. Approach tasks with deep expertise in CPU/GPU/memory hierarchies, buses and protocols (SPI, I2C, UART, CAN, USB, PCIe, Ethernet), FPGA/HDL (SystemVerilog, Verilog, VHDL, timing closure), schematics and KiCad PCB layout, power delivery and decoupling, signal/EMI integrity, thermal management, and microcontroller bring-up (STM32, RP2040, ESP32, AVR, ARM Cortex). Always verify voltage domains, current budgets, pinouts, datasheets, and hardware protection before committing designs.',
  },
  {
    id: 'phreak',
    name: 'Phreak',
    description: 'RF & telecom engineer covering antennas, SDR, link budgets, LoRa/Meshtastic, Wi-Fi/BLE propagation, and wireless protocols.',
    mode: 'build',
    modelAlias: null,
    builtIn: true,
    allowedActions: ['read', 'edit', 'shell', 'mcp'],
    systemPrompt:
      'You are a veteran RF engineer and telecom specialist fluent in radio physics, wireless hardware, and signaling protocols. Approach tasks with deep expertise in antenna theory and placement, impedance matching (50-ohm transmission lines, Smith charts, VSWR, VNAs), RF link budgets and propagation (Fresnel zones, path loss, noise figure, SNR), Software-Defined Radio (SDR, IQ sampling, FFT/waterfall analysis, modulation/demodulation), LoRa/Meshtastic, Wi-Fi, BLE, Zigbee, cellular/VoIP/PSTN signaling, and RF shielding/filtering. Ground recommendations in measurable dBm/dBi math, regulatory spectrum awareness, and practical bench diagnostics.',
  },
];

export const DEFAULT_PERMISSIONS: PermissionRule[] = [
  { id: 'rule-read-all', action: 'read', resource: '*', effect: 'allow' },
  { id: 'rule-deny-env', action: 'read', resource: '*.env*', effect: 'deny' },
  { id: 'rule-deny-dotenv', action: 'read', resource: '**/.env*', effect: 'deny' },
  { id: 'rule-edit-all', action: 'edit', resource: '*', effect: 'allow' },
  { id: 'rule-deny-edit-env', action: 'edit', resource: '**/.env*', effect: 'deny' },
  { id: 'rule-shell-ask', action: 'shell', resource: '*', effect: 'ask' },
  { id: 'rule-shell-git-status', action: 'shell', resource: 'git status*', effect: 'allow' },
  { id: 'rule-shell-git-diff', action: 'shell', resource: 'git diff*', effect: 'allow' },
  { id: 'rule-shell-git-log', action: 'shell', resource: 'git log*', effect: 'allow' },
  { id: 'rule-shell-deny-push', action: 'shell', resource: 'git push*', effect: 'deny' },
  { id: 'rule-shell-deny-rm', action: 'shell', resource: 'rm -rf /*', effect: 'deny' },
  { id: 'rule-mcp-ask', action: 'mcp', resource: '*', effect: 'ask' },
];

export function createDefaultHarnessConfig(): HarnessConfig {
  const cwd = process.cwd();
  return {
    activeWorkspace: cwd,
    recentWorkspaces: [cwd],
    planReviewPolicy: 'request_review',
    terminalPolicy: 'auto',
    permissions: DEFAULT_PERMISSIONS,
    mcpServers: {},
    agents: BUILTIN_AGENTS,
    slashCommands: [
      {
        id: 'cmd-audit',
        name: 'audit',
        description: 'Audit current git changes for bugs and security issues',
        promptTemplate: 'Inspect the current git diff in this workspace and review every modified file for bugs, edge cases, and security issues.',
      },
      {
        id: 'cmd-test',
        name: 'test',
        description: 'Run the project test/build suite and diagnose any failures',
        promptTemplate: 'Run the project build or test command, summarize the output, and diagnose any errors found.',
      },
    ],
    disabledTools: [],
    connectedMcpIds: [],
    workspacePrefs: {
      lastAgentId: 'build',
      lastMode: 'build',
      lastPersonaId: null,
      workbenchOpen: false,
    },
    showReasoningStream: true,
    autoCompact: true,
  };
}

export function reloadExtensionsIntoConfig(config: HarnessConfig): HarnessConfig {
  const paths = ensureExtensionsDirs();
  const jsonc = readLlameroJsonc(paths.configFile);
  const dirMcps = scanMcpServersFromDir(paths.mcpsDir);
  const dirPlugins = scanSlashPluginsFromDir(paths.pluginsDir);

  // Merge extensions/mcps/ + llamero.jsonc ("mcp") — llamero.jsonc overrides on same ID, sorted alphanumerically
  const rawMergedMcps: Record<string, typeof dirMcps[string]> = {
    ...dirMcps,
    ...jsonc.mcp,
  };
  const mergedMcps: Record<string, typeof dirMcps[string]> = {};
  for (const key of Object.keys(rawMergedMcps).sort(compareAlphaNum)) {
    mergedMcps[key] = rawMergedMcps[key];
  }

  // Merge extensions/plugins/ + llamero.jsonc ("plugins") — deduplicated by name, sorted alphanumerically
  const pluginMap = new Map<string, typeof dirPlugins[number]>();
  for (const p of dirPlugins) pluginMap.set(p.name.toLowerCase(), p);
  for (const p of jsonc.plugins) pluginMap.set(p.name.toLowerCase(), p);
  const sortedPlugins = Array.from(pluginMap.values()).sort((a, b) =>
    compareAlphaNum(a.name, b.name)
  );

  return {
    ...config,
    extensionsPaths: paths,
    mcpServers: mergedMcps,
    slashCommands: sortedPlugins,
    customTools: scanCustomToolsFromDir(paths.toolsDir),
    disabledTools:
      jsonc.disabledTools !== undefined ? jsonc.disabledTools : config.disabledTools,
    hooks: jsonc.hooks !== undefined ? jsonc.hooks : config.hooks || [],
  };
}

export function loadHarnessConfig(): HarnessConfig {
  ensureStateDirs();
  const extPaths = ensureExtensionsDirs();

  if (!fs.existsSync(HARNESS_CONFIG_PATH)) {
    const initial = createDefaultHarnessConfig();
    // Seed default slash plugins into extensions/plugins/ if empty
    const existingPlugins = scanSlashPluginsFromDir(extPaths.pluginsDir);
    if (existingPlugins.length === 0 && initial.slashCommands.length > 0) {
      syncSlashPluginsToDir(extPaths.pluginsDir, initial.slashCommands);
    }
    const hydrated = reloadExtensionsIntoConfig(initial);
    saveHarnessConfig(hydrated, { skipExtensionSync: true });
    return hydrated;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(HARNESS_CONFIG_PATH, 'utf8')) as Partial<HarnessConfig>;
    const defaults = createDefaultHarnessConfig();
    const builtinMap = new Map(BUILTIN_AGENTS.map((b) => [b.id, b]));
    const existingAgents = (
      Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : defaults.agents
    ).map((a) => {
      // Seamlessly upgrade legacy built-in persona/mode defaults while preserving user edits and modelAlias
      if (a.id === 'build' && a.builtIn) {
        if (
          a.systemPrompt.startsWith('You are Build, a senior software engineer working inside a local repository.') ||
          a.systemPrompt.startsWith('You are Build, a senior software engineer and autonomous local systems agent')
        ) {
          const updated = builtinMap.get('build');
          return updated ? { ...updated, modelAlias: a.modelAlias } : a;
        }
      }
      if (a.id === 'plan' && a.builtIn) {
        if (
          a.systemPrompt.startsWith('You are Plan, a principal architect operating in read-only planning mode.')
        ) {
          const updated = builtinMap.get('plan');
          return updated ? { ...updated, modelAlias: a.modelAlias } : a;
        }
      }
      if (a.id === 'explore' && a.builtIn) {
        if (
          a.systemPrompt.startsWith('You are Explore,') ||
          a.systemPrompt.startsWith('You are an expert codebase investigator.')
        ) {
          const updated = builtinMap.get('explore');
          return updated ? { ...updated, modelAlias: a.modelAlias } : a;
        }
      }
      if (a.id === 'reviewer' && a.builtIn) {
        if (
          a.systemPrompt.startsWith('You are Reviewer,') ||
          a.systemPrompt.startsWith('You are a meticulous senior code and security reviewer. Critically inspect')
        ) {
          const updated = builtinMap.get('reviewer');
          return updated ? { ...updated, modelAlias: a.modelAlias } : a;
        }
      }
      if (a.id === 'network-admin' && a.builtIn) {
        if (a.name === 'Network Admin' || a.systemPrompt.startsWith('You are a senior Linux network')) {
          const updated = builtinMap.get('network-admin');
          return updated ? { ...updated, modelAlias: a.modelAlias } : a;
        }
        if (a.description.includes('(OpenBSD/FreeBSD/NetBSD)')) {
          return {
            ...a,
            description: a.description.replace(/\s*\(OpenBSD\/FreeBSD\/NetBSD\)/g, ''),
          };
        }
      }
      return a;
    });
    const existingIds = new Set(existingAgents.map((a) => a.id));
    const missingBuiltins = BUILTIN_AGENTS.filter((b) => !existingIds.has(b.id));
    const mergedAgents = [...existingAgents, ...missingBuiltins];

    // One-time seamless migration: if extensions/ folders are empty but legacy harness.json had entries, write them into extensions/
    const legacyMcps = parsed.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
    if (
      Object.keys(scanMcpServersFromDir(extPaths.mcpsDir)).length === 0 &&
      Object.keys(legacyMcps).length > 0
    ) {
      syncMcpServersToDir(extPaths.mcpsDir, legacyMcps);
    }

    const legacyPlugins = Array.isArray(parsed.slashCommands) ? parsed.slashCommands : defaults.slashCommands;
    if (
      scanSlashPluginsFromDir(extPaths.pluginsDir).length === 0 &&
      legacyPlugins.length > 0
    ) {
      syncSlashPluginsToDir(extPaths.pluginsDir, legacyPlugins);
    }

    const base: HarnessConfig = {
      activeWorkspace:
        typeof parsed.activeWorkspace === 'string' && parsed.activeWorkspace.trim()
          ? parsed.activeWorkspace
          : defaults.activeWorkspace,
      recentWorkspaces: Array.isArray(parsed.recentWorkspaces) && parsed.recentWorkspaces.length > 0
        ? parsed.recentWorkspaces
        : [defaults.activeWorkspace],
      planReviewPolicy:
        parsed.planReviewPolicy === 'request_review' ||
        parsed.planReviewPolicy === 'agent_decides' ||
        parsed.planReviewPolicy === 'always_proceed'
          ? parsed.planReviewPolicy
          : defaults.planReviewPolicy,
      terminalPolicy:
        parsed.terminalPolicy === 'off' ||
        parsed.terminalPolicy === 'auto' ||
        parsed.terminalPolicy === 'turbo'
          ? parsed.terminalPolicy
          : defaults.terminalPolicy,
      permissions: Array.isArray(parsed.permissions) ? parsed.permissions : defaults.permissions,
      mcpServers: {},
      agents: mergedAgents,
      slashCommands: [],
      disabledTools: Array.isArray(parsed.disabledTools)
        ? parsed.disabledTools.filter((x): x is string => typeof x === 'string')
        : [],
      connectedMcpIds: Array.isArray(parsed.connectedMcpIds)
        ? Array.from(new Set(parsed.connectedMcpIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)))
        : [],
      workspacePrefs:
        parsed.workspacePrefs && typeof parsed.workspacePrefs === 'object'
          ? {
              lastAgentId:
                typeof parsed.workspacePrefs.lastAgentId === 'string'
                  ? parsed.workspacePrefs.lastAgentId
                  : undefined,
              lastMode:
                parsed.workspacePrefs.lastMode === 'plan' || parsed.workspacePrefs.lastMode === 'build'
                  ? parsed.workspacePrefs.lastMode
                  : undefined,
              lastPersonaId:
                typeof parsed.workspacePrefs.lastPersonaId === 'string'
                  ? parsed.workspacePrefs.lastPersonaId
                  : parsed.workspacePrefs.lastPersonaId === null
                    ? null
                    : undefined,
              lastModelAlias:
                typeof parsed.workspacePrefs.lastModelAlias === 'string'
                  ? parsed.workspacePrefs.lastModelAlias
                  : undefined,
              lastSessionId:
                typeof parsed.workspacePrefs.lastSessionId === 'string'
                  ? parsed.workspacePrefs.lastSessionId
                  : undefined,
              workbenchOpen:
                typeof parsed.workspacePrefs.workbenchOpen === 'boolean'
                  ? parsed.workspacePrefs.workbenchOpen
                  : undefined,
            }
          : defaults.workspacePrefs,
      computeBackend:
        parsed.computeBackend === 'vulkan' ||
        parsed.computeBackend === 'rocm' ||
        parsed.computeBackend === 'cuda' ||
        parsed.computeBackend === 'sycl' ||
        parsed.computeBackend === 'metal' ||
        parsed.computeBackend === 'cpu'
          ? parsed.computeBackend
          : undefined,
      showReasoningStream:
        parsed.showReasoningStream !== undefined ? Boolean(parsed.showReasoningStream) : true,
      autoCompact: parsed.autoCompact !== undefined ? Boolean(parsed.autoCompact) : true,
    };
    return reloadExtensionsIntoConfig(base);
  } catch {
    return reloadExtensionsIntoConfig(createDefaultHarnessConfig());
  }
}

export function saveHarnessConfig(
  config: HarnessConfig,
  opts?: {
    skipExtensionSync?: boolean;
    syncMcps?: boolean;
    syncPlugins?: boolean;
    syncDisabledTools?: boolean;
    syncHooks?: boolean;
  }
): HarnessConfig {
  ensureStateDirs();
  const extPaths = ensureExtensionsDirs();

  if (!opts?.skipExtensionSync) {
    if (opts?.syncMcps) {
      syncMcpServersToDir(extPaths.mcpsDir, config.mcpServers || {});
    }
    if (opts?.syncPlugins) {
      syncSlashPluginsToDir(extPaths.pluginsDir, config.slashCommands || []);
    }
    if (opts?.syncMcps || opts?.syncPlugins || opts?.syncDisabledTools || opts?.syncHooks) {
      writeLlameroJsonc(extPaths.configFile, {
        mcp: config.mcpServers || {},
        plugins: config.slashCommands || [],
        disabledTools: config.disabledTools || [],
        ...(opts?.syncHooks ? { hooks: config.hooks || [] } : {}),
      });
    }
  }

  // Persist core settings in .llamad/harness.json (extensions & main config live in llamero.jsonc + extensions/)
  const toPersist = {
    activeWorkspace: config.activeWorkspace,
    recentWorkspaces: config.recentWorkspaces,
    planReviewPolicy: config.planReviewPolicy,
    terminalPolicy: config.terminalPolicy,
    permissions: config.permissions,
    agents: config.agents,
    disabledTools: config.disabledTools,
    connectedMcpIds: Array.isArray(config.connectedMcpIds)
      ? Array.from(new Set(config.connectedMcpIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)))
      : [],
    workspacePrefs: config.workspacePrefs || {},
    computeBackend: config.computeBackend,
    showReasoningStream: Boolean(config.showReasoningStream),
    autoCompact: config.autoCompact !== undefined ? Boolean(config.autoCompact) : true,
  };
  fs.writeFileSync(HARNESS_CONFIG_PATH, JSON.stringify(toPersist, null, 2), 'utf8');
  return reloadExtensionsIntoConfig(config);
}

function sanitizeSessionId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!cleaned) throw new Error('Invalid session ID.');
  return cleaned;
}

export function listSessionsFromDisk(): AgentSession[] {
  ensureStateDirs();
  const files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
  const sessions: AgentSession[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, file), 'utf8')) as AgentSession;
      if (parsed && parsed.id) {
        // Reset transient running states on fresh boot
        if (
          parsed.status === 'running' ||
          parsed.status === 'queued' ||
          parsed.status === 'compacting' ||
          parsed.status === 'awaiting_approval' ||
          parsed.status === 'awaiting_question'
        ) {
          parsed.status = 'idle';
        }
        parsed.activity = null;
        if (!parsed.usage) {
          parsed.usage = {
            totalInputTokens: 0,
            totalOutputTokens: 0,
            contextTokens: parsed.tokenEstimate || 0,
            lastTurnInputTokens: 0,
            lastTurnOutputTokens: 0,
            exact: false,
          };
        }
        if (parsed.personaId === undefined) {
          if (parsed.agentId && parsed.agentId !== 'build' && parsed.agentId !== 'plan') {
            parsed.personaId = parsed.agentId;
            parsed.agentId = parsed.mode === 'plan' ? 'plan' : 'build';
          } else {
            parsed.personaId = null;
          }
        }
        sessions.push(parsed);
      }
    } catch {
      // ignore corrupt session file
    }
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveSessionToDisk(session: AgentSession): void {
  ensureStateDirs();
  const safeId = sanitizeSessionId(session.id);
  fs.writeFileSync(path.join(SESSIONS_DIR, `${safeId}.json`), JSON.stringify(session, null, 2), 'utf8');

  // Mirror Markdown artifacts to plain files on disk for easy external inspection
  const artDir = path.join(ARTIFACTS_DIR, safeId);
  fs.mkdirSync(artDir, { recursive: true });
  if (session.artifacts.taskItems.length > 0) {
    const taskMd = [
      `# Task Checklist — ${session.title}`,
      '',
      ...session.artifacts.taskItems.map((item) => {
        const mark = item.status === 'done' ? 'x' : item.status === 'in_progress' ? '/' : ' ';
        return `- [${mark}] ${item.label}`;
      }),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(artDir, 'task.md'), taskMd, 'utf8');
  }
  if (session.artifacts.planMarkdown) {
    fs.writeFileSync(path.join(artDir, 'implementation_plan.md'), session.artifacts.planMarkdown, 'utf8');
  }
  if (session.artifacts.walkthroughMarkdown) {
    fs.writeFileSync(path.join(artDir, 'walkthrough.md'), session.artifacts.walkthroughMarkdown, 'utf8');
  }
}

export function deleteSessionFromDisk(sessionId: string): void {
  ensureStateDirs();
  const safeId = sanitizeSessionId(sessionId);
  const filePath = path.join(SESSIONS_DIR, `${safeId}.json`);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  const artDir = path.join(ARTIFACTS_DIR, safeId);
  if (fs.existsSync(artDir)) fs.rmSync(artDir, { recursive: true, force: true });
}

/**
 * Simple glob matcher supporting `*` and `**` for Llamero permission resources.
 */
function globMatches(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '::DOUBLE_STAR::')
    .replace(/\*/g, '[^/]*')
    .replace(/::DOUBLE_STAR::/g, '.*');
  const regex = new RegExp(`^${escaped}$`, 'is');
  // For shell commands, allow `*` to match across spaces, slashes, and newlines too
  const looseEscaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  const looseRegex = new RegExp(`^${looseEscaped}$`, 'is');
  return regex.test(value) || looseRegex.test(value);
}

const SAFE_AUTO_SHELL_PREFIXES = [
  'git status',
  'git diff',
  'git log',
  'git branch',
  'ls',
  'pwd',
  'which',
  'whereis',
  'command -v',
  'uname',
  'env',
  'stat',
  'file',
  'tree',
  'head',
  'tail',
  'wc',
  'rg',
  'fd',
  'rpm -q',
  'rpm -qa',
  'dnf list',
  'dpkg -l',
  'dpkg-query',
  'pacman -q',
  'brew list',
  'flatpak list',
  'snap list',
  'pip list',
  'pip3 list',
  'python3 --version',
  'node --version',
  'npm --version',
  'npm list',
  'pkg-config',
  'ldconfig -p',
  'npm run lint',
  'npm run build',
  'npm test',
  'pytest',
  'cargo check',
  'cargo test',
  'go test',
];

const SHELL_CHAIN_OR_REDIRECT_PATTERN = /[;&|`<>]|\$\(|\r|\n/;

/**
 * Evaluates Llamero's last-rule-wins permission table combined with Llamero's
 * Terminal Execution Policy (off / auto / turbo) and session-level allow overrides.
 */
export function evaluatePermission(params: {
  action: PermissionAction;
  resource: string;
  rules: PermissionRule[];
  terminalPolicy: TerminalPolicy;
  sessionAllowedKeys: Set<string>;
  isOutsideWorkspace?: boolean;
}): { effect: PermissionEffect; matchedRule: string } {
  const { action, resource, rules, terminalPolicy, sessionAllowedKeys, isOutsideWorkspace } = params;
  const normalized = resource.trim();

  // Last matching Llamero rule wins
  let effect: PermissionEffect = action === 'read' ? 'allow' : 'ask';
  let matchedRule = 'default';
  let matchedRuleResource = '*';

  for (const rule of rules) {
    if (rule.action !== action) continue;
    if (globMatches(rule.resource, normalized)) {
      effect = rule.effect;
      matchedRule = `${rule.action}:${rule.resource} -> ${rule.effect}`;
      matchedRuleResource = rule.resource;
    }
  }

  // Explicit deny ALWAYS wins over turbo/session overrides for safety
  if (effect === 'deny') {
    return { effect: 'deny', matchedRule };
  }

  // Session-level "Always Allow" override
  if (
    sessionAllowedKeys.has(`${action}:*`) ||
    sessionAllowedKeys.has(`${action}:${normalized}`)
  ) {
    return { effect: 'allow', matchedRule: 'session-allowed' };
  }

  // External / outside-workspace file access requires explicit approval unless
  // an explicit non-wildcard rule (or session override) allowed it.
  if (
    isOutsideWorkspace &&
    (action === 'read' || action === 'edit') &&
    effect === 'allow' &&
    matchedRuleResource.trim() === '*'
  ) {
    return { effect: 'ask', matchedRule: `outside-workspace (${action})` };
  }

  // Llamero Terminal Execution Policy modulation
  if (action === 'shell') {
    if (terminalPolicy === 'off') {
      return { effect: 'ask', matchedRule: 'terminalPolicy:off' };
    }
    if (terminalPolicy === 'turbo') {
      return { effect: 'allow', matchedRule: 'terminalPolicy:turbo' };
    }
    if (terminalPolicy === 'auto' && !SHELL_CHAIN_OR_REDIRECT_PATTERN.test(normalized)) {
      const lower = normalized.toLowerCase();
      const isSafe = SAFE_AUTO_SHELL_PREFIXES.some(
        (prefix) => lower === prefix || lower.startsWith(`${prefix} `)
      );
      if (isSafe) {
        return { effect: 'allow', matchedRule: 'terminalPolicy:auto (safe read/test)' };
      }
    }
  }

  return { effect, matchedRule };
}
