import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function expandHomePrefix(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * Resolves the Llamero installation root directory (e.g. ~/llamero or repo root)
 * independently of the caller's shell working directory (process.cwd()).
 *
 * - Standalone release bundle (`server.mjs`): import.meta.url sits directly in ~/llamero/server.mjs.
 * - Source/dev checkout (`server/appRoot.ts`): parent of server/ is the repo root.
 * - Optional override: LLAMERO_APP_DIR environment variable.
 */
export function detectLlameroAppRoot(): string {
  const explicit = process.env.LLAMERO_APP_DIR?.trim();
  if (explicit) {
    return path.resolve(expandHomePrefix(explicit));
  }

  try {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    if (
      fs.existsSync(path.join(thisDir, 'server.mjs')) ||
      fs.existsSync(path.join(thisDir, 'server.ts'))
    ) {
      return thisDir;
    }

    const parentDir = path.resolve(thisDir, '..');
    if (
      fs.existsSync(path.join(parentDir, 'server.ts')) ||
      fs.existsSync(path.join(parentDir, 'server.mjs')) ||
      fs.existsSync(path.join(parentDir, 'package.json'))
    ) {
      return parentDir;
    }
  } catch {
    // fallback to process.cwd()
  }

  return process.cwd();
}

export const LLAMERO_APP_ROOT = detectLlameroAppRoot();

export function resolveAppPath(...segments: string[]): string {
  return path.resolve(LLAMERO_APP_ROOT, ...segments);
}

/**
 * Resolves a configured modelsDir string (absolute, ~/..., or relative like ./models).
 * Relative paths ALWAYS resolve against the Llamero install root (where models.yaml lives),
 * never against an arbitrary shell working directory such as $HOME.
 */
export function resolveModelsDir(modelsDir?: string, baseDir: string = LLAMERO_APP_ROOT): string {
  const raw = (modelsDir || './models').trim() || './models';
  const expanded = expandHomePrefix(raw);
  if (path.isAbsolute(expanded)) {
    return path.resolve(expanded);
  }
  return path.resolve(baseDir, expanded);
}
