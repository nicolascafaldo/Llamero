#!/usr/bin/env node
/**
 * Builds the standalone downloadable Llamero application bundle at releases/llamero.zip.
 * Packages ONLY the standalone application (zero website code, assets, or download routes):
 *   - app-only dist/ (built from src/main.tsx)
 *   - esbuild-bundled server.mjs (with LLAMERO_STANDALONE_APP="true")
 *   - desktop/, extensions/, docs/, starter configs, and setup-fedora45.sh
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeAppSourceFingerprint, FINGERPRINT_REL_PATH } from './releaseFingerprint.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const RELEASES_DIR = path.join(ROOT_DIR, 'releases');
const OUTPUT_ZIP = path.join(RELEASES_DIR, 'llamero.zip');
const FINGERPRINT_FILE = path.join(ROOT_DIR, FINGERPRINT_REL_PATH);
const ESBUILD_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'esbuild');
const VITE_BIN = path.join(ROOT_DIR, 'node_modules', '.bin', 'vite');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    ...opts,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function copyDirFiltered(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (
      entry.name === '__pycache__' ||
      entry.name === '.DS_Store' ||
      entry.name.endsWith('.pyc') ||
      entry.name.endsWith('.pyo')
    ) {
      continue;
    }
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      fs.chmodSync(destPath, fs.statSync(srcPath).mode);
    }
  }
}

const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'llamero-release-'));
const stageRoot = path.join(tmpBase, 'llamero');

try {
  const stagedDist = path.join(stageRoot, 'dist');
  fs.mkdirSync(path.join(stageRoot, 'server'), { recursive: true });

  console.log('==> Building standalone app UI (excluding public website)...');
  run(VITE_BIN, ['build'], {
    env: {
      ...process.env,
      LLAMERO_BUILD_TARGET: 'app',
      LLAMERO_OUT_DIR: stagedDist,
    },
  });

  console.log('==> Bundling standalone server.mjs (excluding public website routes)...');
  run(ESBUILD_BIN, [
    path.join(ROOT_DIR, 'server.ts'),
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--packages=external',
    '--minify-syntax',
    '--define:process.env.LLAMERO_STANDALONE_APP="true"',
    `--outfile=${path.join(stageRoot, 'server.mjs')}`,
  ]);

  console.log('==> Staging standalone application files...');
  copyDirFiltered(path.join(ROOT_DIR, 'desktop'), path.join(stageRoot, 'desktop'));
  copyDirFiltered(path.join(ROOT_DIR, 'extensions'), path.join(stageRoot, 'extensions'));
  copyDirFiltered(path.join(ROOT_DIR, 'docs'), path.join(stageRoot, 'docs'));

  fs.copyFileSync(
    path.join(ROOT_DIR, 'server', 'mockLlamaChild.mjs'),
    path.join(stageRoot, 'server', 'mockLlamaChild.mjs')
  );

  const rootFiles = [
    '.env.example',
    'AGENTS.md',
    'README.md',
    'llamero.jsonc',
    'models.yaml',
  ];
  for (const file of rootFiles) {
    const src = path.join(ROOT_DIR, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(stageRoot, file));
    }
  }

  const setupDst = path.join(stageRoot, 'setup-fedora45.sh');
  fs.copyFileSync(path.join(ROOT_DIR, 'scripts', 'setup-fedora45.sh'), setupDst);
  fs.chmodSync(setupDst, 0o755);

  const bundlePkg = {
    name: 'llamero',
    version: rootPkg.version && rootPkg.version !== '0.0.0' ? rootPkg.version : '1.0.0',
    private: true,
    type: 'module',
    main: 'desktop/main.mjs',
    scripts: {
      start: 'node desktop/launch.mjs',
      desktop: 'node desktop/launch.mjs',
      server: 'node server.mjs',
    },
    dependencies: {
      dotenv: rootPkg.dependencies?.dotenv || '^17.2.3',
      express: rootPkg.dependencies?.express || '^4.21.2',
      qrcode: rootPkg.dependencies?.qrcode || '^1.5.4',
      yaml: rootPkg.dependencies?.yaml || '^2.9.1',
    },
  };

  // Verify every non-builtin external package imported by server.mjs is declared in bundlePkg.dependencies
  const bundledServerCode = fs.readFileSync(path.join(stageRoot, 'server.mjs'), 'utf8');
  const allowedDevOnly = new Set(['vite']);
  const missingDeps = new Set();
  const staticImportRegex = /^import(?:\s+[\s\S]*?\s+from)?\s+["']([^"']+)["'];?$/gm;
  const dynamicImportRegex = /\bimport\(\s*["']([^"']+)["']\s*\)/g;
  const importSpecs = [
    ...[...bundledServerCode.matchAll(staticImportRegex)].map((m) => m[1]),
    ...[...bundledServerCode.matchAll(dynamicImportRegex)].map((m) => m[1]),
  ];
  for (const spec of importSpecs) {
    if (
      !spec ||
      spec.startsWith('.') ||
      spec.startsWith('/') ||
      spec.startsWith('node:') ||
      spec.includes('$') ||
      spec.includes(' ')
    ) {
      continue;
    }
    const pkgName = spec.startsWith('@')
      ? spec.split('/').slice(0, 2).join('/')
      : spec.split('/')[0];
    if (allowedDevOnly.has(pkgName)) continue;
    if (!Object.prototype.hasOwnProperty.call(bundlePkg.dependencies, pkgName)) {
      missingDeps.add(pkgName);
    }
  }
  if (missingDeps.size > 0) {
    throw new Error(
      `Standalone server.mjs imports undeclared runtime package(s): ${[...missingDeps].join(', ')}. ` +
        'Add them to bundlePkg.dependencies in scripts/build-release.mjs.'
    );
  }

  fs.writeFileSync(
    path.join(stageRoot, 'package.json'),
    `${JSON.stringify(bundlePkg, null, 2)}\n`,
    'utf8'
  );

  fs.mkdirSync(RELEASES_DIR, { recursive: true });
  const tmpZip = path.join(RELEASES_DIR, '.llamero.zip.tmp');
  if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);

  console.log('==> Compressing releases/llamero.zip...');
  const pyZipScript = `
import os, sys, zipfile
src_base, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
    for root, dirs, files in os.walk(src_base):
        dirs.sort()
        files.sort()
        for fname in files:
            full = os.path.join(root, fname)
            rel = os.path.relpath(full, src_base)
            st = os.stat(full)
            zi = zipfile.ZipInfo.from_file(full, rel)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = (st.st_mode & 0xFFFF) << 16
            with open(full, 'rb') as fh:
                zf.writestr(zi, fh.read())
`;
  execFileSync('python3', ['-c', pyZipScript, tmpBase, tmpZip], { stdio: 'inherit' });
  fs.renameSync(tmpZip, OUTPUT_ZIP);
  const sourceFingerprint = computeAppSourceFingerprint(ROOT_DIR);
  fs.writeFileSync(FINGERPRINT_FILE, `${sourceFingerprint}\n`, 'utf8');

  const stat = fs.statSync(OUTPUT_ZIP);
  console.log(`==> Built ${OUTPUT_ZIP} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`);
} finally {
  fs.rmSync(tmpBase, { recursive: true, force: true });
}
