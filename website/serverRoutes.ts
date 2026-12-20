import { execFile, spawnSync } from 'node:child_process';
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

const RELEASE_META_REL_PATH = 'releases/.llamero-release-meta.json';
const SYNCED_DIR_REL_PATH = 'releases/synced';
const SAFE_GIT_REF_RE = /^[a-zA-Z0-9._\/-]{1,120}$/;

const PUBLIC_DOWNLOADS: Record<
  string,
  { filename: string; relPath: string; syncedRelPath?: string; contentType: string; label: string }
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
    syncedRelPath: `${SYNCED_DIR_REL_PATH}/setup-fedora45.sh`,
    contentType: 'text/x-shellscript; charset=utf-8',
    label: 'Fedora 45 & Linux GPU Setup Script',
  },
  'models.yaml': {
    filename: 'models.yaml',
    relPath: 'models.yaml',
    syncedRelPath: `${SYNCED_DIR_REL_PATH}/models.yaml`,
    contentType: 'text/yaml; charset=utf-8',
    label: 'Starter models.yaml Registry',
  },
  'llamero.jsonc': {
    filename: 'llamero.jsonc',
    relPath: 'llamero.jsonc',
    syncedRelPath: `${SYNCED_DIR_REL_PATH}/llamero.jsonc`,
    contentType: 'application/json; charset=utf-8',
    label: 'Starter llamero.jsonc Extensions Manifest',
  },
};

interface GitSyncTarget {
  repoUrl: string;
  ref: string;
}

interface ReleaseBuildMeta {
  sourceMode: 'git-remote' | 'local-workspace';
  commitSha: string | null;
  shortSha: string | null;
  ref: string | null;
  repoUrl: string | null;
  builtAt: string | null;
  dependencies?: Record<string, string>;
}

function isValidRepoTarget(repoUrl: string): boolean {
  if (!repoUrl || repoUrl.startsWith('-')) return false;
  return (
    repoUrl.startsWith('https://') ||
    repoUrl.startsWith('http://') ||
    repoUrl.startsWith('ssh://') ||
    repoUrl.startsWith('git@') ||
    (path.isAbsolute(repoUrl) && fs.existsSync(repoUrl))
  );
}

function isValidGitRef(ref: string): boolean {
  if (!ref) return true;
  return !ref.startsWith('-') && !ref.includes('..') && SAFE_GIT_REF_RE.test(ref);
}

function buildGitAuthArgs(baseArgs: string[]): string[] {
  const token = (process.env.LLAMERO_GIT_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) return baseArgs;
  const authB64 = Buffer.from(`x-access-token:${token}`).toString('base64');
  return ['-c', `http.extraHeader=Authorization: Basic ${authB64}`, ...baseArgs];
}

function resolveGitSyncTarget(rootDir: string): GitSyncTarget | null {
  if (process.env.LLAMERO_SYNC_GIT === 'false') {
    return null;
  }

  const configuredRepo = (process.env.LLAMERO_GIT_REPO || '').trim();
  const configuredRef = (process.env.LLAMERO_GIT_BRANCH || '').trim();
  if (configuredRepo && isValidRepoTarget(configuredRepo)) {
    const ref = configuredRef && isValidGitRef(configuredRef) ? configuredRef : 'HEAD';
    return { repoUrl: configuredRepo, ref };
  }

  // Auto-detect origin remote when running inside a git checkout
  if (fs.existsSync(path.join(rootDir, '.git'))) {
    const remoteRes = spawnSync('git', ['remote', 'get-url', 'origin'], {
      cwd: rootDir,
      encoding: 'utf8',
      timeout: 3000,
    });
    const originUrl = remoteRes.status === 0 ? (remoteRes.stdout || '').trim() : '';
    if (originUrl && isValidRepoTarget(originUrl)) {
      let ref = configuredRef && isValidGitRef(configuredRef) ? configuredRef : '';
      if (!ref) {
        const branchRes = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
          cwd: rootDir,
          encoding: 'utf8',
          timeout: 3000,
        });
        const detectedBranch = branchRes.status === 0 ? (branchRes.stdout || '').trim() : '';
        ref = detectedBranch && detectedBranch !== 'HEAD' && isValidGitRef(detectedBranch)
          ? detectedBranch
          : 'HEAD';
      }
      return { repoUrl: originUrl, ref };
    }
  }

  return null;
}

function queryRemoteGitCommitSha(target: GitSyncTarget, rootDir: string): Promise<string | null> {
  return new Promise((resolve) => {
    const lsArgs = buildGitAuthArgs(['ls-remote', target.repoUrl, target.ref]);
    execFile(
      'git',
      lsArgs,
      {
        cwd: rootDir,
        timeout: 12000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const firstLine = stdout.trim().split(/\r?\n/)[0] || '';
        const sha = firstLine.split(/\s+/)[0] || '';
        resolve(/^[0-9a-f]{40}$/i.test(sha) ? sha : null);
      }
    );
  });
}

function readReleaseMeta(rootDir: string): ReleaseBuildMeta | null {
  const metaPath = path.resolve(rootDir, RELEASE_META_REL_PATH);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ReleaseBuildMeta;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function registerPublicWebsiteRoutes(
  app: Express,
  orchestrator: AgentOrchestrator,
  lifecycle: LlamaLifecycleManager
): void {
  const hashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  const sourceFileHashCache = new Map<string, { mtimeMs: number; size: number; sha256: string }>();
  let inflightReleaseBuild: Promise<void> | null = null;
  let cachedRemoteCheck: { checkedAt: number; sha: string | null; key: string } | null = null;

  const gitPollTtlMs = Math.max(
    5000,
    Number.parseInt(process.env.LLAMERO_GIT_POLL_TTL_MS || '60000', 10) || 60000
  );

  const runReleaseBuild = async (extraArgs: string[]): Promise<void> => {
    const rootDir = process.cwd();
    const buildScript = path.resolve(rootDir, 'scripts', 'build-release.mjs');
    if (!fs.existsSync(buildScript)) return;

    if (!inflightReleaseBuild) {
      inflightReleaseBuild = new Promise<void>((resolve, reject) => {
        execFile(
          process.execPath,
          [buildScript, ...extraArgs],
          {
            cwd: rootDir,
            maxBuffer: 20 * 1024 * 1024,
            timeout: 10 * 60 * 1000,
          },
          (err, _stdout, stderr) => {
            if (err) {
              reject(
                new Error(
                  `Release bundle build failed: ${err.message}${stderr ? `\n${stderr.slice(-800)}` : ''}`
                )
              );
            } else {
              hashCache.clear();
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

  const ensureFreshReleaseBundle = async (opts?: { forceRemoteCheck?: boolean }): Promise<void> => {
    const rootDir = process.cwd();
    const buildScript = path.resolve(rootDir, 'scripts', 'build-release.mjs');
    if (!fs.existsSync(buildScript)) {
      return;
    }

    const zipPath = path.resolve(rootDir, PUBLIC_DOWNLOADS['llamero.zip'].relPath);
    const fingerprintPath = path.resolve(rootDir, FINGERPRINT_REL_PATH);
    const recordedStamp =
      fs.existsSync(zipPath) && fs.existsSync(fingerprintPath)
        ? fs.readFileSync(fingerprintPath, 'utf8').trim()
        : '';

    // 1. Prefer syncing the newest commit & packages directly from the Git repository when configured/available
    const gitTarget = resolveGitSyncTarget(rootDir);
    if (gitTarget) {
      const targetKey = `${gitTarget.repoUrl}#${gitTarget.ref}`;
      const now = Date.now();
      let remoteSha: string | null = null;

      if (
        !opts?.forceRemoteCheck &&
        cachedRemoteCheck &&
        cachedRemoteCheck.key === targetKey &&
        now - cachedRemoteCheck.checkedAt < gitPollTtlMs
      ) {
        remoteSha = cachedRemoteCheck.sha;
      } else {
        remoteSha = await queryRemoteGitCommitSha(gitTarget, rootDir);
        cachedRemoteCheck = { checkedAt: now, sha: remoteSha, key: targetKey };
      }

      if (remoteSha) {
        const expectedStamp = `git:${remoteSha}`;
        if (recordedStamp === expectedStamp) {
          return;
        }
        try {
          await runReleaseBuild(['--git-repo', gitTarget.repoUrl, '--git-ref', gitTarget.ref]);
          return;
        } catch (err) {
          console.error('[downloads] Git-synced release build failed; falling back to local workspace:', err);
        }
      }
    }

    // 2. Fallback: build from the local workspace whenever source files or package.json changed
    const srcDir = path.resolve(rootDir, 'src');
    if (!fs.existsSync(srcDir)) {
      return;
    }
    const currentFingerprint = computeAppSourceFingerprint(rootDir, sourceFileHashCache);
    if (recordedStamp && recordedStamp === currentFingerprint) {
      return;
    }

    await runReleaseBuild([]);
  };

  const resolveArtifactAbsPath = (id: string): string => {
    const spec = PUBLIC_DOWNLOADS[id];
    const rootDir = process.cwd();
    if (spec.syncedRelPath) {
      const syncedAbs = path.resolve(rootDir, spec.syncedRelPath);
      if (fs.existsSync(syncedAbs)) {
        return syncedAbs;
      }
    }
    return path.resolve(rootDir, spec.relPath);
  };

  const inspectDownloadArtifact = (id: string) => {
    const spec = PUBLIC_DOWNLOADS[id];
    const absPath = resolveArtifactAbsPath(id);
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
    const cacheKey = `${id}:${absPath}`;
    const cached = hashCache.get(cacheKey);
    let sha256: string;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      sha256 = cached.sha256;
    } else {
      const buf = fs.readFileSync(absPath);
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      hashCache.set(cacheKey, { mtimeMs: stat.mtimeMs, size: stat.size, sha256 });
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

  app.get('/api/public/downloads-meta', async (req, res) => {
    const forceRemoteCheck = req.query.refresh === '1';
    try {
      await ensureFreshReleaseBundle({ forceRemoteCheck });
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
    const release = readReleaseMeta(process.cwd());
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({
      artifacts,
      release,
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

    try {
      await ensureFreshReleaseBundle({ forceRemoteCheck: true });
    } catch (err) {
      console.error('[downloads] Auto-rebuild of releases/llamero.zip failed:', err);
    }

    const absPath = resolveArtifactAbsPath(key);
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
