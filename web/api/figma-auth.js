/**
 * Vercel Serverless Function: /api/figma-auth
 *
 * Production-hardened Figma OAuth 2.0 lifecycle:
 * - GET  /api/figma-auth?action=status   -> configuration readiness & callback URL
 * - GET  /api/figma-auth?action=login    -> CSRF state cookie + redirect to Figma OAuth
 * - GET  /api/figma-auth?action=callback -> timingSafeEqual CSRF check + token exchange + #hash handoff
 * - POST /api/figma-auth?action=refresh  -> server-side refresh_token exchange (keeps client_secret private)
 * - Rate-limited & structured-logged with zero token/secret exposure.
 */
import crypto from 'node:crypto';
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  rateScope,
  generateRequestId,
  logEvent,
  recordMetric,
  safeEqual
} from './_lib/runtime.js';

/**
 * Every outbound call in this file used to be a bare `fetch`, which means an unresponsive api.figma.com pinned the
 * function until the platform killed it: the user stared at a redirect that never came, and the only trace was a
 * generic 500. `AbortSignal.timeout` is available on Node 17.3+ (the runtime is 22), so each call is bounded and a
 * stall is *named* — that distinction is the point, since "Figma did not answer in 8 seconds" is actionable and
 * "function timed out" is not. Tests shrink the budget through the env var rather than waiting for it.
 */
const FIGMA_FETCH_TIMEOUT_MS = Number(process.env.DEVREADY_FIGMA_TIMEOUT_MS) || 8000;

export async function fetchWithTimeout(url, init = {}, timeoutMs = FIGMA_FETCH_TIMEOUT_MS) {
  let signal, timer;
  try {
    signal = AbortSignal.timeout(timeoutMs);
  } catch {
    const c = new AbortController();
    timer = setTimeout(() => c.abort(), timeoutMs);
    signal = c.signal;
  }
  try {
    return await fetch(url, { ...init, signal });
  } catch (err) {
    const stalled = signal && signal.aborted;
    throw Object.assign(new Error(stalled ? 'figma_request_timeout' : (err instanceof Error ? err.message : 'fetch_failed')), { timeout: stalled });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const STATE_COOKIE = 'devready_figma_oauth_state';
const PKCE_COOKIE = 'devready_figma_pkce_verifier';

/**
 * PKCE (RFC 7636) for the Figma authorization-code flow.
 *
 * Figma documents `code_challenge` on the authorize URL and `code_verifier` on the token exchange as "optional but
 * highly recommended", and supports **S256 only** — so this is additive rather than a protocol gamble: an
 * authorization server that ignores the parameter still issues a code, and the callback degrades to the old
 * exchange if the verifier cookie is missing (logged as `oauth_exchange_pkce_absent`, not silently). It closes a
 * real gap: before this, an authorization code intercepted anywhere between the browser and `/api/figma-auth` —
 * a misconfigured redirect, a leaked referer, a log ship — was directly redeemable, because the only thing proving
 * the redeemer started the flow was the state value, which travels in the very URL the attacker already has.
 *
 * The verifier is 48 random bytes as unpadded base64url (64 characters, inside RFC 7636's 43–128), the challenge is
 * the unpadded base64url of its SHA-256 over ASCII, and the verifier lives in an HttpOnly cookie scoped to
 * `/api/figma-auth` — never in a URL, never in a log line.
 */
function newCodeVerifier() {
  return crypto.randomBytes(48).toString('base64url');
}

function codeChallengeFrom(verifier) {
  return crypto.createHash('sha256').update(String(verifier), 'ascii').digest('base64url');
}
const OAUTH_SCOPES = 'files:read';

function getOrigin(req) {
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const rawHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'devready-studio.vercel.app')
    .split(',')[0]
    .trim();
  // Guard against host header injection
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d{2,5})?$/.test(rawHost) ? rawHost : 'devready-studio.vercel.app';
  const safeProto = proto === 'http' ? 'http' : 'https';
  return `${safeProto}://${safeHost}`;
}

function getOAuthConfig(req) {
  const clientId = (process.env.FIGMA_CLIENT_ID || '').trim();
  const clientSecret = (process.env.FIGMA_CLIENT_SECRET || '').trim();
  const redirectUri =
    (process.env.FIGMA_REDIRECT_URI || '').trim() ||
    `${getOrigin(req)}/api/figma-auth?action=callback`;
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri
  };
}

function parseCookies(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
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

export default async function handler(req, res) {
  const requestId = generateRequestId();
  applyCommonHeaders(res, { req, cors: 'strict', methods: 'GET, POST, OPTIONS', requestId });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const guard = checkBotGuard(req, { requireTrustedOrigin: true, requireJsonOnWrite: true });
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    logEvent('warn', '/api/figma-auth', 'bot_blocked', { requestId, reason: guard.reason });
    return res.status(guard.status).json({ error: guard.error, requestId });
  }

  const action = typeof req.query?.action === 'string' ? req.query.action.trim() : 'status';
  const cfg = getOAuthConfig(req);
  const origin = getOrigin(req);

  // `action` arrives on the query string, so it is attacker text inside a rate-limit key. The four values this
  // route branches on are the vocabulary; the rest share one bucket and one KV row.
  const rl = await checkRateLimit(req, res, rateScope('figma-auth', action, ['callback', 'login', 'refresh', 'status']), {
    limit: 30,
    windowSec: 60,
    burstLimit: 10,
    burstWindowSec: 10,
    // `callback` and `login` both create server-side session state, so they are the writes here.
    failClosed: action === 'callback' || action === 'login'
  });
  if (rl.storeError) {
    return res.status(503).json({ error: 'Auth service is briefly unavailable — retry in a few seconds.', requestId });
  }
  if (!rl.allowed) {
    logEvent('warn', '/api/figma-auth', 'rate_limited', { requestId, action });
    return res.status(429).json({ error: 'Too many auth requests — try again shortly.', requestId });
  }

  // POST /api/figma-auth?action=refresh -> server-side OAuth token refresh
  if (req.method === 'POST' && action === 'refresh') {
    if (!cfg.configured) {
      return res.status(503).json({ error: 'Figma OAuth is not configured on this server', requestId });
    }
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON body', requestId });
      }
    }
    const refreshToken = typeof body?.refreshToken === 'string' ? body.refreshToken.trim() : '';
    if (!refreshToken || refreshToken.length < 8 || refreshToken.length > 1024) {
      return res.status(400).json({ error: 'Valid refreshToken is required', requestId });
    }

    try {
      const basicAuth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`, 'utf8').toString('base64');
      const formBody = new URLSearchParams({ refresh_token: refreshToken });
      const tokenRes = await fetchWithTimeout('https://api.figma.com/v1/oauth/refresh', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: formBody.toString()
      });
      if (!tokenRes.ok) {
        logEvent('warn', '/api/figma-auth', 'oauth_refresh_failed', { requestId, status: tokenRes.status });
        return res.status(401).json({ error: 'Figma session expired — please reconnect Figma.', requestId });
      }
      const tokenJson = await tokenRes.json();
      if (!tokenJson.access_token) {
        return res.status(502).json({ error: 'Figma refresh did not return an access token', requestId });
      }
      logEvent('info', '/api/figma-auth', 'oauth_refreshed', { requestId });
      return res.status(200).json({
        accessToken: tokenJson.access_token,
        expiresAt:
          typeof tokenJson.expires_in === 'number'
            ? Date.now() + tokenJson.expires_in * 1000
            : Date.now() + 90 * 24 * 60 * 60 * 1000,
        requestId
      });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/figma-auth', 'oauth_refresh_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to refresh Figma token', requestId });
    }
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed', requestId });
  }

  if (action === 'status') {
    return res.status(200).json({
      oauthConfigured: cfg.configured,
      scopes: OAUTH_SCOPES,
      callbackUrl: cfg.redirectUri,
      supportsRefresh: cfg.configured,
      requestId
    });
  }

  if (action === 'login') {
    if (!cfg.configured) {
      res.setHeader('Location', `${origin}/?figma_oauth=unconfigured`);
      return res.status(302).end();
    }

    const state = crypto.randomBytes(16).toString('hex');
    const verifier = newCodeVerifier();
    const isHttps = origin.startsWith('https://');
    const cookieAttrs = `HttpOnly; Path=/api/figma-auth; Max-Age=600; SameSite=Lax${isHttps ? '; Secure' : ''}`;
    // An array is the only correct way to send two Set-Cookie values: Node joins an array into separate headers,
    // while a single string with an embedded comma is a legacy form browsers still accept but proxies have been
    // known to truncate.
    res.setHeader('Set-Cookie', [
      `${STATE_COOKIE}=${encodeURIComponent(state)}; ${cookieAttrs}`,
      `${PKCE_COOKIE}=${encodeURIComponent(verifier)}; ${cookieAttrs}`
    ]);

    const authUrl = new URL('https://www.figma.com/oauth');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', cfg.redirectUri);
    authUrl.searchParams.set('scope', OAUTH_SCOPES);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('code_challenge', codeChallengeFrom(verifier));
    authUrl.searchParams.set('code_challenge_method', 'S256');

    logEvent('info', '/api/figma-auth', 'oauth_login_redirect', { requestId, pkce: true });
    res.setHeader('Location', authUrl.toString());
    return res.status(302).end();
  }

  if (action === 'callback') {
    const isHttps = origin.startsWith('https://');
    const clearAttrs = `HttpOnly; Path=/api/figma-auth; Max-Age=0; SameSite=Lax${isHttps ? '; Secure' : ''}`;
    const clearCookie = [`${STATE_COOKIE}=; ${clearAttrs}`, `${PKCE_COOKIE}=; ${clearAttrs}`];
    res.setHeader('Set-Cookie', clearCookie);

    if (!cfg.configured) {
      res.setHeader('Location', `${origin}/?figma_oauth=unconfigured`);
      return res.status(302).end();
    }

    const oauthErr = typeof req.query?.error === 'string' ? req.query.error : '';
    if (oauthErr) {
      logEvent('warn', '/api/figma-auth', 'oauth_provider_error', { requestId, oauthErr });
      res.setHeader('Location', `${origin}/?figma_oauth_error=${encodeURIComponent(oauthErr)}`);
      return res.status(302).end();
    }

    const code = typeof req.query?.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query?.state === 'string' ? req.query.state.trim() : '';
    const cookies = parseCookies(req.headers?.cookie);
    const expectedState = cookies[STATE_COOKIE] || '';
    // Read from the cookie header the browser actually sent: the Max-Age=0 response header above tells the *client*
    // to drop the verifier, it does not remove it from this request, so clearing first is still safe.
    const verifier = typeof cookies[PKCE_COOKIE] === 'string' ? cookies[PKCE_COOKIE].trim() : '';

    if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
      logEvent('warn', '/api/figma-auth', 'oauth_csrf_mismatch', { requestId });
      res.setHeader('Location', `${origin}/?figma_oauth_error=invalid_state`);
      return res.status(302).end();
    }

    try {
      const basicAuth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`, 'utf8').toString('base64');
      const tokenBody = new URLSearchParams({
        redirect_uri: cfg.redirectUri,
        code,
        grant_type: 'authorization_code'
      });
      // Figma authorization codes expire **30 seconds** after issue, which is why this exchange is inline rather
      // than queued; the verifier rides along with it.
      if (verifier) tokenBody.set('code_verifier', verifier);
      else logEvent('info', '/api/figma-auth', 'oauth_exchange_pkce_absent', { requestId });

      const tokenRes = await fetchWithTimeout('https://api.figma.com/v1/oauth/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: tokenBody.toString()
      });

      if (!tokenRes.ok) {
        logEvent('warn', '/api/figma-auth', 'oauth_exchange_failed', {
          requestId,
          status: tokenRes.status,
          pkce: Boolean(verifier)
        });
        res.setHeader('Location', `${origin}/?figma_oauth_error=token_exchange_failed`);
        return res.status(302).end();
      }

      const tokenJson = await tokenRes.json();
      const accessToken = tokenJson.access_token;
      if (!accessToken) {
        res.setHeader('Location', `${origin}/?figma_oauth_error=missing_token`);
        return res.status(302).end();
      }

      let user = { handle: 'Figma User', email: undefined, img_url: undefined };
      try {
        const meRes = await fetchWithTimeout('https://api.figma.com/v1/me', {
          headers: { Authorization: `Bearer ${accessToken}` }
        });
        if (meRes.ok) {
          const me = await meRes.json();
          user = {
            handle: me.handle || me.email || 'Figma User',
            email: me.email || undefined,
            img_url: me.img_url || undefined
          };
        }
      } catch {
        // Profile fetch is best-effort
      }

      const payload = {
        accessToken,
        refreshToken: typeof tokenJson.refresh_token === 'string' ? tokenJson.refresh_token : undefined,
        expiresAt:
          typeof tokenJson.expires_in === 'number'
            ? Date.now() + tokenJson.expires_in * 1000
            : Date.now() + 90 * 24 * 60 * 60 * 1000,
        user
      };
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      recordMetric('oauth_logins', 1).catch(() => {});
      logEvent('info', '/api/figma-auth', 'oauth_connected', { requestId });
      res.setHeader('Location', `${origin}/#figma_oauth=${encoded}`);
      return res.status(302).end();
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/figma-auth', 'oauth_callback_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      res.setHeader('Location', `${origin}/?figma_oauth_error=network_error`);
      return res.status(302).end();
    }
  }

  return res.status(400).json({ error: 'Unknown action (expected status, login, callback, or refresh)', requestId });
}
