/**
 * Vercel Serverless Function: /api/mcp
 *
 * Production-hardened live Streamable HTTP MCP JSON-RPC 2.0 server:
 * - 5A: Upstash Redis durable TTL storage with graceful fallback
 * - 5B: Rate limiting, 128-bit capability tokens, 1-click capability ROTATION (action: 'rotate'),
 *       SHA-256 timingSafeEqual revocation
 * - 5C: Structured JSON logs, X-Request-Id tracing, and MCP RPC usage metrics
 */
import crypto from 'node:crypto';
import {
  applyCommonHeaders,
  checkBotGuard,
  checkRateLimit,
  generateRequestId,
  hashSecret,
  kvDelete,
  kvGetJson,
  kvSetJson,
  logEvent,
  recordMetric,
  safeEqual,
  TTL_POLICIES
} from './_lib/runtime.js';

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB ceiling for MCP design context JSON
const PROTOCOL_VERSION = '2024-11-05';

function makeMcpId() {
  return crypto.randomBytes(16).toString('base64url');
}

function makeRevokeToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function keyFor(id) {
  return `devready:mcp:${id}`;
}

function flattenLayers(node, out = [], depth = 0, limit = 600) {
  if (!node || typeof node !== 'object' || out.length >= limit) return out;
  out.push({
    id: node.id,
    name: node.name,
    type: node.type,
    depth,
    x: Math.round(node.x || 0),
    y: Math.round(node.y || 0),
    width: Math.round(node.width || 0),
    height: Math.round(node.height || 0),
    componentName: node.componentName || undefined,
    text: typeof node.text === 'string' ? node.text.slice(0, 120) : undefined,
    hasAutoLayout: Boolean(node.autoLayout),
    childCount: Array.isArray(node.children) ? node.children.length : 0
  });
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      if (out.length >= limit) break;
      flattenLayers(c, out, depth + 1, limit);
    }
  }
  return out;
}

function findLayerById(node, id) {
  if (!node || typeof node !== 'object') return null;
  if (node.id === id) return node;
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      const hit = findLayerById(c, id);
      if (hit) return hit;
    }
  }
  return null;
}

function layerToQuickCss(layer) {
  const lines = [
    `width: ${Math.round(layer.width || 0)}px;`,
    `height: ${Math.round(layer.height || 0)}px;`
  ];
  if (layer.autoLayout) {
    const al = layer.autoLayout;
    lines.push('display: flex;');
    lines.push(`flex-direction: ${al.direction === 'HORIZONTAL' ? 'row' : 'column'};`);
    if (al.gap) lines.push(`gap: ${al.gap}px;`);
    if (al.paddingTop || al.paddingRight || al.paddingBottom || al.paddingLeft) {
      lines.push(`padding: ${al.paddingTop || 0}px ${al.paddingRight || 0}px ${al.paddingBottom || 0}px ${al.paddingLeft || 0}px;`);
    }
  }
  if (layer.radius) {
    lines.push(
      `border-radius: ${Array.isArray(layer.radius) ? layer.radius.map(r => `${r}px`).join(' ') : `${layer.radius}px`};`
    );
  }
  if (Array.isArray(layer.fills) && layer.fills[0]?.color) {
    lines.push(`${layer.type === 'TEXT' ? 'color' : 'background-color'}: ${layer.fills[0].color};`);
  }
  if (Array.isArray(layer.strokes) && layer.strokes[0]?.color) {
    lines.push(`border: ${layer.strokes[0].width || 1}px solid ${layer.strokes[0].color};`);
  }
  if (layer.typography) {
    const t = layer.typography;
    lines.push(`font-family: "${t.fontFamily}", sans-serif;`);
    lines.push(`font-weight: ${t.fontWeight};`);
    lines.push(`font-size: ${t.fontSize}px;`);
    lines.push(`line-height: ${t.lineHeight}px;`);
  }
  return lines.join('\n');
}

function formatTokensOutput(tokens = [], format = 'json', category) {
  const list = category ? tokens.filter(t => t.category === category) : tokens;
  if (format === 'css') {
    const rows = list.map(t => `  --${String(t.name).replace(/^--/, '')}: ${t.value};`);
    return `:root {\n${rows.join('\n')}\n}`;
  }
  if (format === 'tailwind') {
    const rows = list.map(t => `  --${String(t.name).replace(/^--/, '')}: ${t.value};`);
    return `@theme {\n${rows.join('\n')}\n}`;
  }
  return JSON.stringify(list, null, 2);
}

const MCP_TOOLS = [
  {
    name: 'get_design_context',
    description:
      'Returns the complete DevReady screen metadata, layout overview, tokens, annotations, Code Connect mappings, accessibility findings, and the conversion pre-flight (what the design does not commit to, so it must not be guessed at). Scoping to one layer omits the pre-flight, which is measured over the published subtree.',
    inputSchema: {
      type: 'object',
      properties: {
        layerId: {
          type: 'string',
          description: 'Optional layer ID to scope the context to a single node.'
        }
      }
    }
  },
  {
    name: 'list_layers',
    description:
      'Lists or searches layers in the design screen with IDs, types, geometry, component names, and text.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive substring filter on layer name or text.' },
        type: { type: 'string', description: 'Optional layer type filter (FRAME, TEXT, COMPONENT, INSTANCE, VECTOR).' },
        limit: { type: 'number', description: 'Maximum layers to return (default 80, max 300).' }
      }
    }
  },
  {
    name: 'get_layer_spec',
    description:
      'Returns full style specification, geometry, fills, strokes, typography, auto-layout, and starter CSS for a specific layer ID.',
    inputSchema: {
      type: 'object',
      required: ['layerId'],
      properties: {
        layerId: { type: 'string', description: 'Layer ID returned by list_layers.' }
      }
    }
  },
  {
    name: 'get_design_tokens',
    description:
      'Returns the screen design tokens (colors, spacing, radius, typography, shadows) in JSON, CSS custom properties, or Tailwind v4 @theme format.',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['json', 'css', 'tailwind'], description: 'Output format (default json).' },
        category: { type: 'string', description: 'Optional category filter (color, spacing, radius, typography, shadow).' }
      }
    }
  }
];

function executeMcpTool(record, toolName, args = {}) {
  const ctx = record.context || {};
  const root = ctx.node || {};

  if (toolName === 'get_design_context') {
    const target = args.layerId ? findLayerById(root, String(args.layerId)) : root;
    if (!target) {
      return { isError: true, content: [{ type: 'text', text: `Layer "${args.layerId}" not found.` }] };
    }
    const payload = {
      source: ctx.source,
      unit: ctx.unit || 'px',
      markdownPrompt: !args.layerId && record.promptMarkdown ? record.promptMarkdown : undefined,
      node: target,
      tokens: ctx.tokens || [],
      annotations: ctx.annotations || [],
      devResources: ctx.devResources || [],
      codeConnect: ctx.codeConnect || {},
      accessibility: ctx.accessibility || [],
      // The pre-flight is a judgement about the subtree that was published, so a caller that re-scopes to one
      // layer inside it would be handed a verdict that no longer describes what it is looking at. Recomputing
      // here is not an option either: the scoring rules belong to the web engine, and a second copy in the
      // server is exactly how a check starts disagreeing with the code it claims to describe.
      preflight: args.layerId ? undefined : ctx.preflight
    };
    return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
  }

  if (toolName === 'list_layers') {
    const limit = Math.max(1, Math.min(300, Number(args.limit) || 80));
    let list = flattenLayers(root, [], 0, 600);
    if (args.type) {
      const wantType = String(args.type).toUpperCase();
      list = list.filter(l => String(l.type).toUpperCase() === wantType);
    }
    if (args.query) {
      const q = String(args.query).toLowerCase();
      list = list.filter(
        l =>
          String(l.name || '').toLowerCase().includes(q) ||
          String(l.text || '').toLowerCase().includes(q) ||
          String(l.componentName || '').toLowerCase().includes(q)
      );
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ totalMatched: list.length, layers: list.slice(0, limit) }, null, 2)
        }
      ]
    };
  }

  if (toolName === 'get_layer_spec') {
    const layerId = String(args.layerId || '');
    const hit = findLayerById(root, layerId);
    if (!hit) {
      return { isError: true, content: [{ type: 'text', text: `Layer "${layerId}" not found.` }] };
    }
    const { children, ...spec } = hit;
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ...spec,
              childIds: Array.isArray(children) ? children.map(c => ({ id: c.id, name: c.name, type: c.type })) : [],
              css: layerToQuickCss(hit)
            },
            null,
            2
          )
        }
      ]
    };
  }

  if (toolName === 'get_design_tokens') {
    const fmt = args.format === 'css' || args.format === 'tailwind' ? args.format : 'json';
    const text = formatTokensOutput(ctx.tokens || [], fmt, args.category ? String(args.category) : undefined);
    return { content: [{ type: 'text', text }] };
  }

  return { isError: true, content: [{ type: 'text', text: `Unknown tool: ${toolName}` }] };
}

function getOrigin(req) {
  const proto = req.headers?.['x-forwarded-proto'] === 'http' ? 'http' : 'https';
  const rawHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || 'devready-studio.vercel.app')
    .split(',')[0]
    .trim();
  const safeHost = /^[a-zA-Z0-9.-]+(?::\d{2,5})?$/.test(rawHost) ? rawHost : 'devready-studio.vercel.app';
  return `${proto}://${safeHost}`;
}

export default async function handler(req, res) {
  const requestId = generateRequestId();
  const startedAt = Date.now();
  applyCommonHeaders(res, {
    req,
    cors: 'public',
    methods: 'GET, POST, DELETE, OPTIONS',
    allowHeaders: 'Content-Type, Accept, Authorization, Mcp-Session-Id',
    requestId
  });

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const guard = checkBotGuard(req, { requireJsonOnWrite: true });
  if (!guard.ok) {
    recordMetric('bot_blocked', 1).catch(() => {});
    logEvent('warn', '/api/mcp', 'bot_blocked', { requestId, reason: guard.reason });
    return res.status(guard.status).json({ error: guard.error, requestId });
  }

  const rl = await checkRateLimit(req, res, `mcp:${req.method}`, {
    limit: 180,
    windowSec: 60,
    burstLimit: 40,
    burstWindowSec: 10,
    failClosed: req.method === 'POST'
  });
  if (rl.storeError) {
    return res.status(503).json({ error: 'MCP is briefly unavailable — retry in a few seconds.', requestId });
  }
  if (!rl.allowed) {
    logEvent('warn', '/api/mcp', 'rate_limited', { requestId, method: req.method });
    return res.status(429).json({
      error: 'MCP rate limit exceeded — retry shortly.',
      retryAfterSec: rl.retryAfterSec,
      requestId
    });
  }

  const id = typeof req.query?.id === 'string' ? req.query.id.trim() : '';

  // DELETE /api/mcp?id=...&token=...
  if (req.method === 'DELETE') {
    const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    if (!id || !/^[A-Za-z0-9_-]{8,48}$/.test(id) || !token) {
      return res.status(400).json({ error: 'Missing id or revoke token', requestId });
    }
    try {
      const { value: record } = await kvGetJson(keyFor(id), '/api/mcp');
      if (!record) return res.status(200).json({ revoked: true, alreadyGone: true, requestId });
      if (!record.revokeHash || !safeEqual(record.revokeHash, hashSecret(token))) {
        return res.status(403).json({ error: 'Invalid revoke token', requestId });
      }
      const del = await kvDelete(keyFor(id), '/api/mcp');
      if (!del.deleted) {
        recordMetric('revoke_failed', 1).catch(() => {});
        logEvent('error', '/api/mcp', 'mcp_revoke_unconfirmed', { requestId, id, backend: del.backend });
        return res.status(502).json({
          error: 'The MCP endpoint could not be revoked right now — it is still live. Please try again.',
          reason: del.reason || 'delete_not_confirmed',
          revoked: false,
          retry: true,
          requestId
        });
      }
      recordMetric('mcp_revoked', 1).catch(() => {});
      logEvent('info', '/api/mcp', 'mcp_revoked', { requestId, id, durationMs: Date.now() - startedAt });
      return res.status(200).json({ revoked: true, requestId });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/mcp', 'mcp_revoke_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to revoke MCP endpoint', requestId });
    }
  }

  // GET /api/mcp?id=... -> human-readable metadata & REST context
  if (req.method === 'GET') {
    if (!id) {
      return res.status(200).json({
        name: 'devready-studio-mcp',
        version: '1.1.0',
        protocolVersion: PROTOCOL_VERSION,
        transport: 'streamable-http',
        usage: 'Publish a screen from DevReady Studio (Code -> Live MCP URL) to obtain /api/mcp?id=<id>.',
        tools: MCP_TOOLS.map(t => t.name),
        requestId
      });
    }
    if (!/^[A-Za-z0-9_-]{8,48}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid MCP endpoint ID', requestId });
    }
    try {
      const { value: record, backend } = await kvGetJson(keyFor(id), '/api/mcp');
      if (!record) {
        return res.status(404).json({ error: 'MCP endpoint expired or revoked', requestId });
      }
      if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
        await kvDelete(keyFor(id), '/api/mcp');
        return res.status(404).json({ error: 'MCP endpoint expired', requestId });
      }
      const mcpUrl = `${getOrigin(req)}/api/mcp?id=${encodeURIComponent(id)}`;
      return res.status(200).json({
        server: 'devready-studio-mcp',
        protocolVersion: PROTOCOL_VERSION,
        endpoint: mcpUrl,
        screen: record.context?.source || { screenName: record.name },
        layerCount: flattenLayers(record.context?.node, [], 0, 600).length,
        tokenCount: Array.isArray(record.context?.tokens) ? record.context.tokens.length : 0,
        callCount: Number(record.callCount) || 0,
        rotationCount: Number(record.rotationCount) || 0,
        tools: MCP_TOOLS.map(t => ({ name: t.name, description: t.description })),
        backend,
        expiresAt: record.expiresAt,
        requestId
      });
    } catch (err) {
      recordMetric('errors', 1).catch(() => {});
      logEvent('error', '/api/mcp', 'mcp_read_error', {
        requestId,
        error: err instanceof Error ? err.message : 'unknown'
      });
      return res.status(500).json({ error: 'Failed to read MCP context', requestId });
    }
  }

  // POST /api/mcp
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON body', requestId });
      }
    }
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON body', requestId });
    }

    // 1. Publish a new live MCP snapshot
    if (body.action === 'publish') {
      const pubRl = await checkRateLimit(req, res, 'mcp:publish', { limit: 25, windowSec: 60, failClosed: true });
      if (!pubRl.allowed) {
        return res.status(429).json({
          error: 'Publish rate limit reached — wait a moment.',
          retryAfterSec: pubRl.retryAfterSec,
          requestId
        });
      }
      if (!body.context || typeof body.context !== 'object' || body.context.schema !== 'devready.mcp.design-context/v1') {
        return res.status(400).json({ error: 'Expected devready.mcp.design-context/v1 context payload', requestId });
      }
      const serialized = JSON.stringify(body);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_BYTES) {
        return res.status(413).json({ error: 'MCP context exceeds 2 MB limit', requestId });
      }

      const newId = makeMcpId();
      const revokeToken = makeRevokeToken();
      const record = {
        v: 1,
        name: typeof body.context?.source?.screenName === 'string'
          ? body.context.source.screenName.slice(0, 120)
          : 'Untitled Screen',
        context: body.context,
        promptMarkdown: typeof body.promptMarkdown === 'string' ? body.promptMarkdown.slice(0, 120000) : undefined,
        revokeHash: hashSecret(revokeToken),
        callCount: 0,
        rotationCount: 0,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + TTL_POLICIES.MCP_SEC * 1000).toISOString()
      };

      try {
        const { backend, degraded } = await kvSetJson(keyFor(newId), record, TTL_POLICIES.MCP_SEC, '/api/mcp');
        const endpoint = `${getOrigin(req)}/api/mcp?id=${encodeURIComponent(newId)}`;
        recordMetric('mcp_published', 1).catch(() => {});
        logEvent('info', '/api/mcp', 'mcp_published', {
          requestId,
          id: newId,
          backend,
          degraded,
          durationMs: Date.now() - startedAt
        });
        return res.status(201).json({
          id: newId,
          endpoint,
          revokeToken,
          backend,
          degraded,
          ttlDays: 7,
          expiresAt: record.expiresAt,
          requestId
        });
      } catch (err) {
        recordMetric('errors', 1).catch(() => {});
        logEvent('error', '/api/mcp', 'mcp_publish_error', {
          requestId,
          error: err instanceof Error ? err.message : 'unknown'
        });
        return res.status(500).json({ error: 'Failed to publish MCP endpoint', requestId });
      }
    }

    // 2. Milestone 5B: Rotate capability URL & revokeToken atomically (invalidates old URL immediately!)
    if (body.action === 'rotate') {
      const targetId = typeof body.id === 'string' ? body.id.trim() : id;
      const revokeToken = typeof body.revokeToken === 'string' ? body.revokeToken.trim() : '';
      if (!targetId || !/^[A-Za-z0-9_-]{8,48}$/.test(targetId) || !revokeToken) {
        return res.status(400).json({ error: 'Missing id or revokeToken for rotation', requestId });
      }
      try {
        const { value: existing } = await kvGetJson(keyFor(targetId), '/api/mcp');
        if (!existing) {
          return res.status(404).json({ error: 'MCP endpoint expired or already revoked', requestId });
        }
        if (!existing.revokeHash || !safeEqual(existing.revokeHash, hashSecret(revokeToken))) {
          return res.status(403).json({ error: 'Invalid revokeToken for rotation', requestId });
        }

        const nextId = makeMcpId();
        const nextRevokeToken = makeRevokeToken();
        const rotatedRecord = {
          ...existing,
          revokeHash: hashSecret(nextRevokeToken),
          rotationCount: (Number(existing.rotationCount) || 0) + 1,
          rotatedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + TTL_POLICIES.MCP_SEC * 1000).toISOString()
        };

        const { backend, degraded } = await kvSetJson(keyFor(nextId), rotatedRecord, TTL_POLICIES.MCP_SEC, '/api/mcp');
        await kvDelete(keyFor(targetId), '/api/mcp');

        const endpoint = `${getOrigin(req)}/api/mcp?id=${encodeURIComponent(nextId)}`;
        recordMetric('mcp_rotated', 1).catch(() => {});
        logEvent('info', '/api/mcp', 'mcp_rotated', {
          requestId,
          previousId: targetId,
          nextId,
          rotationCount: rotatedRecord.rotationCount,
          backend,
          durationMs: Date.now() - startedAt
        });

        return res.status(200).json({
          id: nextId,
          endpoint,
          revokeToken: nextRevokeToken,
          backend,
          degraded,
          rotationCount: rotatedRecord.rotationCount,
          expiresAt: rotatedRecord.expiresAt,
          requestId
        });
      } catch (err) {
        recordMetric('errors', 1).catch(() => {});
        logEvent('error', '/api/mcp', 'mcp_rotate_error', {
          requestId,
          error: err instanceof Error ? err.message : 'unknown'
        });
        return res.status(500).json({ error: 'Failed to rotate MCP endpoint', requestId });
      }
    }

    // 3. JSON-RPC 2.0 Streamable HTTP MCP handler (?id=<mcpId>)
    if (!id || !/^[A-Za-z0-9_-]{8,48}$/.test(id)) {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: body.id ?? null,
        error: { code: -32602, message: 'Missing or invalid ?id=<mcpId> query parameter' }
      });
    }

    const { value: record } = await kvGetJson(keyFor(id), '/api/mcp');
    if (!record) {
      return res.status(404).json({
        jsonrpc: '2.0',
        id: body.id ?? null,
        error: { code: -32004, message: 'MCP endpoint expired or revoked' }
      });
    }
    if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) {
      await kvDelete(keyFor(id), '/api/mcp');
      return res.status(404).json({
        jsonrpc: '2.0',
        id: body.id ?? null,
        error: { code: -32004, message: 'MCP endpoint expired' }
      });
    }

    const rpcId = body.id ?? null;
    const method = body.method;
    recordMetric('mcp_rpc_calls', 1).catch(() => {});
    logEvent('info', '/api/mcp', 'mcp_rpc', {
      requestId,
      id,
      method: String(method || ''),
      tool: method === 'tools/call' ? String(body.params?.name || '') : undefined
    });

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return res.status(202).end();
    }

    if (method === 'initialize') {
      return res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: 'devready-studio-mcp',
            version: '1.1.0'
          }
        }
      });
    }

    if (method === 'ping') {
      return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result: {} });
    }

    if (method === 'tools/list') {
      return res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: { tools: MCP_TOOLS }
      });
    }

    if (method === 'tools/call') {
      const toolName = body.params?.name;
      const toolArgs = body.params?.arguments || {};
      const result = executeMcpTool(record, toolName, toolArgs);

      /**
       * `callCount` was created at zero, returned to every client that asked, and never written again — so the
       * endpoint reported "used 0 times" forever, which is worse than missing: it looks like evidence nobody read
       * the design. Counted here, on `tools/call` only, because `initialize`/`tools/list` are protocol chatter an
       * MCP client emits on every connect and counting them would make the number mean nothing.
       *
       * Best-effort, deliberately unlike the revoke path. A usage counter is not a security claim, so a store hiccup
       * must not fail the request the client actually made; an unconfirmed *delete* is a security claim and refuses
       * with 502. The TTL is recomputed from `expiresAt` so a bump cannot silently extend the token's life.
       */
      record.callCount = (Number(record.callCount) || 0) + 1;
      record.lastUsedAt = new Date().toISOString();
      try {
        const until = Date.parse(record.expiresAt);
        const ttl = Number.isFinite(until) ? Math.max(60, Math.round((until - Date.now()) / 1000)) : TTL_POLICIES.MCP_SEC;
        await kvSetJson(keyFor(id), record, ttl, '/api/mcp');
      } catch {
        // the tool result below is what the caller asked for; the counter can be wrong, the answer cannot be late
      }

      return res.status(200).json({ jsonrpc: '2.0', id: rpcId, result });
    }

    if (method === 'resources/list') {
      return res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          resources: [
            {
              uri: `devready://screen/${id}/context.json`,
              name: `${record.name} — Design Context JSON`,
              mimeType: 'application/json'
            },
            {
              uri: `devready://screen/${id}/tokens.css`,
              name: `${record.name} — Design Tokens CSS`,
              mimeType: 'text/css'
            }
          ]
        }
      });
    }

    if (method === 'resources/read') {
      const uri = String(body.params?.uri || '');
      if (uri.endsWith('/tokens.css')) {
        return res.status(200).json({
          jsonrpc: '2.0',
          id: rpcId,
          result: {
            contents: [
              {
                uri,
                mimeType: 'text/css',
                text: formatTokensOutput(record.context?.tokens || [], 'css')
              }
            ]
          }
        });
      }
      return res.status(200).json({
        jsonrpc: '2.0',
        id: rpcId,
        result: {
          contents: [
            {
              uri: uri || `devready://screen/${id}/context.json`,
              mimeType: 'application/json',
              text: JSON.stringify(record.context || {}, null, 2)
            }
          ]
        }
      });
    }

    return res.status(200).json({
      jsonrpc: '2.0',
      id: rpcId,
      error: { code: -32601, message: `Method not found: ${String(method)}` }
    });
  }

  return res.status(405).json({ error: 'Method not allowed', requestId });
}
