import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import path from 'node:path';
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
import { TelemetryCollector } from './server/telemetry.ts';
import { scanLocalGgufFiles } from './server/localScanner.ts';
import { McpManager } from './server/mcpManager.ts';
import { AgentOrchestrator } from './server/agentOrchestrator.ts';
import { loadHarnessConfig } from './server/harnessStore.ts';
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
import type { AgentMode, ArtifactType, HarnessConfig } from './shared/harnessTypes.ts';
import type { ModelProviderId } from './shared/oauthTypes.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const HOST = process.env.LLAMAD_HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32mb' }));

  const initialConfig = loadConfigFromDisk();
  const lifecycle = new LlamaLifecycleManager(initialConfig);
  const telemetry = new TelemetryCollector();
  let latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);

  const sseClients = new Set<Response>();
  const broadcastSse = (event: string, data: unknown) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      if (!res.writableEnded) {
        res.write(payload);
      }
    }
  };

  const initialHarnessCfg = loadHarnessConfig();
  const oauthManager = new OAuthManager(PORT);
  const mcpManager = new McpManager(initialHarnessCfg.mcpServers, oauthManager);
  const orchestrator = new AgentOrchestrator(lifecycle, mcpManager, PORT);

  lifecycle.on('status', (status) => broadcastSse('status', status));
  lifecycle.on('log', (entry) => broadcastSse('log', entry));
  lifecycle.on('logs-cleared', () => broadcastSse('logs-cleared', {}));
  lifecycle.on('config', (cfg) => broadcastSse('config', { config: cfg, rawYaml: loadRawYamlFromDisk() }));
  lifecycle.on('swap-event', (evt: { fromAlias: string | null; toAlias: string | null; reason: string; durationMs: number }) => {
    telemetry.recordSwapEvent(evt);
    latestTelemetry = telemetry.sample(lifecycle.getStatus().pid);
    broadcastSse('telemetry', latestTelemetry);
  });

  orchestrator.on('session-update', (session) => broadcastSse('session-update', session));
  orchestrator.on('session-delta', (payload) => broadcastSse('session-delta', payload));
  orchestrator.on('session-deleted', (payload) => broadcastSse('session-deleted', payload));
  orchestrator.on('harness-config', (cfg) => broadcastSse('harness-config', cfg));
  orchestrator.on('approvals-update', (list) => broadcastSse('approvals-update', list));
  mcpManager.on('update', (runtimes) => broadcastSse('mcp-update', runtimes));
  oauthManager.on('update', (snapshot) => {
    broadcastSse('oauth-update', snapshot);
    broadcastSse('mcp-update', mcpManager.listRuntimes());
  });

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
          res.status(statusCode);
          res.setHeader('Content-Type', contentType);
          if (contentType.includes('text/event-stream')) {
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
          }

          // Passively capture llama-server timings (tok/s) from response tail without buffering stream
          let tailBuffer = '';
          upstreamRes.on('data', (chunk: Buffer) => {
            const text = chunk.toString('utf8');
            tailBuffer = (tailBuffer + text).slice(-2048);
          });

          upstreamRes.pipe(res);
          upstreamRes.on('end', () => {
            finishTracking();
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
              res.status(502).json({ error: { message: 'Upstream llama-server stream failed.' } });
            } else {
              res.end();
            }
          });
        }
      );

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
        }
      });

      req.on('close', () => {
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
      res.status(503).json({
        error: {
          message: msg,
          type: 'model_load_error',
        },
      });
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
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(`event: status\ndata: ${JSON.stringify(lifecycle.getStatus())}\n\n`);
    res.write(`event: telemetry\ndata: ${JSON.stringify(latestTelemetry)}\n\n`);

    const keepalive = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 15000);

    req.on('close', () => {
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
      };
      const rawYaml = saveConfigToDisk(merged);
      const reloaded = loadConfigFromDisk();
      lifecycle.updateConfig(reloaded);
      lifecycle.addLog(
        'info',
        'config',
        `Updated daemon settings (mode=${reloaded.executionMode}, keep_alive=${reloaded.defaultKeepAliveSec}s, port=${reloaded.upstreamPort}).`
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
      res.json({ status: lifecycle.getStatus() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load model.',
        status: lifecycle.getStatus(),
      });
    }
  });

  app.post('/api/lifecycle/unload', async (_req, res) => {
    await lifecycle.unloadActive('manual_unload');
    res.json({ status: lifecycle.getStatus() });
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
    const noRemoteAppUrl = !process.env['APP_URL'] || process.env['APP_URL'] === 'MY_APP_URL';
    return isLoopback && explicitDesktop && noRemoteAppUrl;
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
        void mcpManager.connectServer(result.targetId).catch(() => {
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
      const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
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

  app.post('/api/sessions', (req, res) => {
    try {
      const body = req.body as {
        title?: string;
        workspacePath?: string;
        agentId?: string;
        mode?: AgentMode;
        modelAlias?: string;
      };
      const session = orchestrator.createSession(body);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create session.' });
    }
  });

  app.patch('/api/sessions/:id', (req, res) => {
    try {
      const session = orchestrator.updateSessionMeta(req.params.id, req.body || {});
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update session.' });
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

  app.post('/api/sessions/:id/compact', (req, res) => {
    try {
      const session = orchestrator.compactSession(req.params.id);
      res.json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Compact failed.' });
    }
  });

  app.post('/api/sessions/:id/init-agents', (req, res) => {
    try {
      const result = orchestrator.initAgentsMd(req.params.id);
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

  app.post('/api/mcp/:id/connect', async (req, res) => {
    try {
      const runtime = await mcpManager.connectServer(req.params.id);
      res.json({ runtime, runtimes: mcpManager.listRuntimes() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MCP connect failed.' });
    }
  });

  app.post('/api/mcp/:id/disconnect', (req, res) => {
    mcpManager.disconnectServer(req.params.id);
    res.json({ runtimes: mcpManager.listRuntimes() });
  });

  // =========================================================================
  // 5. Vite Dev Middleware / Static Production Assets
  // =========================================================================

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, HOST, () => {
    console.log(`Llamero listening on http://${HOST}:${PORT}`);
  });

  const handleExit = async () => {
    mcpManager.shutdownAll();
    await lifecycle.shutdown();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', () => void handleExit());
  process.on('SIGINT', () => void handleExit());
}

void startServer();
