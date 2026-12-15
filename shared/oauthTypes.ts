export type ModelProviderId =
  | 'openrouter'
  | 'github'
  | 'huggingface'
  | 'openai'
  | 'anthropic'
  | 'gemini';

export interface McpOAuthConfig {
  enabled?: boolean;
  clientId?: string;
  clientSecret?: string;
  scope?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
}

export interface McpOAuthStatus {
  serverId: string;
  connected: boolean;
  hasRefreshToken: boolean;
  expiresAt: number | null;
  scope?: string;
  issuer?: string;
  clientIdRegistered?: boolean;
  lastError?: string;
  updatedAt?: number;
}

export interface ProviderModelOption {
  /** Full prefixed alias usable everywhere in Llamero (e.g. "openrouter/anthropic/claude-sonnet-4") */
  id: string;
  providerId: ModelProviderId;
  providerName: string;
  remoteModelId: string;
  label: string;
  ctxSize: number;
}

export interface ModelProviderStatus {
  id: ModelProviderId;
  name: string;
  description: string;
  authMode: 'oauth-pkce' | 'oauth' | 'api-key';
  oauthReady: boolean;
  oauthReason?: string;
  connected: boolean;
  authMethod: 'oauth' | 'api-key' | 'env' | null;
  accountLabel?: string;
  expiresAt: number | null;
  baseUrl: string;
  envClientIdVar?: string;
  envClientSecretVar?: string;
  envApiKeyVar?: string;
  docsUrl: string;
  models: ProviderModelOption[];
}

export interface OAuthStateSnapshot {
  callbackUrl: string;
  mcpAuth: Record<string, McpOAuthStatus>;
  providers: ModelProviderStatus[];
}
