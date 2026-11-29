/**
 * Vercel Serverless Function: /api/mcp
 *
 * Live read-only Model Context Protocol (MCP) Streamable HTTP endpoint (JSON-RPC 2.0)
 * + REST snapshot publisher for DevReady Web Studio.
 *
 * Allows Cursor, Claude Code, Windsurf, and Codex to query live Figma screen specs,
 * layer trees, CSS/Tailwind code, and design tokens directly — zero paid Figma Dev seat required.
 *
 * Routes:
 *   POST /api/mcp               (body.action === 'publish') -> stores read-only MCP snapshot (7d TTL)
 *   POST /api/mcp?id=<mcpId>    (JSON-RPC 2.0)              -> MCP Streamable HTTP endpoint
 *   GET  /api/mcp?id=<mcpId>                                -> human/REST inspection + setup snippets
 *   DELETE /api/mcp?id=<mcpId>&token=<revokeToken>          -> revokes endpoint immediately
 */
import crypto from 'node:crypto';

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB ceiling for MCP design context JSON
const TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const PROTOCOL_VERSION = '2024-11-05';

const memoryStore = globalThis.__devreadyMcpStore || new Map();
globalThis.__devreadyMcpStore = memoryStore;

function pruneMemory() {
  const now = Date.now();
  for (const [k, v] of memoryStore.entries()) {
    if (v.expiresAt <= now) memoryStore.delete(k);
  }
  while (memoryStore.size > 40) {
    const oldest = memoryStore.keys().next().value;
    if (oldest) memoryStore.delete(oldest);
    else break;
  }
}

function makeMcpId() {
  // 128-bit unguessable token so the live URL acts as a capability secret
  return crypto.randomBytes(16).toString('base64url');
}

function makeRevokeToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

function upstashConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
}

async function saveMcpRecord(id, record) {
  const cfg = upstashConfig();
  const serialized = JSON.stringify(record);
  if (cfg) {
    const res = await fetch(`${cfg.url}/set/devready:mcp:${encodeURIComponent(id)}?EX=${TTL_SECONDS}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'text/plain; charset=utf-8'
      },
      body: serialized
    });
    if (!res.ok) throw new Error('MCP storage write failed (' + res.status + ')');
    return 'upstash';
  }
  pruneMemory();
  memoryStore.set(id, { data: serialized, expiresAt: Date.now() + TTL_SECONDS * 1000 });
  return 'memory';
}

async function readMcpRecord(id) {
  const cfg = upstashConfig();
  if (cfg) {
    const res = await fetch(`${cfg.url}/get/devready:mcp:${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` }
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || typeof json.result !== 'string') return null;
    return JSON.parse(json.result);
  }
  pruneMemory();
  const hit = memoryStore.get(id);
  if (!hit || hit.expiresAt <= Date.now()) return null;
  return JSON.parse(hit.data);
}

async function deleteMcpRecord(id) {
  const cfg = upstashConfig();
  if (cfg) {
    const res = await fetch(`${cfg.url}/del/devready:mcp:${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}` }
    });
    return res.ok;
  }
  pruneMemory();
  return memoryStore.delete(id);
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
      'Returns the complete DevReady screen metadata, layout overview, tokens, annotations, Code Connect mappings, and accessibility findings for implementing the UI.',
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
      accessibility: ctx.accessibility || []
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
  const proto = req.headers?.['x-forwarded-proto'] || 'https';
  const host = req.headers?.['x-forwarded-host'] || req.headers?.host || 'devready-studio.vercel.app';
  return `${proto}://${host}`;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, Mcp-Session-Id');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const id = typeof req.query?.id === 'string' ? req.query.id.trim() : '';

  // DELETE /api/mcp?id=...&token=...
  if (req.method === 'DELETE') {
    const token = typeof req.query?.token === 'string' ? req.query.token.trim() : '';
    if (!id || !/^[A-Za-z0-9_-]{8,48}$/.test(id) || !token) {
      return res.status(400).json({ error: 'Missing id or revoke token' });
    }
    try {
      const record = await readMcpRecord(id);
      if (!record) return res.status(200).json({ revoked: true, alreadyGone: true });
      if (!record.revokeHash || !safeEqualHex(record.revokeHash, hashToken(token))) {
        return res.status(403).json({ error: 'Invalid revoke token' });
      }
      await deleteMcpRecord(id);
      return res.status(200).json({ revoked: true });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to revoke MCP endpoint' });
    }
  }

  // GET /api/mcp?id=... -> human-readable metadata & REST context
  if (req.method === 'GET') {
    if (!id) {
      return res.status(200).json({
        name: 'devready-studio-mcp',
        version: '1.0.0',
        protocolVersion: PROTOCOL_VERSION,
        transport: 'streamable-http',
        usage: 'Publish a screen from DevReady Studio (Code -> Live MCP URL) to obtain /api/mcp?id=<id>.',
        tools: MCP_TOOLS.map(t => t.name)
      });
    }
    if (!/^[A-Za-z0-9_-]{8,48}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid MCP endpoint ID' });
    }
    try {
      const record = await readMcpRecord(id);
      if (!record) {
        return res.status(404).json({ error: 'MCP endpoint expired or revoked' });
      }
      const mcpUrl = `${getOrigin(req)}/api/mcp?id=${encodeURIComponent(id)}`;
      return res.status(200).json({
        server: 'devready-studio-mcp',
        protocolVersion: PROTOCOL_VERSION,
        endpoint: mcpUrl,
        screen: record.context?.source || { screenName: record.name },
        layerCount: flattenLayers(record.context?.node, [], 0, 600).length,
        tokenCount: Array.isArray(record.context?.tokens) ? record.context.tokens.length : 0,
        tools: MCP_TOOLS.map(t => ({ name: t.name, description: t.description })),
        expiresAt: record.expiresAt
      });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read MCP context' });
    }
  }

  // POST /api/mcp
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: 'Invalid JSON body' });
      }
    }
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }

    // 1. Publish a new live MCP snapshot
    if (body.action === 'publish') {
      if (!body.context || typeof body.context !== 'object' || body.context.schema !== 'devready.mcp.design-context/v1') {
        return res.status(400).json({ error: 'Expected devready.mcp.design-context/v1 context payload' });
      }
      const serialized = JSON.stringify(body);
      if (Buffer.byteLength(serialized, 'utf8') > MAX_BYTES) {
        return res.status(413).json({ error: 'MCP context exceeds 2 MB limit' });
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
        revokeHash: hashToken(revokeToken),
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + TTL_SECONDS * 1000).toISOString()
      };

      try {
        const backend = await saveMcpRecord(newId, record);
        const endpoint = `${getOrigin(req)}/api/mcp?id=${encodeURIComponent(newId)}`;
        return res.status(201).json({
          id: newId,
          endpoint,
          revokeToken,
          backend,
          ttlDays: 7,
          expiresAt: record.expiresAt
        });
      } catch (err) {
        return res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to publish MCP endpoint' });
      }
    }

    // 2. JSON-RPC 2.0 Streamable HTTP MCP handler (?id=<mcpId>)
    if (!id || !/^[A-Za-z0-9_-]{8,48}$/.test(id)) {
      return res.status(400).json({
        jsonrpc: '2.0',
        id: body.id ?? null,
        error: { code: -32602, message: 'Missing or invalid ?id=<mcpId> query parameter' }
      });
    }

    const record = await readMcpRecord(id);
    if (!record) {
      return res.status(404).json({
        jsonrpc: '2.0',
        id: body.id ?? null,
        error: { code: -32004, message: 'MCP endpoint expired or revoked' }
      });
    }

    const rpcId = body.id ?? null;
    const method = body.method;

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
            version: '1.0.0'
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

  return res.status(405).json({ error: 'Method not allowed' });
}
