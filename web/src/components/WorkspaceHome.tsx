import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Clock,
  Code2,
  Copy,
  Download,
  Figma,
  Folder,
  FolderInput,
  Keyboard,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MonitorDown,
  Moon,
  Pencil,
  Plug,
  Plus,
  Search,
  Share2,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Upload,
  WifiOff,
  X
} from 'lucide-react';
import type { DevReadyBundle, InspectLayer, ScreenStatus } from '../types';
import { ArtboardVectorView } from './ArtboardVectorView';
import { groupIntoProjects, hasMultiScreenProject, type DesignProject } from '../lib/projects';
import { loadDashboardPrefs, saveDashboardPrefs, type DashboardPrefs } from '../lib/storage';
import { PopoverSelect } from './PopoverSelect';
import type { ImportTab } from './TransferModal';
import { TrustSecurityModal } from './TrustSecurityModal';
import { fmtMod } from '../lib/platform';
import type { SwStatus } from '../lib/pwa';

export type WorkspaceSection = 'recents' | 'pinned' | 'imports' | 'ready' | 'samples';
type SortMode = 'recent' | 'modified' | 'name' | 'layers';

interface WorkspaceHomeProps {
  screens: DevReadyBundle[];
  recentsMap: Record<string, number>;
  pinnedIds: string[];
  lastActiveScreen: DevReadyBundle | null;
  hasVisitedEditor: boolean;
  theme: 'dark' | 'light';
  onOpenScreen: (id: string) => void;
  onShareScreen: (id: string) => void;
  onTogglePin: (id: string) => void;
  onDuplicateScreen: (id: string) => void;
  onRenameScreen: (id: string, name: string) => void;
  onStatusChange: (id: string, status: ScreenStatus) => void;
  onDeleteScreen: (id: string) => void;
  onOpenImport: (tab?: ImportTab, initialUrl?: string) => void;
  onQuickImportUrl: (rawUrl: string) => Promise<void> | void;
  quickImporting?: boolean;
  onNotify: (msg: string) => void;
  onToggleTheme: () => void;
  onOpenCmdK: () => void;
  onOpenShortcuts: () => void;
  isOnline?: boolean;
  isInstalled?: boolean;
  canInstall?: boolean;
  swStatus?: SwStatus;
  onInstallApp?: () => void;
}

const STATUS_META: Record<ScreenStatus, { label: string; dot: string }> = {
  ready: { label: 'Ready for dev', dot: '#14AE5C' },
  'in-progress': { label: 'In progress', dot: '#F59E0B' },
  done: { label: 'Completed', dot: '#0D99FF' }
};

function countLayers(layer: InspectLayer): number {
  let total = 1;
  if (layer.children) {
    for (const c of layer.children) total += countLayers(c);
  }
  return total;
}

function fmtRelativeTime(tsMs: number): string {
  const diff = Math.max(0, Date.now() - tsMs);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(tsMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function sourceLabel(src: DevReadyBundle['source']): string {
  switch (src) {
    case 'figma-plugin':
      return 'Figma Plugin';
    case 'figma-api':
      return 'Figma URL';
    case 'cloud-link':
      return 'Shared Link';
    case 'file':
      return 'JSON Import';
    default:
      return 'Sample';
  }
}

export const WorkspaceHome: React.FC<WorkspaceHomeProps> = ({
  screens,
  recentsMap,
  pinnedIds,
  lastActiveScreen,
  hasVisitedEditor,
  theme,
  onOpenScreen,
  onShareScreen,
  onTogglePin,
  onDuplicateScreen,
  onRenameScreen,
  onStatusChange,
  onDeleteScreen,
  onOpenImport,
  onQuickImportUrl,
  quickImporting,
  onNotify,
  onToggleTheme,
  onOpenCmdK,
  onOpenShortcuts,
  isOnline = true,
  isInstalled = false,
  canInstall = false,
  swStatus = 'idle',
  onInstallApp
}) => {
  const [section, setSection] = useState<WorkspaceSection>('recents');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ScreenStatus>('all');
  // The toolbar's three choices, in one record: read once, patched on click, so the shelf you arranged is
  // still arranged after a reload.
  const [prefs, setPrefs] = useState<DashboardPrefs>(() => loadDashboardPrefs());
  const sortMode = prefs.sort;
  const layout = prefs.layout;
  const patchPrefs = (patch: Partial<DashboardPrefs>) => {
    setPrefs(prev => ({ ...prev, ...patch }));
    saveDashboardPrefs(patch);
  };
  const setLayout = (next: 'grid' | 'list') => patchPrefs({ layout: next });
  const setSortMode = (next: SortMode) => patchPrefs({ sort: next });
  // The unit of the shelf. `'file'` means one row per Figma file with its screens inside, which is what a
  // six-artboard copy actually was; `'screen'` is every screen on its own row. Read once, written on click, so
  // the answer outlives a reload — a preference that resets is a preference the user stops believing in.
  const groupMode = prefs.grouping;
  // Projects start folded, and only the ones this session opened are unfolded: the whole point of the row is
  // that six screens do not have to be six rows to be reachable.
  const [openProjects, setOpenProjects] = useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [heroUrl, setHeroUrl] = useState('');
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [showTrustModal, setShowTrustModal] = useState(false);
  const importMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!importMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (importMenuRef.current && !importMenuRef.current.contains(e.target as Node)) {
        setImportMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setImportMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [importMenuOpen]);

  const pinnedSet = useMemo(() => new Set(pinnedIds), [pinnedIds]);

  const layerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const sc of screens) map.set(sc.id, countLayers(sc.root));
    return map;
  }, [screens]);

  const counts = useMemo(() => {
    const imports = screens.filter(s => s.source !== 'demo').length;
    const hasReal = imports > 0;
    const primaryPool = hasReal ? screens.filter(s => s.source !== 'demo') : screens;
    const pinned = screens.filter(s => pinnedSet.has(s.id)).length;
    const ready = primaryPool.filter(s => s.status === 'ready').length;
    const samples = screens.filter(s => s.source === 'demo').length;
    return { all: primaryPool.length, pinned, imports, ready, samples };
  }, [screens, pinnedSet]);

  /**
   * Nothing is filtered out here — the shelf is simply empty, because its owner deleted what was on it. It
   * gets its own copy: "No matching screens" implies a search that was never run, and an empty workspace is
   * the state this app used to fill with the sample deck, which is exactly what the owner asked it to stop
   * doing. So the empty state says what is true and offers the two doors that lead to real work.
   */
  const blankWorkspace = screens.length === 0 && !query && statusFilter === 'all';

  const visibleScreens = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hasReal = counts.imports > 0;
    let list = screens.filter(sc => {
      // Once the user has imported real designs, keep sample files strictly in the "Sample files" section
      if (section === 'recents' && hasReal && sc.source === 'demo') return false;
      if (section === 'pinned' && !pinnedSet.has(sc.id)) return false;
      if (section === 'imports' && sc.source === 'demo') return false;
      if (section === 'ready' && (sc.status !== 'ready' || (hasReal && sc.source === 'demo'))) return false;
      if (section === 'samples' && sc.source !== 'demo') return false;
      if (statusFilter !== 'all' && sc.status !== statusFilter) return false;
      if (!q) return true;
      return (
        sc.name.toLowerCase().includes(q) ||
        (sc.fileName || '').toLowerCase().includes(q) ||
        (sc.pageName || '').toLowerCase().includes(q) ||
        (sc.notes || '').toLowerCase().includes(q)
      );
    });

    list = [...list].sort((a, b) => {
      // Pinned items float gracefully to top in Recents
      if (section === 'recents' && sortMode === 'recent') {
        const pa = pinnedSet.has(a.id) ? 1 : 0;
        const pb = pinnedSet.has(b.id) ? 1 : 0;
        if (pa !== pb) return pb - pa;
      }
      if (sortMode === 'name') return a.name.localeCompare(b.name);
      if (sortMode === 'layers') return (layerCounts.get(b.id) || 0) - (layerCounts.get(a.id) || 0);
      if (sortMode === 'modified') {
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      }
      const ta = recentsMap[a.id] || new Date(a.updatedAt).getTime();
      const tb = recentsMap[b.id] || new Date(b.updatedAt).getTime();
      if (ta !== tb) return tb - ta;
      if ((a.source !== 'demo') !== (b.source !== 'demo')) return a.source !== 'demo' ? -1 : 1;
      return 0;
    });
    return list;
  }, [screens, counts.imports, section, statusFilter, query, sortMode, recentsMap, layerCounts, pinnedSet]);

  const projects = useMemo(() => groupIntoProjects(visibleScreens, recentsMap), [visibleScreens, recentsMap]);
  const usesProjects = groupMode === 'file' && hasMultiScreenProject(projects);

  /**
   * Runs of standalone screens share one grid, so a workspace of single frames looks exactly as it always did;
   * only a file with more than one screen becomes a section. Grouping is therefore invisible until it earns
   * its place, which is the difference between a tidy shelf and a wall of folder chrome.
   */
  const projectBlocks = useMemo(() => {
    if (!usesProjects) return null;
    const blocks: Array<
      { kind: 'cards'; screens: DevReadyBundle[] } | { kind: 'project'; project: DesignProject<DevReadyBundle> }
    > = [];
    for (const p of projects) {
      if (p.screens.length > 1) {
        blocks.push({ kind: 'project', project: p });
        continue;
      }
      const last = blocks[blocks.length - 1];
      if (last && last.kind === 'cards') last.screens.push(...p.screens);
      else blocks.push({ kind: 'cards', screens: [...p.screens] });
    }
    return blocks;
  }, [usesProjects, projects]);

  const startRename = (sc: DevReadyBundle, e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    setRenamingId(sc.id);
    setRenameDraft(sc.name);
  };

  const commitRename = () => {
    if (renamingId && renameDraft.trim()) {
      onRenameScreen(renamingId, renameDraft.trim());
    }
    setRenamingId(null);
  };

  const sectionTitle =
    section === 'recents'
      ? 'Recents'
      : section === 'pinned'
        ? 'Pinned'
        : section === 'imports'
          ? 'My imports'
          : section === 'ready'
            ? 'Ready for dev'
            : 'Sample files';

  const renderGridCards = (items: DevReadyBundle[]) => (
    <div className="ws-grid">
      {items.map(sc => {
        const isSample = sc.source === 'demo';
        const isPinned = pinnedSet.has(sc.id);
        const layers = layerCounts.get(sc.id) || 1;
        const recentTs = recentsMap[sc.id];
        const timeLabel = recentTs
          ? `Opened ${fmtRelativeTime(recentTs)}`
          : `Edited ${fmtRelativeTime(new Date(sc.updatedAt).getTime())}`;
        const previewScale = Math.min(280 / Math.max(sc.width, 1), 162 / Math.max(sc.height, 1));

        return (
          <div
            key={sc.id}
            className="ws-card"
            role="button"
            tabIndex={0}
            onClick={() => {
              if (renamingId !== sc.id) onOpenScreen(sc.id);
            }}
            onKeyDown={e => {
              if (renamingId === sc.id) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpenScreen(sc.id);
              }
            }}
          >
            {/* Live Miniature Artboard Thumbnail */}
            <div className="ws-card-thumb">
              {sc.screenshotDataUrl ? (
                <img
                  src={sc.screenshotDataUrl}
                  alt={sc.name}
                  className="ws-card-shot"
                  loading="lazy"
                />
              ) : (
                <div
                  className="ws-card-vec-wrap"
                  style={{
                    width: Math.max(40, Math.round(sc.width * previewScale)),
                    height: Math.max(30, Math.round(sc.height * previewScale))
                  }}
                >
                  <ArtboardVectorView bundle={sc} scale={previewScale} />
                </div>
              )}

              <div className="ws-thumb-badges">
                <span className={`ws-source-tag ${isSample ? 'sample' : 'imported'}`}>
                  {sourceLabel(sc.source)}
                </span>
                {isPinned && (
                  <span className="ws-pin-badge" title="Pinned">
                    <Star size={10} fill="currentColor" />
                  </span>
                )}
              </div>

              <div className="ws-card-hover-bar" onClick={e => e.stopPropagation()}>
                <button
                  type="button"
                  className={`ws-card-act ${isPinned ? 'is-pinned' : ''}`}
                  title={isPinned ? 'Unpin' : 'Pin to top'}
                  aria-label={isPinned ? `Unpin ${sc.name}` : `Pin ${sc.name}`}
                  onClick={() => onTogglePin(sc.id)}
                >
                  <Star size={12} fill={isPinned ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="ws-card-act"
                  title="Share link"
                  aria-label={`Share ${sc.name}`}
                  onClick={() => onShareScreen(sc.id)}
                >
                  <Share2 size={12} />
                </button>
                <button
                  type="button"
                  className="ws-card-act"
                  title="Duplicate copy"
                  aria-label={`Duplicate ${sc.name}`}
                  onClick={() => onDuplicateScreen(sc.id)}
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  className="ws-card-act"
                  title="Rename"
                  aria-label={`Rename ${sc.name}`}
                  onClick={e => startRename(sc, e)}
                >
                  <Pencil size={12} />
                </button>
                {!isSample &&
                  (confirmDeleteId === sc.id ? (
                    <button
                      type="button"
                      className="ws-card-act danger-confirm"
                      title="Confirm delete"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        onDeleteScreen(sc.id);
                      }}
                    >
                      <Check size={12} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="ws-card-act danger"
                      title="Remove project"
                      aria-label={`Remove ${sc.name}`}
                      onClick={() => setConfirmDeleteId(sc.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  ))}
              </div>
            </div>

            {/* Card Footer */}
            <div className="ws-card-foot">
              <div className="ws-card-title-row">
                {renamingId === sc.id ? (
                  <form
                    className="ws-rename-form"
                    onClick={e => e.stopPropagation()}
                    onSubmit={e => {
                      e.preventDefault();
                      commitRename();
                    }}
                  >
                    <input
                      type="text"
                      className="ws-rename-input"
                      value={renameDraft}
                      autoFocus
                      onChange={e => setRenameDraft(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          e.stopPropagation();
                          setRenamingId(null);
                        }
                      }}
                    />
                  </form>
                ) : (
                  <div className="ws-card-name" title={sc.name}>
                    {sc.name}
                  </div>
                )}
                <span
                  className="ws-status-dot"
                  style={{ background: STATUS_META[sc.status].dot }}
                  title={STATUS_META[sc.status].label}
                />
              </div>

              <div className="ws-card-sub">
                <span className="ws-card-file" title={sc.fileName || sc.pageName}>
                  {sc.fileName || sc.pageName || 'Figma Frame'}
                </span>
                <span className="ws-card-sep">·</span>
                <span className="mono">
                  {sc.width}×{sc.height}
                </span>
              </div>

              <div className="ws-card-meta">
                <span className="mono">
                  {layers} layers · {sc.tokens.length} tokens
                </span>
                <span className="ws-card-time">{timeLabel}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  const renderListRows = (items: DevReadyBundle[]) => (
    <div className="ws-list">
      <div className="ws-list-head">
        <span>Screen</span>
        <span>Status</span>
        <span>Size</span>
        <span>Layers</span>
        <span>Activity</span>
        <span aria-hidden="true" />
      </div>
      {items.map(sc => {
        const isSample = sc.source === 'demo';
        const isPinned = pinnedSet.has(sc.id);
        const layers = layerCounts.get(sc.id) || 1;
        const recentTs = recentsMap[sc.id];
        const timeLabel = recentTs
          ? `Opened ${fmtRelativeTime(recentTs)}`
          : `Edited ${fmtRelativeTime(new Date(sc.updatedAt).getTime())}`;
        const miniScale = Math.min(44 / Math.max(sc.width, 1), 28 / Math.max(sc.height, 1));

        return (
          <div
            key={sc.id}
            className="ws-list-row"
            role="button"
            tabIndex={0}
            aria-label={`Open ${sc.name}`}
            onClick={() => onOpenScreen(sc.id)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpenScreen(sc.id);
              }
            }}
          >
            <div className="ws-list-main">
              <div className="ws-list-thumb">
                {sc.screenshotDataUrl ? (
                  <img src={sc.screenshotDataUrl} alt="" />
                ) : (
                  <div
                    style={{
                      width: Math.max(12, Math.round(sc.width * miniScale)),
                      height: Math.max(10, Math.round(sc.height * miniScale)),
                      overflow: 'hidden',
                      borderRadius: 2
                    }}
                  >
                    <ArtboardVectorView bundle={sc} scale={miniScale} />
                  </div>
                )}
              </div>
              <div className="ws-list-titles">
                <div className="ws-list-name">
                  {isPinned && <Star size={10} fill="#F59E0B" color="#F59E0B" style={{ marginRight: 5 }} />}
                  {sc.name}
                </div>
                <div className="ws-list-sub">
                  <span>{sc.fileName || sc.pageName || 'Figma Frame'}</span>
                  <span>·</span>
                  <span>{sourceLabel(sc.source)}</span>
                </div>
              </div>
            </div>

            <div onClick={e => e.stopPropagation()}>
              <PopoverSelect
                value={sc.status}
                onChange={v => onStatusChange(sc.id, v as ScreenStatus)}
                options={[
                  { value: 'ready', label: 'Ready for dev', dotColor: '#14AE5C' },
                  { value: 'in-progress', label: 'In progress', dotColor: '#F59E0B' },
                  { value: 'done', label: 'Completed', dotColor: '#0D99FF' }
                ]}
              />
            </div>

            <div className="mono ws-list-dim">
              {sc.width}×{sc.height}
            </div>
            <div className="mono ws-list-dim">{layers}</div>
            <div className="ws-list-time">{timeLabel}</div>

            <div className="ws-list-acts" onClick={e => e.stopPropagation()}>
              <button
                type="button"
                className="quiet-icon-btn"
                title={isPinned ? 'Unpin' : 'Pin'}
                onClick={() => onTogglePin(sc.id)}
              >
                <Star size={13} fill={isPinned ? '#F59E0B' : 'none'} color={isPinned ? '#F59E0B' : 'currentColor'} />
              </button>
              <button
                type="button"
                className="quiet-icon-btn"
                title="Share link"
                onClick={() => onShareScreen(sc.id)}
              >
                <Share2 size={13} />
              </button>
              {!isSample && (
                <button
                  type="button"
                  className="quiet-icon-btn"
                  title="Remove"
                  onClick={() => onDeleteScreen(sc.id)}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="ws-shell">
      {/* Left Workspace Navigation Rail */}
      <aside className="ws-rail">
        <div className="ws-brand">
          <div className="ws-logo" aria-hidden="true">
            <span className="ws-logo-q q1" />
            <span className="ws-logo-q q2" />
            <span className="ws-logo-q q3" />
            <span className="ws-logo-q q4" />
          </div>
          <div className="ws-brand-text">
            <div className="ws-brand-name">DevReady Studio</div>
            <div className="ws-brand-sub">Design-to-Code Studio</div>
          </div>
        </div>

        <div className="ws-rail-cta-wrap">
          <button
            type="button"
            className="ws-primary-cta"
            onClick={() => onOpenImport('figma-url')}
          >
            <Plus size={14} />
            <span>Import from Figma</span>
          </button>
        </div>

        <nav className="ws-nav" aria-label="Workspace navigation">
          <button
            type="button"
            className={`ws-nav-item ${section === 'recents' ? 'active' : ''}`}
            onClick={() => setSection('recents')}
          >
            <Clock size={14} />
            <span>Recents</span>
            <span className="ws-nav-count mono">{counts.all}</span>
          </button>
          <button
            type="button"
            className={`ws-nav-item ${section === 'pinned' ? 'active' : ''}`}
            onClick={() => setSection('pinned')}
          >
            <Star size={14} />
            <span>Pinned</span>
            <span className="ws-nav-count mono">{counts.pinned}</span>
          </button>
          <button
            type="button"
            className={`ws-nav-item ${section === 'imports' ? 'active' : ''}`}
            onClick={() => setSection('imports')}
          >
            <FolderInput size={14} />
            <span>My imports</span>
            <span className="ws-nav-count mono">{counts.imports}</span>
          </button>
          <button
            type="button"
            className={`ws-nav-item ${section === 'ready' ? 'active' : ''}`}
            onClick={() => setSection('ready')}
          >
            <Code2 size={14} />
            <span>Ready for dev</span>
            <span className="ws-nav-count mono ready">{counts.ready}</span>
          </button>
          {/* Rendered only when there is a sample deck to show. `App.tsx` keeps the built-in screens out of a
              workspace that holds the user's own, and a rail row advertising an empty section would be a second
              door to the sample right after the request was for it to stop showing. */}
          {counts.samples > 0 && (
            <button
              type="button"
              className={`ws-nav-item ${section === 'samples' ? 'active' : ''}`}
              onClick={() => setSection('samples')}
            >
              <Sparkles size={14} />
              <span>Sample files</span>
              <span className="ws-nav-count mono">{counts.samples}</span>
            </button>
          )}
        </nav>

        <div className="ws-rail-section-label">Transfer methods</div>
        <div className="ws-rail-shortcuts">
          <button
            type="button"
            className="ws-rail-mini"
            onClick={() => onOpenImport('figma-url')}
          >
            <Link2 size={13} />
            <span>Figma file URL</span>
          </button>
          <button
            type="button"
            className="ws-rail-mini"
            onClick={() => onOpenImport('plugin')}
          >
            <Plug size={13} />
            <span>Figma Bridge plugin</span>
          </button>
          <button
            type="button"
            className="ws-rail-mini"
            onClick={() => onOpenImport('paste')}
          >
            <ClipboardPaste size={13} />
            <span>Paste bundle</span>
            <kbd>{fmtMod('V')}</kbd>
          </button>
        </div>

        <div className="ws-rail-pwa">
          {canInstall && !isInstalled && onInstallApp && (
            <button
              type="button"
              className="ws-install-btn"
              onClick={onInstallApp}
              title="Install DevReady Studio as a standalone desktop app"
            >
              <MonitorDown size={13} />
              <span>Install desktop app</span>
            </button>
          )}
          {!isOnline ? (
            <div className="ws-pwa-chip offline" data-pwa-state="offline">
              <WifiOff size={11} />
              <span>Offline mode · Local ready</span>
            </div>
          ) : swStatus === 'offline-ready' ? (
            <div className="ws-pwa-chip ready" data-pwa-state="offline-ready" title="App shell & workspaces are cached for offline use">
              <span className="ws-pwa-dot" />
              <span>{isInstalled ? 'Desktop app · Offline ready' : 'Offline ready'}</span>
            </div>
          ) : null}
        </div>

        <div className="ws-rail-foot">
          <button
            type="button"
            className="ws-foot-btn"
            onClick={onOpenCmdK}
            title={`Command menu (${fmtMod('K')})`}
          >
            <Search size={13} />
            <span>{fmtMod('K')}</span>
          </button>
          <button
            type="button"
            className="ws-foot-btn"
            onClick={onToggleTheme}
            title={theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
          <button
            type="button"
            className="ws-foot-btn"
            onClick={() => setShowTrustModal(true)}
            title="Security & Privacy Architecture"
            aria-label="Security and privacy"
          >
            <ShieldCheck size={13} />
          </button>
          <button
            type="button"
            className="ws-foot-btn"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <Keyboard size={13} />
          </button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <main className="ws-main">
        {/* Top Bar */}
        <header className="ws-topbar">
          <div className="ws-topbar-left">
            <h1 className="ws-title">{sectionTitle}</h1>
            <span className="ws-count-pill mono">{visibleScreens.length}</span>
          </div>

          <div className="ws-topbar-right">
            <div className="ws-search">
              <Search size={13} className="ws-search-ic" />
              <input
                type="text"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search screens, files, pages…"
                aria-label="Search projects"
              />
              {query && (
                <button
                  type="button"
                  className="ws-search-clear"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            {/* Compact Figma-Style Import Dropdown Trigger + Popover */}
            <div className="ws-import-dd" ref={importMenuRef}>
              <button
                type="button"
                className={`ws-import-trigger ${importMenuOpen ? 'open' : ''}`}
                onClick={() => setImportMenuOpen(v => !v)}
                aria-expanded={importMenuOpen}
                aria-haspopup="dialog"
              >
                <Plus size={13} />
                <span>Import</span>
                <ChevronDown size={12} className="ws-import-chev" />
              </button>

              {importMenuOpen && (
                <div className="ws-import-pop" role="dialog" aria-label="Import from Figma">
                  <form
                    className="ws-pop-form"
                    onSubmit={e => {
                      e.preventDefault();
                      const trimmed = heroUrl.trim();
                      setImportMenuOpen(false);
                      if (!trimmed) {
                        onOpenImport('figma-url');
                        return;
                      }
                      setHeroUrl('');
                      onQuickImportUrl(trimmed);
                    }}
                  >
                    <label className="ws-pop-label">Paste Figma URL or Share Link</label>
                    <div className="ws-pop-row">
                      <div className="ws-pop-input-wrap">
                        <Figma size={13} className="ws-pop-ic" />
                        <input
                          type="url"
                          value={heroUrl}
                          autoFocus
                          onChange={e => setHeroUrl(e.target.value)}
                          placeholder="figma.com/design/… or #b=…"
                          disabled={quickImporting}
                        />
                      </div>
                      <button type="submit" className="ws-pop-go" disabled={quickImporting}>
                        {quickImporting ? <Loader2 size={12} className="spin" /> : <ArrowRight size={13} />}
                      </button>
                    </div>
                  </form>

                  <div className="ws-pop-sep" />

                  <div className="ws-pop-actions">
                    <button
                      type="button"
                      className="ws-pop-item"
                      onClick={() => {
                        setImportMenuOpen(false);
                        onOpenImport('figma-url');
                      }}
                    >
                      <Link2 size={13} />
                      <span className="ws-pop-item-text">
                        <strong>Figma URL &amp; Batch Picker</strong>
                        <span>Import single frame or up to 12 frames</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ws-pop-item"
                      onClick={async () => {
                        setImportMenuOpen(false);
                        const mod = await import('../lib/pluginZip');
                        mod.downloadBridgePluginZip();
                        onNotify('Downloaded devready-figma-bridge-plugin.zip');
                      }}
                    >
                      <Download size={13} />
                      <span className="ws-pop-item-text">
                        <strong>Download Bridge Plugin (.zip)</strong>
                        <span>Live sync with 2× PNG, variables &amp; SVGs</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ws-pop-item"
                      onClick={() => {
                        setImportMenuOpen(false);
                        onOpenImport('file');
                      }}
                    >
                      <Upload size={13} />
                      <span className="ws-pop-item-text">
                        <strong>Upload .devready.json</strong>
                        <span>Or drag &amp; drop anywhere on this window</span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="ws-pop-item"
                      onClick={() => {
                        setImportMenuOpen(false);
                        onOpenImport('paste');
                      }}
                    >
                      <ClipboardPaste size={13} />
                      <span className="ws-pop-item-text">
                        <strong>Paste from Clipboard</strong>
                        <span>Shortcut {fmtMod('V')}</span>
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {hasVisitedEditor && lastActiveScreen && (
              <button
                type="button"
                className="ws-resume-btn"
                onClick={() => onOpenScreen(lastActiveScreen.id)}
                title={`Return to ${lastActiveScreen.name}`}
              >
                <span>Back to editor</span>
                <ArrowRight size={12} />
              </button>
            )}
          </div>
        </header>

        <div className="ws-scroll">
          {/* Filter & View Controls */}
          <div className="ws-controls">
            <div className="ws-filter-pills" role="group" aria-label="Filter by status">
              {(['all', 'ready', 'in-progress', 'done'] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  className={`ws-pill ${statusFilter === st ? 'active' : ''}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st !== 'all' && (
                    <span className="ws-pill-dot" style={{ background: STATUS_META[st].dot }} />
                  )}
                  <span>{st === 'all' ? 'All statuses' : STATUS_META[st].label}</span>
                </button>
              ))}
            </div>

            <div className="ws-controls-right">
              <button
                type="button"
                className={`ws-pill ${groupMode === 'file' ? 'active' : ''}`}
                onClick={() => patchPrefs({ grouping: groupMode === 'file' ? 'screen' : 'file' })}
                title="One row per Figma file — its screens stay inside it"
                aria-pressed={groupMode === 'file'}
              >
                <Folder size={12} />
                <span>Group by file</span>
              </button>

              <PopoverSelect
                value={sortMode}
                onChange={v => setSortMode(v as SortMode)}
                options={[
                  { value: 'recent', label: 'Recently opened' },
                  { value: 'modified', label: 'Last modified' },
                  { value: 'name', label: 'Name (A–Z)' },
                  { value: 'layers', label: 'Most layers' }
                ]}
              />

              <div className="ws-view-toggle" role="group" aria-label="Layout view">
                <button
                  type="button"
                  className={layout === 'grid' ? 'active' : ''}
                  onClick={() => setLayout('grid')}
                  title="Grid view"
                  aria-label="Grid view"
                >
                  <LayoutGrid size={13} />
                </button>
                <button
                  type="button"
                  className={layout === 'list' ? 'active' : ''}
                  onClick={() => setLayout('list')}
                  title="List view"
                  aria-label="List view"
                >
                  <List size={13} />
                </button>
              </div>
            </div>
          </div>

          {/* Empty State */}
          {visibleScreens.length === 0 ? (
            <div className="ws-empty">
              <div className="ws-empty-ic">
                {section === 'pinned' && !blankWorkspace ? (
                  <Star size={22} />
                ) : section === 'imports' || blankWorkspace ? (
                  <FolderInput size={22} />
                ) : (
                  <Search size={22} />
                )}
              </div>
              <h2>
                {blankWorkspace
                  ? 'Your workspace is empty'
                  : section === 'pinned' && !query
                    ? 'No pinned screens yet'
                    : section === 'imports' && !query && statusFilter === 'all'
                      ? 'No imported Figma files yet'
                      : 'No matching screens'}
              </h2>
              <p>
                {blankWorkspace
                  ? 'What you deleted stays deleted — this browser holds no screens right now. Bring one back whenever you like: the sample deck is not a fallback, and nothing you removed will be re-added behind your back.'
                  : section === 'pinned' && !query
                    ? 'Click the star icon on any screen card to pin your active sprint screens to the top.'
                    : section === 'imports' && !query && statusFilter === 'all'
                      ? 'Import directly from a Figma URL, download the Figma Bridge plugin (.zip), or drop a .devready.json bundle onto this window.'
                      : 'Try clearing your search query or switching status filters.'}
              </p>
              <div className="ws-empty-actions">
                {blankWorkspace ? (
                  <>
                    <button
                      type="button"
                      className="fig-btn-primary"
                      onClick={() => onOpenImport('figma-url')}
                    >
                      Import via Figma URL
                    </button>
                    <button
                      type="button"
                      className="fig-btn-ghost"
                      onClick={() => onOpenImport('plugin')}
                    >
                      Get the Bridge plugin
                    </button>
                  </>
                ) : section === 'imports' && !query && statusFilter === 'all' ? (
                  <>
                    <button
                      type="button"
                      className="fig-btn-primary"
                      onClick={() => onOpenImport('figma-url')}
                    >
                      Import via Figma URL
                    </button>
                    {/* A first run is the only case with a deck to explore: `screens` holds it. On an emptied
                        workspace the button would open a section with nothing in it. */}
                    {counts.samples > 0 && (
                      <button
                        type="button"
                        className="fig-btn-ghost"
                        onClick={() => setSection('samples')}
                      >
                        Explore sample files
                      </button>
                    )}
                  </>
                ) : section === 'pinned' && !query ? (
                  <button
                    type="button"
                    className="fig-btn-ghost"
                    onClick={() => setSection('recents')}
                  >
                    Browse Recents
                  </button>
                ) : (
                  <button
                    type="button"
                    className="fig-btn-ghost"
                    onClick={() => {
                      setQuery('');
                      setStatusFilter('all');
                    }}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            </div>
          ) : projectBlocks ? (
            <div className="ws-groups">
              {projectBlocks.map((block, i) =>
                block.kind === 'cards' ? (
                  <React.Fragment key={`run-${i}`}>
                    {layout === 'grid' ? renderGridCards(block.screens) : renderListRows(block.screens)}
                  </React.Fragment>
                ) : (
                  <section key={block.project.key} className="ws-group-section">
                    {(() => {
                      const p = block.project;
                      const isOpen = Boolean(openProjects[p.key]);
                      const primary = p.screens.find(sc => sc.id === p.primaryId) || p.screens[0];
                      const shown = isOpen ? p.screens : [primary];
                      return (
                        <>
                          <button
                            type="button"
                            className="ws-group-head"
                            onClick={() => setOpenProjects(prev => ({ ...prev, [p.key]: !prev[p.key] }))}
                            title={
                              isOpen
                                ? `Hide the other ${p.screens.length - 1} screens in this file`
                                : `Show all ${p.screens.length} screens you copied from this file`
                            }
                            aria-expanded={isOpen}
                          >
                            {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            <Folder size={13} className="ws-group-ic" />
                            <span className="ws-group-title">{p.title}</span>
                            <span className="ws-count-pill mono">
                              {p.screens.length} screens
                              {p.readyCount > 0 && p.readyCount < p.screens.length
                                ? ` · ${p.readyCount} ready`
                                : p.readyCount === p.screens.length
                                  ? ' · all ready'
                                  : ''}
                            </span>
                          </button>
                          {layout === 'grid' ? renderGridCards(shown) : renderListRows(shown)}
                        </>
                      );
                    })()}
                  </section>
                )
              )}
            </div>
          ) : layout === 'grid' ? (
            renderGridCards(visibleScreens)
          ) : (
            renderListRows(visibleScreens)
          )}
        </div>
      </main>

      {showTrustModal && <TrustSecurityModal onClose={() => setShowTrustModal(false)} />}
    </div>
  );
};
