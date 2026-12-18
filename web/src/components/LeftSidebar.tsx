import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Code2,
  Columns3,
  Component,
  Diamond,
  Frame,
  Image as ImageIcon,
  Keyboard,
  Moon,
  PanelLeftClose,
  PenTool,
  Plus,
  Rows3,
  Search,
  Square,
  Sun,
  Trash2,
  Type,
  X
} from 'lucide-react';
import type { DevReadyBundle, InspectLayer, ScreenStatus, UnitMode } from '../types';
import { PopoverSelect } from './PopoverSelect';
import { ArtboardVectorView } from './ArtboardVectorView';
import { fmtMod } from '../lib/platform';

function fmtEditedAgo(iso: string): string {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `Edited ${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `Edited ${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `Edited ${days}d ago`;
}

interface LeftSidebarProps {
  width: number;
  screens: DevReadyBundle[];
  activeScreen: DevReadyBundle;
  selectedId: string;
  hoveredId: string | null;
  unit: UnitMode;
  theme: 'dark' | 'light';
  showReadyFeed: boolean;
  onToggleReadyFeed: () => void;
  onGoHome: () => void;
  onResizeWidth: (w: number) => void;
  onUnitChange: (u: UnitMode) => void;
  onToggleTheme: () => void;
  onCollapse: () => void;
  onOpenCmdK: () => void;
  onOpenShortcuts: () => void;
  onSelectLayer: (id: string) => void;
  onHoverLayer: (id: string | null) => void;
  onSelectScreen: (id: string) => void;
  onStatusChange: (id: string, status: ScreenStatus) => void;
  onDeleteScreen: (id: string) => void;
  onOpenImport: () => void;
}

const STATUS_DOT: Record<ScreenStatus, string> = {
  ready: '#14AE5C',
  'in-progress': '#F59E0B',
  done: '#0D99FF'
};

function LayerIcon({ node }: { node: InspectLayer }) {
  if (node.type === 'COMPONENT') return <Component size={12} className="l-ic comp" />;
  if (node.type === 'INSTANCE') return <Diamond size={11} className="l-ic comp" />;
  if (node.type === 'TEXT') return <Type size={12} className="l-ic" />;
  if (node.type === 'VECTOR') return <PenTool size={11} className="l-ic" />;
  if (node.type === 'IMAGE') return <ImageIcon size={12} className="l-ic" />;
  if (node.type === 'RECTANGLE' || node.type === 'ELLIPSE') return <Square size={11} className="l-ic" />;
  if (node.type === 'GROUP') return <Box size={12} className="l-ic" />;
  if (node.autoLayout) {
    return node.autoLayout.direction === 'HORIZONTAL'
      ? <Columns3 size={12} className="l-ic" />
      : <Rows3 size={12} className="l-ic" />;
  }
  return <Frame size={12} className="l-ic" />;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  width,
  screens,
  activeScreen,
  selectedId,
  hoveredId,
  unit,
  theme,
  showReadyFeed,
  onToggleReadyFeed,
  onGoHome,
  onResizeWidth,
  onUnitChange,
  onToggleTheme,
  onCollapse,
  onOpenCmdK,
  onOpenShortcuts,
  onSelectLayer,
  onHoverLayer,
  onSelectScreen,
  onStatusChange,
  onDeleteScreen,
  onOpenImport
}) => {
  const [tab, setTab] = useState<'layers' | 'screens'>('layers');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [visibleLimit, setVisibleLimit] = useState(200);
  const [readyStripOpen, setReadyStripOpen] = useState(true);
  const selectedRowRef = useRef<HTMLDivElement>(null);

  // Clear layer search & auto-collapse deep subtrees for massive frames (>120 layers)
  useEffect(() => {
    setQuery('');
    setVisibleLimit(200);
    let total = 0;
    const deepContainers: string[] = [];
    const walk = (n: InspectLayer, depth: number) => {
      total++;
      if (depth >= 2 && n.children && n.children.length > 0) deepContainers.push(n.id);
      if (n.children) {
        for (const c of n.children) walk(c, depth + 1);
      }
    };
    walk(activeScreen.root, 0);
    if (total > 120) {
      const next: Record<string, boolean> = {};
      for (const id of deepContainers) next[id] = true;
      setCollapsed(next);
    } else {
      setCollapsed({});
    }
  }, [activeScreen.id, activeScreen.root]);

  // Auto-expand ancestor chain whenever a nested layer is clicked on canvas
  useEffect(() => {
    const ancestors: string[] = [];
    const findPath = (node: InspectLayer): boolean => {
      if (node.id === selectedId) return true;
      if (node.children) {
        for (const c of node.children) {
          if (findPath(c)) {
            ancestors.push(node.id);
            return true;
          }
        }
      }
      return false;
    };
    findPath(activeScreen.root);
    if (ancestors.length > 0) {
      setCollapsed(prev => {
        let changed = false;
        const next = { ...prev };
        for (const id of ancestors) {
          if (next[id]) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
    const t = window.setTimeout(() => {
      selectedRowRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 20);
    return () => window.clearTimeout(t);
  }, [selectedId, activeScreen.root]);

  const containerIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (n: InspectLayer, depth: number) => {
      if (depth > 0 && n.children && n.children.length > 0) ids.push(n.id);
      if (n.children) n.children.forEach(c => walk(c, depth + 1));
    };
    walk(activeScreen.root, 0);
    return ids;
  }, [activeScreen.root]);

  const anyCollapsed = containerIds.some(id => Boolean(collapsed[id]));
  const toggleCollapseAll = () => {
    if (anyCollapsed) {
      setCollapsed({});
    } else {
      const next: Record<string, boolean> = {};
      containerIds.forEach(id => { next[id] = true; });
      setCollapsed(next);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: MouseEvent) => {
      onResizeWidth(Math.max(210, Math.min(360, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleCollapse = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsed(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const normalizedQuery = query.trim().toLowerCase();

  const visibleFlatNodes = useMemo(() => {
    const out: Array<{ node: InspectLayer; parentId: string | null; depth: number }> = [];
    const matchMemo = new Map<string, boolean>();
    const matches = (layer: InspectLayer): boolean => {
      if (!normalizedQuery) return true;
      const cached = matchMemo.get(layer.id);
      if (cached !== undefined) return cached;
      let ok =
        layer.name.toLowerCase().includes(normalizedQuery) ||
        Boolean(layer.text && layer.text.toLowerCase().includes(normalizedQuery)) ||
        Boolean(layer.componentName && layer.componentName.toLowerCase().includes(normalizedQuery));
      if (!ok && layer.children) {
        for (const c of layer.children) {
          if (matches(c)) {
            ok = true;
            break;
          }
        }
      }
      matchMemo.set(layer.id, ok);
      return ok;
    };

    const walk = (node: InspectLayer, parentId: string | null, depth: number) => {
      if (node.visible === false) return;
      if (!matches(node)) return;
      out.push({ node, parentId, depth });
      const isCol = collapsed[node.id] && !normalizedQuery;
      if (!isCol && node.children) {
        for (const c of node.children) walk(c, node.id, depth + 1);
      }
    };
    walk(activeScreen.root, null, 0);
    return out;
  }, [activeScreen.root, collapsed, normalizedQuery]);

  // Ensure the selected row is always within the rendered window
  const selectedIdxInFlat = useMemo(
    () => visibleFlatNodes.findIndex(x => x.node.id === selectedId),
    [visibleFlatNodes, selectedId]
  );
  const effectiveRenderLimit = Math.max(visibleLimit, selectedIdxInFlat >= 0 ? selectedIdxInFlat + 24 : visibleLimit);
  const renderedRows = useMemo(
    () => visibleFlatNodes.slice(0, effectiveRenderLimit),
    [visibleFlatNodes, effectiveRenderLimit]
  );
  const hiddenRowCount = Math.max(0, visibleFlatNodes.length - renderedRows.length);

  // A row's DOM id, for aria-activedescendant. Figma node ids ("12:3", "I12:3;7:9") are legal in an id, and
  // nothing here is ever used as a CSS selector, so no escaping is needed.
  const treeRowId = (id: string) => `tree-item-${id}`;

  const handleTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!visibleFlatNodes.length) return;
    const idx = visibleFlatNodes.findIndex(x => x.node.id === selectedId);
    // README:134 tells people Enter or Space activates a layer row. Until now the tree handled four arrow keys
    // and nothing else, so the promise was false. Activating a row means opening it, which is what its caret
    // already does — same target, same effect, no second vocabulary for one action.
    if (e.key === 'Enter' || e.key === ' ') {
      if (idx < 0) return;
      const cur = visibleFlatNodes[idx].node;
      if (cur.children && cur.children.length > 0) {
        e.preventDefault();
        setCollapsed(prev => ({ ...prev, [cur.id]: !prev[cur.id] }));
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = visibleFlatNodes[Math.min(visibleFlatNodes.length - 1, idx < 0 ? 0 : idx + 1)];
      if (next) onSelectLayer(next.node.id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = visibleFlatNodes[Math.max(0, idx <= 0 ? 0 : idx - 1)];
      if (prev) onSelectLayer(prev.node.id);
    } else if (e.key === 'ArrowRight' && idx >= 0) {
      const cur = visibleFlatNodes[idx].node;
      if (cur.children && cur.children.length > 0) {
        e.preventDefault();
        if (collapsed[cur.id]) {
          setCollapsed(prev => ({ ...prev, [cur.id]: false }));
        } else {
          onSelectLayer(cur.children[0].id);
        }
      }
    } else if (e.key === 'ArrowLeft' && idx >= 0) {
      const { node: cur, parentId } = visibleFlatNodes[idx];
      if (cur.children && cur.children.length > 0 && !collapsed[cur.id]) {
        e.preventDefault();
        setCollapsed(prev => ({ ...prev, [cur.id]: true }));
      } else if (parentId) {
        e.preventDefault();
        onSelectLayer(parentId);
      }
    }
  };

  const renderFlatRow = (node: InspectLayer, depth: number) => {
    const hasKids = Boolean(node.children && node.children.length > 0);
    const isCollapsed = collapsed[node.id] && !normalizedQuery;
    const isSelected = selectedId === node.id;
    const isHovered = hoveredId === node.id && !isSelected;
    const isComp = node.type === 'COMPONENT' || node.type === 'INSTANCE';

    return (
      <div
        key={node.id}
        ref={isSelected ? selectedRowRef : undefined}
        className={`tree-row ${isSelected ? 'selected' : ''} ${isHovered ? 'hovered' : ''} ${isComp ? 'is-comp' : ''}`}
        id={treeRowId(node.id)}
        role="treeitem"
        aria-selected={isSelected}
        aria-level={depth + 1}
        aria-expanded={hasKids ? !isCollapsed : undefined}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => onSelectLayer(node.id)}
        onMouseEnter={() => onHoverLayer(node.id)}
        onMouseLeave={() => onHoverLayer(null)}
      >
        <button
          className={`tree-caret ${hasKids ? '' : 'empty'}`}
          onClick={e => hasKids && toggleCollapse(node.id, e)}
          tabIndex={-1}
          aria-label={isCollapsed ? 'Expand' : 'Collapse'}
        >
          {hasKids ? (isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />) : null}
        </button>
        <LayerIcon node={node} />
        <span className="tree-name" title={node.name}>
          {node.name}
        </span>
        {(isSelected || isHovered) && (
          <span className="tree-dim mono">
            {Math.round(node.width)}×{Math.round(node.height)}
          </span>
        )}
      </div>
    );
  };

  return (
    <aside className="floating-panel left-panel" style={{ width }}>
      <div className="resize-edge resize-right" onMouseDown={startResize} title="Drag to resize" />

      <div className="panel-top-row">
        <div className="file-identity">
          <button
            type="button"
            className="fig-glyph-btn"
            onClick={onGoHome}
            title="Back to Recents / Projects"
            aria-label="Back to Recents / Projects"
          >
            <div className="fig-glyph" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </div>
          </button>
          <div className="file-titles">
            <div className="file-title" title={activeScreen.fileName || 'DevReady Studio'}>
              {activeScreen.fileName || 'DevReady Studio'}
            </div>
            <div className="file-sub">{activeScreen.pageName || 'Ready for dev'}</div>
          </div>
        </div>
        <button className="quiet-icon-btn" onClick={onCollapse} title={`Hide UI (${fmtMod('\\')})`}>
          <PanelLeftClose size={14} />
        </button>
      </div>

      <div className="ready-nav-wrap">
        <button
          className={`ready-nav-btn ${showReadyFeed ? 'active' : ''}`}
          onClick={onToggleReadyFeed}
          title="Open Ready for dev handoff hub"
        >
          <span className="ready-nav-badge">
            <Code2 size={11} />
          </span>
          <span className="ready-nav-label">Ready for dev</span>
          <span className="ready-nav-count mono">
            {screens.filter(s => s.status === 'ready').length}
          </span>
        </button>
      </div>

      <div className="panel-tabs">
        <button className={`p-tab ${tab === 'layers' ? 'active' : ''}`} onClick={() => setTab('layers')}>
          Layers
        </button>
        <button className={`p-tab ${tab === 'screens' ? 'active' : ''}`} onClick={() => setTab('screens')}>
          Screens ({screens.length})
        </button>
      </div>

      {tab === 'layers' ? (
        <div className="panel-body">
          {/* Inspect "Ready for development" mini-thumbnail cards above Layers */}
          {screens.length > 0 && (
            <div className="rfd-side-section">
              <div className="rfd-side-head-row">
                <button
                  type="button"
                  className="rfd-side-head"
                  onClick={() => setReadyStripOpen(v => !v)}
                  aria-expanded={readyStripOpen}
                >
                  <span className="rfd-side-chev">
                    {readyStripOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                  <span>Ready for development</span>
                  <span className="rfd-side-count mono">{screens.length}</span>
                </button>
                <button
                  type="button"
                  className="quiet-icon-btn"
                  onClick={onOpenImport}
                  title="Import frame from Figma"
                >
                  <Plus size={12} />
                </button>
              </div>
              {readyStripOpen && (
                <div className="rfd-side-list">
                  {screens.map(sc => {
                    const active = sc.id === activeScreen.id;
                    const tScale = Math.min(34 / sc.width, 38 / sc.height);
                    return (
                      <button
                        key={sc.id}
                        type="button"
                        className={`rfd-side-card ${active ? 'active' : ''}`}
                        onClick={() => onSelectScreen(sc.id)}
                        title={`Inspect ${sc.name}`}
                      >
                        <div className="rfd-side-thumb">
                          {sc.screenshotDataUrl ? (
                            <img src={sc.screenshotDataUrl} alt="" className="rfd-side-shot" />
                          ) : (
                            <div
                              className="rfd-side-thumb-inner"
                              style={{
                                width: Math.max(12, Math.round(sc.width * tScale)),
                                height: Math.max(12, Math.round(sc.height * tScale))
                              }}
                            >
                              <ArtboardVectorView bundle={sc} scale={tScale} />
                            </div>
                          )}
                        </div>
                        <div className="rfd-side-meta">
                          <div className="rfd-side-name">{sc.name}</div>
                          <div className="rfd-side-sub">
                            <span className="rfd-side-dot" style={{ background: STATUS_DOT[sc.status] }} />
                            <Clock size={9} />
                            <span>{fmtEditedAgo(sc.updatedAt)}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="layers-search-bar">
            <div className="quiet-search flex-1">
              <Search size={12} />
              <input
                type="text"
                placeholder="Search layers…"
                value={query}
                onChange={e => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="vars-clear-btn"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                >
                  <X size={11} />
                </button>
              )}
            </div>
            {containerIds.length > 0 && (
              <button
                type="button"
                className="quiet-icon-btn"
                onClick={toggleCollapseAll}
                title={anyCollapsed ? 'Expand all layers' : 'Collapse all layers'}
              >
                {anyCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
              </button>
            )}
          </div>
          <div
            className="tree-scroll"
            role="tree"
            tabIndex={0}
            aria-label="Layer hierarchy"
            // The tree keeps focus on the container and moves a virtual cursor (APG pattern), which is only
            // valid while the referenced row exists. Rows are virtualized by `effectiveRenderLimit`, so a
            // selection outside the rendered slice has no node to point at: aria-activedescendant naming a
            // missing id fails axe's aria-valid-attr-value and a screen reader announces nothing.
            aria-activedescendant={
              selectedId && renderedRows.some(r => r.node.id === selectedId) ? treeRowId(selectedId) : undefined
            }
            onKeyDown={handleTreeKeyDown}
          >
            {renderedRows.length > 0 ? (
              <>
                {renderedRows.map(r => renderFlatRow(r.node, r.depth))}
                {hiddenRowCount > 0 && (
                  <button
                    type="button"
                    className="tree-show-more"
                    onClick={() => setVisibleLimit(l => l + 200)}
                  >
                    Show {Math.min(200, hiddenRowCount)} more layers ({hiddenRowCount} hidden)
                  </button>
                )}
              </>
            ) : (
              <div className="tree-empty">No layers match &ldquo;{query.trim()}&rdquo;</div>
            )}
          </div>
        </div>
      ) : (
        <div className="panel-body">
          <div className="screen-list">
            {screens.map(sc => {
              const active = sc.id === activeScreen.id;
              return (
                <div
                  key={sc.id}
                  className={`screen-row ${active ? 'active' : ''}`}
                  onClick={() => onSelectScreen(sc.id)}
                >
                  <div className="screen-row-main">
                    <span className="status-mini-dot" style={{ background: STATUS_DOT[sc.status] }} />
                    <div className="screen-row-text">
                      <div className="screen-row-name">{sc.name}</div>
                      <div className="screen-row-dim mono">
                        {Math.round(sc.width)} × {Math.round(sc.height)}
                      </div>
                    </div>
                    {screens.length > 1 && (
                      <button
                        className="quiet-icon-btn row-del"
                        onClick={e => {
                          e.stopPropagation();
                          onDeleteScreen(sc.id);
                        }}
                        title="Remove screen"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  <div className="screen-row-status" onClick={e => e.stopPropagation()}>
                    <PopoverSelect
                      value={sc.status}
                      compact
                      options={[
                        { value: 'ready', label: 'Ready for dev', dotColor: '#14AE5C' },
                        { value: 'in-progress', label: 'In progress', dotColor: '#F59E0B' },
                        { value: 'done', label: 'Completed', dotColor: '#0D99FF' }
                      ]}
                      onChange={v => onStatusChange(sc.id, v)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="panel-footer">
        <button className="footer-cmdk" onClick={onOpenCmdK} title={`Quick actions (${fmtMod('K')})`}>
          <Search size={11} />
          <span>Actions</span>
          <kbd>{fmtMod('K')}</kbd>
        </button>

        <div className="footer-right">
          <div className="mini-unit">
            <button className={unit === 'px' ? 'active' : ''} onClick={() => onUnitChange('px')}>
              px
            </button>
            <button className={unit === 'rem' ? 'active' : ''} onClick={() => onUnitChange('rem')}>
              rem
            </button>
          </div>
          <button className="quiet-icon-btn" onClick={onOpenShortcuts} title="Keyboard shortcuts (?)">
            <Keyboard size={13} />
          </button>
          <button
            className="quiet-icon-btn"
            onClick={onToggleTheme}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </div>
    </aside>
  );
};
