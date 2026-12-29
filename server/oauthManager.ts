import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { McpServerConfig } from '../shared/harnessTypes.ts';
import type {
  McpOAuthStatus,
  ModelProviderId,
  ModelProviderStatus,
  OAuthStateSnapshot,
  ProviderModelOption,
} from '../shared/oauthTypes.ts';
import { resolveAppPath } from './appRoot.ts';

const STATE_DIR = resolveAppPath('.llamad');
const TOKENS_FILE = path.join(STATE_DIR, 'oauth-tokens.json');

export const OAUTH_STATE_COOKIE = 'oauth_state_nonce';
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 500;

interface StoredMcpToken {
  serverId: string;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt: number | null;
  scope?: string;
  issuer?: string;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
  updatedAt: number;
}

interface StoredDcrClient {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  issuer: string;
  registeredAt: number;
}

interface StoredProviderCred {
  providerId: ModelProviderId;
  authMethod: 'oauth' | 'api-key';
  accessToken: string;
  refreshToken?: string;
  expiresAt: number | null;
  tokenEndpoint?: string;
  clientId?: string;
  clientSecret?: string;
  accountLabel?: string;
  updatedAt: number;
}

interface PersistedOAuthStore {
  mcpTokens: Record<string, StoredMcpToken>;
  mcpClients: Record<string, StoredDcrClient>;
  providers: Partial<Record<ModelProviderId, StoredProviderCred>>;
}

interface PendingOAuthFlow {
  kind: 'mcp' | 'provider';
  targetId: string;
  nonceHash: string;
  requireCookieNonce: boolean;
  codeVerifier: string;
  redirectUri: string;
  tokenEndpoint: string;
  clientId?: string;
  clientSecret?: string;
  issuer?: string;
  scope?: string;
  resourceUrl?: string;
  providerKind?: 'openrouter' | 'github' | 'huggingface';
  expiresAt: number;
}

interface ProviderDefinition {
  id: ModelProviderId;
  name: string;
  description: string;
  authMode: 'oauth-pkce' | 'oauth' | 'api-key';
  baseUrl: string;
  envClientIdVar?: string;
  envClientSecretVar?: string;
  envApiKeyVar?: string;
  docsUrl: string;
  defaultModels: Array<{ remoteModelId: string; label: string; ctxSize: number }>;
}

export const MODEL_PROVIDER_CATALOG: ProviderDefinition[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: 'One-click OAuth PKCE sign-in for Claude, GPT, Gemini, DeepSeek, and Qwen models.',
    authMode: 'oauth-pkce',
    baseUrl: 'https://openrouter.ai/api/v1',
    envApiKeyVar: 'OPENROUTER_API_KEY',
    docsUrl: 'https://openrouter.ai/keys',
    defaultModels: [
      { remoteModelId: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', ctxSize: 200000 },
      { remoteModelId: 'openai/gpt-4.1', label: 'GPT-4.1', ctxSize: 128000 },
      { remoteModelId: 'google/gemini-2.5-pro', label: 'Gemini 2.5 Pro', ctxSize: 1000000 },
      { remoteModelId: 'deepseek/deepseek-r1', label: 'DeepSeek R1', ctxSize: 128000 },
      { remoteModelId: 'qwen/qwen3-coder', label: 'Qwen3 Coder', ctxSize: 128000 },
    ],
  },
  {
    id: 'github',
    name: 'GitHub Models',
    description: 'Sign in with GitHub OAuth or a GitHub PAT to run GPT-4.1, o4-mini, and Llama models.',
    authMode: 'oauth',
    baseUrl: 'https://models.inference.ai.azure.com',
    envClientIdVar: 'GITHUB_CLIENT_ID',
    envClientSecretVar: 'GITHUB_CLIENT_SECRET',
    envApiKeyVar: 'GITHUB_PERSONAL_ACCESS_TOKEN',
    docsUrl: 'https://github.com/settings/developers',
    defaultModels: [
      { remoteModelId: 'gpt-4.1', label: 'GPT-4.1', ctxSize: 128000 },
      { remoteModelId: 'gpt-4o', label: 'GPT-4o', ctxSize: 128000 },
      { remoteModelId: 'o4-mini', label: 'o4-mini', ctxSize: 128000 },
      { remoteModelId: 'DeepSeek-R1', label: 'DeepSeek R1', ctxSize: 128000 },
    ],
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    description: 'Sign in with Hugging Face OAuth or HF_TOKEN for hosted open-weights inference.',
    authMode: 'oauth',
    baseUrl: 'https://router.huggingface.co/v1',
    envClientIdVar: 'HF_OAUTH_CLIENT_ID',
    envClientSecretVar: 'HF_OAUTH_CLIENT_SECRET',
    envApiKeyVar: 'HF_TOKEN',
    docsUrl: 'https://huggingface.co/settings/connected-applications',
    defaultModels: [
      { remoteModelId: 'Qwen/Qwen2.5-Coder-32B-Instruct', label: 'Qwen2.5 Coder 32B', ctxSize: 32768 },
      { remoteModelId: 'deepseek-ai/DeepSeek-R1', label: 'DeepSeek R1', ctxSize: 65536 },
      { remoteModelId: 'meta-llama/Llama-3.3-70B-Instruct', label: 'Llama 3.3 70B', ctxSize: 128000 },
    ],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'Direct OpenAI API connection for GPT-4.1, GPT-4o, and o3/o4 reasoning models.',
    authMode: 'api-key',
    baseUrl: 'https://api.openai.com/v1',
    envApiKeyVar: 'OPENAI_API_KEY',
    docsUrl: 'https://platform.openai.com/api-keys',
    defaultModels: [
      { remoteModelId: 'gpt-4.1', label: 'GPT-4.1', ctxSize: 128000 },
      { remoteModelId: 'gpt-4o', label: 'GPT-4o', ctxSize: 128000 },
      { remoteModelId: 'o4-mini', label: 'o4-mini', ctxSize: 128000 },
    ],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    description: 'Direct Anthropic API connection for Claude Sonnet 4 and Claude 3.7 Sonnet.',
    authMode: 'api-key',
    baseUrl: 'https://api.anthropic.com/v1',
    envApiKeyVar: 'ANTHROPIC_API_KEY',
    docsUrl: 'https://console.anthropic.com/settings/keys',
    defaultModels: [
      { remoteModelId: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', ctxSize: 200000 },
      { remoteModelId: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet', ctxSize: 200000 },
      { remoteModelId: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku', ctxSize: 200000 },
    ],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    description: 'Direct Google Gemini API connection via OpenAI-compatible endpoint.',
    authMode: 'api-key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envApiKeyVar: 'GOOGLE_API_KEY',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/api-key',
    defaultModels: [
      { remoteModelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', ctxSize: 1000000 },
      { remoteModelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', ctxSize: 1000000 },
    ],
  },
];

const globalStore = globalThis as typeof globalThis & {
  __llameroPendingOAuth?: Map<string, PendingOAuthFlow>;
};

const pendingFlows = (globalStore.__llameroPendingOAuth ??= new Map());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function generatePkce(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier, 'ascii').digest());
  return { verifier, challenge };
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function getAppBaseUrl(localPort: number): string {
  const envUrl = (process.env['LLAMERO_PUBLIC_URL'] || '').trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  return `http://127.0.0.1:${localPort}`;
}

export function getOAuthCallbackUrl(localPort: number): string {
  return `${getAppBaseUrl(localPort)}/auth/callback`;
}

export function isHttpsOrigin(urlStr: string): boolean {
  try {
    return new URL(urlStr).protocol === 'https:';
  } catch {
    return false;
  }
}

export function isAllowedOAuthOrigin(originHeader: string | undefined, localPort: number): boolean {
  if (!originHeader) return false;
  const expected = new URL(getAppBaseUrl(localPort)).origin;
  if (originHeader === expected) return true;
  // Also allow local desktop loopback origins
  if (
    originHeader === `http://127.0.0.1:${localPort}` ||
    originHeader === `http://localhost:${localPort}`
  ) {
    return true;
  }
  return false;
}

function assertSafeRemoteUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} URL.`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label} must use https:// or http://.`);
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host.startsWith('::ffff:169.254.') ||
    host.startsWith('fe80:') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked internal/metadata host for ${label}.`);
  }
  return parsed;
}

function parseWwwAuthenticate(header: string | null): {
  resourceMetadata?: string;
  scope?: string;
} {
  if (!header) return {};
  const rmMatch = header.match(/resource_metadata="([^"]+)"/i);
  const scopeMatch = header.match(/scope="([^"]+)"/i);
  return {
    resourceMetadata: rmMatch?.[1],
    scope: scopeMatch?.[1],
  };
}

export function renderOAuthCallbackHtml(
  success: boolean,
  details: { kind?: 'mcp' | 'provider'; targetId?: string; message?: string }
): string {
  const payload = success
    ? {
        type: 'OAUTH_AUTH_SUCCESS',
        kind: details.kind,
        targetId: details.targetId,
      }
    : {
        type: 'OAUTH_AUTH_ERROR',
        kind: details.kind,
        targetId: details.targetId,
        error: details.message || 'Authentication failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const title = success ? 'Signed in to Llamero' : 'Sign-in failed';
  const bodyText = success
    ? 'Authentication succeeded. You can close this window and return to Llamero.'
    : details.message || 'Authentication failed. You can close this window and retry from Llamero.';
  const safeBody = bodyText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #101215; color: #e8eaed; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; box-sizing: border-box; }
      .card { max-width: 440px; border: 1px solid #2b303a; border-radius: 6px; padding: 24px; background: #171a21; }
      h1 { font-size: 16px; margin: 0 0 8px 0; color: ${success ? '#5fd38d' : '#ff7b72'}; }
      p { font-size: 13px; line-height: 1.5; color: #a8b0be; margin: 0; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${title}</h1>
      <p>${safeBody}</p>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          window.close();
        }
      })();
    </script>
  </body>
</html>`;
}

export class OAuthManager extends EventEmitter {
  private store: PersistedOAuthStore;
  private localPort: number;
  private lastMcpErrors = new Map<string, string>();
  private mcpRefreshInFlight = new Map<string, Promise<string | null>>();

  constructor(localPort: number) {
    super();
    this.localPort = localPort;
    this.store = this.loadStore();
  }

  private loadStore(): PersistedOAuthStore {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      if (!fs.existsSync(TOKENS_FILE)) {
        return { mcpTokens: {}, mcpClients: {}, providers: {} };
      }
      const raw = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8')) as Partial<PersistedOAuthStore>;
      return {
        mcpTokens: raw.mcpTokens && typeof raw.mcpTokens === 'object' ? raw.mcpTokens : {},
        mcpClients: raw.mcpClients && typeof raw.mcpClients === 'object' ? raw.mcpClients : {},
        providers: raw.providers && typeof raw.providers === 'object' ? raw.providers : {},
      };
    } catch {
      return { mcpTokens: {}, mcpClients: {}, providers: {} };
    }
  }

  private saveStore(): void {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(TOKENS_FILE, JSON.stringify(this.store, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      fs.chmodSync(TOKENS_FILE, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
  }

  private registerPendingFlow(
    flow: Omit<PendingOAuthFlow, 'nonceHash' | 'expiresAt'>
  ): { state: string; nonce: string } {
    const now = Date.now();
    for (const [key, entry] of pendingFlows.entries()) {
      if (entry.expiresAt <= now) pendingFlows.delete(key);
    }
    while (pendingFlows.size >= MAX_PENDING_STATES) {
      const oldest = pendingFlows.keys().next().value;
      if (!oldest) break;
      pendingFlows.delete(oldest);
    }

    const state = crypto.randomBytes(24).toString('hex');
    const nonce = crypto.randomBytes(24).toString('hex');
    pendingFlows.set(state, {
      ...flow,
      nonceHash: sha256Hex(nonce),
      expiresAt: now + STATE_TTL_MS,
    });
    return { state, nonce };
  }

  public getSnapshot(): OAuthStateSnapshot {
    const mcpAuth: Record<string, McpOAuthStatus> = {};
    const allMcpIds = new Set([
      ...Object.keys(this.store.mcpTokens),
      ...Object.keys(this.store.mcpClients),
      ...Array.from(this.lastMcpErrors.keys()),
    ]);
    for (const id of allMcpIds) {
      const tok = this.store.mcpTokens[id];
      const client = this.store.mcpClients[id];
      mcpAuth[id] = {
        serverId: id,
        connected: Boolean(tok?.accessToken),
        hasRefreshToken: Boolean(tok?.refreshToken),
        expiresAt: tok?.expiresAt ?? null,
        scope: tok?.scope,
        issuer: tok?.issuer || client?.issuer,
        clientIdRegistered: Boolean(tok?.clientId || client?.clientId),
        lastError: this.lastMcpErrors.get(id),
        updatedAt: tok?.updatedAt,
      };
    }

    return {
      callbackUrl: getOAuthCallbackUrl(this.localPort),
      mcpAuth,
      providers: this.listProviders(),
    };
  }

  public listProviders(): ModelProviderStatus[] {
    return MODEL_PROVIDER_CATALOG.map((def) => {
      const stored = this.store.providers[def.id];
      const envKey = def.envApiKeyVar ? (process.env[def.envApiKeyVar] || '').trim() : '';
      const validEnvKey = envKey && !envKey.startsWith('MY_') ? envKey : '';

      const hasOAuthClient =
        def.authMode === 'oauth-pkce'
          ? true
          : def.authMode === 'oauth'
            ? Boolean(
                def.envClientIdVar &&
                  def.envClientSecretVar &&
                  (process.env[def.envClientIdVar] || '').trim() &&
                  (process.env[def.envClientSecretVar] || '').trim()
              )
            : false;

      const oauthReason =
        def.authMode === 'oauth' && !hasOAuthClient
          ? `Set ${def.envClientIdVar} and ${def.envClientSecretVar} to enable browser OAuth, or connect with an API token.`
          : undefined;

      const connected = Boolean(stored?.accessToken || validEnvKey);
      const authMethod: 'oauth' | 'api-key' | 'env' | null = stored?.accessToken
        ? stored.authMethod
        : validEnvKey
          ? 'env'
          : null;

      const models: ProviderModelOption[] = def.defaultModels.map((m) => ({
        id: `${def.id}/${m.remoteModelId}`,
        providerId: def.id,
        providerName: def.name,
        remoteModelId: m.remoteModelId,
        label: `${def.name} · ${m.label}`,
        ctxSize: m.ctxSize,
      }));

      return {
        id: def.id,
        name: def.name,
        description: def.description,
        authMode: def.authMode,
        oauthReady: hasOAuthClient,
        oauthReason,
        connected,
        authMethod,
        accountLabel:
          stored?.accountLabel ||
          (authMethod === 'env' ? `via ${def.envApiKeyVar}` : authMethod === 'api-key' ? 'API key saved' : undefined),
        expiresAt: stored?.expiresAt ?? null,
        baseUrl: def.baseUrl,
        envClientIdVar: def.envClientIdVar,
        envClientSecretVar: def.envClientSecretVar,
        envApiKeyVar: def.envApiKeyVar,
        docsUrl: def.docsUrl,
        models,
      };
    });
  }

  public listConnectedProviderModels(): ProviderModelOption[] {
    return this.listProviders()
      .filter((p) => p.connected)
      .flatMap((p) => p.models);
  }

  public getProviderCredential(
    providerId: ModelProviderId
  ): { token: string; baseUrl: string; def: ProviderDefinition } | null {
    const def = MODEL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!def) return null;
    const stored = this.store.providers[providerId];
    if (stored?.accessToken) {
      return { token: stored.accessToken, baseUrl: def.baseUrl, def };
    }
    if (def.envApiKeyVar) {
      const envVal = (process.env[def.envApiKeyVar] || '').trim();
      if (envVal && !envVal.startsWith('MY_')) {
        return { token: envVal, baseUrl: def.baseUrl, def };
      }
    }
    return null;
  }

  public setProviderApiKey(
    providerId: ModelProviderId,
    apiKey: string,
    accountLabel?: string
  ): void {
    const def = MODEL_PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!def) throw new Error(`Unknown provider "${providerId}".`);
    const cleaned = apiKey.trim();
    if (!cleaned) throw new Error('API key or token cannot be empty.');
    this.store.providers[providerId] = {
      providerId,
      authMethod: 'api-key',
      accessToken: cleaned,
      expiresAt: null,
      accountLabel: accountLabel?.trim() || 'API key saved',
      updatedAt: Date.now(),
    };
    this.saveStore();
    this.emit('update', this.getSnapshot());
  }

  public clearProviderAuth(providerId: ModelProviderId): void {
    delete this.store.providers[providerId];
    this.saveStore();
    this.emit('update', this.getSnapshot());
  }

  public hasMcpToken(serverId: string): boolean {
    return Boolean(this.store.mcpTokens[serverId]?.accessToken);
  }

  public clearMcpAuth(serverId: string): void {
    delete this.store.mcpTokens[serverId];
    delete this.store.mcpClients[serverId];
    this.lastMcpErrors.delete(serverId);
    this.saveStore();
    this.emit('update', this.getSnapshot());
  }

  public async getValidMcpAccessToken(serverId: string): Promise<string | null> {
    const tok = this.store.mcpTokens[serverId];
    if (!tok?.accessToken) return null;

    // Refresh if expired or expiring within 60s (deduplicated per serverId to avoid rotating-refresh-token races)
    if (tok.expiresAt && tok.expiresAt - Date.now() < 60_000 && tok.refreshToken && tok.tokenEndpoint) {
      const existing = this.mcpRefreshInFlight.get(serverId);
      if (existing) return existing;

      const refreshPromise = (async (): Promise<string | null> => {
        try {
          const currentTok = this.store.mcpTokens[serverId];
          if (!currentTok?.accessToken) return null;
          const refreshed = await this.refreshMcpToken(currentTok);
          this.store.mcpTokens[serverId] = refreshed;
          this.saveStore();
          this.emit('update', this.getSnapshot());
          return refreshed.accessToken;
        } catch (err) {
          this.lastMcpErrors.set(
            serverId,
            err instanceof Error ? err.message : 'Token refresh failed; please sign in again.'
          );
          this.emit('update', this.getSnapshot());
          return this.store.mcpTokens[serverId]?.accessToken ?? null;
        } finally {
          this.mcpRefreshInFlight.delete(serverId);
        }
      })();

      this.mcpRefreshInFlight.set(serverId, refreshPromise);
      return refreshPromise;
    }

    return tok.accessToken;
  }

  private async refreshMcpToken(tok: StoredMcpToken): Promise<StoredMcpToken> {
    if (!tok.tokenEndpoint || !tok.refreshToken) return tok;
    const target = assertSafeRemoteUrl(tok.tokenEndpoint, 'OAuth token endpoint');
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tok.refreshToken,
    });
    if (tok.clientId) body.set('client_id', tok.clientId);
    if (tok.clientSecret) body.set('client_secret', tok.clientSecret);

    const res = await fetch(target.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`OAuth token refresh returned HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      token_type?: string;
    };
    if (!json.access_token) {
      throw new Error('OAuth refresh response did not contain access_token.');
    }
    return {
      ...tok,
      accessToken: json.access_token,
      refreshToken: json.refresh_token || tok.refreshToken,
      tokenType: json.token_type || tok.tokenType || 'Bearer',
      scope: json.scope || tok.scope,
      expiresAt:
        typeof json.expires_in === 'number' && json.expires_in > 0
          ? Date.now() + json.expires_in * 1000
          : tok.expiresAt,
      updatedAt: Date.now(),
    };
  }

  /**
   * Discover MCP OAuth 2.1 metadata (RFC 9728 Protected Resource Metadata + RFC 8414 Auth Server Metadata)
   * and perform RFC 7591 Dynamic Client Registration when needed.
   */
  public async startMcpOAuth(
    server: McpServerConfig,
    opts: { isDesktopClient: boolean }
  ): Promise<{ authUrl: string; nonce: string; redirectUri: string }> {
    if (server.type !== 'http' || !server.url) {
      throw new Error('OAuth sign-in is only supported for remote HTTP MCP servers.');
    }
    if (server.oauth === false) {
      throw new Error(`OAuth is explicitly disabled ("oauth": false) for "${server.name}".`);
    }

    const resourceUrl = assertSafeRemoteUrl(server.url, 'MCP server');
    const redirectUri = getOAuthCallbackUrl(this.localPort);
    const manualOAuth = typeof server.oauth === 'object' && server.oauth ? server.oauth : undefined;

    let authServerOrigin = resourceUrl.origin;
    let discoveredScope: string | undefined = manualOAuth?.scope;
    let authorizationEndpoint = manualOAuth?.authorizationUrl;
    let tokenEndpoint = manualOAuth?.tokenUrl;
    let registrationEndpoint: string | undefined;
    let issuer = authServerOrigin;

    if (!authorizationEndpoint || !tokenEndpoint) {
      // Step 1: Probe MCP URL for 401 WWW-Authenticate resource_metadata hint
      let resourceMetadataUrl: string | undefined;
      try {
        const probe = await fetch(resourceUrl.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2024-11-05',
              capabilities: {},
              clientInfo: { name: 'llamero', version: '1.0.0' },
            },
          }),
          signal: AbortSignal.timeout(10000),
        });
        const wwwAuth = parseWwwAuthenticate(probe.headers.get('www-authenticate'));
        if (wwwAuth.resourceMetadata) resourceMetadataUrl = wwwAuth.resourceMetadata;
        if (wwwAuth.scope && !discoveredScope) discoveredScope = wwwAuth.scope;
      } catch {
        // Proceed with well-known discovery directly
      }

      // Step 2: RFC 9728 Protected Resource Metadata
      const prmCandidates = [
        resourceMetadataUrl,
        `${resourceUrl.origin}/.well-known/oauth-protected-resource${resourceUrl.pathname === '/' ? '' : resourceUrl.pathname}`,
        `${resourceUrl.origin}/.well-known/oauth-protected-resource`,
      ].filter((u): u is string => Boolean(u));

      for (const candidate of prmCandidates) {
        try {
          const safe = assertSafeRemoteUrl(candidate, 'OAuth protected resource metadata');
          const res = await fetch(safe.toString(), {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
          });
          if (!res.ok) continue;
          const prm = (await res.json()) as {
            authorization_servers?: string[];
            scopes_supported?: string[];
          };
          if (Array.isArray(prm.authorization_servers) && prm.authorization_servers[0]) {
            authServerOrigin = prm.authorization_servers[0].replace(/\/+$/, '');
          }
          if (!discoveredScope && Array.isArray(prm.scopes_supported) && prm.scopes_supported.length > 0) {
            discoveredScope = prm.scopes_supported.join(' ');
          }
          break;
        } catch {
          // try next candidate
        }
      }

      // Step 3: RFC 8414 Authorization Server Metadata (with OIDC fallback)
      const authBase = assertSafeRemoteUrl(authServerOrigin, 'OAuth authorization server');
      const authPath = authBase.pathname.replace(/\/+$/, '');
      const asCandidates = [
        `${authBase.origin}/.well-known/oauth-authorization-server${authPath}`,
        `${authBase.origin}/.well-known/openid-configuration${authPath}`,
        `${authBase.origin}${authPath}/.well-known/openid-configuration`,
        `${authBase.origin}/.well-known/oauth-authorization-server`,
      ];

      for (const candidate of asCandidates) {
        try {
          const safe = assertSafeRemoteUrl(candidate, 'OAuth authorization server metadata');
          const res = await fetch(safe.toString(), {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(10000),
          });
          if (!res.ok) continue;
          const meta = (await res.json()) as {
            issuer?: string;
            authorization_endpoint?: string;
            token_endpoint?: string;
            registration_endpoint?: string;
            scopes_supported?: string[];
          };
          if (meta.authorization_endpoint && meta.token_endpoint) {
            authorizationEndpoint = meta.authorization_endpoint;
            tokenEndpoint = meta.token_endpoint;
            registrationEndpoint = meta.registration_endpoint;
            issuer = meta.issuer || authServerOrigin;
            if (!discoveredScope && Array.isArray(meta.scopes_supported) && meta.scopes_supported.length > 0) {
              discoveredScope = meta.scopes_supported.slice(0, 6).join(' ');
            }
            break;
          }
        } catch {
          // try next candidate
        }
      }
    }

    if (!authorizationEndpoint || !tokenEndpoint) {
      throw new Error(
        `Could not discover OAuth endpoints for "${server.name}" (${resourceUrl.origin}). Check that this server supports MCP OAuth 2.1 or supply a Bearer token in headers.`
      );
    }

    const safeAuthUrl = assertSafeRemoteUrl(authorizationEndpoint, 'OAuth authorization endpoint');
    const safeTokenUrl = assertSafeRemoteUrl(tokenEndpoint, 'OAuth token endpoint');

    // Step 4: Resolve client_id (manual > cached DCR > RFC 7591 Dynamic Client Registration)
    let clientId = manualOAuth?.clientId?.trim();
    let clientSecret = manualOAuth?.clientSecret?.trim();

    if (!clientId) {
      const cached = this.store.mcpClients[server.id];
      if (cached && cached.redirectUri === redirectUri && cached.issuer === issuer) {
        clientId = cached.clientId;
        clientSecret = cached.clientSecret;
      }
    }

    if (!clientId && registrationEndpoint) {
      const safeReg = assertSafeRemoteUrl(registrationEndpoint, 'OAuth dynamic registration endpoint');
      const regRes = await fetch(safeReg.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_name: 'Llamero',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!regRes.ok) {
        const errBody = await regRes.text().catch(() => '');
        throw new Error(
          `Dynamic OAuth client registration failed (HTTP ${regRes.status})${errBody ? `: ${errBody.slice(0, 160)}` : ''}`
        );
      }
      const regJson = (await regRes.json()) as {
        client_id?: string;
        client_secret?: string;
      };
      if (!regJson.client_id) {
        throw new Error('OAuth registration response did not return a client_id.');
      }
      clientId = regJson.client_id;
      clientSecret = regJson.client_secret;
      this.store.mcpClients[server.id] = {
        clientId,
        clientSecret,
        redirectUri,
        issuer,
        registeredAt: Date.now(),
      };
      this.saveStore();
    }

    if (!clientId) {
      throw new Error(
        `Server "${server.name}" does not expose Dynamic Client Registration. Add "oauth": { "clientId": "..." } to this server in llamero.jsonc.`
      );
    }

    const pkce = generatePkce();
    const { state, nonce } = this.registerPendingFlow({
      kind: 'mcp',
      targetId: server.id,
      requireCookieNonce: !opts.isDesktopClient,
      codeVerifier: pkce.verifier,
      redirectUri,
      tokenEndpoint: safeTokenUrl.toString(),
      clientId,
      clientSecret,
      issuer,
      scope: discoveredScope,
      resourceUrl: resourceUrl.toString(),
    });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
      resource: resourceUrl.toString(),
    });
    if (discoveredScope) {
      params.set('scope', discoveredScope);
    }

    const finalAuthUrl = new URL(safeAuthUrl.toString());
    for (const [k, v] of params.entries()) {
      finalAuthUrl.searchParams.set(k, v);
    }

    this.lastMcpErrors.delete(server.id);
    return {
      authUrl: finalAuthUrl.toString(),
      nonce,
      redirectUri,
    };
  }

  /**
   * Start OAuth flow for an external model provider (OpenRouter PKCE, GitHub, Hugging Face).
   */
  public startProviderOAuth(
    providerId: ModelProviderId,
    opts: { isDesktopClient: boolean }
  ): { authUrl: string; nonce: string; redirectUri: string } {
    const redirectUri = getOAuthCallbackUrl(this.localPort);
    const pkce = generatePkce();

    if (providerId === 'openrouter') {
      // OpenRouter public-client PKCE flow (no client secret required!)
      const { state, nonce } = this.registerPendingFlow({
        kind: 'provider',
        targetId: 'openrouter',
        requireCookieNonce: !opts.isDesktopClient,
        codeVerifier: pkce.verifier,
        redirectUri,
        tokenEndpoint: 'https://openrouter.ai/api/v1/auth/keys',
        providerKind: 'openrouter',
      });

      const callbackWithState = `${redirectUri}?state=${encodeURIComponent(state)}`;
      const authUrl = new URL('https://openrouter.ai/auth');
      authUrl.searchParams.set('callback_url', callbackWithState);
      authUrl.searchParams.set('code_challenge', pkce.challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      return { authUrl: authUrl.toString(), nonce, redirectUri };
    }

    if (providerId === 'github') {
      const clientId = (process.env['GITHUB_CLIENT_ID'] || '').trim();
      const clientSecret = (process.env['GITHUB_CLIENT_SECRET'] || '').trim();
      if (!clientId || !clientSecret) {
        throw new Error(
          'GitHub OAuth requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET environment variables (or save a GitHub PAT instead).'
        );
      }
      const { state, nonce } = this.registerPendingFlow({
        kind: 'provider',
        targetId: 'github',
        requireCookieNonce: !opts.isDesktopClient,
        codeVerifier: pkce.verifier,
        redirectUri,
        tokenEndpoint: 'https://github.com/login/oauth/access_token',
        clientId,
        clientSecret,
        providerKind: 'github',
      });
      const authUrl = new URL('https://github.com/login/oauth/authorize');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('scope', 'read:user');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', pkce.challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      return { authUrl: authUrl.toString(), nonce, redirectUri };
    }

    if (providerId === 'huggingface') {
      const clientId = (process.env['HF_OAUTH_CLIENT_ID'] || '').trim();
      const clientSecret = (process.env['HF_OAUTH_CLIENT_SECRET'] || '').trim();
      if (!clientId || !clientSecret) {
        throw new Error(
          'Hugging Face OAuth requires HF_OAUTH_CLIENT_ID and HF_OAUTH_CLIENT_SECRET environment variables (or save HF_TOKEN instead).'
        );
      }
      const { state, nonce } = this.registerPendingFlow({
        kind: 'provider',
        targetId: 'huggingface',
        requireCookieNonce: !opts.isDesktopClient,
        codeVerifier: pkce.verifier,
        redirectUri,
        tokenEndpoint: 'https://huggingface.co/oauth/token',
        clientId,
        clientSecret,
        providerKind: 'huggingface',
      });
      const authUrl = new URL('https://huggingface.co/oauth/authorize');
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('scope', 'openid profile inference-api');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('code_challenge', pkce.challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      return { authUrl: authUrl.toString(), nonce, redirectUri };
    }

    throw new Error(`Provider "${providerId}" uses API key authentication rather than OAuth.`);
  }

  /**
   * Handle GET /auth/callback and exchange authorization code for tokens.
   */
  public async handleCallback(params: {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
    cookieNonce?: string;
  }): Promise<{ kind: 'mcp' | 'provider'; targetId: string }> {
    if (params.error) {
      throw new Error(params.errorDescription || `OAuth error: ${params.error}`);
    }
    if (!params.state || !params.code) {
      throw new Error('Missing OAuth code or state parameter.');
    }

    const flow = pendingFlows.get(params.state);
    if (!flow) {
      throw new Error('Invalid or expired OAuth state. Please start sign-in again.');
    }
    pendingFlows.delete(params.state); // Single-use

    if (flow.expiresAt <= Date.now()) {
      throw new Error('OAuth sign-in session expired. Please try again.');
    }

    if (flow.requireCookieNonce) {
      if (!params.cookieNonce) {
        throw new Error(
          'Missing browser OAuth state cookie. Ensure cookies are enabled for this origin and try again.'
        );
      }
      const expectedBuf = Buffer.from(flow.nonceHash, 'utf8');
      const actualBuf = Buffer.from(sha256Hex(params.cookieNonce), 'utf8');
      if (
        expectedBuf.length !== actualBuf.length ||
        !crypto.timingSafeEqual(expectedBuf, actualBuf)
      ) {
        throw new Error('OAuth state verification failed (browser mismatch).');
      }
    }

    if (flow.kind === 'mcp') {
      await this.completeMcpTokenExchange(flow, params.code);
    } else {
      await this.completeProviderTokenExchange(flow, params.code);
    }

    this.emit('update', this.getSnapshot());
    return { kind: flow.kind, targetId: flow.targetId };
  }

  private async completeMcpTokenExchange(flow: PendingOAuthFlow, code: string): Promise<void> {
    const tokenUrl = assertSafeRemoteUrl(flow.tokenEndpoint, 'OAuth token endpoint');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.codeVerifier,
    });
    if (flow.clientId) body.set('client_id', flow.clientId);
    if (flow.clientSecret) body.set('client_secret', flow.clientSecret);
    if (flow.resourceUrl) body.set('resource', flow.resourceUrl);

    const res = await fetch(tokenUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(`MCP token endpoint returned non-JSON (HTTP ${res.status}).`);
    }

    if (!res.ok || typeof parsed.access_token !== 'string') {
      const msg =
        (typeof parsed.error_description === 'string' && parsed.error_description) ||
        (typeof parsed.error === 'string' && parsed.error) ||
        `Token exchange failed (HTTP ${res.status})`;
      this.lastMcpErrors.set(flow.targetId, msg);
      throw new Error(msg);
    }

    const expiresIn =
      typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : null;

    this.store.mcpTokens[flow.targetId] = {
      serverId: flow.targetId,
      accessToken: parsed.access_token,
      refreshToken: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : undefined,
      tokenType: typeof parsed.token_type === 'string' ? parsed.token_type : 'Bearer',
      expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : null,
      scope: typeof parsed.scope === 'string' ? parsed.scope : flow.scope,
      issuer: flow.issuer,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      clientSecret: flow.clientSecret,
      updatedAt: Date.now(),
    };
    this.lastMcpErrors.delete(flow.targetId);
    this.saveStore();
  }

  private async completeProviderTokenExchange(
    flow: PendingOAuthFlow,
    code: string
  ): Promise<void> {
    const providerId = flow.targetId as ModelProviderId;

    if (flow.providerKind === 'openrouter') {
      const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          code,
          code_verifier: flow.codeVerifier,
          code_challenge_method: 'S256',
        }),
        signal: AbortSignal.timeout(15000),
      });
      const json = (await res.json().catch(() => ({}))) as { key?: string; error?: { message?: string } };
      if (!res.ok || !json.key) {
        throw new Error(json.error?.message || `OpenRouter OAuth exchange failed (HTTP ${res.status}).`);
      }
      this.store.providers.openrouter = {
        providerId: 'openrouter',
        authMethod: 'oauth',
        accessToken: json.key,
        expiresAt: null,
        accountLabel: 'OpenRouter OAuth',
        updatedAt: Date.now(),
      };
      this.saveStore();
      return;
    }

    const tokenUrl = assertSafeRemoteUrl(flow.tokenEndpoint, 'Provider token endpoint');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.codeVerifier,
    });
    if (flow.clientId) body.set('client_id', flow.clientId);
    if (flow.clientSecret) body.set('client_secret', flow.clientSecret);

    const res = await fetch(tokenUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof parsed.access_token !== 'string') {
      const msg =
        (typeof parsed.error_description === 'string' && parsed.error_description) ||
        (typeof parsed.error === 'string' && parsed.error) ||
        `Provider OAuth exchange failed (HTTP ${res.status})`;
      throw new Error(msg);
    }

    let accountLabel = `${providerId} OAuth`;
    if (flow.providerKind === 'github') {
      try {
        const userRes = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${parsed.access_token}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Llamero',
          },
          signal: AbortSignal.timeout(8000),
        });
        if (userRes.ok) {
          const user = (await userRes.json()) as { login?: string };
          if (user.login) accountLabel = `@${user.login}`;
        }
      } catch {
        // ignore profile lookup error
      }
    } else if (flow.providerKind === 'huggingface') {
      try {
        const userRes = await fetch('https://huggingface.co/oauth/userinfo', {
          headers: { Authorization: `Bearer ${parsed.access_token}` },
          signal: AbortSignal.timeout(8000),
        });
        if (userRes.ok) {
          const user = (await userRes.json()) as { preferred_username?: string; name?: string };
          if (user.preferred_username || user.name) {
            accountLabel = user.preferred_username || user.name || accountLabel;
          }
        }
      } catch {
        // ignore
      }
    }

    const expiresIn =
      typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : null;

    this.store.providers[providerId] = {
      providerId,
      authMethod: 'oauth',
      accessToken: parsed.access_token,
      refreshToken: typeof parsed.refresh_token === 'string' ? parsed.refresh_token : undefined,
      expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : null,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      clientSecret: flow.clientSecret,
      accountLabel,
      updatedAt: Date.now(),
    };
    this.saveStore();
  }
}
