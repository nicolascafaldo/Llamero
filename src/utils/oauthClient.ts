export interface OAuthLaunchResult {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
}

/**
 * Launch an OAuth sign-in flow safely across BOTH:
 * - Local Electron desktop GUI (opens provider auth URL in the user's real OS browser via IPC)
 * - Web / AI Studio iframe preview (opens provider auth URL directly in a popup, validates exact
 *   same-origin postMessage, and polls popup.closed so cancellation never hangs UI state).
 */
export async function launchOAuthFlow(
  startEndpoint: string,
  onCompleteRefresh?: () => Promise<void>
): Promise<OAuthLaunchResult> {
  const isDesktop = Boolean(window.llamadDesktop?.isDesktop && window.llamadDesktop?.openExternal);

  const res = await fetch(startEndpoint, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ desktop: isDesktop }),
  });

  const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    return {
      ok: false,
      error: data.error || `OAuth start failed (HTTP ${res.status}).`,
    };
  }

  // Electron local desktop: open real system browser; completion arrives via SSE `oauth-update`
  if (isDesktop && window.llamadDesktop?.openExternal) {
    const opened = await window.llamadDesktop.openExternal(data.url);
    if (!opened) {
      return { ok: false, error: 'Could not open system browser for sign-in.' };
    }
    return { ok: true };
  }

  // Browser / iframe popup flow: open the provider's authorization URL directly
  const popup = window.open(
    data.url,
    'llamero_oauth_popup',
    'width=620,height=720,menubar=no,toolbar=no,status=no'
  );
  if (!popup) {
    return {
      ok: false,
      error: 'Popup was blocked by the browser. Allow popups for this site and try again.',
    };
  }

  return await new Promise<OAuthLaunchResult>((resolve) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', handleMessage);
      window.clearInterval(pollTimer);
    };

    const finish = (result: OAuthLaunchResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (onCompleteRefresh) {
        void onCompleteRefresh();
      }
      resolve(result);
    };

    const handleMessage = (event: MessageEvent) => {
      // Strict exact same-origin validation
      if (event.origin !== window.location.origin) return;
      if (event.source && event.source !== popup) return;
      const msg = event.data as { type?: string; error?: string } | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'OAUTH_AUTH_SUCCESS') {
        finish({ ok: true });
      } else if (msg.type === 'OAUTH_AUTH_ERROR') {
        finish({ ok: false, error: msg.error || 'Authentication failed.' });
      }
    };

    window.addEventListener('message', handleMessage);

    const pollTimer = window.setInterval(() => {
      if (popup.closed) {
        finish({ ok: true, cancelled: true });
      }
    }, 400);
  });
}
