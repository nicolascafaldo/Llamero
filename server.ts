import './server/loadEnv.ts';
import express, { type Request, type Response } from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LLAMERO_APP_ROOT, resolveAppPath, resolveModelsDir } from './server/appRoot.ts';
import type { DaemonConfig, ModelEntry, PullMethod } from './shared/types.ts';
import {
  buildLlamaServerCommand,
  exportLlamaSwapYaml,
  exportSystemdUnit,
  formatShellPreview,
  loadConfigFromDisk,
  loadRawYamlFromDisk,
  normalizeModelEntry,
  parseAndSaveRawYaml,
  resolveLocalModelPath,
  sanitizeAlias,
  saveConfigToDisk,
} from './server/configStore.ts';
import { LlamaLifecycleManager } from './server/lifecycle.ts';
import {
  HfPullManager,
  listHfRepoGgufFiles,
  searchHfGgufModels,
  suggestAlias,
} from './server/hfService.ts';
import { TelemetryCollector, probeLlamaServerDevices } from './server/telemetry.ts';
import { scanLocalGgufFiles } from './server/localScanner.ts';
import {
  clearGgufScanCache,
  getCachedGgufScan,
  inspectGgufBuffers,
  scanGgufFile,
} from './server/ggufSecurityScanner.ts';
import { McpManager } from './server/mcpManager.ts';
import { AgentOrchestrator } from './server/agentOrchestrator.ts';
import { loadHarnessConfig } from './server/harnessStore.ts';
import { BackendBuilder, isValidComputeBackend } from './server/backendBuilder.ts';
import {
  OAUTH_STATE_COOKIE,
  OAuthManager,
  getAppBaseUrl,
  isAllowedOAuthOrigin,
  isHttpsOrigin,
  parseCookieHeader,
  renderOAuthCallbackHtml,
} from './server/oauthManager.ts';
import { parseProviderModelAlias, proxyRemoteProviderChat } from './server/providerRouter.ts';
import {
  flattenWorkspaceFiles,
  getWorkspaceGitInfo,
  listWorkspaceTree,
  readAgentsMd,
  readWorkspaceFile,
  revertWorkspaceGitFile,
  searchWorkspaceText,
  writeWorkspaceFile,
} from './server/workspaceService.ts';
import {
  getImageMimeType,
  resolveAttachmentPath,
  saveSessionAttachment,
} from './server/visionService.ts';
import {
  getBrowserEnvironmentInfo,
  launchUrlInBrowser,
} from './server/browserService.ts';
import { NetworkManager } from './server/networkManager.ts';
import { SwarmManager } from './server/swarmManager.ts';
import { StoreService } from './server/storeService.ts';
import { warmHostEnvironment } from './server/hostEnvironment.ts';
import { computeAutoTuneRecommendation } from './server/autoTunerService.ts';
import {
  deleteSessionKvCache,
  getSessionKvCacheStatus,
  restoreSessionKvCache,
  saveSessionKvCache,
} from './server/kvCacheService.ts';
import type { AgentMode, ArtifactType, HarnessConfig, VerificationConfig } from './shared/harnessTypes.ts';
import type { ModelProviderId } from './shared/oauthTypes.ts';
import type { SwarmLaunchRequest } from './shared/swarmTypes.ts';
import type { StoreInstallRequest, StoreRegistryConfig } from './shared/storeTypes.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const HOST = process.env.LLAMAD_HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';
const DESKTOP_MODE = process.env.LLAMERO_DESKTOP_MODE === '1';
const DESKTOP_TOKEN = process.env.LLAMERO_DESKTOP_TOKEN || '';
const DEFAULT_WEB_PORT = Number.parseInt(process.env.LLAMERO_WEB_PORT || '3000', 10) || 3000;

function logServerCrash(kind: string, err: unknown): void {
  const detail = err instanceof Error ? err.stack || err.message : String(err);
  console.error(`[llamero:${kind}] ${detail}`);
  try {
    const dir = resolveAppPath('.llamad');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'server-crash.log'), `[${new Date().toISOString()}] [${kind}] ${detail}\n`);
  } catch {
    // ignore log write failures
  }
}

process.on('unhandledRejection', (reason) => {
  logServerCrash('unhandledRejection', reason);
});

process.on('uncaughtException', (err) => {
  logServerCrash('uncaughtException', err);
});

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  // In Desktop Mode, the primary ephemeral port is strictly private to the Electron shell.
  // Any request arriving on that private port must present the per-launch X-Llamero-Desktop-Token.
  // The user-facing web server (default :3000) is NOT started until manually toggled on in Settings.
  if (DESKTOP_MODE && DESKTOP_TOKEN) {
    app.use((req, res, next) => {
      if (req.socket.localPort === PORT) {
        const provided = String(req.headers['x-llamero-desktop-token'] || '');
        if (!provided || !timingSafeStringEqual(provided, DESKTOP_TOKEN)) {
          res.status(403).json({
            error: 'Llamero web server is not started. Enable it in Settings -> Network & Tunnels.',
          });
          return;
        }
      }
      next();
    });
  }

  app.use(express.json({ limit: '64mb' }));

  const initialConfig = loadConfigFromDisk();
  const lifecycle = new LlamaLifecycleManager(initialConfig);
  const telemetry = new TelemetryCollector();
  telemetry.setLlamaServerBin(initialConfig.llamaServerBin);
  let latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);

  const sseClients = new Set<Response>();
  const broadcastSse = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of Array.from(sseClients)) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const initialHarnessCfg = loadHarnessConfig();
  const oauthManager = new OAuthManager(PORT);
  const mcpManager = new McpManager(initialHarnessCfg.mcpServers, oauthManager);
  const orchestrator = new AgentOrchestrator(lifecycle, mcpManager, PORT, oauthManager);
  const swarmManager = new SwarmManager(orchestrator, lifecycle);
  orchestrator.setSwarmDelegate(swarmManager);
  const storeService = new StoreService(() => {
    const diskHarness = loadHarnessConfig();
    orchestrator.updateConfig({ agents: diskHarness.agents });
    orchestrator.rescanExtensions();
  });
  const backendBuilder = new BackendBuilder(
    initialConfig.llamaServerBin,
    initialHarnessCfg.computeBackend
  );
  const networkManager = new NetworkManager(PORT, (level, source, message) =>
    lifecycle.addLog(level, source, message)
  );

  lifecycle.on('status', (status) => {
    broadcastSse('status', status);
    orchestrator.refreshAllSessionBudgets();
  });
  lifecycle.on('log', (entry) => broadcastSse('log', entry));
  lifecycle.on('logs-cleared', () => broadcastSse('logs-cleared', {}));
  lifecycle.on('config', (cfg) => {
    telemetry.setLlamaServerBin(cfg.llamaServerBin);
    broadcastSse('config', { config: cfg, rawYaml: loadRawYamlFromDisk() });
    backendBuilder.refresh(cfg.llamaServerBin, orchestrator.getConfig().computeBackend);
    orchestrator.refreshAllSessionBudgets();
    broadcastSse(
      'swarm-update',
      swarmManager.getSnapshot(
        orchestrator.getConfig().activeWorkspace,
        lifecycle.getStatus().activeAlias
      )
    );
  });
  lifecycle.on('swap-event', (evt: { fromAlias: string | null; toAlias: string | null; reason: string; durationMs: number }) => {
    telemetry.recordSwapEvent(evt);
    latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);
    broadcastSse('telemetry', latestTelemetry);
  });

  orchestrator.on('session-update', (session) => broadcastSse('session-update', session));
  orchestrator.on('session-delta', (payload) => broadcastSse('session-delta', payload));
  orchestrator.on('session-deleted', (payload) => broadcastSse('session-deleted', payload));
  orchestrator.on('harness-config', (cfg) => {
    broadcastSse('harness-config', cfg);
    broadcastSse(
      'swarm-update',
      swarmManager.getSnapshot(cfg.activeWorkspace, lifecycle.getStatus().activeAlias)
    );
  });
  orchestrator.on('approvals-update', (list) => broadcastSse('approvals-update', list));
  orchestrator.on('questions-update', (list) => broadcastSse('questions-update', list));
  swarmManager.on('swarm-update', (snapshot) => broadcastSse('swarm-update', snapshot));
  mcpManager.on('update', (runtimes) => broadcastSse('mcp-update', runtimes));
  backendBuilder.on('update', (state) => broadcastSse('backend-build', state));
  networkManager.on('update', (snapshot) => broadcastSse('network-update', snapshot));
  oauthManager.on('update', (snapshot) => {
    broadcastSse('oauth-update', snapshot);
    broadcastSse('mcp-update', mcpManager.listRuntimes());
  });

  // Remote-tunnel bearer token enforcement for inference (/v1/*) and management/agent (/api/*) endpoints
  app.use(['/v1', '/api'], (req, res, next) => {
    const allowed = networkManager.verifyIncomingRequest(
      req.socket.remoteAddress || req.ip,
      typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
      typeof req.headers['x-llamero-token'] === 'string'
        ? req.headers['x-llamero-token']
        : undefined
    );
    if (!allowed) {
      res.status(401).json({
        error: {
          message: 'Remote tunnel authentication required. Provide Authorization: Bearer <token>.',
          type: 'authentication_error',
        },
      });
      return;
    }
    next();
  });

  // Pre-warm enriched host PATH/runtime summary off the critical startup path
  warmHostEnvironment();

  // Only reconnect MCP servers that the user explicitly connected previously.
  // All other enabled MCP servers remain discoverable and connectable on demand via manage_mcp
  // so local models are not flooded with 40+ tool schemas on every turn.
  const previouslyConnected = (initialHarnessCfg.connectedMcpIds || []).filter((id) =>
    Boolean(initialHarnessCfg.mcpServers[id]?.enabled)
  );
  if (previouslyConnected.length > 0) {
    void Promise.allSettled(
      previouslyConnected.map((id) => mcpManager.ensureServerConnected(id))
    );
  }

  const telemetryTimer = setInterval(() => {
    latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);
    if (sseClients.size > 0) {
      broadcastSse('telemetry', latestTelemetry);
    }
  }, 2000);
  telemetryTimer.unref();

  const pullManager = new HfPullManager({
    onUpdate: (job) => broadcastSse('pull', job),
    onLog: (level, source, message) => lifecycle.addLog(level, source, message),
    onRegisterModel: (entry) => {
      const current = lifecycle.getConfig();
      const updated: DaemonConfig = {
        ...current,
        models: {
          ...current.models,
          [entry.alias]: entry,
        },
      };
      saveConfigToDisk(updated);
      lifecycle.updateConfig(updated);
    },
  });

  // =========================================================================
  // 1. OpenAI-Compatible API Proxy (/v1/models, /v1/chat/completions, etc.)
  // =========================================================================

  app.get('/v1/models', (_req, res) => {
    const cfg = lifecycle.getConfig();
    const created = Math.floor(Date.now() / 1000);
    const localData = Object.values(cfg.models).map((m) => ({
      id: m.alias,
      object: 'model',
      created,
      owned_by: m.hfRepo ? m.hfRepo.split('/')[0] : 'local',
      meta: {
        source: m.source,
        architecture: m.architecture ?? null,
        ctx_size: m.llamaArgs.ctxSize,
        ngl: m.llamaArgs.ngl,
        keep_alive_sec: m.keepAliveSec,
        capabilities: m.capabilities,
      },
    }));
    const remoteData = oauthManager.listConnectedProviderModels().map((rm) => ({
      id: rm.id,
      object: 'model',
      created,
      owned_by: rm.providerId,
      meta: {
        source: 'remote-provider',
        provider: rm.providerName,
        ctx_size: rm.ctxSize,
      },
    }));
    const data = [...localData, ...remoteData];
    lifecycle.addLog('proxy', 'GET /v1/models', `Synthesized ${data.length} model(s)`);
    res.json({ object: 'list', data });
  });

  // Optional Ollama compatibility shims for tools probing /api/tags or /api/ps
  app.get('/api/tags', (_req, res) => {
    const cfg = lifecycle.getConfig();
    const models = Object.values(cfg.models).map((m) => ({
      name: m.alias,
      model: m.alias,
      size: m.sizeBytes ?? 0,
      details: {
        format: 'gguf',
        quantization_level: m.hfQuant || 'GGUF',
        family: m.architecture || 'llama.cpp',
      },
    }));
    res.json({ models });
  });

  app.get('/api/ps', (_req, res) => {
    const status = lifecycle.getStatus();
    if (!status.activeAlias || status.state !== 'running') {
      res.json({ models: [] });
      return;
    }
    const model = lifecycle.getConfig().models[status.activeAlias];
    res.json({
      models: [
        {
          name: status.activeAlias,
          model: status.activeAlias,
          size: model?.sizeBytes ?? 0,
          pid: status.pid,
          expires_at:
            status.idleRemainingSec !== null
              ? new Date(Date.now() + status.idleRemainingSec * 1000).toISOString()
              : null,
        },
      ],
    });
  });

  async function proxyInferenceRequest(req: Request, res: Response, targetPath: string) {
    const body = req.body as Record<string, unknown> | undefined;
    const requestedModel = typeof body?.model === 'string' ? body.model.trim() : '';

    if (!requestedModel) {
      res.status(400).json({
        error: {
          message: 'Missing required "model" field in request body.',
          type: 'invalid_request_error',
        },
      });
      return;
    }

    const remoteTarget = parseProviderModelAlias(requestedModel);
    if (remoteTarget && targetPath === '/v1/chat/completions') {
      lifecycle.addLog(
        'proxy',
        `POST ${targetPath}`,
        `Routing remote provider model="${requestedModel}" via ${remoteTarget.providerId}`
      );
      try {
        await proxyRemoteProviderChat(
          oauthManager,
          remoteTarget.providerId,
          remoteTarget.remoteModelId,
          body || {},
          res
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Remote provider request failed.';
        lifecycle.addLog('error', 'proxy', msg);
        if (!res.headersSent) {
          res.status(502).json({ error: { message: msg, type: 'upstream_error' } });
        }
      }
      return;
    }

    const cfg = lifecycle.getConfig();
    if (!cfg.models[requestedModel]) {
      res.status(404).json({
        error: {
          message: `Model "${requestedModel}" is not defined in models.yaml. Available: ${Object.keys(cfg.models).join(', ')}`,
          type: 'model_not_found',
        },
      });
      return;
    }

    const reqStart = Date.now();
    lifecycle.addLog(
      'proxy',
      `POST ${targetPath}`,
      `Intercepted request for model="${requestedModel}" stream=${Boolean(body?.stream)}`
    );

    try {
      const { swapped } = await lifecycle.ensureModelReady(requestedModel);
      if (swapped) {
        res.setHeader('X-Llamad-Swapped', 'true');
        res.setHeader('X-Llamad-Swap-Ms', String(Date.now() - reqStart));
      } else {
        res.setHeader('X-Llamad-Swapped', 'false');
      }
      res.setHeader('X-Llamad-Model', requestedModel);

      lifecycle.beginRequest();
      const payloadString = JSON.stringify(body);
      let completed = false;
      const finishTracking = () => {
        if (!completed) {
          completed = true;
          lifecycle.endRequest();
        }
      };

      const upstreamReq = http.request(
        {
          hostname: '127.0.0.1',
          port: cfg.upstreamPort,
          path: targetPath,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payloadString),
            Accept: req.headers.accept || '*/*',
          },
        },
        (upstreamRes) => {
          const statusCode = upstreamRes.statusCode || 502;
          const contentType = upstreamRes.headers['content-type'] || 'application/json';
          const isEventStream = contentType.includes('text/event-stream');
          res.status(statusCode);
          res.setHeader('Content-Type', contentType);
          if (isEventStream) {
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.socket?.setNoDelay(true);
            res.flushHeaders?.();
          }

          // Forward chunks immediately without buffering while passively capturing llama-server timings (tok/s)
          let tailBuffer = '';
          upstreamRes.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            tailBuffer = (tailBuffer + text).slice(-2048);
            if (!res.writableEnded && !res.destroyed) {
              res.write(chunk);
            }
          });

          upstreamRes.on('end', () => {
            finishTracking();
            if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
            const predMatch = tailBuffer.match(/"predicted_per_second"\s*:\s*([0-9.]+)/);
            const promptMatch = tailBuffer.match(/"prompt_per_second"\s*:\s*([0-9.]+)/);
            if (predMatch || promptMatch) {
              telemetry.recordThroughput(
                predMatch ? Number.parseFloat(predMatch[1]) : null,
                promptMatch ? Number.parseFloat(promptMatch[1]) : null
              );
              latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);
              broadcastSse('telemetry', latestTelemetry);
            }
            lifecycle.addLog(
              'proxy',
              `POST ${targetPath}`,
              `Completed model="${requestedModel}" -> HTTP ${statusCode} (${Date.now() - reqStart}ms)`
            );
          });
          upstreamRes.on('error', (err) => {
            finishTracking();
            lifecycle.addLog('error', 'proxy', `Upstream stream error: ${err.message}`);
            if (!res.headersSent) {
              res.status(502).json({ error: { message: `Upstream llama-server stream failed: ${err.message}` } });
            } else if (!res.writableEnded && !res.destroyed) {
              if (isEventStream) {
                try {
                  res.write(
                    `data: ${JSON.stringify({ error: { message: `Upstream llama-server stream error: ${err.message}` } })}\n\n`
                  );
                } catch {
                  // ignore write error on already-closed socket
                }
              }
              res.end();
            }
          });
          upstreamRes.on('close', () => {
            finishTracking();
            if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
          });
        }
      );

      upstreamReq.setTimeout(0);
      upstreamReq.on('socket', (socket) => {
        socket.setNoDelay(true);
        socket.setKeepAlive(true, 15000);
      });

      upstreamReq.on('error', (err) => {
        finishTracking();
        lifecycle.addLog('error', 'proxy', `Failed to reach llama-server on 127.0.0.1:${cfg.upstreamPort}: ${err.message}`);
        if (!res.headersSent) {
          res.status(502).json({
            error: {
              message: `Failed to forward request to llama-server: ${err.message}`,
              type: 'upstream_error',
            },
          });
        } else if (!res.writableEnded && !res.destroyed) {
          try {
            res.write(
              `data: ${JSON.stringify({ error: { message: `Upstream llama-server connection dropped: ${err.message}` } })}\n\n`
            );
          } catch {
            // ignore
          }
          res.end();
        }
      });

      res.on('close', () => {
        if (!res.writableEnded) {
          upstreamReq.destroy();
          finishTracking();
        }
      });

      upstreamReq.write(payloadString);
      upstreamReq.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start requested model.';
      lifecycle.addLog('error', 'proxy', `Swap/start failed for "${requestedModel}": ${msg}`);
      if (!res.headersSent) {
        res.status(503).json({
          error: {
            message: msg,
            type: 'model_load_error',
          },
        });
      }
    }
  }

  app.post('/v1/chat/completions', (req, res) => void proxyInferenceRequest(req, res, '/v1/chat/completions'));
  app.post('/v1/completions', (req, res) => void proxyInferenceRequest(req, res, '/v1/completions'));
  app.post('/v1/embeddings', (req, res) => void proxyInferenceRequest(req, res, '/v1/embeddings'));

  // =========================================================================
  // 2. Control Plane API (/api/*)
  // =========================================================================

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.socket?.setNoDelay(true);
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`event: status\ndata: ${JSON.stringify(lifecycle.getStatus())}\n\n`);
    res.write(`event: telemetry\ndata: ${JSON.stringify(latestTelemetry)}\n\n`);
    res.write(`event: backend-build\ndata: ${JSON.stringify(backendBuilder.getState())}\n\n`);
    res.write(
      `event: swarm-update\ndata: ${JSON.stringify(
        swarmManager.getSnapshot(
          orchestrator.getConfig().activeWorkspace,
          lifecycle.getStatus().activeAlias
        )
      )}\n\n`
    );

    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(keepalive);
        sseClients.delete(res);
        return;
      }
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(keepalive);
        sseClients.delete(res);
      }
    }, 15000);

    res.on('close', () => {
      clearInterval(keepalive);
      sseClients.delete(res);
    });
  });

  app.get('/api/state', (_req, res) => {
    latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);
    const cfg = lifecycle.getConfig();
    res.json({
      config: cfg,
      rawYaml: loadRawYamlFromDisk(),
      status: lifecycle.getStatus(),
      telemetry: latestTelemetry,
      logs: lifecycle.getLogs(),
      pulls: pullManager.listJobs(),
      localScan: scanLocalGgufFiles(cfg),
    });
  });

  app.get('/api/local-ggufs', (_req, res) => {
    res.json(scanLocalGgufFiles(lifecycle.getConfig()));
  });

  // =========================================================================
  // 2b. Automated GGUF Binary Security Scanner API (/api/security/*)
  // =========================================================================

  const collectAllGgufSecurityReports = (cfg: DaemonConfig, force = false) => {
    const verdictRank = { blocked: 0, warning: 1, clean: 2 } as const;
    const seenRealPaths = new Set<string>();
    const reports = [] as ReturnType<typeof scanGgufFile>[];
    const allowActiveRead = force || cfg.ggufSecurityScan;

    const localScan = scanLocalGgufFiles(cfg);
    for (const file of localScan.files) {
      try {
        const real = fs.realpathSync(file.absolutePath);
        if (seenRealPaths.has(real)) continue;
        seenRealPaths.add(real);
        const report = force
          ? scanGgufFile(file.absolutePath, { force: true, displayPath: file.relativePath })
          : allowActiveRead
            ? file.securityScan || scanGgufFile(file.absolutePath, { displayPath: file.relativePath })
            : file.securityScan || getCachedGgufScan(file.absolutePath);
        if (report) {
          reports.push(report);
        }
      } catch {
        // skip unreadable file
      }
    }

    for (const model of Object.values(cfg.models)) {
      if (model.source !== 'local' || !model.ggufPath) continue;
      try {
        const resolved = resolveLocalModelPath(model.ggufPath, cfg.modelsDir);
        const abs = path.isAbsolute(resolved) ? resolved : resolveAppPath(resolved);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
        const real = fs.realpathSync(abs);
        if (seenRealPaths.has(real)) continue;
        seenRealPaths.add(real);
        const report = allowActiveRead
          ? scanGgufFile(abs, { force, displayPath: model.ggufPath })
          : getCachedGgufScan(abs);
        if (report) {
          reports.push(report);
        }
      } catch {
        // skip missing or unreadable file
      }
    }

    reports.sort((a, b) => {
      const rankDiff = verdictRank[a.verdict] - verdictRank[b.verdict];
      if (rankDiff !== 0) return rankDiff;
      return a.filename.localeCompare(b.filename);
    });

    return {
      modelsDir: cfg.modelsDir,
      enabled: cfg.ggufSecurityScan,
      reports,
    };
  };

  app.get('/api/security/gguf-scans', (_req, res) => {
    res.json(collectAllGgufSecurityReports(lifecycle.getConfig(), false));
  });

  app.post('/api/security/gguf-scan', (req, res) => {
    try {
      const cfg = lifecycle.getConfig();
      const body = (req.body || {}) as { alias?: string; filePath?: string; force?: boolean };

      if (typeof body.alias === 'string' && body.alias.trim()) {
        const alias = sanitizeAlias(body.alias.trim());
        const model = cfg.models[alias];
        if (!model || model.source !== 'local' || !model.ggufPath) {
          res.status(404).json({ error: `Local model "${alias}" not found in models.yaml.` });
          return;
        }
        const resolved = resolveLocalModelPath(model.ggufPath, cfg.modelsDir);
        const abs = path.isAbsolute(resolved) ? resolved : resolveAppPath(resolved);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          res.status(404).json({ error: `GGUF file for "${alias}" does not exist on disk: ${abs}` });
          return;
        }
        const report = scanGgufFile(abs, { force: true, displayPath: model.ggufPath });
        lifecycle.addLog(
          report.verdict === 'blocked' ? 'error' : report.verdict === 'warning' ? 'warn' : 'info',
          'gguf-security',
          `Scanned "${report.filename}" (alias=${alias}) -> ${report.verdict.toUpperCase()} (${report.findings.length} finding(s), ${report.scanDurationMs}ms).`
        );
        res.json({ report });
        return;
      }

      if (typeof body.filePath === 'string' && body.filePath.trim()) {
        const rawTarget = body.filePath.trim();
        const baseDir = resolveModelsDir(cfg.modelsDir);
        if (!fs.existsSync(baseDir)) {
          res.status(404).json({ error: `Configured models directory does not exist: ${cfg.modelsDir}` });
          return;
        }
        const realBaseDir = fs.realpathSync(baseDir);
        const candidateAbs = path.isAbsolute(rawTarget)
          ? path.resolve(rawTarget)
          : resolveAppPath(rawTarget);

        if (!candidateAbs.toLowerCase().endsWith('.gguf') || !fs.existsSync(candidateAbs)) {
          res.status(404).json({ error: 'Target .gguf file not found.' });
          return;
        }
        const lstat = fs.lstatSync(candidateAbs);
        if (lstat.isSymbolicLink() || !lstat.isFile()) {
          res.status(403).json({ error: 'Symlinks and non-regular files are not permitted.' });
          return;
        }
        const realTarget = fs.realpathSync(candidateAbs);
        if (!realTarget.startsWith(realBaseDir + path.sep)) {
          res.status(403).json({ error: 'Target file must reside inside the configured models directory.' });
          return;
        }

        const relToApp = path.relative(LLAMERO_APP_ROOT, realTarget);
        const displayPath =
          !relToApp.startsWith('..') && !path.isAbsolute(relToApp)
            ? `./${relToApp.split(path.sep).join('/')}`
            : realTarget;
        const report = scanGgufFile(realTarget, { force: true, displayPath });
        lifecycle.addLog(
          report.verdict === 'blocked' ? 'error' : report.verdict === 'warning' ? 'warn' : 'info',
          'gguf-security',
          `Scanned "${report.filename}" -> ${report.verdict.toUpperCase()} (${report.findings.length} finding(s), ${report.scanDurationMs}ms).`
        );
        res.json({ report });
        return;
      }

      clearGgufScanCache();
      const result = collectAllGgufSecurityReports(cfg, true);
      lifecycle.addLog(
        'info',
        'gguf-security',
        `Rescanned ${result.reports.length} local GGUF file(s) in ${cfg.modelsDir}.`
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'GGUF scan failed.' });
    }
  });

  app.post('/api/security/gguf-inspect-slices', (req, res) => {
    try {
      const body = (req.body || {}) as {
        filename?: unknown;
        fileSizeBytes?: unknown;
        headBase64?: unknown;
        tailBase64?: unknown;
        tailOffset?: unknown;
      };

      const rawName = typeof body.filename === 'string' ? body.filename.trim() : '';
      const safeName = path.basename(rawName).slice(0, 255);
      if (!safeName || !safeName.toLowerCase().endsWith('.gguf')) {
        res.status(400).json({ error: 'Filename must be a valid .gguf file.' });
        return;
      }

      const fileSizeBytes = typeof body.fileSizeBytes === 'number' ? Math.floor(body.fileSizeBytes) : -1;
      const tailOffset = typeof body.tailOffset === 'number' ? Math.floor(body.tailOffset) : -1;
      if (
        !Number.isSafeInteger(fileSizeBytes) ||
        fileSizeBytes < 0 ||
        fileSizeBytes > 2_000_000_000_000 ||
        !Number.isSafeInteger(tailOffset) ||
        tailOffset < 0 ||
        tailOffset > fileSizeBytes
      ) {
        res.status(400).json({ error: 'Invalid file size or tail offset.' });
        return;
      }

      if (typeof body.headBase64 !== 'string' || typeof body.tailBase64 !== 'string') {
        res.status(400).json({ error: 'headBase64 and tailBase64 buffers are required.' });
        return;
      }
      if (body.headBase64.length > 6_000_000 || body.tailBase64.length > 400_000) {
        res.status(413).json({ error: 'Inspection slice exceeds maximum allowed size (4 MiB head / 256 KiB tail).' });
        return;
      }

      const headBuf = Buffer.from(body.headBase64, 'base64');
      const tailBuf = Buffer.from(body.tailBase64, 'base64');
      if (headBuf.length > 4 * 1024 * 1024 || tailBuf.length > 256 * 1024) {
        res.status(413).json({ error: 'Decoded slice exceeds maximum allowed size.' });
        return;
      }

      const report = inspectGgufBuffers({
        filename: safeName,
        filePath: `local-upload://${safeName}`,
        fileSizeBytes,
        headBuf,
        tailBuf,
        tailOffset,
      });

      lifecycle.addLog(
        report.verdict === 'blocked' ? 'error' : report.verdict === 'warning' ? 'warn' : 'info',
        'gguf-security',
        `Inspected "${safeName}" (${(fileSizeBytes / (1024 * 1024)).toFixed(1)} MiB) -> ${report.verdict.toUpperCase()} (${report.findings.length} finding(s), ${report.scanDurationMs}ms).`
      );

      res.json({ report });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect GGUF slices.' });
    }
  });

  app.post('/api/models', (req, res) => {
    try {
      const body = req.body as Partial<ModelEntry>;
      if (!body || typeof body.alias !== 'string') {
        res.status(400).json({ error: 'Model alias is required.' });
        return;
      }
      const entry = normalizeModelEntry(body.alias, body);
      const current = lifecycle.getConfig();
      const updated: DaemonConfig = {
        ...current,
        models: {
          ...current.models,
          [entry.alias]: entry,
        },
      };
      const rawYaml = saveConfigToDisk(updated);
      lifecycle.updateConfig(updated);
      lifecycle.addLog('info', 'registry', `Saved model preset "${entry.alias}" to models.yaml.`);
      res.json({ model: entry, config: updated, rawYaml });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid model configuration.' });
    }
  });

  app.put('/api/models/:alias', (req, res) => {
    try {
      const oldAlias = sanitizeAlias(req.params.alias);
      const body = req.body as Partial<ModelEntry>;
      const entry = normalizeModelEntry(body.alias || oldAlias, body);
      const current = lifecycle.getConfig();
      const nextModels = { ...current.models };
      if (oldAlias !== entry.alias) {
        delete nextModels[oldAlias];
      }
      nextModels[entry.alias] = entry;
      const updated: DaemonConfig = {
        ...current,
        models: nextModels,
      };
      const rawYaml = saveConfigToDisk(updated);
      lifecycle.updateConfig(updated);
      lifecycle.addLog('info', 'registry', `Updated model preset "${entry.alias}" in models.yaml.`);
      res.json({ model: entry, config: updated, rawYaml });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update model.' });
    }
  });

  app.delete('/api/models/:alias', async (req, res) => {
    try {
      const alias = sanitizeAlias(req.params.alias);
      const current = lifecycle.getConfig();
      if (!current.models[alias]) {
        res.status(404).json({ error: `Model "${alias}" not found.` });
        return;
      }
      if (lifecycle.getStatus().activeAlias === alias) {
        await lifecycle.unloadActive('model_deleted');
      }
      const nextModels = { ...current.models };
      delete nextModels[alias];
      const updated: DaemonConfig = {
        ...current,
        models: nextModels,
      };
      const rawYaml = saveConfigToDisk(updated);
      lifecycle.updateConfig(updated);
      lifecycle.addLog('info', 'registry', `Removed model preset "${alias}" from models.yaml.`);
      res.json({ config: updated, rawYaml });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete model.' });
    }
  });

  app.post('/api/models/preview-command', (req, res) => {
    try {
      const body = req.body as Partial<ModelEntry>;
      const entry = normalizeModelEntry(body.alias || 'preview-model', body);
      const built = buildLlamaServerCommand(lifecycle.getConfig(), entry);
      res.json({
        argv: built.fullArgv,
        shell: formatShellPreview(built.fullArgv),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid command config.' });
    }
  });

  app.patch('/api/config/settings', (req, res) => {
    try {
      const patch = req.body as Partial<DaemonConfig>;
      const current = lifecycle.getConfig();
      const merged: DaemonConfig = {
        ...current,
        upstreamPort: typeof patch.upstreamPort === 'number' ? patch.upstreamPort : current.upstreamPort,
        llamaServerBin: typeof patch.llamaServerBin === 'string' ? patch.llamaServerBin : current.llamaServerBin,
        modelsDir: typeof patch.modelsDir === 'string' ? patch.modelsDir : current.modelsDir,
        defaultKeepAliveSec:
          typeof patch.defaultKeepAliveSec === 'number' ? patch.defaultKeepAliveSec : current.defaultKeepAliveSec,
        healthCheckTimeoutMs:
          typeof patch.healthCheckTimeoutMs === 'number' ? patch.healthCheckTimeoutMs : current.healthCheckTimeoutMs,
        gracefulStopTimeoutMs:
          typeof patch.gracefulStopTimeoutMs === 'number' ? patch.gracefulStopTimeoutMs : current.gracefulStopTimeoutMs,
        executionMode:
          patch.executionMode === 'auto' || patch.executionMode === 'live' || patch.executionMode === 'harness'
            ? patch.executionMode
            : current.executionMode,
        ggufSecurityScan:
          typeof patch.ggufSecurityScan === 'boolean'
            ? patch.ggufSecurityScan
            : current.ggufSecurityScan,
      };
      const rawYaml = saveConfigToDisk(merged);
      const reloaded = loadConfigFromDisk();
      lifecycle.updateConfig(reloaded);
      lifecycle.addLog(
        'info',
        'config',
        `Updated daemon settings (mode=${reloaded.executionMode}, keep_alive=${reloaded.defaultKeepAliveSec}s, port=${reloaded.upstreamPort}, gguf_scan=${reloaded.ggufSecurityScan ? 'on' : 'off'}).`
      );
      res.json({ config: reloaded, rawYaml, status: lifecycle.getStatus() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid daemon settings.' });
    }
  });

  app.put('/api/config/yaml', (req, res) => {
    try {
      const raw = typeof req.body?.yaml === 'string' ? req.body.yaml : '';
      if (!raw.trim()) {
        res.status(400).json({ error: 'YAML content cannot be empty.' });
        return;
      }
      const { config, yaml } = parseAndSaveRawYaml(raw);
      lifecycle.updateConfig(config);
      lifecycle.addLog('info', 'config', `Validated and reloaded models.yaml (${Object.keys(config.models).length} models).`);
      res.json({ config, rawYaml: yaml });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'YAML syntax error.' });
    }
  });

  app.get('/api/config/export/llama-swap', (_req, res) => {
    const content = exportLlamaSwapYaml(lifecycle.getConfig());
    res.type('text/yaml').send(content);
  });

  app.get('/api/config/export/systemd', (_req, res) => {
    const content = exportSystemdUnit(lifecycle.getConfig());
    res.type('text/plain').send(content);
  });

  // Lifecycle controls
  app.post('/api/lifecycle/load', async (req, res) => {
    try {
      const alias = typeof req.body?.alias === 'string' ? req.body.alias.trim() : '';
      if (!alias) {
        res.status(400).json({ error: 'Model alias is required.' });
        return;
      }
      await lifecycle.ensureModelReady(alias, 'manual_load');
      orchestrator.syncActiveModelAlias(alias);
      res.json({ status: lifecycle.getStatus() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load model.',
        status: lifecycle.getStatus(),
      });
    }
  });

  app.post('/api/lifecycle/unload', async (_req, res) => {
    orchestrator.handleModelUnloaded();
    await lifecycle.unloadActive('manual_unload');
    res.json({ status: lifecycle.getStatus() });
  });

  // Compute Backend Detection, Rebuild & Self-Restart
  app.get('/api/runtime/backend', (_req, res) => {
    const state = backendBuilder.refresh(
      lifecycle.getConfig().llamaServerBin,
      orchestrator.getConfig().computeBackend
    );
    res.json(state);
  });

  app.post('/api/runtime/backend/rebuild', (req, res) => {
    const targetBackend = req.body?.backend;
    const customSourceDir = typeof req.body?.sourceDir === 'string' ? req.body.sourceDir : undefined;
    if (!isValidComputeBackend(targetBackend)) {
      res.status(400).json({
        error: 'Backend must be one of: vulkan, rocm, cuda, sycl, metal, cpu.',
      });
      return;
    }
    if (backendBuilder.getState().status === 'running') {
      res.status(409).json({ error: 'A backend rebuild is already in progress.' });
      return;
    }

    const currentCfg = lifecycle.getConfig();
    void backendBuilder.rebuildBackend({
      targetBackend,
      currentLlamaBin: currentCfg.llamaServerBin,
      customSourceDir,
      onBeforeBuildUnload: async () => {
        orchestrator.handleModelUnloaded();
        await lifecycle.unloadActive('backend_rebuild');
      },
      onBuildSucceeded: (newBinaryPath, builtBackend) => {
        const latest = lifecycle.getConfig();
        const updated: DaemonConfig = {
          ...latest,
          llamaServerBin: newBinaryPath,
        };
        saveConfigToDisk(updated);
        lifecycle.updateConfig(updated);
        orchestrator.updateConfig({ computeBackend: builtBackend });
        lifecycle.addLog(
          'lifecycle',
          'backend',
          `Rebuilt llama-server for ${builtBackend.toUpperCase()} at ${newBinaryPath}`
        );
      },
    });

    res.json({ started: true, state: backendBuilder.getState() });
  });

  app.post('/api/runtime/backend/cancel', (_req, res) => {
    backendBuilder.cancelBuild();
    res.json({ state: backendBuilder.getState() });
  });

  app.post('/api/runtime/restart', (_req, res) => {
    res.json({ restarting: true });
    setTimeout(async () => {
      try {
        orchestrator.handleModelUnloaded();
        mcpManager.shutdownAll();
        await lifecycle.unloadActive('app_restart');
        httpServer.close(() => {
          const child = spawn(process.execPath, process.argv.slice(1), {
            cwd: LLAMERO_APP_ROOT,
            env: process.env,
            detached: true,
            stdio: 'ignore',
          });
          child.unref();
          process.exit(0);
        });
      } catch {
        process.exit(0);
      }
    }, 250);
  });

  app.delete('/api/logs', (_req, res) => {
    lifecycle.clearLogs();
    res.json({ ok: true });
  });

  // =========================================================================
  // 3. Hugging Face Hub Search, File Inspector & Model Puller
  // =========================================================================

  app.get('/api/hf/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const sortRaw = typeof req.query.sort === 'string' ? req.query.sort : 'downloads';
      const sort = sortRaw === 'likes' || sortRaw === 'lastModified' ? sortRaw : 'downloads';
      const results = await searchHfGgufModels(q, sort, 18);
      res.json({ models: results });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach Hugging Face Hub.',
      });
    }
  });

  app.get('/api/hf/files', async (req, res) => {
    try {
      const repo = typeof req.query.repo === 'string' ? req.query.repo : '';
      const files = await listHfRepoGgufFiles(repo);
      const suggested = files.map((f) => ({
        ...f,
        suggestedAlias: suggestAlias(repo, f.quant),
      }));
      res.json({ repo, files: suggested });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to inspect repository GGUF files.',
      });
    }
  });

  app.post('/api/hf/pull', (req, res) => {
    try {
      const body = req.body as {
        repoId?: string;
        filePath?: string;
        quant?: string;
        alias?: string;
        method?: PullMethod;
        sizeBytes?: number;
        scanAfterPull?: boolean;
        pipelineTag?: string | null;
      };
      const method: PullMethod =
        body.method === 'direct-http' || body.method === 'huggingface-cli' ? body.method : 'hf-flag';

      const job = pullManager.startPull({
        config: lifecycle.getConfig(),
        repoId: String(body.repoId || ''),
        filePath: String(body.filePath || ''),
        quant: String(body.quant || 'Q4_K_M'),
        alias: String(body.alias || ''),
        method,
        sizeBytes: typeof body.sizeBytes === 'number' ? body.sizeBytes : 0,
        hfCliPath: lifecycle.getStatus().hostInfo.hfCliPath,
        scanAfterPull: typeof body.scanAfterPull === 'boolean' ? body.scanAfterPull : undefined,
        pipelineTag: typeof body.pipelineTag === 'string' ? body.pipelineTag : null,
      });

      res.json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid pull request.' });
    }
  });

  app.post('/api/hf/pull/:id/cancel', (req, res) => {
    const ok = pullManager.cancelJob(req.params.id);
    res.json({ cancelled: ok });
  });

  // =========================================================================
  // 4. Local IDE Harness, Workspace, MCP & Mission Control API (/api/*)
  // =========================================================================

  app.get('/api/harness/state', (_req, res) => {
    res.json({
      config: orchestrator.getConfig(),
      sessions: orchestrator.listSessions(),
      mcpRuntimes: mcpManager.listRuntimes(),
      pendingApprovals: orchestrator.listPendingApprovals(),
      pendingQuestions: orchestrator.listPendingQuestions(),
      oauth: oauthManager.getSnapshot(),
    });
  });

  // =========================================================================
  // 4b. OAuth 2.1 Sign-In (Remote MCP Servers + External Model Providers)
  // =========================================================================

  const getStateCookieOptions = () => {
    const useHttps = isHttpsOrigin(getAppBaseUrl(PORT));
    return {
      httpOnly: true,
      secure: useHttps,
      sameSite: (useHttps ? 'none' : 'lax') as 'none' | 'lax',
      path: '/auth/callback',
      maxAge: 10 * 60 * 1000,
    };
  };

  const checkOAuthOrigin = (req: Request, res: Response): boolean => {
    const origin = req.headers.origin;
    if (origin && !isAllowedOAuthOrigin(origin, PORT)) {
      res.status(403).json({ error: 'Forbidden origin for OAuth request.' });
      return false;
    }
    return true;
  };

  const isLocalDesktopRequest = (req: Request): boolean => {
    const host = (req.headers.host || '').toLowerCase();
    const isLoopback = host.startsWith('127.0.0.1') || host.startsWith('localhost');
    const explicitDesktop = req.body?.desktop === true;
    const noRemotePublicUrl = !process.env['LLAMERO_PUBLIC_URL']?.trim();
    return isLoopback && explicitDesktop && noRemotePublicUrl;
  };

  app.get('/api/oauth/state', (_req, res) => {
    res.json(oauthManager.getSnapshot());
  });

  app.post('/api/oauth/mcp/:id/start', async (req, res) => {
    if (!checkOAuthOrigin(req, res)) return;
    try {
      const server = orchestrator.getConfig().mcpServers[req.params.id];
      if (!server) {
        res.status(404).json({ error: `MCP server "${req.params.id}" not found.` });
        return;
      }
      const { authUrl, nonce, redirectUri } = await oauthManager.startMcpOAuth(server, {
        isDesktopClient: isLocalDesktopRequest(req),
      });
      res.cookie(OAUTH_STATE_COOKIE, nonce, getStateCookieOptions());
      res.json({ url: authUrl, redirectUri });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not initiate MCP OAuth sign-in.',
      });
    }
  });

  app.post('/api/oauth/mcp/:id/logout', (req, res) => {
    if (!checkOAuthOrigin(req, res)) return;
    oauthManager.clearMcpAuth(req.params.id);
    mcpManager.disconnectServer(req.params.id);
    orchestrator.setMcpConnectedPersisted(req.params.id, false);
    res.json({ ok: true, oauth: oauthManager.getSnapshot() });
  });

  app.post('/api/oauth/provider/:id/start', (req, res) => {
    if (!checkOAuthOrigin(req, res)) return;
    try {
      const providerId = req.params.id as ModelProviderId;
      const { authUrl, nonce, redirectUri } = oauthManager.startProviderOAuth(providerId, {
        isDesktopClient: isLocalDesktopRequest(req),
      });
      res.cookie(OAUTH_STATE_COOKIE, nonce, getStateCookieOptions());
      res.json({ url: authUrl, redirectUri });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not initiate provider OAuth sign-in.',
      });
    }
  });

  app.post('/api/providers/:id/credentials', (req, res) => {
    if (!checkOAuthOrigin(req, res)) return;
    try {
      const providerId = req.params.id as ModelProviderId;
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';
      const accountLabel = typeof req.body?.accountLabel === 'string' ? req.body.accountLabel : undefined;
      oauthManager.setProviderApiKey(providerId, apiKey, accountLabel);
      res.json({ ok: true, oauth: oauthManager.getSnapshot() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not save provider credentials.',
      });
    }
  });

  app.post('/api/providers/:id/logout', (req, res) => {
    if (!checkOAuthOrigin(req, res)) return;
    oauthManager.clearProviderAuth(req.params.id as ModelProviderId);
    res.json({ ok: true, oauth: oauthManager.getSnapshot() });
  });

  const handleOAuthCallbackRoute = async (req: Request, res: Response) => {
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieNonce = cookies[OAUTH_STATE_COOKIE];
    const clearOpts = getStateCookieOptions();
    res.clearCookie(OAUTH_STATE_COOKIE, {
      httpOnly: clearOpts.httpOnly,
      secure: clearOpts.secure,
      sameSite: clearOpts.sameSite,
      path: clearOpts.path,
    });

    try {
      const result = await oauthManager.handleCallback({
        code: typeof req.query.code === 'string' ? req.query.code : undefined,
        state: typeof req.query.state === 'string' ? req.query.state : undefined,
        error: typeof req.query.error === 'string' ? req.query.error : undefined,
        errorDescription:
          typeof req.query.error_description === 'string' ? req.query.error_description : undefined,
        cookieNonce,
      });

      if (result.kind === 'mcp') {
        void mcpManager
          .connectServer(result.targetId)
          .then((rt) => {
            if (rt.status === 'connected') {
              orchestrator.setMcpConnectedPersisted(result.targetId, true);
            }
          })
          .catch(() => {
            // status/error surfaced via SSE
          });
      }

      res
        .status(200)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(renderOAuthCallbackHtml(true, result));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OAuth authentication failed.';
      lifecycle.addLog('error', 'oauth', message);
      res
        .status(400)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(renderOAuthCallbackHtml(false, { message }));
    }
  };

  app.get('/auth/callback', handleOAuthCallbackRoute);
  app.get('/auth/callback/', handleOAuthCallbackRoute);

  app.patch('/api/harness/config', (req, res) => {
    try {
      const patch = req.body as Partial<HarnessConfig>;
      const updated = orchestrator.updateConfig(patch);
      res.json({ config: updated, mcpRuntimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update harness config.' });
    }
  });

  app.post('/api/extensions/rescan', (_req, res) => {
    try {
      const updated = orchestrator.rescanExtensions();
      res.json({ config: updated, mcpRuntimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to rescan extensions folder.' });
    }
  });

  app.post('/api/extensions/tools', (req, res) => {
    try {
      const { name, description, language, code } = req.body as {
        name?: string;
        description?: string;
        language?: 'sh' | 'py' | 'js';
        code?: string;
      };
      if (!name?.trim() || !code?.trim()) {
        res.status(400).json({ error: 'Tool name and script code are required.' });
        return;
      }
      const lang = language === 'py' || language === 'js' ? language : 'sh';
      const updated = orchestrator.createCustomTool({
        name: name.trim(),
        description: description?.trim() || '',
        language: lang,
        code,
      });
      res.json({ config: updated, mcpRuntimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create custom tool.' });
    }
  });

  app.delete('/api/extensions/tools/:filePath', (req, res) => {
    try {
      const updated = orchestrator.deleteCustomTool(req.params.filePath);
      res.json({ config: updated, mcpRuntimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove custom tool.' });
    }
  });

  app.get('/api/workspace/tree', (req, res) => {
    try {
      const requested = typeof req.query.path === 'string' && req.query.path.trim()
        ? req.query.path.trim()
        : orchestrator.getConfig().activeWorkspace;
      const tree = listWorkspaceTree(requested);
      const files = flattenWorkspaceFiles(tree);
      const agentsMd = readAgentsMd(requested);
      const git = getWorkspaceGitInfo(requested);
      res.json({ workspacePath: requested, tree, files, agentsMd, git });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not inspect workspace.' });
    }
  });

  app.get('/api/workspace/file', (req, res) => {
    try {
      const target = typeof req.query.path === 'string' ? req.query.path : '';
      const workspace = typeof req.query.workspace === 'string' && req.query.workspace.trim()
        ? req.query.workspace.trim()
        : orchestrator.getConfig().activeWorkspace;
      const result = readWorkspaceFile(workspace, target);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not read file.' });
    }
  });

  app.put('/api/workspace/file', (req, res) => {
    try {
      const filePath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
      if (!filePath) {
        res.status(400).json({ error: 'File path is required.' });
        return;
      }
      if (typeof req.body?.content !== 'string') {
        res.status(400).json({ error: 'File content must be provided as a string.' });
        return;
      }
      const content = req.body.content;
      const workspace = typeof req.body?.workspace === 'string' && req.body.workspace.trim()
        ? req.body.workspace.trim()
        : orchestrator.getConfig().activeWorkspace;
      const result = writeWorkspaceFile(workspace, filePath, content);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save file.' });
    }
  });

  app.get('/api/workspace/search', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const workspace = typeof req.query.workspace === 'string' && req.query.workspace.trim()
        ? req.query.workspace.trim()
        : orchestrator.getConfig().activeWorkspace;
      res.json({ matches: searchWorkspaceText(workspace, q) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Search failed.' });
    }
  });

  app.post('/api/workspace/git/revert', (req, res) => {
    try {
      const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
      const workspace = typeof req.body?.workspace === 'string' && req.body.workspace.trim()
        ? req.body.workspace.trim()
        : orchestrator.getConfig().activeWorkspace;
      revertWorkspaceGitFile(workspace, filePath);
      res.json({ ok: true, git: getWorkspaceGitInfo(workspace) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Git revert failed.' });
    }
  });

  app.get('/api/workspace/browser/info', (_req, res) => {
    try {
      res.json(getBrowserEnvironmentInfo());
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Could not detect system default browser.',
      });
    }
  });

  app.post('/api/workspace/browser/open', (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      const browserId =
        typeof req.body?.browserId === 'string' && req.body.browserId.trim()
          ? req.body.browserId.trim()
          : 'system-default';
      const result = launchUrlInBrowser(url, browserId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Could not open URL in browser.',
      });
    }
  });

  app.post('/api/sessions', (req, res) => {
    try {
      const body = (req.body || {}) as {
        title?: string;
        workspacePath?: string;
        agentId?: string;
        mode?: AgentMode;
        personaId?: string | null;
        modelAlias?: string;
      };
      const session = orchestrator.createSession({
        title: typeof body.title === 'string' ? body.title : undefined,
        workspacePath: typeof body.workspacePath === 'string' ? body.workspacePath : undefined,
        agentId: typeof body.agentId === 'string' ? body.agentId : undefined,
        mode: body.mode === 'build' || body.mode === 'plan' ? body.mode : undefined,
        personaId:
          typeof body.personaId === 'string' || body.personaId === null
            ? body.personaId
            : undefined,
        modelAlias: typeof body.modelAlias === 'string' ? body.modelAlias : undefined,
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create session.' });
    }
  });

  app.patch('/api/sessions/:id', (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const session = orchestrator.updateSessionMeta(req.params.id, {
        ...(typeof body.title === 'string' ? { title: body.title } : {}),
        ...(typeof body.workspacePath === 'string' ? { workspacePath: body.workspacePath } : {}),
        ...(typeof body.agentId === 'string' ? { agentId: body.agentId } : {}),
        ...(body.mode === 'build' || body.mode === 'plan' ? { mode: body.mode } : {}),
        ...(typeof body.personaId === 'string' || body.personaId === null
          ? { personaId: body.personaId }
          : {}),
        ...(typeof body.modelAlias === 'string' ? { modelAlias: body.modelAlias } : {}),
        ...(body.verification !== undefined
          ? { verification: body.verification as VerificationConfig | null }
          : {}),
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update session.' });
    }
  });

  app.post('/api/sessions/:id/verify', async (req, res) => {
    try {
      const command = typeof req.body?.command === 'string' ? req.body.command.trim() : undefined;
      const result = await orchestrator.runSessionVerification(req.params.id, command);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
    }
  });

  app.get('/api/sessions/:id/kv-cache', (req, res) => {
    const session = orchestrator.getSession(req.params.id);
    const status = getSessionKvCacheStatus(req.params.id, session?.modelAlias);
    res.json(status);
  });

  app.post('/api/sessions/:id/kv-cache/save', async (req, res) => {
    try {
      const session = orchestrator.getSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      if (lifecycle.getEffectiveMode() !== 'live' || lifecycle.getStatus().state !== 'running') {
        res.status(400).json({ error: 'Local llama-server is not running.' });
        return;
      }
      const result = await saveSessionKvCache(
        lifecycle.getConfig().upstreamPort,
        session.id,
        session.modelAlias
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'KV cache save failed.' });
    }
  });

  app.post('/api/sessions/:id/kv-cache/restore', async (req, res) => {
    try {
      const session = orchestrator.getSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      if (lifecycle.getEffectiveMode() !== 'live' || lifecycle.getStatus().state !== 'running') {
        res.status(400).json({ error: 'Local llama-server is not running.' });
        return;
      }
      const result = await restoreSessionKvCache(
        lifecycle.getConfig().upstreamPort,
        session.id,
        session.modelAlias
      );
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'KV cache restore failed.' });
    }
  });

  app.delete('/api/sessions/:id/kv-cache', (req, res) => {
    const removed = deleteSessionKvCache(req.params.id);
    res.json({ ok: true, removed });
  });

  app.post('/api/models/auto-tune', (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const daemonCfg = lifecycle.getConfig();
      const status = lifecycle.getStatus();
      const alias = typeof body.alias === 'string' ? body.alias.trim() : '';
      const existing = alias ? daemonCfg.models[alias] : undefined;

      // Always sample fresh GPU/VRAM telemetry (with NVIDIA retry enabled) and probe llama-server --list-devices
      telemetry.setLlamaServerBin(daemonCfg.llamaServerBin);
      latestTelemetry = telemetry.sample(status.pid, { forceGpuRetry: true });
      const llamaDeviceProbe =
        status.effectiveMode === 'live' && status.hostInfo.llamaServerFound
          ? probeLlamaServerDevices(status.hostInfo.llamaServerPath || daemonCfg.llamaServerBin, {
              force: true,
            })
          : null;

      const sizeBytes =
        typeof body.sizeBytes === 'number' && Number.isFinite(body.sizeBytes) && body.sizeBytes > 0
          ? body.sizeBytes
          : undefined;
      const source =
        body.source === 'local' || body.source === 'huggingface'
          ? body.source
          : existing?.source;

      const recommendation = computeAutoTuneRecommendation(
        {
          alias: alias || existing?.alias || 'model',
          source,
          ggufPath:
            typeof body.ggufPath === 'string' ? body.ggufPath : existing?.ggufPath || '',
          hfRepo:
            typeof body.hfRepo === 'string' ? body.hfRepo : existing?.hfRepo || '',
          hfQuant:
            typeof body.hfQuant === 'string' ? body.hfQuant : existing?.hfQuant || '',
          parallel:
            typeof body.parallel === 'number' && body.parallel > 0
              ? body.parallel
              : existing?.llamaArgs.parallel || 1,
          sizeBytes,
        },
        daemonCfg,
        latestTelemetry,
        status.hostInfo,
        {
          llamaDeviceProbe,
          hasActiveLoadedModel: Boolean(status.activeAlias && status.state === 'running'),
        }
      );
      res.json(recommendation);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Auto-tune failed.' });
    }
  });

  app.delete('/api/sessions/:id', (req, res) => {
    try {
      orchestrator.deleteSession(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete session.' });
    }
  });

  app.post('/api/sessions/:id/attachments', (req, res) => {
    try {
      const session = orchestrator.getSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      const rawFiles = Array.isArray(req.body?.files) ? req.body.files : [];
      if (rawFiles.length === 0) {
        res.status(400).json({ error: 'At least one file is required.' });
        return;
      }
      if (rawFiles.length > 8) {
        res.status(400).json({ error: 'You can attach up to 8 files at once.' });
        return;
      }
      const saved: Array<{
        ref: string;
        name: string;
        sizeBytes: number;
        isImage: boolean;
        previewUrl: string | null;
      }> = [];
      for (const item of rawFiles) {
        const name = typeof item?.name === 'string' ? item.name.trim() : '';
        const mimeType = typeof item?.mimeType === 'string' ? item.mimeType.trim() : undefined;
        const dataBase64 = typeof item?.dataBase64 === 'string' ? item.dataBase64.trim() : '';
        if (!name || !dataBase64) {
          res.status(400).json({ error: 'Each file must include a name and base64 payload.' });
          return;
        }
        const stripped = dataBase64.includes(',') && dataBase64.startsWith('data:')
          ? dataBase64.slice(dataBase64.indexOf(',') + 1)
          : dataBase64;
        // 20 MB binary cap -> ~26.7 MB base64; reject oversized payloads before allocating Buffer
        if (stripped.length > 28 * 1024 * 1024) {
          res.status(413).json({ error: `Attachment "${name}" exceeds the 20 MB size limit.` });
          return;
        }
        const buf = Buffer.from(stripped, 'base64');
        const stored = saveSessionAttachment(session.id, name, buf, mimeType);
        saved.push({
          ref: stored.ref,
          name: stored.displayName,
          sizeBytes: stored.sizeBytes,
          isImage: stored.isImage,
          previewUrl: stored.isImage
            ? `/api/workspace/attachment-preview?ref=${encodeURIComponent(stored.ref)}`
            : null,
        });
      }
      res.json({ attachments: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload attachment.' });
    }
  });

  app.get('/api/workspace/attachment-preview', (req, res) => {
    try {
      const ref = typeof req.query.ref === 'string' ? req.query.ref.trim() : '';
      if (!ref) {
        res.status(400).json({ error: 'ref query parameter is required.' });
        return;
      }
      const sessionId = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
      const session = sessionId ? orchestrator.getSession(sessionId) : null;
      const workspace = session?.workspacePath || orchestrator.getConfig().activeWorkspace;
      const resolved = resolveAttachmentPath(workspace, ref);
      const mimeType = getImageMimeType(resolved.absolutePath);
      if (!mimeType) {
        res.status(415).json({ error: 'Preview is only available for supported image files.' });
        return;
      }
      const stat = fs.statSync(resolved.absolutePath);
      if (!stat.isFile()) {
        res.status(404).json({ error: 'Attachment not found.' });
        return;
      }
      res.setHeader('Content-Type', mimeType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, max-age=300');
      const stream = fs.createReadStream(resolved.absolutePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.status(404).json({ error: 'Attachment preview unavailable.' });
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Attachment preview unavailable.' });
    }
  });

  app.post('/api/sessions/:id/messages', async (req, res) => {
    try {
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const attachments = Array.isArray(req.body?.attachments)
        ? req.body.attachments.filter((x: unknown): x is string => typeof x === 'string')
        : [];
      const session = await orchestrator.sendUserPrompt(req.params.id, content, attachments);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to send message.' });
    }
  });

  app.post('/api/sessions/:id/stop', (req, res) => {
    orchestrator.stopSession(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/sessions/:id/compact', async (req, res) => {
    try {
      const instructions =
        typeof req.body?.instructions === 'string' ? req.body.instructions.trim() : undefined;
      const session = await orchestrator.compactSession(req.params.id, {
        trigger: 'manual',
        instructions,
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Compact failed.' });
    }
  });

  app.post('/api/sessions/:id/rewind', async (req, res) => {
    try {
      const checkpointId = typeof req.body?.checkpointId === 'string' ? req.body.checkpointId.trim() : '';
      const restoreFiles = req.body?.restoreFiles !== false;
      if (!checkpointId) {
        res.status(400).json({ error: 'checkpointId is required.' });
        return;
      }
      const result = await orchestrator.rewindSessionToCheckpoint(
        req.params.id,
        checkpointId,
        restoreFiles
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rewind failed.' });
    }
  });

  app.get('/api/hooks', (_req, res) => {
    res.json({ hooks: orchestrator.getConfig().hooks || [] });
  });

  app.put('/api/hooks', (req, res) => {
    try {
      const rawHooks = Array.isArray(req.body?.hooks) ? req.body.hooks : null;
      if (!rawHooks) {
        res.status(400).json({ error: 'hooks array is required.' });
        return;
      }
      const updated = orchestrator.updateConfig({ hooks: rawHooks });
      res.json({ hooks: updated.hooks || [] });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update hooks.' });
    }
  });

  app.post('/api/sessions/:id/init-agents', (req, res) => {
    try {
      const workspacePath =
        typeof req.body?.workspacePath === 'string' && req.body.workspacePath.trim()
          ? req.body.workspacePath.trim()
          : undefined;
      const result = orchestrator.initAgentsMd(req.params.id, workspacePath);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to initialize AGENTS.md.' });
    }
  });

  app.post('/api/sessions/:id/comments', (req, res) => {
    try {
      const artifactType = req.body?.artifactType as ArtifactType | 'diff';
      const sectionRef = typeof req.body?.sectionRef === 'string' ? req.body.sectionRef : 'General';
      const selectedText = typeof req.body?.selectedText === 'string' ? req.body.selectedText : undefined;
      const body = typeof req.body?.body === 'string' ? req.body.body : '';
      if (!body.trim()) {
        res.status(400).json({ error: 'Comment text is required.' });
        return;
      }
      const session = orchestrator.addReviewComment(req.params.id, {
        artifactType,
        sectionRef,
        selectedText,
        body,
      });
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add comment.' });
    }
  });

  app.post('/api/sessions/:id/comments/:commentId/toggle', (req, res) => {
    try {
      const session = orchestrator.toggleCommentResolved(req.params.id, req.params.commentId);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update comment.' });
    }
  });

  app.post('/api/sessions/:id/plan/approve', async (req, res) => {
    try {
      await orchestrator.approvePlanAndBuild(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not approve plan.' });
    }
  });

  app.post('/api/sessions/:id/plan/revise', async (req, res) => {
    try {
      await orchestrator.requestPlanRevision(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not request plan revision.' });
    }
  });

  app.post('/api/approvals/:id', (req, res) => {
    const decision = req.body?.decision;
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
    if (decision !== 'once' && decision !== 'session' && decision !== 'deny') {
      res.status(400).json({ error: 'Decision must be once, session, or deny.' });
      return;
    }
    const ok = orchestrator.resolveApproval(req.params.id, decision, note);
    res.json({ ok });
  });

  app.post('/api/questions/:id', (req, res) => {
    const skipped = Boolean(req.body?.skipped);
    const rawAnswers: unknown[] = Array.isArray(req.body?.answers) ? req.body.answers : [];
    if (!skipped && !Array.isArray(req.body?.answers)) {
      res.status(400).json({ error: 'Answers array is required unless skipped is true.' });
      return;
    }
    const sanitizedAnswers = rawAnswers
      .slice(0, 12)
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        questionId: String(item.questionId || '').trim().slice(0, 64),
        question: String(item.question || '').trim().slice(0, 400),
        selectedOptions: Array.isArray(item.selectedOptions)
          ? (item.selectedOptions as unknown[])
              .slice(0, 10)
              .filter((o): o is string => typeof o === 'string')
              .map((o) => o.trim().slice(0, 200))
              .filter(Boolean)
          : [],
        customAnswer:
          typeof item.customAnswer === 'string' && item.customAnswer.trim()
            ? item.customAnswer.trim().slice(0, 2000)
            : undefined,
      }));

    const ok = orchestrator.resolveQuestion(req.params.id, {
      answers: sanitizedAnswers,
      skipped,
    });
    if (!ok) {
      res.status(404).json({ error: 'Pending question not found or already resolved.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/mcp/:id/connect', async (req, res) => {
    try {
      const runtime = await mcpManager.connectServer(req.params.id);
      if (runtime.status === 'connected') {
        orchestrator.setMcpConnectedPersisted(req.params.id, true);
      }
      res.json({ runtime, runtimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MCP connect failed.' });
    }
  });

  app.post('/api/mcp/:id/disconnect', (req, res) => {
    mcpManager.disconnectServer(req.params.id);
    orchestrator.setMcpConnectedPersisted(req.params.id, false);
    res.json({ runtimes: mcpManager.listRuntimes() });
  });

  // =========================================================================
  // 4b. Network, WireGuard Tunnels, Tor Bridges & VPN Services
  // =========================================================================

  app.get('/api/network/state', (_req, res) => {
    res.json(networkManager.getSnapshot());
  });

  app.post('/api/network/rescan', (_req, res) => {
    res.json(networkManager.rescanHostTools());
  });

  app.patch('/api/network/wireguard/config', (req, res) => {
    try {
      res.json(networkManager.updateWireGuardConfig(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid WireGuard config.' });
    }
  });

  app.post('/api/network/wireguard/keys/regenerate', (_req, res) => {
    try {
      res.json(networkManager.regenerateWireGuardServerKeys());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Key regeneration failed.' });
    }
  });

  app.post('/api/network/wireguard/up', async (_req, res) => {
    try {
      res.json(await networkManager.bringWireGuardUp());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not start WireGuard tunnel.' });
    }
  });

  app.post('/api/network/wireguard/down', async (_req, res) => {
    try {
      res.json(await networkManager.bringWireGuardDown());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not stop WireGuard tunnel.' });
    }
  });

  app.post('/api/network/wireguard/peers', (req, res) => {
    try {
      const result = networkManager.addWireGuardPeer(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add WireGuard peer.' });
    }
  });

  app.patch('/api/network/wireguard/peers/:id', (req, res) => {
    try {
      res.json(networkManager.updateWireGuardPeer(req.params.id, req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update peer.' });
    }
  });

  app.delete('/api/network/wireguard/peers/:id', (req, res) => {
    try {
      res.json(networkManager.deleteWireGuardPeer(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete peer.' });
    }
  });

  app.get('/api/network/wireguard/peers/:id/config', async (req, res) => {
    try {
      const bundle = await networkManager.buildPeerClientBundle(req.params.id);
      res.json(bundle);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Peer not found.' });
    }
  });

  app.get('/api/network/export/:kind', (req, res) => {
    const kind = req.params.kind;
    if (kind === 'wg-server') {
      res.json({
        filename: `${networkManager.getSnapshot().wireguard.config.interfaceName}.conf`,
        content: networkManager.renderWireGuardServerConfig(true),
      });
      return;
    }
    if (kind === 'wg-systemd') {
      res.json({
        filename: 'llamero-wg.service',
        content: networkManager.exportWireGuardSystemdUnit(),
      });
      return;
    }
    if (kind === 'torrc') {
      res.json({
        filename: 'torrc',
        content: networkManager.renderTorrc(),
      });
      return;
    }
    res.status(404).json({ error: 'Unknown export target.' });
  });

  app.patch('/api/network/tor/config', (req, res) => {
    try {
      res.json(networkManager.updateTorConfig(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Tor configuration.' });
    }
  });

  app.post('/api/network/tor/bridges', (req, res) => {
    try {
      const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText : '';
      const label = typeof req.body?.label === 'string' ? req.body.label : undefined;
      res.json(networkManager.addTorBridges(rawText, label));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Tor bridge line.' });
    }
  });

  app.patch('/api/network/tor/bridges/:id', (req, res) => {
    try {
      const enabled = Boolean(req.body?.enabled);
      res.json(networkManager.toggleTorBridge(req.params.id, enabled));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update Tor bridge.' });
    }
  });

  app.delete('/api/network/tor/bridges/:id', (req, res) => {
    try {
      res.json(networkManager.deleteTorBridge(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not remove Tor bridge.' });
    }
  });

  app.post('/api/network/tor/start', (_req, res) => {
    try {
      res.json(networkManager.startTor());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not start Tor.' });
    }
  });

  app.post('/api/network/tor/stop', (_req, res) => {
    res.json(networkManager.stopTor());
  });

  app.post('/api/network/tor/newnym', async (_req, res) => {
    try {
      res.json(await networkManager.requestTorNewCircuit());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not request new Tor circuit.' });
    }
  });

  app.post('/api/network/vpn/profiles', (req, res) => {
    try {
      res.json(networkManager.createVpnProfile(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save VPN profile.' });
    }
  });

  app.delete('/api/network/vpn/profiles/:id', (req, res) => {
    try {
      res.json(networkManager.deleteVpnProfile(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not delete VPN profile.' });
    }
  });

  app.post('/api/network/vpn/profiles/:id/connect', async (req, res) => {
    try {
      res.json(await networkManager.connectVpn(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not connect VPN.' });
    }
  });

  app.post('/api/network/vpn/disconnect', async (_req, res) => {
    try {
      res.json(await networkManager.disconnectVpn());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not disconnect VPN.' });
    }
  });

  app.patch('/api/network/routing', (req, res) => {
    try {
      res.json(networkManager.updateRoutingPolicy(req.body || {}));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid routing policy.' });
    }
  });

  app.post('/api/network/routing/token/generate', (_req, res) => {
    try {
      res.json(networkManager.generateRemoteAccessToken());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not generate token.' });
    }
  });

  app.delete('/api/network/routing/token', (_req, res) => {
    res.json(networkManager.revokeRemoteAccessToken());
  });

  // =========================================================================
  // 4b-bis. Native Multi-Agent Swarm Orchestration API (/api/swarm/*)
  // =========================================================================

  app.get('/api/swarm/state', (req, res) => {
    const ws =
      typeof req.query.workspacePath === 'string' && req.query.workspacePath.trim()
        ? req.query.workspacePath.trim()
        : orchestrator.getConfig().activeWorkspace;
    const modelAlias =
      typeof req.query.modelAlias === 'string' && req.query.modelAlias.trim()
        ? req.query.modelAlias.trim()
        : lifecycle.getStatus().activeAlias;
    res.json(swarmManager.getSnapshot(ws, modelAlias));
  });

  app.post('/api/swarm/launch', (req, res) => {
    try {
      const body = (req.body || {}) as Partial<SwarmLaunchRequest>;
      const run = swarmManager.launchSwarm({
        title: typeof body.title === 'string' ? body.title : undefined,
        goal: typeof body.goal === 'string' ? body.goal : '',
        topology: body.topology === 'coordinator_team' ? 'coordinator_team' : 'smolswarm_peers',
        modelAlias: typeof body.modelAlias === 'string' ? body.modelAlias : '',
        agentCount: typeof body.agentCount === 'number' ? body.agentCount : undefined,
        useGitWorktrees: typeof body.useGitWorktrees === 'boolean' ? body.useGitWorktrees : false,
        includeVerifier: typeof body.includeVerifier === 'boolean' ? body.includeVerifier : true,
        maxTurnsPerAgent:
          typeof body.maxTurnsPerAgent === 'number' ? body.maxTurnsPerAgent : undefined,
        workspacePath: typeof body.workspacePath === 'string' ? body.workspacePath : undefined,
      });
      res.json({
        run,
        snapshot: swarmManager.getSnapshot(run.workspacePath, run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to launch swarm.' });
    }
  });

  app.post('/api/swarm/:id/post', (req, res) => {
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const channel = typeof req.body?.channel === 'string' ? req.body.channel : undefined;
      const result = swarmManager.postUserMessage(req.params.id, text, channel);
      res.json({
        ...result,
        snapshot: swarmManager.getSnapshot(result.run.workspacePath, result.run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to post board message.' });
    }
  });

  app.post('/api/swarm/:id/stop', (req, res) => {
    try {
      const run = swarmManager.stopSwarm(req.params.id);
      res.json({
        run,
        snapshot: swarmManager.getSnapshot(run.workspacePath, run.modelAlias),
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Swarm run not found.' });
    }
  });

  app.post('/api/swarm/:id/members/:name/stop', (req, res) => {
    try {
      const run = swarmManager.stopMember(req.params.id, req.params.name);
      res.json({
        run,
        snapshot: swarmManager.getSnapshot(run.workspacePath, run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not stop swarm member.' });
    }
  });

  app.post('/api/swarm/:id/members', (req, res) => {
    try {
      const result = swarmManager.addMember(req.params.id, {
        name: String(req.body?.name || ''),
        brief: String(req.body?.brief || ''),
        role: req.body?.role,
        modelAlias: typeof req.body?.modelAlias === 'string' ? req.body.modelAlias : undefined,
        wakeMode: req.body?.wakeMode,
      });
      res.json({
        ...result,
        snapshot: swarmManager.getSnapshot(result.run.workspacePath, result.run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add swarm member.' });
    }
  });

  app.post('/api/swarm/:id/members/:name/wake', (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
      const result = swarmManager.wakeOrRestartMember(req.params.id, req.params.name, prompt);
      res.json({
        ...result,
        snapshot: swarmManager.getSnapshot(result.run.workspacePath, result.run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not wake swarm member.' });
    }
  });

  app.post('/api/swarm/:id/members/:name/model', (req, res) => {
    try {
      const modelAlias = String(req.body?.modelAlias || '');
      const result = swarmManager.switchMemberModel(req.params.id, req.params.name, modelAlias);
      res.json({
        ...result,
        snapshot: swarmManager.getSnapshot(result.run.workspacePath, result.run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not switch member model.' });
    }
  });

  app.post('/api/swarm/:id/channels', (req, res) => {
    try {
      const name = String(req.body?.name || '');
      const description = typeof req.body?.description === 'string' ? req.body.description : undefined;
      const result = swarmManager.createChannel(req.params.id, name, description);
      res.json({
        ...result,
        snapshot: swarmManager.getSnapshot(result.run.workspacePath, result.run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create channel.' });
    }
  });

  app.post('/api/swarm/:id/merge', (req, res) => {
    try {
      const result = swarmManager.mergeMemberBranches(req.params.id);
      const run = swarmManager.getRun(req.params.id);
      res.json({
        ...result,
        snapshot: run ? swarmManager.getSnapshot(run.workspacePath, run.modelAlias) : undefined,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not merge swarm branches.' });
    }
  });

  app.post('/api/swarm/:id/worktrees/cleanup', (req, res) => {
    try {
      const run = swarmManager.cleanupWorktrees(req.params.id);
      res.json({
        run,
        snapshot: swarmManager.getSnapshot(run.workspacePath, run.modelAlias),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not clean up worktrees.' });
    }
  });

  app.delete('/api/swarm/:id', (req, res) => {
    try {
      const cleanup = req.query.cleanupWorktrees !== 'false';
      swarmManager.deleteSwarm(req.params.id, cleanup);
      res.json({
        deleted: true,
        snapshot: swarmManager.getSnapshot(
          orchestrator.getConfig().activeWorkspace,
          lifecycle.getStatus().activeAlias
        ),
      });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Swarm run not found.' });
    }
  });

  // =========================================================================
  // 4b-ter. Community Marketplace API (llamero-store: /api/store/*)
  // =========================================================================

  app.get('/api/store/catalog', async (req, res) => {
    try {
      const force = req.query.refresh === 'true';
      const catalog = await storeService.getCatalog(force);
      res.json(catalog);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load store catalog.' });
    }
  });

  app.post('/api/store/refresh', async (_req, res) => {
    try {
      const catalog = await storeService.getCatalog(true);
      res.json(catalog);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to refresh store catalog.' });
    }
  });

  app.post('/api/store/inspect', async (req, res) => {
    try {
      const packageId = typeof req.body?.packageId === 'string' ? req.body.packageId : '';
      const registryId = typeof req.body?.registryId === 'string' ? req.body.registryId : undefined;
      if (!packageId.trim()) {
        res.status(400).json({ error: 'packageId is required.' });
        return;
      }
      const inspection = await storeService.inspectPackage(packageId, registryId);
      res.json(inspection);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect package.' });
    }
  });

  app.post('/api/store/install', async (req, res) => {
    try {
      const body = (req.body || {}) as Partial<StoreInstallRequest>;
      if (typeof body.packageId !== 'string' || !body.packageId.trim()) {
        res.status(400).json({ error: 'packageId is required.' });
        return;
      }
      const result = await storeService.installPackage({
        packageId: body.packageId,
        registryId: typeof body.registryId === 'string' ? body.registryId : undefined,
        stagingId: typeof body.stagingId === 'string' ? body.stagingId : undefined,
        enableMcpImmediately: Boolean(body.enableMcpImmediately),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to install package.' });
    }
  });

  app.post('/api/store/update/:id', async (req, res) => {
    try {
      const result = await storeService.installPackage({
        packageId: req.params.id,
        registryId: typeof req.body?.registryId === 'string' ? req.body.registryId : undefined,
        enableMcpImmediately: Boolean(req.body?.enableMcpImmediately),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update package.' });
    }
  });

  app.delete('/api/store/installed/:id', async (req, res) => {
    try {
      const catalog = await storeService.uninstallPackage(req.params.id);
      res.json({ deleted: true, catalog });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to uninstall package.' });
    }
  });

  app.get('/api/store/registries', (_req, res) => {
    res.json({ registries: storeService.listRegistries() });
  });

  app.put('/api/store/registries', async (req, res) => {
    try {
      const list = Array.isArray(req.body?.registries)
        ? (req.body.registries as StoreRegistryConfig[])
        : [];
      const saved = storeService.saveRegistries(list);
      const catalog = await storeService.getCatalog(true);
      res.json({ registries: saved, catalog });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save registries.' });
    }
  });

  // =========================================================================
  // 4b-quater. Manual Local Web Server Control (/api/web-server/*)
  // =========================================================================

  let webHttpServer: http.Server | null = null;
  let webServerHost: '127.0.0.1' | '0.0.0.0' = DESKTOP_MODE ? '127.0.0.1' : (HOST === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0');
  let webServerPort: number = DESKTOP_MODE ? DEFAULT_WEB_PORT : PORT;
  let webServerStartedAt: number | null = DESKTOP_MODE ? null : Date.now();
  let webServerLastError: string | null = null;

  const getWebServerStatus = () => {
    const running = DESKTOP_MODE ? Boolean(webHttpServer && webHttpServer.listening) : true;
    return {
      desktopMode: DESKTOP_MODE,
      running,
      host: webServerHost,
      port: webServerPort,
      url: running ? `http://${webServerHost === '0.0.0.0' ? '127.0.0.1' : webServerHost}:${webServerPort}` : null,
      startedAt: webServerStartedAt,
      lastError: webServerLastError,
    };
  };

  const stopManualWebServer = (): Promise<void> =>
    new Promise((resolve) => {
      if (!webHttpServer) {
        webServerStartedAt = null;
        resolve();
        return;
      }
      const srv = webHttpServer;
      webHttpServer = null;
      webServerStartedAt = null;
      try {
        srv.closeAllConnections?.();
      } catch {
        // ignore
      }
      srv.close(() => resolve());
    });

  app.get('/api/web-server/status', (_req, res) => {
    res.json(getWebServerStatus());
  });

  app.post('/api/web-server/start', async (req, res) => {
    if (!DESKTOP_MODE) {
      res.json(getWebServerStatus());
      return;
    }
    try {
      const requestedHost: '127.0.0.1' | '0.0.0.0' =
        req.body?.host === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
      const rawPort = Number(req.body?.port ?? webServerPort);
      const requestedPort =
        Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
          ? rawPort
          : DEFAULT_WEB_PORT;

      if (requestedPort === PORT) {
        res.status(400).json({ error: 'Requested web server port conflicts with internal desktop port. Choose another port.' });
        return;
      }

      if (webHttpServer && webHttpServer.listening) {
        if (webServerHost === requestedHost && webServerPort === requestedPort) {
          res.json(getWebServerStatus());
          return;
        }
        await stopManualWebServer();
      }

      const srv = http.createServer(app);
      srv.requestTimeout = 0;
      srv.timeout = 0;
      srv.keepAliveTimeout = 65_000;

      await new Promise<void>((resolve, reject) => {
        const onErr = (err: NodeJS.ErrnoException) => {
          srv.off('listening', onListen);
          reject(err);
        };
        const onListen = () => {
          srv.off('error', onErr);
          resolve();
        };
        srv.once('error', onErr);
        srv.once('listening', onListen);
        srv.listen(requestedPort, requestedHost);
      });

      webHttpServer = srv;
      webServerHost = requestedHost;
      webServerPort = requestedPort;
      webServerStartedAt = Date.now();
      webServerLastError = null;
      const status = getWebServerStatus();
      lifecycle.addLog('info', 'server', `Manual web server started on http://${requestedHost}:${requestedPort}`);
      broadcastSse('web-server-update', status);
      res.json(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start web server.';
      webServerLastError = msg;
      res.status(400).json({ error: msg, status: getWebServerStatus() });
    }
  });

  app.post('/api/web-server/stop', async (_req, res) => {
    if (!DESKTOP_MODE) {
      res.status(400).json({
        error: 'Llamero was launched in standalone web-server mode. Stop the process directly from your terminal.',
        status: getWebServerStatus(),
      });
      return;
    }
    await stopManualWebServer();
    webServerLastError = null;
    const status = getWebServerStatus();
    lifecycle.addLog('info', 'server', 'Manual web server stopped (desktop-only mode).');
    broadcastSse('web-server-update', status);
    res.json(status);
  });

  // =========================================================================
  // 4c. Optional Hosted Public Website Routes (omitted in standalone app builds)
  // =========================================================================
  if (process.env.LLAMERO_STANDALONE_APP !== 'true') {
    const websiteRoutesPath = resolveAppPath('website/serverRoutes.ts');
    if (fs.existsSync(websiteRoutesPath)) {
      const websiteRoutesUrl = pathToFileURL(websiteRoutesPath).href;
      const websiteRoutesMod = (await import(
        /* @vite-ignore */ websiteRoutesUrl
      )) as {
        registerPublicWebsiteRoutes?: (
          app: express.Express,
          orchestrator: AgentOrchestrator,
          lifecycle: LlamaLifecycleManager
        ) => void;
      };
      websiteRoutesMod.registerPublicWebsiteRoutes?.(app, orchestrator, lifecycle);
    }
  }

  // =========================================================================
  // 5. Vite Dev Middleware / Static Production Assets
  // =========================================================================

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const appDistDir = resolveAppPath('dist');
  const moduleDistDir = path.resolve(moduleDir, 'dist');
  const distDir = fs.existsSync(path.join(appDistDir, 'index.html'))
    ? appDistDir
    : fs.existsSync(path.join(moduleDistDir, 'index.html'))
      ? moduleDistDir
      : appDistDir;

  const isStandaloneApp = process.env.LLAMERO_STANDALONE_APP === 'true';
  const useStaticDist =
    IS_PROD ||
    isStandaloneApp ||
    (!fs.existsSync(resolveAppPath('vite.config.ts')) &&
      fs.existsSync(path.join(distDir, 'index.html')));

  const httpServer = http.createServer(app);
  // Local GGUF loading, prompt evaluation, and long streaming turns can exceed Node's default 5-minute requestTimeout
  httpServer.requestTimeout = 0;
  httpServer.timeout = 0;
  httpServer.keepAliveTimeout = 65_000;

  if (!useStaticDist) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/v1/')) {
        res.status(404).json({ error: `Unknown endpoint: ${req.path}` });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[llamero] Failed to bind http://${HOST}:${PORT}: ${err.message}`);
    process.exit(1);
  });
  httpServer.listen(PORT, HOST, () => {
    if (DESKTOP_MODE) {
      console.log(`Llamero private desktop bridge ready on 127.0.0.1:${PORT} (web server OFF until started in Settings)`);
    } else {
      console.log(`Llamero listening on http://${HOST}:${PORT}`);
    }
  });

  const handleExit = async () => {
    for (const run of swarmManager.listRuns()) {
      if (run.status === 'running') {
        try {
          swarmManager.stopSwarm(run.id);
        } catch {
          // ignore
        }
      }
    }
    await stopManualWebServer();
    networkManager.shutdown();
    mcpManager.shutdownAll();
    await lifecycle.shutdown();
    try {
      httpServer.closeAllConnections?.();
    } catch {
      // ignore
    }
    const forceTimer = setTimeout(() => process.exit(0), 3000);
    forceTimer.unref();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => void handleExit());
  process.on('SIGINT', () => void handleExit());
}

void startServer();
