import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import type { AgentOrchestrator } from '../server/agentOrchestrator.ts';
import type { LlamaLifecycleManager } from '../server/lifecycle.ts';
import {
  computeAppSourceFingerprint,
  FINGERPRINT_REL_PATH,
} from '../scripts/releaseFingerprint.mjs';

const PUBLIC_DOWNLOADS: Record<
  string,
  { filename: string; relPath: string; contentType: string; label: string }
> = {
  'llamero.zip': {
    filename: 'llamero.zip',
    relPath: 'releases/llamero.zip',
    contentType: 'application/zip',
    label: 'Llamero Standalone Bundle',
  },
  'setup-fedora45.sh': {
    filename: 'setup-fedora45.sh',
    relPath: 'scripts/setup-fedora45.sh',
    contentType: 'text/x-shellscript; charset=utf-8',
    label: 'Fedora 45 & Linux GPU Setup Script',
  },
  'models.yaml': {
    filename: 'models.yaml',
    relPath: 'models.yaml',
    contentType: 'text/yaml; charset=utf-8',
    label: 'Starter models.yaml Registry',
  },
  'llamero.jsonc': {
    filename: 'llamero.jsonc',
    relPath: 'llamero.jsonc',
    contentType: 'application/json; charset=utf-8',
    label: 'Starter llamero.jsonc Extensions Manifest',
  },
};

export function registerPublicWebsiteRoutes(
  app: Express,
  orchestrator: AgentOrchestrator,
  lifecycle: LlamaLifecycleManager
): void {
  const hashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  const sourceFileHashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  let inflightReleaseBuild: Promise<void> | null = null;

  const ensureFreshReleaseBundle = async (): Promise<void> => {
    const rootDir = process.cwd();
    const buildScript = path.resolve(rootDir, 'scripts', 'build-release.mjs');
    const srcDir = path.resolve(rootDir, 'src');
    // Skip auto-rebuilding on minimal static deployments that don't include source files
    if (!fs.existsSync(buildScript) || !fs.existsSync(srcDir)) {
      return;
    }

    const zipPath = path.resolve(rootDir, PUBLIC_DOWNLOADS['llamero.zip'].relPath);
    const fingerprintPath = path.resolve(rootDir, FINGERPRINT_REL_PATH);
    const currentFingerprint = computeAppSourceFingerprint(rootDir, sourceFileHashCache);
    const recordedFingerprint =
      fs.existsSync(zipPath) && fs.existsSync(fingerprintPath)
        ? fs.readFileSync(fingerprintPath, 'utf8').trim()
        : '';

    if (recordedFingerprint && recordedFingerprint === currentFingerprint) {
      return;
    }

    if (!inflightReleaseBuild) {
      inflightReleaseBuild = new Promise<void>((resolve, reject) => {
        execFile(
          process.execPath,
          [buildScript],
          { cwd: rootDir, maxBuffer: 10 * 1024 * 1024 },
          (err) => {
            if (err) {
              reject(err);
            } else {
              hashCache.delete('llamero.zip');
              resolve();
            }
          }
        );
      }).finally(() => {
        inflightReleaseBuild = null;
      });
    }

    await inflightReleaseBuild;
  };

  const inspectDownloadArtifact = (id: string) => {
    const spec = PUBLIC_DOWNLOADS[id];
    const absPath = path.resolve(process.cwd(), spec.relPath);
    if (!fs.existsSync(absPath)) {
      return {
        id,
        filename: spec.filename,
        label: spec.label,
        available: false,
        sizeBytes: 0,
        sha256: null,
        updatedAt: null,
        downloadUrl: `/downloads/${encodeURIComponent(spec.filename)}`,
      };
    }
    const stat = fs.statSync(absPath);
    const cached = hashCache.get(id);
    let sha256: string;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      sha256 = cached.sha256;
    } else {
      const buf = fs.readFileSync(absPath);
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      hashCache.set(id, { mtimeMs: stat.mtimeMs, size: stat.size, sha256 });
    }
    return {
      id,
      filename: spec.filename,
      label: spec.label,
      available: true,
      sizeBytes: stat.size,
      sha256,
      updatedAt: stat.mtime.toISOString(),
      downloadUrl: `/downloads/${encodeURIComponent(spec.filename)}?v=${sha256.slice(0, 12)}`,
    };
  };

  app.get('/api/public/downloads-meta', async (_req, res) => {
    try {
      await ensureFreshReleaseBundle();
    } catch (err) {
      console.error('[downloads] Auto-rebuild of releases/llamero.zip failed:', err);
    }

    const cfg = orchestrator.getConfig();
    const pluginsDir = path.resolve(process.cwd(), 'extensions', 'plugins');
    let pluginCount = 0;
    try {
      if (fs.existsSync(pluginsDir)) {
        pluginCount = fs.readdirSync(pluginsDir).filter((name) => !name.startsWith('.')).length;
      }
    } catch {
      pluginCount = cfg.slashCommands.length;
    }
    const artifacts = Object.keys(PUBLIC_DOWNLOADS).map(inspectDownloadArtifact);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      artifacts,
      stats: {
        mcpCount: Object.keys(cfg.mcpServers || {}).length,
        pluginCount,
        modelCount: Object.keys(lifecycle.getConfig().models || {}).length,
        builtinToolCount: 10,
      },
    });
  });

  app.get('/downloads/:filename', async (req, res) => {
    const key = req.params.filename;
    const spec = Object.prototype.hasOwnProperty.call(PUBLIC_DOWNLOADS, key)
      ? PUBLIC_DOWNLOADS[key]
      : null;
    if (!spec) {
      res.status(404).json({ error: 'Requested download artifact not found.' });
      return;
    }

    if (key === 'llamero.zip') {
      try {
        await ensureFreshReleaseBundle();
      } catch (err) {
        console.error('[downloads] Auto-rebuild of releases/llamero.zip failed:', err);
      }
    }

    const absPath = path.resolve(process.cwd(), spec.relPath);
    if (!fs.existsSync(absPath)) {
      res.status(404).json({ error: 'Artifact file is not available on this host.' });
      return;
    }
    res.setHeader('Content-Type', spec.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${spec.filename}"`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(absPath);
  });
}
