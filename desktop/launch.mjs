#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function findElectronBinary() {
  const localBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'electron');
  if (fs.existsSync(localBin)) return localBin;

  const which = spawnSync('which', ['electron'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  return null;
}

if (!fs.existsSync(path.join(ROOT_DIR, 'dist', 'index.html'))) {
  console.log('Building offline desktop UI bundle...');
  const build = spawnSync('npm', ['run', 'build'], { cwd: ROOT_DIR, stdio: 'inherit' });
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

const electronBin = findElectronBinary();
if (!electronBin) {
  console.error('\nElectron is not installed yet on this workstation.');
  console.error('Install it once for offline standalone desktop mode:\n');
  console.error('  npm install --save-dev electron');
  console.error('  npm run desktop\n');
  process.exit(1);
}

const child = spawn(electronBin, [path.join(ROOT_DIR, 'desktop', 'main.mjs')], {
  cwd: ROOT_DIR,
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
