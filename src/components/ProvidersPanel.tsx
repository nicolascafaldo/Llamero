import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  LogIn,
  LogOut,
  RefreshCw,
} from 'lucide-react';
import type {
  ModelProviderId,
  ModelProviderStatus,
  OAuthStateSnapshot,
} from '../../shared/oauthTypes';
import { launchOAuthFlow } from '../utils/oauthClient';

interface ProvidersPanelProps {
  oauthState: OAuthStateSnapshot | null;
  onRefreshOAuth: () => Promise<void>;
  onToast?: (text: string, kind?: 'info' | 'error') => void;
}

export function ProvidersPanel({
  oauthState,
  onRefreshOAuth,
  onToast,
}: ProvidersPanelProps) {
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [editingKeyId, setEditingKeyId] = useState<ModelProviderId | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [copiedCallback, setCopiedCallback] = useState(false);

  const providers: ModelProviderStatus[] = oauthState?.providers || [];
  const callbackUrl = oauthState?.callbackUrl || `${window.location.origin}/auth/callback`;

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleOAuthSignIn = async (provider: ModelProviderStatus) => {
    setBusyProvider(provider.id);
    try {
      const result = await launchOAuthFlow(
        `/api/oauth/provider/${encodeURIComponent(provider.id)}/start`,
        onRefreshOAuth
      );
      if (!result.ok) {
        onToast?.(result.error || `Sign-in failed for ${provider.name}.`, 'error');
      } else if (window.llamadDesktop?.isDesktop) {
        onToast?.(`Opened ${provider.name} sign-in in your browser.`);
      } else if (!result.cancelled) {
        onToast?.(`Signed in to ${provider.name}.`);
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Sign-in failed.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleSaveApiKey = async (e: React.FormEvent, provider: ModelProviderStatus) => {
    e.preventDefault();
    if (!apiKeyDraft.trim()) return;
    setBusyProvider(provider.id);
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(provider.id)}/credentials`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: apiKeyDraft.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setApiKeyDraft('');
      setEditingKeyId(null);
      await onRefreshOAuth();
      onToast?.(`Connected ${provider.name}.`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to save key.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  const handleSignOut = async (provider: ModelProviderStatus) => {
    setBusyProvider(provider.id);
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(provider.id)}/logout`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await onRefreshOAuth();
      onToast?.(`Signed out of ${provider.name}.`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Sign-out failed.', 'error');
    } finally {
      setBusyProvider(null);
    }
  };

  return (
    <div className="space-y-4 max-w-4xl">
      {/* Single-line Callback URL bar */}
      <div className="kinetic-card rounded-sm border border-border-subtle bg-surface px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-ink-muted shrink-0">OAuth callback URL:</span>
          <code className="font-mono text-ink-secondary truncate" title={callbackUrl}>
            {callbackUrl}
          </code>
        </div>
        <button
          type="button"
          onClick={() => void handleCopyCallback()}
          className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink-secondary hover:border-accent hover:text-ink transition-colors whitespace-nowrap cursor-pointer"
        >
          {copiedCallback ? <Check className="h-3 w-3 text-status-ok" /> : <Copy className="h-3 w-3" />}
          {copiedCallback ? 'Copied' : 'Copy'}
        </button>
      </div>

      {/* Providers list */}
      <div className="space-y-2.5">
        {providers.map((provider) => {
          const isBusy = busyProvider === provider.id;
          const isEditingKey = editingKeyId === provider.id;
          const canOAuth = provider.authMode === 'oauth-pkce' || provider.authMode === 'oauth';

          return (
            <div
              key={provider.id}
              className="kinetic-card rounded-sm border border-border-subtle bg-surface overflow-hidden"
            >
              <div className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                    <span className="font-semibold text-ink">{provider.name}</span>
                    <span aria-hidden="true" className="text-border-strong">·</span>
                    {provider.connected ? (
                      <span className="inline-flex items-center gap-1 font-medium text-status-ok">
                        <CheckCircle2 className="h-3 w-3" />
                        {provider.accountLabel || 'Connected'}
                      </span>
                    ) : (
                      <span className="text-ink-muted">Not signed in</span>
                    )}
                    <span aria-hidden="true" className="text-border-strong">·</span>
                    <span className="font-mono text-[11px] text-ink-muted">
                      {provider.models.length} models
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">{provider.description}</p>
                  {provider.oauthReason && !provider.connected && (
                    <p className="mt-1 font-mono text-[11px] text-ink-muted/80">
                      {provider.oauthReason}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {canOAuth && (
                    <button
                      type="button"
                      disabled={isBusy || !provider.oauthReady}
                      onClick={() => void handleOAuthSignIn(provider)}
                      title={provider.oauthReason || `Sign in to ${provider.name} with OAuth`}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs transition-colors whitespace-nowrap disabled:opacity-45 cursor-pointer ${
                        provider.connected && provider.authMethod === 'oauth'
                          ? 'rounded-sm border border-border-strong bg-canvas font-medium text-ink-secondary hover:border-accent hover:text-ink'
                          : 'kinetic-btn bg-accent font-semibold text-accent-ink hover:bg-accent-hover'
                      }`}
                    >
                      {isBusy ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : (
                        <LogIn className="h-3 w-3" />
                      )}
                      {provider.connected && provider.authMethod === 'oauth' ? 'Re-auth' : 'Sign in'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      if (isEditingKey) {
                        setEditingKeyId(null);
                        setApiKeyDraft('');
                      } else {
                        setEditingKeyId(provider.id);
                        setApiKeyDraft('');
                      }
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs transition-colors whitespace-nowrap cursor-pointer ${
                      !canOAuth && !provider.connected
                        ? 'kinetic-btn bg-accent font-semibold text-accent-ink hover:bg-accent-hover'
                        : 'rounded-sm border border-border-strong bg-canvas font-medium text-ink-secondary hover:border-accent hover:text-ink'
                    }`}
                  >
                    <KeyRound className="h-3 w-3" />
                    {provider.connected ? 'Update Key' : 'API Key'}
                  </button>

                  {provider.connected && provider.authMethod !== 'env' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSignOut(provider)}
                      className="inline-flex items-center gap-1 rounded-sm border border-border-strong bg-canvas px-2 py-1 text-xs text-ink-muted hover:border-status-err hover:text-status-err transition-colors whitespace-nowrap cursor-pointer"
                      title="Sign out"
                    >
                      <LogOut className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>

              {isEditingKey && (
                <form
                  onSubmit={(e) => void handleSaveApiKey(e, provider)}
                  className="border-t border-border-subtle bg-canvas/60 px-4 py-3 flex flex-wrap items-center gap-2"
                >
                  <input
                    type="password"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder={`Paste ${provider.name} API key or token (stored server-side only)`}
                    autoFocus
                    className="flex-1 min-w-[240px] rounded-sm border border-border-strong bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={isBusy || !apiKeyDraft.trim()}
                    className="kinetic-btn bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-45 cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingKeyId(null);
                      setApiKeyDraft('');
                    }}
                    className="rounded-sm border border-border-strong bg-canvas px-3 py-1.5 text-xs font-medium text-ink-secondary hover:text-ink hover:border-accent transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              )}

              {provider.connected && (
                <div className="border-t border-border-subtle/70 bg-canvas/35 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-ink-muted">
                  <span className="text-ink-secondary">Available in Workspace:</span>
                  {provider.models.map((m) => (
                    <span key={m.id} className="text-ink-muted">
                      {m.id}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
