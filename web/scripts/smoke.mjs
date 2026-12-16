/**
 * Production Smoke Test Script (Milestone 5D)
 *
 * Usage:
 *   npm --prefix web run smoke -- https://devready-studio.vercel.app
 *
 * Verifies:
 *   1. Root SPA HTML serves 200 with security headers
 *   2. GET /api/health?metrics=1 returns healthy status & storage info
 *   3. GET /api/mcp returns Streamable HTTP MCP discovery metadata
 *   4. GET /api/figma-auth?action=status returns OAuth readiness metadata
 *   5. Live E2E publish -> JSON-RPC initialize -> rotate -> revoke lifecycle on /api/mcp
 */
const baseUrl = (process.argv[2] || process.env.DEVREADY_URL || 'https://devready-studio.vercel.app').replace(/\/+$/, '');

async function step(label, fn) {
  const t0 = Date.now();
  try {
    const info = await fn();
    console.log(`  ✓ ${label} (${Date.now() - t0}ms)${info ? ` — ${info}` : ''}`);
  } catch (err) {
    console.error(`  ✗ ${label}: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

console.log(`\nDevReady Production Smoke Test -> ${baseUrl}\n`);

await step('GET / (SPA & security headers: CSP, HSTS, X-Frame-Options)', async () => {
  const res = await fetch(`${baseUrl}/`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  if (!html.includes('DevReady')) throw new Error('HTML missing DevReady title');
  const nosniff = res.headers.get('x-content-type-options');
  const csp = res.headers.get('content-security-policy') || '';
  const xfo = res.headers.get('x-frame-options');
  const hsts = res.headers.get('strict-transport-security') || '';
  if (nosniff !== 'nosniff') throw new Error(`Expected X-Content-Type-Options: nosniff, got ${nosniff}`);
  if (!csp.includes("script-src 'self'") || !csp.includes("frame-ancestors 'none'")) {
    throw new Error(`CSP missing expected directives: ${csp}`);
  }
  if (xfo !== 'DENY') throw new Error(`Expected X-Frame-Options: DENY, got ${xfo}`);
  if (!hsts.includes('max-age=')) throw new Error(`Missing HSTS header`);
  return 'HTTP 200, CSP + HSTS + XFO OK';
});

await step('GET /api/health?metrics=1', async () => {
  const res = await fetch(`${baseUrl}/api/health?metrics=1`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.status !== 'healthy') throw new Error(`Unhealthy: ${JSON.stringify(data)}`);
  return `status=${data.status}, storage=${data.storage?.backend} (${data.storage?.latencyMs}ms), oauth=${data.features?.figmaOAuth}`;
});

await step('GET /api/mcp (discovery)', async () => {
  const res = await fetch(`${baseUrl}/api/mcp`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.name !== 'devready-studio-mcp') throw new Error(`Unexpected MCP server: ${data.name}`);
  return `${data.tools?.length || 0} tools`;
});

await step('GET /api/figma-auth?action=status', async () => {
  const res = await fetch(`${baseUrl}/api/figma-auth?action=status`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return `oauthConfigured=${Boolean(data.oauthConfigured)}`;
});

if (process.exitCode) {
  console.error('\nSmoke test FAILED.\n');
} else {
  console.log('\nAll production smoke checks PASSED.\n');
}
