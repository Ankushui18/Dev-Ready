import type { CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { buildAiPrompt, buildMcpJson, type AiExportScope } from './aiContext';

export interface SavedMcpEndpoint {
  id: string;
  screenId: string;
  screenName: string;
  endpoint: string;
  revokeToken: string;
  backend: string;
  expiresAt: string;
  createdAt: string;
}

const MCP_STORAGE_KEY = 'devready-live-mcp-endpoints-v1';

export function getSavedMcpEndpoints(screenId?: string): SavedMcpEndpoint[] {
  try {
    const raw = localStorage.getItem(MCP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedMcpEndpoint[];
    const now = Date.now();
    const alive = parsed.filter(item => !item.expiresAt || new Date(item.expiresAt).getTime() > now);
    if (alive.length !== parsed.length) {
      localStorage.setItem(MCP_STORAGE_KEY, JSON.stringify(alive));
    }
    return screenId ? alive.filter(item => item.screenId === screenId) : alive;
  } catch {
    return [];
  }
}

function saveMcpEndpointRecord(record: SavedMcpEndpoint): void {
  try {
    const prev = getSavedMcpEndpoints();
    const next = [record, ...prev.filter(r => r.id !== record.id)].slice(0, 20);
    localStorage.setItem(MCP_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function removeMcpEndpointRecord(id: string): void {
  try {
    const prev = getSavedMcpEndpoints();
    localStorage.setItem(MCP_STORAGE_KEY, JSON.stringify(prev.filter(r => r.id !== id)));
  } catch {
    // ignore
  }
}

export async function publishLiveMcpEndpoint(
  bundle: DevReadyBundle,
  layer: InspectLayer,
  unit: UnitMode,
  codeTarget: CodeTarget,
  scope: AiExportScope = 'screen',
  responsive = false
): Promise<SavedMcpEndpoint> {
  const context = JSON.parse(buildMcpJson(bundle, layer, unit, scope, responsive));
  const promptMarkdown = buildAiPrompt(bundle, layer, unit, codeTarget, scope, responsive);

  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'publish',
      context,
      promptMarkdown
    })
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Failed to publish MCP endpoint (${res.status})`);
  }

  const data = (await res.json()) as {
    id: string;
    endpoint: string;
    revokeToken: string;
    backend: string;
    expiresAt: string;
  };

  const record: SavedMcpEndpoint = {
    id: data.id,
    screenId: bundle.id,
    screenName: bundle.name,
    endpoint: data.endpoint,
    revokeToken: data.revokeToken,
    backend: data.backend,
    expiresAt: data.expiresAt,
    createdAt: new Date().toISOString()
  };

  saveMcpEndpointRecord(record);
  return record;
}

export async function revokeLiveMcpEndpoint(id: string, revokeToken: string): Promise<void> {
  const res = await fetch(
    `/api/mcp?id=${encodeURIComponent(id)}&token=${encodeURIComponent(revokeToken)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Failed to revoke MCP endpoint (${res.status})`);
  }
  removeMcpEndpointRecord(id);
}

/** Milestone 5B: Atomically rotate an active Live MCP capability URL (invalidates the old URL immediately) */
export async function rotateLiveMcpEndpoint(current: SavedMcpEndpoint): Promise<SavedMcpEndpoint> {
  const res = await fetch('/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'rotate',
      id: current.id,
      revokeToken: current.revokeToken
    })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string }).error || `Failed to rotate MCP URL (${res.status})`);
  }
  const data = (await res.json()) as {
    id: string;
    endpoint: string;
    revokeToken: string;
    backend: string;
    expiresAt: string;
  };
  removeMcpEndpointRecord(current.id);
  const rotated: SavedMcpEndpoint = {
    id: data.id,
    screenId: current.screenId,
    screenName: current.screenName,
    endpoint: data.endpoint,
    revokeToken: data.revokeToken,
    backend: data.backend,
    expiresAt: data.expiresAt,
    createdAt: new Date().toISOString()
  };
  saveMcpEndpointRecord(rotated);
  return rotated;
}

export function buildCursorMcpConfig(endpoint: string, screenName: string): string {
  const slug =
    screenName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'screen';
  return JSON.stringify(
    {
      mcpServers: {
        [`devready-${slug}`]: {
          url: endpoint
        }
      }
    },
    null,
    2
  );
}

export function buildClaudeCodeMcpCommand(endpoint: string, screenName: string): string {
  const slug =
    screenName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 28) || 'screen';
  return `claude mcp add --transport http devready-${slug} "${endpoint}"`;
}
