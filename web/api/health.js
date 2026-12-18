/**
 * Vercel Serverless Function: /api/health
 *
 * Milestone 5C + Security Hardening:
 * - Public GET /api/health returns clean minimal readiness (status, storage ok/backend, feature flags)
 *   without leaking internal Node versions, deployment IDs, commit SHAs, or operational counts.
 * - Detailed runtime + usage metrics (?metrics=1) require Bearer/query HEALTH_SECRET in production
 *   (or are available automatically in local dev/test when VERCEL is unset).
 */
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  generateRequestId,
  kvPing,
  logEvent,
  readMetrics,
  recordMetric,
  safeEqual
} from './_lib/runtime.js';

function isAuthorizedForDetails(req) {
  const configuredSecret = (process.env.HEALTH_SECRET || '').trim();
  if (configuredSecret) {
    const auth = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    // Same rule as /api/keepalive: HEALTH_SECRET is a bearer credential, and a query string is a logging surface.
    return safeEqual(bearer, configuredSecret);
  }
  // In local dev / automated unit tests (non-Vercel), allow details for diagnostics
  return !process.env.VERCEL && process.env.NODE_ENV !== 'production';
}

export default async function handler(req, res) {
  const requestId = generateRequestId();
  applyCommonHeaders(res, { req, cors: 'strict', methods: 'GET, HEAD, OPTIONS', requestId });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed', requestId });
  }

  const guard = checkBotGuard(req);
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    return res.status(guard.status).json({ error: guard.error, requestId });
  }

  const rl = await checkRateLimit(req, res, 'health', { limit: 120, windowSec: 60 });
  if (!rl.allowed) {
    return res.status(429).json({ error: 'Too many health checks', retryAfterSec: rl.retryAfterSec, requestId });
  }

  try {
    const storage = await kvPing();
    const oauthConfigured = Boolean(process.env.FIGMA_CLIENT_ID && process.env.FIGMA_CLIENT_SECRET);
    const wantsMetrics = req.query?.metrics === '1' || req.query?.metrics === 'true';
    const allowDetails = isAuthorizedForDetails(req);

    const status = storage.ok ? 'healthy' : 'degraded';
    const payload = {
      status,
      service: 'devready-web-studio',
      requestId,
      timestamp: new Date().toISOString(),
      storage: {
        configured: storage.configured,
        backend: storage.backend,
        ok: storage.ok,
        latencyMs: storage.latencyMs
      },
      // Only expose capabilities that this request actually measures. Route presence is not route liveness.
      features: {
        durableCloudStorage: storage.configured && storage.ok,
        figmaOAuth: oauthConfigured
      }
    };

    if (allowDetails) {
      payload.uptimeSec = Math.round(process.uptime());
      payload.runtime = {
        node: process.version,
        region: process.env.VERCEL_REGION || 'local',
        env: process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
        deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
        commitSha: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12) : null
      };
      if (wantsMetrics) {
        payload.metrics = await readMetrics();
      }
    } else if (wantsMetrics) {
      payload.metricsProtected = true;
    }

    if (req.method === 'HEAD') {
      return res.status(storage.ok ? 200 : 503).end();
    }
    return res.status(storage.ok ? 200 : 503).json(payload);
  } catch (err) {
    logEvent('error', '/api/health', 'health_check_failed', {
      requestId,
      error: err instanceof Error ? err.message : 'unknown'
    });
    return res.status(500).json({ status: 'error', requestId });
  }
}
