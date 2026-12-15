#!/usr/bin/env node
// Description: Query Arch Linux Pacman packages (search, info, provides, owner, installed, or check-install). Usage: action target (e.g. "search wlroots")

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

const { action, target } = parseInput();
const allowed = {
  search: ['-Ss', target],
  info: ['-Si', target],
  provides: ['-F', target],
  owner: ['-Qo', target],
  installed: ['-Qs', target],
  'check-install': ['-Sp', '--print-format', '%n %v', target],
};

if (!action || !allowed[action] || !target) {
  console.log('Usage: pacman <search|info|provides|owner|installed|check-install> <target>');
  process.exit(1);
}

const proc = spawnSync('pacman', allowed[action], { encoding: 'utf8', timeout: 25000 });

if (proc.error?.code === 'ENOENT') {
  console.log('Command "pacman" is not installed on this system.');
  process.exit(1);
}

const output = [(proc.stdout || '').trim(), (proc.stderr || '').trim()].filter(Boolean).join('\n');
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
  action === 'search' || action === 'check-install'
    ? '\n\n[Instruction: If the target package(s) are available in the output above, list their exact package names and a copy-pasteable `sudo pacman -S ...` command for the user.]'
    : '';

console.log(`${trimmed}${handoff}`);
