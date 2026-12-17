/**
 * Unified Figma Authentication manager supporting both:
 * 1. 1-Click Figma OAuth 2.0 ("Connect Figma" via /api/figma-auth)
 * 2. Read-only Personal Access Tokens (figd_... via localStorage)
 */

export interface FigmaUserProfile {
  handle: string;
  email?: string;
  img_url?: string;
}

export interface FigmaAuthSession {
  token: string;
  refreshToken?: string;
  authType: 'oauth' | 'pat';
  expiresAt?: number;
  user?: FigmaUserProfile;
}

export interface FigmaOAuthStatus {
  oauthConfigured: boolean;
  scopes: string;
  callbackUrl?: string;
}

export const PAT_STORAGE_KEY = 'devready-figma-pat-v1';
const LEGACY_PAT_KEY = 'devready:figma-pat';
const OAUTH_STORAGE_KEY = 'devready-figma-oauth-v1';

/** Detect whether a raw Figma credential is an OAuth Bearer token or a PAT */
export function detectFigmaAuthType(token: string, hint?: 'oauth' | 'pat'): 'oauth' | 'pat' {
  if (hint) return hint;
  const trimmed = token.trim();
  if (trimmed.startsWith('figd_')) return 'pat';
  if (trimmed.startsWith('figu_')) return 'oauth';
  return 'pat';
}

/** Build the appropriate Figma REST API Authorization header */
export function buildFigmaAuthHeader(token: string, authType?: 'oauth' | 'pat'): Record<string, string> {
  const clean = token.trim();
  const kind = detectFigmaAuthType(clean, authType);
  if (kind === 'oauth') {
    return { Authorization: `Bearer ${clean}` };
  }
  return { 'X-Figma-Token': clean };
}

const SESSION_ONLY_KEY = 'devready:figma-token-session-only:v1';

/** Check whether the user prefers keeping their Figma token in sessionStorage only */
export function isFigmaTokenSessionOnly(): boolean {
  // Asked of each store separately. One try/catch around both reads meant a sessionStorage that throws — which it
  // does in some private-browsing and sandboxed-iframe states, and which is exactly when a test like this one
  // discovers the gap — swallowed a '1' sitting in localStorage, so the preference reported false and the
  // credential was written to the persistent store at the moment storage looked least reliable.
  const read = (pick: 'session' | 'local'): boolean => {
    try {
      return (pick === 'session' ? sessionStorage : localStorage).getItem(SESSION_ONLY_KEY) === '1';
    } catch {
      return false;
    }
  };
  return read('session') || read('local');
}

/** True while the access token can still be presented (an absent expiry is treated as never-expiring). */
function isLiveOAuth(parsed: FigmaAuthSession): boolean {
  return Boolean(parsed?.token) && (!parsed.expiresAt || parsed.expiresAt > Date.now());
}

/** Reads the active Figma session (prefers valid OAuth session, falls back to session/local PAT) */
export function getFigmaSession(): FigmaAuthSession | null {
  try {
    const rawOAuth = sessionStorage.getItem(OAUTH_STORAGE_KEY) || localStorage.getItem(OAUTH_STORAGE_KEY);
    if (rawOAuth) {
      const parsed = JSON.parse(rawOAuth) as FigmaAuthSession;
      if (isLiveOAuth(parsed)) {
        return { ...parsed, authType: 'oauth' };
      }
      // Expired. The *access* token is dead, and this function only hands out usable credentials — but the
      // record itself must survive, because a refresh token turns "expired overnight" back into "signed in".
      // Deleting here destroyed the one secret that could recover the session, so returning to the app the next
      // day meant signing in again even though the app had already been granted 90 days of access.
      // Only a record that cannot refresh anything is scrubbed.
      if (!parsed?.refreshToken) {
        sessionStorage.removeItem(OAUTH_STORAGE_KEY);
        localStorage.removeItem(OAUTH_STORAGE_KEY);
      }
    }

    const pat = (
      sessionStorage.getItem(PAT_STORAGE_KEY) ||
      localStorage.getItem(PAT_STORAGE_KEY) ||
      localStorage.getItem(LEGACY_PAT_KEY) ||
      ''
    ).trim();
    if (pat) {
      return { token: pat, authType: detectFigmaAuthType(pat) };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

/** Convenience accessor returning the active credential string (OAuth token or PAT) */
export function getActiveFigmaToken(): string {
  return getFigmaSession()?.token || '';
}

export function saveFigmaPat(token: string, opts?: { sessionOnly?: boolean }): void {
  try {
    const clean = token.trim();
    const sessionOnly = opts?.sessionOnly ?? isFigmaTokenSessionOnly();
    if (sessionOnly) {
      sessionStorage.setItem(SESSION_ONLY_KEY, '1');
      localStorage.setItem(SESSION_ONLY_KEY, '1');
      // Immediately scrub any persistent localStorage copy
      localStorage.removeItem(PAT_STORAGE_KEY);
      localStorage.removeItem(LEGACY_PAT_KEY);
      if (clean) sessionStorage.setItem(PAT_STORAGE_KEY, clean);
      else sessionStorage.removeItem(PAT_STORAGE_KEY);
      return;
    }

    sessionStorage.removeItem(SESSION_ONLY_KEY);
    localStorage.removeItem(SESSION_ONLY_KEY);
    sessionStorage.removeItem(PAT_STORAGE_KEY);
    if (clean) {
      localStorage.setItem(PAT_STORAGE_KEY, clean);
      localStorage.setItem(LEGACY_PAT_KEY, clean);
    } else {
      localStorage.removeItem(PAT_STORAGE_KEY);
      localStorage.removeItem(LEGACY_PAT_KEY);
    }
  } catch {
    // ignore
  }
}

export function saveFigmaOAuthSession(session: {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  user?: FigmaUserProfile;
}): FigmaAuthSession {
  const record: FigmaAuthSession = {
    token: session.accessToken,
    refreshToken: session.refreshToken,
    authType: 'oauth',
    expiresAt: session.expiresAt,
    user: session.user
  };
  try {
    // Honour the session-only preference the way `saveFigmaPat` already does. This record is not just a token: it
    // carries a refresh token, which is an indefinitely renewable credential. Writing it to localStorage ignored
    // the setting entirely, so a user who asked to be signed out with the tab stayed signed in until it expired —
    // and `refreshFigmaOAuthSession` then re-wrote the record on every renewal, extending that lifetime.
    const payload = JSON.stringify(record);
    const sessionOnly = isFigmaTokenSessionOnly();
    // The scrub runs whether or not the write was accepted. Sequencing them the other way round meant a
    // sessionStorage at quota left the previous persistent copy in place untouched: the record the user had just
    // asked to keep session-only stayed in localStorage with its refresh token, and nothing said so.
    const dropFrom = (pick: 'session' | 'local') => {
      try {
        (pick === 'session' ? sessionStorage : localStorage).removeItem(OAUTH_STORAGE_KEY);
      } catch {
        // A store that cannot delete has nothing further to say about it.
      }
    };
    if (sessionOnly) {
      dropFrom('local');
      try {
        sessionStorage.setItem(OAUTH_STORAGE_KEY, payload);
      } catch {
        // Not retried into localStorage: a session that does not survive the tab is the honest outcome of the
        // choice, while a silent fallback is a privacy downgrade disguised as resilience.
      }
    } else {
      dropFrom('session');
      try {
        localStorage.setItem(OAUTH_STORAGE_KEY, payload);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return record;
}

/** Milestone 5B: Refresh an expiring Figma OAuth access token via /api/figma-auth?action=refresh */
/**
 * The stored OAuth record, whether or not its access token is still live — the refresh token is what makes an
 * expired session worth reading. `getFigmaSession` cannot be the source here precisely because it is correct to
 * return null for an expired credential; this is the accessor that knows how to get one back.
 */
export function getRefreshableFigmaOAuthSession(): FigmaAuthSession | null {
  try {
    const raw = sessionStorage.getItem(OAUTH_STORAGE_KEY) || localStorage.getItem(OAUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FigmaAuthSession;
    if (!parsed?.refreshToken) return null;
    return { ...parsed, authType: 'oauth' };
  } catch {
    return null;
  }
}

export async function refreshFigmaOAuthSession(): Promise<FigmaAuthSession | null> {
  const current = getRefreshableFigmaOAuthSession();
  if (!current || current.authType !== 'oauth' || !current.refreshToken) return null;
  try {
    const res = await fetch('/api/figma-auth?action=refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken })
    });
    if (!res.ok) {
      // Only Figma's own refusal ends the session. A 502 from the proxy or a network failure says nothing
      // about the refresh token, and clearing on that would sign the user out because Figma had a bad minute.
      if (res.status === 401) disconnectFigmaOAuth();
      return null;
    }
    const data = (await res.json()) as { accessToken?: string; expiresAt?: number };
    if (!data.accessToken) return null;
    return saveFigmaOAuthSession({
      accessToken: data.accessToken,
      refreshToken: current.refreshToken,
      expiresAt: data.expiresAt,
      user: current.user
    });
  } catch {
    return null;
  }
}

/**
 * A usable Figma credential, refreshing an expired OAuth session first if the browser holds a refresh token for
 * it. The call sites that actually spend a token should use this instead of `getFigmaSession`: the synchronous
 * read cannot know that a renewal is one POST away, and treating "expired" as "signed out" is what made the
 * refresh endpoint dead code — nothing asked for a refresh, so nothing ever got one.
 */
export async function ensureFigmaSession(): Promise<FigmaAuthSession | null> {
  const live = getFigmaSession();
  if (live?.token) return live;
  return (await refreshFigmaOAuthSession()) || null;
}

export function disconnectFigmaOAuth(): void {
  try {
    sessionStorage.removeItem(OAUTH_STORAGE_KEY);
    localStorage.removeItem(OAUTH_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function clearAllFigmaAuth(): void {
  try {
    sessionStorage.removeItem(OAUTH_STORAGE_KEY);
    sessionStorage.removeItem(PAT_STORAGE_KEY);
    sessionStorage.removeItem(SESSION_ONLY_KEY);
    localStorage.removeItem(OAUTH_STORAGE_KEY);
    localStorage.removeItem(PAT_STORAGE_KEY);
    localStorage.removeItem(LEGACY_PAT_KEY);
    localStorage.removeItem(SESSION_ONLY_KEY);
  } catch {
    // ignore
  }
}

/**
 * Checks whether the current URL contains a #figma_oauth=... callback payload or ?figma_oauth_error=...
 * Consumes it, persists the OAuth session, and cleans sensitive tokens from the browser URL immediately.
 */
export function consumeFigmaOAuthCallbackFromUrl(): {
  connected?: FigmaAuthSession;
  error?: string;
  unconfigured?: boolean;
} {
  if (typeof window === 'undefined') return {};
  try {
    const url = new URL(window.location.href);
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    const encoded = hashParams.get('figma_oauth');

    if (encoded) {
      const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const json = JSON.parse(new TextDecoder().decode(bytes)) as {
        accessToken?: string;
        refreshToken?: string;
        expiresAt?: number;
        user?: FigmaUserProfile;
      };

      // Strip sensitive token from address bar immediately
      hashParams.delete('figma_oauth');
      const nextHash = hashParams.toString();
      window.history.replaceState(null, '', url.pathname + url.search + (nextHash ? `#${nextHash}` : ''));

      if (json.accessToken) {
        const session = saveFigmaOAuthSession({
          accessToken: json.accessToken,
          refreshToken: json.refreshToken,
          expiresAt: json.expiresAt,
          user: json.user
        });
        return { connected: session };
      }
      return { error: 'Figma OAuth returned an empty token' };
    }

    const oauthError = url.searchParams.get('figma_oauth_error');
    const oauthState = url.searchParams.get('figma_oauth');
    if (oauthError || oauthState === 'unconfigured') {
      url.searchParams.delete('figma_oauth_error');
      url.searchParams.delete('figma_oauth');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      if (oauthState === 'unconfigured') return { unconfigured: true };
      return { error: `Figma sign-in failed (${oauthError})` };
    }
  } catch {
    // ignore malformed fragments
  }
  return {};
}

/** Queries /api/figma-auth?action=status to check if OAuth env vars are configured on the server */
export async function fetchFigmaOAuthStatus(): Promise<FigmaOAuthStatus> {
  try {
    const res = await fetch('/api/figma-auth?action=status', { cache: 'no-store' });
    if (!res.ok) return { oauthConfigured: false, scopes: 'files:read' };
    const data = (await res.json()) as FigmaOAuthStatus;
    return {
      oauthConfigured: Boolean(data.oauthConfigured),
      scopes: data.scopes || 'files:read',
      callbackUrl: data.callbackUrl
    };
  } catch {
    return { oauthConfigured: false, scopes: 'files:read' };
  }
}

export function startFigmaOAuthLogin(): void {
  window.location.href = '/api/figma-auth?action=login';
}
