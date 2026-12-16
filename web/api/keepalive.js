/**
 * Vercel Serverless Function: /api/keepalive — the daily housekeeping job.
 *
 * Two reasons it exists, both specific to running on free tiers:
 * - A free Supabase project pauses after a week without activity, and a paused database turns every share
 *   link into a 500. One read a day keeps it awake (Vercel sends `Authorization: Bearer $CRON_SECRET`
 *   automatically when that variable is set, so the route is not an anonymous ping target).
 * - Postgres rows outlive their `expires_at` unless something deletes them, so the same call sweeps them.
 *   Redis needs neither — its keys carry a native TTL.
 *
 * It reports the store's state so `/api/health`-style checks and the studio's own gate agree.
 */
import {
  applyCommonHeaders,
  generateRequestId,
  kvPing,
  kvSweepExpired,
  logEvent,
  safeEqual
} from './_lib/runtime.js';

export default async function handler(req, res) {
  const requestId = generateRequestId();
  applyCommonHeaders(res, { req, cors: 'strict', methods: 'GET, OPTIONS', requestId });
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed', requestId });

  const expected = (process.env.CRON_SECRET || '').trim();

  /**
   * The route reads the store and sweeps expired rows, so an open one on a public host is a free request amplifier
   * for anyone who finds it — and the response used to be `Cache-Control: public, max-age=3600`, which is the right
   * call for a ping that already did its work but also means a stranger can be served the sweep's result. On
   * production this now refuses outright rather than trusting nobody will look. Local dev and a self-host without
   * cron stay usable, which is what the original comment was protecting.
   */
  if (!expected && (process.env.VERCEL_ENV || process.env.NODE_ENV) === 'production') {
    logEvent('error', '/api/keepalive', 'keepalive_unconfigured', { requestId });
    return res.status(503).json({
      error: 'Keepalive is disabled until CRON_SECRET is set on this deployment.',
      reason: 'cron_secret_unset',
      requestId
    });
  }

  if (expected) {
    const header = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const query = typeof req.query?.secret === 'string' ? req.query.secret : '';
    if (!safeEqual(bearer, expected) && !safeEqual(query, expected)) {
      logEvent('warn', '/api/keepalive', 'keepalive_unauthorized', { requestId });
      return res.status(401).json({ error: 'Invalid cron secret', requestId });
    }
  }

  const startedAt = Date.now();
  try {
    const [health, swept] = await Promise.all([kvPing(), kvSweepExpired('/api/keepalive')]);
    logEvent('info', '/api/keepalive', 'keepalive_ran', {
      requestId,
      backend: health.backend,
      ok: health.ok,
      swept: swept.swept,
      durationMs: Date.now() - startedAt
    });
    // Cached an hour by anyone who stumbles on it; the useful part already happened.
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(health.ok === false ? 503 : 200).json({
      ok: health.ok !== false,
      backend: health.backend,
      sweptExpiredRows: swept.swept,
      skipped: swept.skipped || null,
      at: new Date().toISOString(),
      requestId
    });
  } catch (err) {
    logEvent('error', '/api/keepalive', 'keepalive_error', {
      requestId,
      error: err instanceof Error ? err.message : 'unknown'
    });
    return res.status(500).json({ error: 'Keepalive failed', requestId });
  }
}
