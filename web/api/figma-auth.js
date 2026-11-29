/**
 * Vercel Serverless Function: /api/figma-auth
 *
 * 1-Click Figma OAuth 2.0 flow ("Connect Figma") for DevReady Web Studio.
 * - Requires FIGMA_CLIENT_ID and FIGMA_CLIENT_SECRET in Vercel project env vars.
 * - Uses HttpOnly SameSite=Lax CSRF state cookie + timingSafeEqual verification.
 * - Delivers the OAuth access token strictly in the URL #hash fragment on redirect
 *   so it is never sent to server logs or Referer headers.
 *
 * Endpoints:
 *   GET /api/figma-auth?action=status   -> { oauthConfigured: boolean, scopes }
 *   GET /api/figma-auth?action=login    -> redirects to https://www.figma.com/oauth
 *   GET /api/figma-auth?action=callback -> exchanges code for token & redirects to /#figma_oauth=...
 */
import crypto from 'node:crypto';

const STATE_COOKIE = 'devready_figma_oauth_state';
const OAUTH_SCOPES = 'files:read';

function getOrigin(req) {
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const host = req.headers?.['x-forwarded-host'] || req.headers?.host || 'devready-studio.vercel.app';
  return `${proto}://${host}`;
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
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const action = typeof req.query?.action === 'string' ? req.query.action.trim() : 'status';
  const cfg = getOAuthConfig(req);
  const origin = getOrigin(req);

  if (action === 'status') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(200).json({
      oauthConfigured: cfg.configured,
      scopes: OAUTH_SCOPES,
      callbackUrl: cfg.redirectUri
    });
  }

  if (action === 'login') {
    if (!cfg.configured) {
      res.setHeader('Location', `${origin}/?figma_oauth=unconfigured`);
      return res.status(302).end();
    }

    const state = crypto.randomBytes(16).toString('hex');
    const isHttps = origin.startsWith('https://');
    res.setHeader(
      'Set-Cookie',
      `${STATE_COOKIE}=${encodeURIComponent(state)}; HttpOnly; Path=/api/figma-auth; Max-Age=600; SameSite=Lax${isHttps ? '; Secure' : ''}`
    );

    const authUrl = new URL('https://www.figma.com/oauth');
    authUrl.searchParams.set('client_id', cfg.clientId);
    authUrl.searchParams.set('redirect_uri', cfg.redirectUri);
    authUrl.searchParams.set('scope', OAUTH_SCOPES);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('response_type', 'code');

    res.setHeader('Location', authUrl.toString());
    return res.status(302).end();
  }

  if (action === 'callback') {
    const clearCookie = `${STATE_COOKIE}=; HttpOnly; Path=/api/figma-auth; Max-Age=0; SameSite=Lax`;
    res.setHeader('Set-Cookie', clearCookie);

    if (!cfg.configured) {
      res.setHeader('Location', `${origin}/?figma_oauth=unconfigured`);
      return res.status(302).end();
    }

    const oauthErr = typeof req.query?.error === 'string' ? req.query.error : '';
    if (oauthErr) {
      res.setHeader('Location', `${origin}/?figma_oauth_error=${encodeURIComponent(oauthErr)}`);
      return res.status(302).end();
    }

    const code = typeof req.query?.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query?.state === 'string' ? req.query.state.trim() : '';
    const cookies = parseCookies(req.headers?.cookie);
    const expectedState = cookies[STATE_COOKIE] || '';

    if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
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

      const tokenRes = await fetch('https://api.figma.com/v1/oauth/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basicAuth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: tokenBody.toString()
      });

      if (!tokenRes.ok) {
        res.setHeader('Location', `${origin}/?figma_oauth_error=token_exchange_failed`);
        return res.status(302).end();
      }

      const tokenJson = await tokenRes.json();
      const accessToken = tokenJson.access_token;
      if (!accessToken) {
        res.setHeader('Location', `${origin}/?figma_oauth_error=missing_token`);
        return res.status(302).end();
      }

      // Fetch basic profile so UI shows connected Figma avatar & @handle
      let user = { handle: 'Figma User', email: undefined, img_url: undefined };
      try {
        const meRes = await fetch('https://api.figma.com/v1/me', {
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
        expiresAt:
          typeof tokenJson.expires_in === 'number'
            ? Date.now() + tokenJson.expires_in * 1000
            : Date.now() + 90 * 24 * 60 * 60 * 1000,
        user
      };
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      res.setHeader('Location', `${origin}/#figma_oauth=${encoded}`);
      return res.status(302).end();
    } catch {
      res.setHeader('Location', `${origin}/?figma_oauth_error=network_error`);
      return res.status(302).end();
    }
  }

  return res.status(400).json({ error: 'Unknown action (expected status, login, or callback)' });
}
