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
  try {
    return sessionStorage.getItem(SESSION_ONLY_KEY) === '1' || localStorage.getItem(SESSION_ONLY_KEY) === '1';
  } catch {
    return false;
  }
}

/** Reads the active Figma session (prefers valid OAuth session, falls back to session/local PAT) */
export function getFigmaSession(): FigmaAuthSession | null {
  try {
    const rawOAuth = sessionStorage.getItem(OAUTH_STORAGE_KEY) || localStorage.getItem(OAUTH_STORAGE_KEY);
    if (rawOAuth) {
      const parsed = JSON.parse(rawOAuth) as FigmaAuthSession;
      if (parsed?.token && (!parsed.expiresAt || parsed.expiresAt > Date.now())) {
        return { ...parsed, authType: 'oauth' };
      }
      // Expired OAuth session
      sessionStorage.removeItem(OAUTH_STORAGE_KEY);
      localStorage.removeItem(OAUTH_STORAGE_KEY);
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
    localStorage.setItem(OAUTH_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // ignore
  }
  return record;
}

/** Milestone 5B: Refresh an expiring Figma OAuth access token via /api/figma-auth?action=refresh */
export async function refreshFigmaOAuthSession(): Promise<FigmaAuthSession | null> {
  const current = getFigmaSession();
  if (!current || current.authType !== 'oauth' || !current.refreshToken) return null;
  try {
    const res = await fetch('/api/figma-auth?action=refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken })
    });
    if (!res.ok) {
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
