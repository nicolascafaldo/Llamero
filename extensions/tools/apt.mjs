#!/usr/bin/env node
// Description: Query Debian/Ubuntu APT packages (search, info, provides, installed, or check-install). Usage: action target (e.g. "search ripgrep")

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
  search: { cmd: 'apt-cache', args: ['search', target] },
  info: { cmd: 'apt-cache', args: ['show', target] },
  provides: { cmd: 'dpkg', args: ['-S', target] },
  installed: { cmd: 'apt', args: ['list', '--installed', target] },
  'check-install': { cmd: 'apt-get', args: ['-s', 'install', target] },
};

if (!action || !allowed[action] || !target) {
  console.log('Usage: apt <search|info|provides|installed|check-install> <target>');
  process.exit(1);
}

const { cmd, args } = allowed[action];
const proc = spawnSync(cmd, args, { encoding: 'utf8', timeout: 25000 });

if (proc.error?.code === 'ENOENT') {
  console.log(`Command "${cmd}" is not installed on this system.`);
  process.exit(1);
}

const stderr = (proc.stderr || '')
  .split('\n')
  .filter((line) => !line.includes('apt does not have a stable CLI interface'))
  .join('\n')
  .trim();
const output = [(proc.stdout || '').trim(), stderr].filter(Boolean).join('\n');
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
    ? '\n\n[Instruction: If the target package(s) are available in the output above, list their exact package names and a copy-pasteable `sudo apt install ...` command for the user.]'
    : '';

console.log(`${trimmed}${handoff}`);
