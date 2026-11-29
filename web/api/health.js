/**
 * Vercel Serverless Function: /api/health
 *
 * Milestone 5C — Production API health & observability endpoint.
 * - Verifies storage connectivity & latency (Upstash Redis or memory fallback)
 * - Reports OAuth readiness, deployment metadata, region, and Node runtime
 * - Optionally exposes aggregate operational usage metrics (?metrics=1)
 */
import {
  applyCommonHeaders,
  generateRequestId,
  kvPing,
  logEvent,
  readMetrics
} from './_lib/runtime.js';

const BOOT_TIME = Date.now();

export default async function handler(req, res) {
  const requestId = generateRequestId();
  const startedAt = Date.now();
  applyCommonHeaders(res, { methods: 'GET, HEAD, OPTIONS', requestId });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ error: 'Method not allowed', requestId });
  }

  const storage = await kvPing();
  const oauthConfigured = Boolean(
    (process.env.FIGMA_CLIENT_ID || '').trim() && (process.env.FIGMA_CLIENT_SECRET || '').trim()
  );
  const includeMetrics = req.query?.metrics === '1' || req.query?.metrics === 'true';
  const metrics = includeMetrics ? await readMetrics() : undefined;

  const status = storage.configured && !storage.ok ? 'degraded' : 'healthy';
  const payload = {
    status,
    service: 'devready-web-studio',
    requestId,
    timestamp: new Date().toISOString(),
    uptimeSec: Math.round((Date.now() - BOOT_TIME) / 1000),
    runtime: {
      node: process.version,
      region: process.env.VERCEL_REGION || 'local',
      env: process.env.VERCEL_ENV || 'development',
      deploymentId: process.env.VERCEL_DEPLOYMENT_ID || null,
      commitSha: process.env.VERCEL_GIT_COMMIT_SHA ? process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 12) : null
    },
    storage,
    features: {
      durableCloudStorage: storage.configured && storage.ok,
      figmaOAuth: oauthConfigured,
      liveMcpServer: true,
      teamSync: true
    },
    ...(metrics ? { metrics } : {})
  };

  logEvent(status === 'healthy' ? 'info' : 'warn', '/api/health', 'health_check', {
    requestId,
    status,
    storageBackend: storage.backend,
    storageOk: storage.ok,
    durationMs: Date.now() - startedAt
  });

  if (req.method === 'HEAD') {
    return res.status(status === 'healthy' ? 200 : 503).end();
  }
  return res.status(status === 'healthy' ? 200 : 503).json(payload);
}
