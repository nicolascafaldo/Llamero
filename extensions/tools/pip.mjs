#!/usr/bin/env node
// Description: Query Python pip/pip3 packages (search, versions, info, installed, check-install, or check). Usage: action target (e.g. "search httpx")

import { spawnSync } from 'node:child_process';

function parseInput() {
  const argv = process.argv.slice(2).filter(Boolean);
  let action = argv[0] || '';
  let target = argv.slice(1).join(' ').trim();

  if (!action || !target) {
    try {
      const envJson = process.env.LLAMERO_TOOL_INPUT ? JSON.parse(process.env.LLAMERO_TOOL_INPUT) : {};
      if (typeof envJson.action === 'string' && !action) action = envJson.action;
      if (typeof envJson.target === 'string' && !target) target = envJson.target;
      if (!action && typeof envJson.args === 'string') {
        const parts = envJson.args.trim().split(/\s+/);
        action = parts[0] || '';
        target = parts.slice(1).join(' ').trim();
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return { action: action.trim(), target: target.trim() };
}

function resolvePipCommand() {
  const candidates = [
    { cmd: 'pip3', prefix: [] },
    { cmd: 'python3', prefix: ['-m', 'pip'] },
    { cmd: 'pip', prefix: [] },
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate.cmd, [...candidate.prefix, '--version'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }
  return null;
}

const { action, target } = parseInput();
const allowed = {
  search: ['index', 'versions', target],
  versions: ['index', 'versions', target],
  info: ['show', target],
  installed: ['list', '--disable-pip-version-check'],
  'check-install': ['install', '--dry-run', '--no-input', '--disable-pip-version-check', target],
  check: ['check', '--disable-pip-version-check'],
};

const optionalTargetActions = new Set(['installed', 'check']);

if (!action || !allowed[action] || (!optionalTargetActions.has(action) && !target)) {
  console.log('Usage: pip <search|versions|info|installed|check-install|check> [target]');
  process.exit(1);
}

const pipRunner = resolvePipCommand();
if (!pipRunner) {
  console.log('Neither "pip3", "python3 -m pip", nor "pip" is available on this system.');
  process.exit(1);
}

const proc = spawnSync(pipRunner.cmd, [...pipRunner.prefix, ...allowed[action]], {
  encoding: 'utf8',
  timeout: 25000,
});

let rawStdout = (proc.stdout || '').trim();
if (action === 'installed' && target && target !== '*') {
  const needle = target.toLowerCase();
  const stdoutLines = rawStdout.split('\n');
  const header = stdoutLines.slice(0, 2);
  const matches = stdoutLines.slice(2).filter((line) => line.toLowerCase().includes(needle));
  rawStdout = matches.length > 0 ? [...header, ...matches].join('\n') : '';
}

const output = [rawStdout, (proc.stderr || '').trim()].filter(Boolean).join('\n');
const lines = output.split('\n');
const trimmed =
  lines.length > 60
    ? [...lines.slice(0, 60), `... (${lines.length - 60} more lines truncated)`].join('\n')
    : output;

if (!trimmed) {
  console.log(`No output (exit code ${proc.status ?? 0}).`);
  process.exit(0);
}

const handoff =
  action === 'search' || action === 'versions' || action === 'check-install'
    ? '\n\n[Instruction: If the target package(s) are available in the output above, list their exact package names/versions and a copy-pasteable `pip3 install ...` (or `python3 -m pip install ...`) command for the user.]'
    : '';

console.log(`${trimmed}${handoff}`);
