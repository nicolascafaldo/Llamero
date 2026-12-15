#!/usr/bin/env node
// Description: Query local RPM packages and .rpm files (search, info, files, provides, owner, requires, or verify). Usage: action target (e.g. "info bash")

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
const isLocalRpmFile = target.endsWith('.rpm');

const allowed = {
  search: ['-qa', `*${target}*`],
  info: isLocalRpmFile ? ['-qip', target] : ['-qi', target],
  files: isLocalRpmFile ? ['-qlp', target] : ['-ql', target],
  provides: ['-q', '--whatprovides', target],
  owner: ['-qf', target],
  requires: isLocalRpmFile ? ['-qpR', target] : ['-qR', target],
  verify: ['-V', target],
};

if (!action || !allowed[action] || !target) {
  console.log('Usage: rpm <search|info|files|provides|owner|requires|verify> <target>');
  process.exit(1);
}

const proc = spawnSync('rpm', allowed[action], { encoding: 'utf8', timeout: 25000 });

if (proc.error?.code === 'ENOENT') {
  console.log('Command "rpm" is not installed on this system.');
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
  action === 'search' || action === 'provides'
    ? '\n\n[Instruction: Summarize the matching RPM package(s) above. If the user needs to install a package or local .rpm file, provide a copy-pasteable `sudo dnf install ...` or `sudo rpm -ivh ...` command.]'
    : '';

console.log(`${trimmed}${handoff}`);
