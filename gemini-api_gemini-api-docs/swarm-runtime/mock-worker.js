#!/usr/bin/env node
'use strict';

/**
 * Test worker: posts a short reply to the board and exits.
 * Used to exercise the runtime without calling a model.
 */
const path = require('path');
const { execFileSync } = require('child_process');

const name = process.env.SWARM_AGENT || 'worker';
const prompt = process.env.SWARM_PROMPT || '';
const activity = prompt.split('\n').find((line) => line.startsWith('#')) || 'brief received';

if (prompt.includes('DO_FAIL')) {
  console.error('mock worker failing on purpose');
  process.exit(1);
}

execFileSync(
  process.execPath,
  [path.join(__dirname, 'swarm.js'), 'post', `@coordinator [done] ${name}: ${activity}`],
  { env: process.env, stdio: 'inherit' }
);

console.log(`mock worker ${name} done`);
