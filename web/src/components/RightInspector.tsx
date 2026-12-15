import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Component,
  Copy,
  Download,
  ExternalLink,
  Figma,
  FileCode2,
  FileJson,
  GitBranch,
  GitCompareArrows,
  History,
  Image as ImageIcon,
  Info,
  Link2,
  Loader2,
  Upload,
  MessageSquare,
  Package,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
  Table2,
  Terminal,
  Ticket,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import type {
  AnnotationCategory,
  AssetEntry,
  AutoLayoutSpec,
  ChecklistItem,
  CodeConnectEntry,
  CodeTarget,
  DevReadyBundle,
  DevResource,
  DevResourceKind,
  InspectLayer,
  LayerAnnotation,
  ScreenStatus,
  UnitMode
} from '../types';
import { formatRadius, formatUnit } from '../lib/measure';
import { CODE_TARGETS, formatVariableSyntax, generateCode, layerToCssMap } from '../lib/codegen';
import { loadCodegenResponsive, saveCodegenResponsive } from '../lib/storage';

/** Native targets already lay out with their own system, so the fluid switch is a web-CSS one. */
const MOBILE_CODE_TARGETS = new Set(['react-native', 'swiftui', 'compose', 'flutter']);
import { runA11yAudit } from '../lib/a11y';
import { runDesignLint } from '../lib/lint';
import { runPreflight } from '../lib/preflight';
import { PreflightPanel } from './PreflightPanel';
import { fontFamilyStack, resolveFontFamily } from '../lib/googleFonts';
import { SyntaxCode } from '../lib/syntax';
import { PopoverSelect } from './PopoverSelect';
import { findSuggestedToken, findTokenByRef } from '../lib/tokens';
import { buildLayerDiffCards, type DiffCodeLang } from '../lib/diff';
import { fmtShift } from '../lib/platform';
import { buildAiPrompt, buildMcpJson } from '../lib/aiContext';
import { sanitizeSvg } from '../lib/transfer';
import { usableImageUrl } from '../lib/imageFill';
import { ingestPhotoFile, photoUploadMessage } from '../lib/photoUpload';
import {
  buildDesignTokenPackZip,
  exportMultiPlatformTokens,
  TOKEN_EXPORT_FORMATS,
  type MultiTokenFormat
} from '../lib/tokenPack';
import {
  buildClaudeCodeMcpCommand,
  buildCursorMcpConfig,
  getSavedMcpEndpoints,
  publishLiveMcpEndpoint,
  revokeLiveMcpEndpoint,
  rotateLiveMcpEndpoint,
  type SavedMcpEndpoint
} from '../lib/mcpClient';
import type { TeamSyncState } from '../lib/teamSync';
import {
  buildAssetsOnlyZip,
  buildDevStarterPackZip,
  canEncodeRasterFormat,
  collectScreenAssets,
  sniffRasterSourceFormat,
  downloadAssetRaster,
  slugifyAssetName,
  svgToReactTsx,
  toPascalComponentName,
  triggerBlobDownload,
  type PngScale,
  type RasterFormat,
  type RasterReport
} from '../lib/assetExport';
import type { PadSide } from './InspectCanvas';

const CodeConnectModal = lazy(() =>
  import('./CodeConnectModal').then(m => ({ default: m.CodeConnectModal }))
);
const ComponentPlaygroundModal = lazy(() =>
  import('./ComponentPlaygroundModal').then(m => ({ default: m.ComponentPlaygroundModal }))
);

type ColorFormat = 'HEX' | 'RGB' | 'HSL';

function formatColorValue(hex: string | undefined, fmt: ColorFormat): string {
  if (!hex) return '';
  const clean = hex.replace('#', '');
  if (fmt === 'HEX' || clean.length !== 6) return hex.toUpperCase();
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (fmt === 'RGB') return `rgb(${r}, ${g}, ${b})`;
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = (gn - bn) / d + (gn < bn ? 6 : 0); break;
      case gn: h = (bn - rn) / d + 2; break;
      case bn: h = (rn - gn) / d + 4; break;
    }
    h *= 60;
  }
  return `hsl(${Math.round(h)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}

function detectResourceKind(url: string): DevResourceKind {
  const low = url.toLowerCase();
  if (low.includes('github.com') || low.includes('gitlab.com')) return 'github';
  if (low.includes('linear.app')) return 'linear';
  if (low.includes('atlassian.net') || low.includes('jira')) return 'jira';
  if (low.includes('storybook') || low.includes('chromatic.com')) return 'storybook';
  if (low.includes('figma.com')) return 'figma';
  if (low.includes('notion.') || low.includes('docs.')) return 'docs';
  return 'link';
}

function defaultResourceLabel(url: string): string {
  try {
    const u = new URL(url);
    const segs = u.pathname.split('/').filter(Boolean);
    if (segs.length >= 1) return segs.slice(-2).join('/');
    return u.hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 32);
  }
}

function ResourceIcon({ kind }: { kind: DevResourceKind }) {
  if (kind === 'github') return <GitBranch size={12} />;
  if (kind === 'storybook') return <BookOpen size={12} />;
  if (kind === 'linear' || kind === 'jira') return <Ticket size={12} />;
  if (kind === 'figma') return <Figma size={12} />;
  return <Link2 size={12} />;
}

interface RightInspectorProps {
  width: number;
  bundle: DevReadyBundle;
  layer: InspectLayer;
  unit: UnitMode;
  zoom: number;
  showRulers: boolean;
  showOutlines: boolean;
  showPadding: boolean;
  activeMode: string;
  onModeChange: (mode: string) => void;
  onResizeWidth: (w: number) => void;
  onHoverPadSide: (side: PadSide) => void;
  onZoomChange: (z: number) => void;
  onFitToScreen: () => void;
  onZoomToSelection: () => void;
  onToggleRulers: () => void;
  onToggleOutlines: () => void;
  onTogglePadding: () => void;
  onStatusChange: (status: ScreenStatus) => void;
  onChecklistChange: (items: ChecklistItem[]) => void;
  onAnnotationsChange: (items: LayerAnnotation[]) => void;
  onDevResourcesChange: (items: DevResource[]) => void;
  onCodeConnectChange: (map: Record<string, CodeConnectEntry>) => void;
  onOpenImport: () => void;
  onOpenShare: () => void;
  /** Opens the shared-workspace panel. The dot is the only always-visible signal that saves are going out. */
  onOpenTeamWorkspace?: () => void;
  teamWorkspaceActive?: boolean;
  teamWorkspaceConflict?: boolean;
  /** Attach or clear a photo the user supplies, so a rate-limited Figma file is not a dead end. */
  onLayerPhoto?: (dataUrl: string | null) => void;
  onSyncFromFigma?: () => void;
  syncingFigma?: boolean;
  onOpenCompareChanges: (historyId?: string) => void;
  onOpenVariablesTable: (tokenName?: string) => void;
  onSelectLayer: (id: string) => void;
  onNotify: (msg: string) => void;
  /** Milestone 4B: Shared Team Sync (live comments & status) */
  teamSync?: TeamSyncState | null;
  teamSyncLive?: boolean;
  teamAuthor?: string;
  onTeamAuthorChange?: (name: string) => void;
  onAddTeamComment?: (opts: { text: string; pinToLayer: boolean }) => Promise<void> | void;
  onToggleResolveTeamComment?: (commentId: string) => Promise<void> | void;
  onDeleteTeamComment?: (commentId: string) => Promise<void> | void;
  onRefreshTeamSync?: () => Promise<void> | void;
}

const AlignmentMatrix: React.FC<{ al: AutoLayoutSpec }> = ({ al }) => {
  const rowIdx = al.direction === 'HORIZONTAL'
    ? (al.alignItems === 'CENTER' ? 1 : al.alignItems === 'END' ? 2 : 0)
    : (al.justifyContent === 'CENTER' ? 1 : al.justifyContent === 'END' ? 2 : 0);
  const colIdx = al.direction === 'HORIZONTAL'
    ? (al.justifyContent === 'CENTER' ? 1 : al.justifyContent === 'END' ? 2 : 0)
    : (al.alignItems === 'CENTER' ? 1 : al.alignItems === 'END' ? 2 : 0);

  return (
    <div className="al-matrix" title={`${al.alignItems || 'START'} / ${al.justifyContent || 'START'}`}>
      {[0, 1, 2].map(r =>
        [0, 1, 2].map(c => (
          <span key={`${r}-${c}`} className={`al-cell ${r === rowIdx && c === colIdx ? 'active' : ''}`} />
        ))
      )}
    </div>
  );
};

export const RightInspector: React.FC<RightInspectorProps> = ({
  width,
  bundle,
  layer,
  unit,
  zoom,
  showRulers,
  showOutlines,
  showPadding,
  activeMode,
  onModeChange,
  onResizeWidth,
  onHoverPadSide,
  onZoomChange,
  onFitToScreen,
  onZoomToSelection,
  onToggleRulers,
  onToggleOutlines,
  onTogglePadding,
  onStatusChange,
  onChecklistChange,
  onAnnotationsChange,
  onDevResourcesChange,
  onCodeConnectChange,
  onOpenImport,
  onOpenShare,
  onOpenTeamWorkspace,
  teamWorkspaceActive,
  teamWorkspaceConflict,
  onLayerPhoto,
  onSyncFromFigma,
  syncingFigma,
  onOpenCompareChanges,
  onOpenVariablesTable,
  onSelectLayer,
  onNotify,
  teamSync,
  teamSyncLive,
  teamAuthor = '',
  onTeamAuthorChange,
  onAddTeamComment,
  onToggleResolveTeamComment,
  onDeleteTeamComment,
  onRefreshTeamSync
}) => {
  const [tab, setTab] = useState<'inspect' | 'code' | 'tokens' | 'assets' | 'a11y'>('inspect');
  // Which densities an export may write, ascending and never empty. A set rather than one choice, because the plan
  // clamps per asset: a photo whose source holds 120 pixels ships those pixels whatever density is asked for, and
  // says so in MANIFEST.md, while the same ZIP still carries the real 3× icons.
  const [pngScales, setPngScales] = useState<PngScale[]>([2]);
  const primaryScale = pngScales[0] ?? 2;
  const scaleLabel = `${pngScales.join('\u00d7/')}\u00d7`;
  const toggleScale = (n: PngScale) =>
    setPngScales(prev =>
      prev.includes(n) ? (prev.length > 1 ? prev.filter(x => x !== n) : prev) : [...prev, n].sort((a, b) => a - b)
    );
  const [lastRaster, setLastRaster] = useState<RasterReport | null>(null);
  // Which containers a ZIP may write. AVIF is listed only if this browser can really encode it — canvas answers
  // an unsupported type with PNG bytes and no error, so an AVIF button would be a promise to ship a lie.
  const [rasterFormats, setRasterFormats] = useState<RasterFormat[]>(['png']);
  const rasterLabel = rasterFormats.map(f => f.toUpperCase()).join(' + ');
  const primaryRaster: RasterFormat = rasterFormats[0] || 'png';
  // One sentence, two truths: how many rasters the ZIP really holds, and how many were refused (with the reason
  // written inside MANIFEST.md), so a skipped encode never looks like a lost file.
  const describeRasterCount = (report?: RasterReport) => {
    if (!report) return '';
    if (!report.ran) return ', no canvas rasterization ran';
    const parts = [`${report.files.length} raster${report.files.length === 1 ? '' : 's'}`];
    if (report.failed.length) parts.push(`${report.failed.length} failed`);
    if (report.unsupported.length) parts.push(`${report.unsupported.join('/').toUpperCase()} unsupported here`);
    if (report.skipped.length) parts.push(`${report.skipped.length} skipped`);
    return ` · ${parts.join(', ')}`;
  };
  const toggleRasterFormat = (format: RasterFormat) =>
    setRasterFormats(prev =>
      prev.includes(format) ? (prev.length > 1 ? prev.filter(f => f !== format) : prev) : [...prev, format]
    );
  const [exportingStarter, setExportingStarter] = useState(false);
  const [exportingAssetsZip, setExportingAssetsZip] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [exportingPngId, setExportingPngId] = useState<string | null>(null);
  const [codeTarget, setCodeTarget] = useState<CodeTarget>('react-tailwind-ts');
  // 'fixed' reproduces the artboard's px boxes; 'responsive' emits fluid CSS (lib/responsive.ts).
  const [responsiveCode, setResponsiveCode] = useState<boolean>(() => loadCodegenResponsive());
  const sizingMode = useMemo(
    () => ({ responsive: responsiveCode && !MOBILE_CODE_TARGETS.has(codeTarget) }),
    [responsiveCode, codeTarget]
  );
  const [liveMcp, setLiveMcp] = useState<SavedMcpEndpoint | null>(() => getSavedMcpEndpoints(bundle.id)[0] || null);
  const [publishingMcp, setPublishingMcp] = useState(false);
  const [rotatingMcp, setRotatingMcp] = useState(false);
  const [revokingMcp, setRevokingMcp] = useState(false);
  const [newCommentText, setNewCommentText] = useState('');
  const [pinCommentLayer, setPinCommentLayer] = useState(true);
  const [postingComment, setPostingComment] = useState(false);
  const [tokenFmt, setTokenFmt] = useState<MultiTokenFormat>('css');
  const [colorFmt, setColorFmt] = useState<ColorFormat>('HEX');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [newTask, setNewTask] = useState('');
  const [newAnnText, setNewAnnText] = useState('');
  const [newAnnCat, setNewAnnCat] = useState<AnnotationCategory>('dev');
  const [showAddRes, setShowAddRes] = useState(false);
  const [newResUrl, setNewResUrl] = useState('');
  const [newResLabel, setNewResLabel] = useState('');
  const [newResScope, setNewResScope] = useState<'layer' | 'screen'>('layer');
  const [aiScope, setAiScope] = useState<'layer' | 'screen'>('layer');
  const [codeSourceMode, setCodeSourceMode] = useState<'connect' | 'auto'>('connect');
  const [inspectDisplayMode, setInspectDisplayMode] = useState<'code' | 'list'>('code');
  const [inspectLang, setInspectLang] = useState<DiffCodeLang>('css');
  const [showConnectModal, setShowConnectModal] = useState(false);
  const [showPlayground, setShowPlayground] = useState(false);
  const [secOpen, setSecOpen] = useState<{
    details: boolean;
    annotations: boolean;
    resources: boolean;
    checklist: boolean;
    comments: boolean;
    history: boolean;
  }>({
    details: false,
    annotations: false,
    resources: false,
    checklist: false,
    comments: false,
    history: false
  });
  const toggleSec = (k: 'details' | 'annotations' | 'resources' | 'checklist' | 'comments' | 'history') =>
    setSecOpen(prev => ({ ...prev, [k]: !prev[k] }));

  useEffect(() => {
    setLiveMcp(getSavedMcpEndpoints(bundle.id)[0] || null);
  }, [bundle.id]);

  const handlePublishLiveMcp = async () => {
    if (publishingMcp) return;
    setPublishingMcp(true);
    try {
      const created = await publishLiveMcpEndpoint(bundle, layer, unit, codeTarget, aiScope, sizingMode.responsive);
      setLiveMcp(created);
      await navigator.clipboard.writeText(created.endpoint).catch(() => {});
      onNotify('Live MCP URL published & copied');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to publish Live MCP URL');
    } finally {
      setPublishingMcp(false);
    }
  };

  const handleRevokeLiveMcp = async () => {
    if (!liveMcp || revokingMcp) return;
    setRevokingMcp(true);
    try {
      await revokeLiveMcpEndpoint(liveMcp.id, liveMcp.revokeToken);
      setLiveMcp(null);
      onNotify('Live MCP endpoint revoked');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to revoke MCP endpoint');
    } finally {
      setRevokingMcp(false);
    }
  };

  const handleRotateLiveMcp = async () => {
    if (!liveMcp || rotatingMcp) return;
    setRotatingMcp(true);
    try {
      const next = await rotateLiveMcpEndpoint(liveMcp);
      setLiveMcp(next);
      await navigator.clipboard.writeText(next.endpoint).catch(() => {});
      onNotify('Rotated Live MCP URL (old URL invalidated & new URL copied)');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to rotate MCP URL');
    } finally {
      setRotatingMcp(false);
    }
  };

  const handleSubmitTeamComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = newCommentText.trim();
    if (!text || !onAddTeamComment || postingComment) return;
    setPostingComment(true);
    try {
      await onAddTeamComment({ text, pinToLayer: pinCommentLayer });
      setNewCommentText('');
    } finally {
      setPostingComment(false);
    }
  };
  const zoomRef = useRef<HTMLDivElement>(null);
  const zoomPortalRef = useRef<HTMLDivElement>(null);
  const [zoomMenuCoords, setZoomMenuCoords] = useState<{ top: number; right: number } | null>(null);

  useEffect(() => {
    if (!zoomMenuOpen) return;
    const updatePos = () => {
      const rect = zoomRef.current?.getBoundingClientRect();
      if (!rect) return;
      setZoomMenuCoords({
        top: rect.bottom + 5,
        right: Math.max(8, window.innerWidth - rect.right)
      });
    };
    updatePos();
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!zoomRef.current?.contains(t) && !zoomPortalRef.current?.contains(t)) {
        setZoomMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomMenuOpen(false);
    };
    window.addEventListener('mousedown', onDoc);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', updatePos);
    return () => {
      window.removeEventListener('mousedown', onDoc);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updatePos);
    };
  }, [zoomMenuOpen]);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: MouseEvent) => {
      onResizeWidth(Math.max(264, Math.min(480, startW - (ev.clientX - startX))));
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

  const copyText = async (text: string, key: string, label?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onNotify(label ? `Copied ${label}` : 'Copied');
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1300);
    } catch {
      onNotify('Clipboard blocked — copy manually');
    }
  };

  const cssEntries = useMemo(
    () => layerToCssMap(layer, unit, { responsive: sizingMode.responsive, isRoot: true }),
    [layer, unit, sizingMode.responsive]
  );
  const inspectCards = useMemo(
    () => buildLayerDiffCards(layer, layer, inspectLang, unit),
    [layer, inspectLang, unit]
  );

  const inspectListRows = useMemo(() => {
    const rows: { label: string; value: string; swatch?: string; token?: string }[] = [
      { label: 'Width', value: formatUnit(layer.width, unit) },
      { label: 'Height', value: formatUnit(layer.height, unit) }
    ];
    if (layer.autoLayout) {
      const al = layer.autoLayout;
      rows.push({ label: 'Direction', value: al.direction === 'HORIZONTAL' ? 'Row (flex)' : 'Column (flex)' });
      const pad =
        al.paddingTop === al.paddingRight && al.paddingRight === al.paddingBottom && al.paddingBottom === al.paddingLeft
          ? formatUnit(al.paddingTop, unit)
          : `${formatUnit(al.paddingTop, unit)} ${formatUnit(al.paddingRight, unit)} ${formatUnit(al.paddingBottom, unit)} ${formatUnit(al.paddingLeft, unit)}`;
      if (al.paddingTop || al.paddingRight || al.paddingBottom || al.paddingLeft) {
        rows.push({ label: 'Padding', value: pad });
      }
      if (al.gap > 0) rows.push({ label: 'Gap', value: formatUnit(al.gap, unit) });
    }
    if (layer.radius) rows.push({ label: 'Border radius', value: formatRadius(layer.radius, unit) });
    if (layer.fills?.[0]) {
      const f = layer.fills[0];
      rows.push({
        label: layer.type === 'TEXT' ? 'Color' : 'Background',
        value: f.token ? `var(${f.token}, ${f.color || ''})` : f.gradient || f.color || '',
        swatch: f.gradient || f.color,
        token: f.token
      });
    }
    if (layer.strokes?.[0]) {
      const s = layer.strokes[0];
      rows.push({
        label: 'Border',
        value: `${s.width}px solid ${s.token ? `var(${s.token}, ${s.color})` : s.color}`,
        swatch: s.color,
        token: s.token
      });
    }
    if (layer.typography) {
      const t = layer.typography;
      // Both spellings matter: the family is what a browser can load, `fontFamily` is what Figma
      // called it — and a developer told "Manrope SemiBold" who sees a `Manrope` @import has a
      // mismatch they cannot explain. Same for a weight Google does not publish for that family.
      const face = resolveFontFamily(t.fontFamily, t.fontWeight, Boolean(t.italic));
      const loaded = face.weights[0];
      rows.push({
        label: 'Font',
        value: `${face.onGoogle ? face.family : t.fontFamily} · ${t.fontWeight}${
          loaded && loaded !== t.fontWeight ? ` (loads ${loaded})` : ''
        }${face.renamed ? ` · Figma name: ${t.fontFamily}` : ''}${face.onGoogle ? '' : ' · not on Google Fonts'}`
      });
      rows.push({ label: 'Size / Line', value: `${formatUnit(t.fontSize, unit)} / ${formatUnit(t.lineHeight, unit)}` });
    }
    if (layer.opacity !== undefined && layer.opacity < 1) {
      rows.push({ label: 'Opacity', value: `${Math.round(layer.opacity * 100)}%` });
    }
    return rows;
  }, [layer, unit]);

  const fmtEditedShort = (iso: string): string => {
    const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 60) return `Edited ${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `Edited ${hrs}h ago`;
    return `Edited ${Math.round(hrs / 24)}d ago`;
  };

  const renderInspectValue = (valText: string) => {
    const m = valText.match(/var\((--[a-zA-Z0-9_-]+)([^)]*)\)/);
    if (!m) return <span className="fig-tok-val">{valText}</span>;
    const idx = m.index ?? 0;
    const before = valText.slice(0, idx);
    const varToken = m[1];
    const restInside = m[2] || '';
    const after = valText.slice(idx + m[0].length);
    return (
      <>
        {before && <span className="fig-tok-val">{before}</span>}
        <span className="fig-code-fn">var(</span>
        <button
          className="fig-code-var-link"
          onClick={e => {
            e.stopPropagation();
            onOpenVariablesTable(varToken.replace(/^--/, ''));
          }}
          title={`Inspect ${varToken} in Variables table`}
        >
          {varToken}
        </button>
        {restInside && <span className="fig-code-fn">{restInside}</span>}
        <span className="fig-code-fn">)</span>
        {after && <span className="fig-tok-val">{after}</span>}
      </>
    );
  };

  const renderInspectLineContent = (text: string) => {
    // Highlight CSS "property: value;" cleanly just like Inspect
    const colonIdx = text.indexOf(':');
    if (colonIdx > 0 && !text.startsWith('className=') && !text.startsWith('.')) {
      const prop = text.slice(0, colonIdx);
      const rest = text.slice(colonIdx + 1);
      return (
        <>
          <span className="fig-tok-prop">{prop}</span>
          <span className="fig-tok-punct">:</span>
          {renderInspectValue(rest)}
        </>
      );
    }
    return renderInspectValue(text);
  };
  const cssSnippet = useMemo(() => cssEntries.map(([k, v]) => `${k}: ${v};`).join('\n'), [cssEntries]);
  const generatedCode = useMemo(
    () => generateCode(layer, codeTarget, unit, sizingMode),
    [layer, codeTarget, unit, sizingMode]
  );
  // Codegen emits one layer's subtree, so the structure rows score that subtree and not the whole screen. The
  // lint half stays screen-wide and memoised on the bundle: re-rooting it on the selection would drop the parent
  // background a text layer is contrasted against, and selecting a layer must not re-run a 1,200-node scan.
  const preflightLint = useMemo(() => runDesignLint(bundle), [bundle]);
  const preflightScope: 'selection' | 'screen' = layer ? 'selection' : 'screen';
  const preflight = useMemo(
    () => (tab === 'code' ? runPreflight(layer ?? bundle.root, preflightLint) : null),
    [tab, layer, bundle.root, preflightLint]
  );
  const tokensOutput = useMemo(
    () =>
      exportMultiPlatformTokens(bundle.tokens, tokenFmt, {
        modes: bundle.tokenModes,
        activeMode: activeMode || undefined
      }),
    [bundle.tokens, bundle.tokenModes, tokenFmt, activeMode]
  );
  const handleDownloadTokenPackZip = () => {
    const pack = buildDesignTokenPackZip(bundle, activeMode || undefined);
    triggerBlobDownload(pack.blob, pack.filename);
    onNotify(`Downloaded ${pack.filename} (${pack.fileCount} multi-platform files)`);
  };
  const handleDownloadSingleTokenFile = () => {
    const meta = TOKEN_EXPORT_FORMATS.find(f => f.id === tokenFmt);
    const slug = slugifyAssetName(bundle.name, 'design');
    const filename = `${slug}.${meta?.ext || 'txt'}`;
    downloadBlob(new Blob([tokensOutput], { type: 'text/plain;charset=utf-8' }), filename);
    onNotify(`Downloaded ${filename}`);
  };
  const a11yFindings = useMemo(
    () => runA11yAudit(bundle.root, bundle.backgroundColor),
    [bundle.root, bundle.backgroundColor]
  );
  const screenAssets = useMemo(() => collectScreenAssets(bundle), [bundle]);
  const selectedLayerAsset = useMemo<AssetEntry | null>(() => {
    if (layer.svg) {
      return {
        id: `sel-${layer.id}`,
        name: slugifyAssetName(layer.name, 'icon'),
        format: 'SVG',
        width: Math.max(1, Math.round(layer.width || 24)),
        height: Math.max(1, Math.round(layer.height || 24)),
        svg: layer.svg
      };
    }
    if (layer.imageUrl) {
      return {
        id: `sel-${layer.id}`,
        name: slugifyAssetName(layer.name, 'image'),
        format: 'PNG',
        // Declared PNG because that is all `AssetEntry` can say; sniffed so the export row can tell the truth.
        sourceFormat: sniffRasterSourceFormat(layer.imageUrl),
        width: Math.max(1, Math.round(layer.width || 64)),
        height: Math.max(1, Math.round(layer.height || 64)),
        dataUrl: layer.imageUrl
      };
    }
    return null;
  }, [layer]);

  const mislabelledAssets = screenAssets.filter(a => a.sourceFormat && a.sourceFormat !== 'svg' && a.sourceFormat !== a.format.toLowerCase());

  const photoNeedsFilling =
    !!onLayerPhoto && !!layer.fills?.some(f => f && f.type === 'IMAGE') && !usableImageUrl(layer.imageUrl);
  const photoIsLocal = !!layer.imageUrl && /^data:image\//i.test(layer.imageUrl);
  const attachPhoto = async (file?: File | null) => {
    if (!file || !onLayerPhoto) return;
    setPhotoBusy(true);
    try {
      const photo = await ingestPhotoFile(file);
      onLayerPhoto(photo.dataUrl);
    } catch (err) {
      onNotify(photoUploadMessage(err));
    } finally {
      setPhotoBusy(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const a11yIssues = a11yFindings.filter(f => f.severity !== 'pass').length;
  const checklist = bundle.checklist || [];
  const allAnnotations = bundle.annotations || [];
  const layerAnnotations = allAnnotations.filter(a => a.layerId === layer.id);
  const otherAnnotations = allAnnotations.filter(a => a.layerId !== layer.id);

  const addAnnotation = (e: React.FormEvent) => {
    e.preventDefault();
    const text = newAnnText.trim();
    if (!text) return;
    onAnnotationsChange([
      ...allAnnotations,
      {
        id: `ann-${Date.now()}`,
        layerId: layer.id,
        category: newAnnCat,
        text,
        createdAt: new Date().toISOString()
      }
    ]);
    setNewAnnText('');
    onNotify(`Annotated "${layer.name}"`);
  };

  const removeAnnotation = (id: string) => {
    onAnnotationsChange(allAnnotations.filter(a => a.id !== id));
  };

  const allResources = bundle.devResources || [];
  const visibleResources = allResources.filter(r => !r.layerId || r.layerId === layer.id);

  const addResource = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newResUrl.trim();
    if (!raw) return;
    if (/^(javascript|data|vbscript):/i.test(raw)) {
      onNotify('Only http:// or https:// links are allowed');
      return;
    }
    const normalizedUrl = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(normalizedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        onNotify('Only http:// or https:// links are allowed');
        return;
      }
    } catch {
      onNotify('Enter a valid URL (e.g. github.com/org/repo)');
      return;
    }
    const item: DevResource = {
      id: `res-${Date.now()}`,
      layerId: newResScope === 'layer' ? layer.id : undefined,
      url: normalizedUrl,
      label: newResLabel.trim() || defaultResourceLabel(normalizedUrl),
      kind: detectResourceKind(normalizedUrl)
    };
    onDevResourcesChange([...allResources, item]);
    setNewResUrl('');
    setNewResLabel('');
    setShowAddRes(false);
    onNotify(`Linked ${item.label}`);
  };

  const removeResource = (id: string) => {
    onDevResourcesChange(allResources.filter(r => r.id !== id));
  };

  const ccMap = bundle.codeConnect || {};
  const compKey = layer.componentName || (layer.type === 'COMPONENT' || layer.type === 'INSTANCE' ? layer.name : undefined);
  const connectedEntry = compKey ? ccMap[compKey] : undefined;
  const connectedCodeBlock = connectedEntry
    ? `${connectedEntry.importPath}\n\n${connectedEntry.snippet}`
    : '';
  const activeCodeText = connectedEntry && codeSourceMode === 'connect' ? connectedCodeBlock : generatedCode;

  const saveCodeConnect = (entry: CodeConnectEntry) => {
    onCodeConnectChange({ ...ccMap, [entry.componentName]: entry });
    setCodeSourceMode('connect');
    onNotify(`Connected "${entry.componentName}" to codebase`);
  };

  const removeCodeConnect = (name: string) => {
    const next = { ...ccMap };
    delete next[name];
    onCodeConnectChange(next);
    onNotify(`Disconnected "${name}"`);
  };

  const targetOptions = useMemo(
    () => CODE_TARGETS.map(t => ({ value: t.id, label: t.label, group: t.group })),
    []
  );

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadCodeFile = () => {
    const meta = CODE_TARGETS.find(t => t.id === codeTarget);
    const ext = meta?.ext || 'txt';
    const slug = layer.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'component';
    downloadBlob(new Blob([generatedCode], { type: 'text/plain;charset=utf-8' }), `${slug}.${ext}`);
    onNotify(`Saved ${slug}.${ext}`);
  };

  const handleDownloadProjectZip = async () => {
    if (exportingStarter) return;
    setExportingStarter(true);
    try {
      const { blob, filename, fileCount, raster } = await buildDevStarterPackZip(bundle, {
        codeTarget,
        unit,
        responsive: sizingMode.responsive,
        activeMode: activeMode || undefined,
        includePngs: true,
        rasterScales: pngScales,
        rasterFormats
      });
      triggerBlobDownload(blob, filename);
      setLastRaster(raster);
      onNotify(`Downloaded ${filename} (${fileCount} files${describeRasterCount(raster)})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to build starter pack ZIP');
    } finally {
      setExportingStarter(false);
    }
  };

  const handleDownloadAssetsZip = async () => {
    if (exportingAssetsZip || screenAssets.length === 0) return;
    setExportingAssetsZip(true);
    try {
      const { blob, filename, fileCount, raster } = await buildAssetsOnlyZip(bundle, primaryScale, rasterFormats, { rasterScales: pngScales });
      triggerBlobDownload(blob, filename);
      setLastRaster(raster);
      onNotify(`Downloaded ${filename} (${fileCount} files${describeRasterCount(raster)})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export assets ZIP');
    } finally {
      setExportingAssetsZip(false);
    }
  };

  const handleExportAssetPng = async (asset: AssetEntry, scale: PngScale = primaryScale) => {
    setExportingPngId(asset.id);
    try {
      const filename = await downloadAssetRaster(asset, primaryRaster, scale);
      onNotify(`Exported ${filename}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `${primaryRaster.toUpperCase()} rasterization failed`);
    } finally {
      setExportingPngId(prev => (prev === asset.id ? null : prev));
    }
  };

  const addChecklistItem = (e: React.FormEvent) => {
    e.preventDefault();
    const text = newTask.trim();
    if (!text) return;
    onChecklistChange([...checklist, { id: `chk-${Date.now()}`, text, done: false }]);
    setNewTask('');
  };

  const toggleChecklistItem = (id: string) => {
    onChecklistChange(checklist.map(item => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  return (
    <aside className="floating-panel right-panel" style={{ width }}>
      <div className="resize-edge resize-left" onMouseDown={startResize} title="Drag to resize" />

      {/* Top Action Bar */}
      <div className="panel-top-row right-top">
        <div className="right-top-left">
          <button className="btn-quiet-sm" onClick={onOpenImport} title="Import frame from Figma">
            <Figma size={12} />
            <span>Import</span>
          </button>
          {bundle.figmaUrl && onSyncFromFigma && (
            <button
              className="quiet-icon-btn"
              onClick={onSyncFromFigma}
              disabled={syncingFigma}
              title="Sync latest changes from Figma (creates Compare Changes snapshot)"
              aria-label="Sync latest from Figma"
            >
              <RefreshCw size={12} className={syncingFigma ? 'spin' : ''} />
            </button>
          )}
          <button className="btn-figma-dev-green" onClick={onOpenShare}>
            Share
          </button>
          {onOpenTeamWorkspace && (
            <button
              className={`inspector-team-btn${teamWorkspaceActive ? ' is-on' : ''}${teamWorkspaceConflict ? ' is-conflict' : ''}`}
              onClick={onOpenTeamWorkspace}
              title={
                teamWorkspaceConflict
                  ? 'Team workspace · a teammate saved first, your save is on hold'
                  : teamWorkspaceActive
                    ? 'Team workspace · copy the link or force a save'
                    : 'Share this workspace with your team as one live link'
              }
            >
              Team
              <span className="inspector-team-dot" />
            </button>
          )}
        </div>

        <div ref={zoomRef} className="zoom-pop-wrap">
          <button
            className="zoom-menu-btn mono"
            onClick={() => setZoomMenuOpen(v => !v)}
            title="Zoom & canvas options"
          >
            <span>{Math.round(zoom * 100)}%</span>
            <ChevronDown size={11} />
          </button>
          {zoomMenuOpen &&
            zoomMenuCoords &&
            createPortal(
              <div
                ref={zoomPortalRef}
                className="pop-menu pop-menu-portal zoom-menu"
                style={{ top: zoomMenuCoords.top, right: zoomMenuCoords.right, left: 'auto' }}
              >
                <button className="pop-item" onClick={() => { onZoomChange(Math.min(8, Math.round((zoom + 0.25) * 100) / 100)); setZoomMenuOpen(false); }}>
                  <span className="pop-check" />
                  <span className="pop-item-text"><span>Zoom in</span><span className="pop-item-sub">+</span></span>
                </button>
                <button className="pop-item" onClick={() => { onZoomChange(Math.max(0.2, Math.round((zoom - 0.2) * 100) / 100)); setZoomMenuOpen(false); }}>
                  <span className="pop-check" />
                  <span className="pop-item-text"><span>Zoom out</span><span className="pop-item-sub">-</span></span>
                </button>
                <button className="pop-item" onClick={() => { onFitToScreen(); setZoomMenuOpen(false); }}>
                  <span className="pop-check" />
                  <span className="pop-item-text"><span>Zoom to fit</span><span className="pop-item-sub">0</span></span>
                </button>
                <button className="pop-item" onClick={() => { onZoomToSelection(); setZoomMenuOpen(false); }}>
                  <span className="pop-check" />
                  <span className="pop-item-text"><span>Zoom to selection</span><span className="pop-item-sub">{fmtShift('2')}</span></span>
                </button>
                <button className="pop-item" onClick={() => { onZoomChange(1); setZoomMenuOpen(false); }}>
                  <span className="pop-check" />
                  <span className="pop-item-text"><span>Zoom to 100%</span><span className="pop-item-sub">1</span></span>
                </button>
                <div className="pop-sep" />
                <button className="pop-item" onClick={() => { onToggleRulers(); setZoomMenuOpen(false); }}>
                  <span className="pop-check">{showRulers ? <Check size={11} /> : null}</span>
                  <span className="pop-item-text"><span>Rulers</span><span className="pop-item-sub">{fmtShift('R')}</span></span>
                </button>
                <button className="pop-item" onClick={() => { onTogglePadding(); setZoomMenuOpen(false); }}>
                  <span className="pop-check">{showPadding ? <Check size={11} /> : null}</span>
                  <span className="pop-item-text"><span>Spacing guides</span></span>
                </button>
                <button className="pop-item" onClick={() => { onToggleOutlines(); setZoomMenuOpen(false); }}>
                  <span className="pop-check">{showOutlines ? <Check size={11} /> : null}</span>
                  <span className="pop-item-text"><span>Outlines</span><span className="pop-item-sub">{fmtShift('O')}</span></span>
                </button>
              </div>,
              document.body
            )}
        </div>
      </div>

      {/* Quiet Underline Tabs */}
      <div className="panel-tabs">
        <button className={`p-tab ${tab === 'inspect' ? 'active' : ''}`} onClick={() => setTab('inspect')}>
          Inspect
        </button>
        <button className={`p-tab ${tab === 'code' ? 'active' : ''}`} onClick={() => setTab('code')}>
          Code
        </button>
        <button className={`p-tab ${tab === 'tokens' ? 'active' : ''}`} onClick={() => setTab('tokens')}>
          Tokens
        </button>
        <button className={`p-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')}>
          Assets{screenAssets.length > 0 ? ` (${screenAssets.length})` : ''}
        </button>
        <button className={`p-tab ${tab === 'a11y' ? 'active' : ''}`} onClick={() => setTab('a11y')}>
          A11y{a11yIssues > 0 ? ` (${a11yIssues})` : ''}
        </button>
      </div>

      <div className="inspector-scroll">
        {/* ================= INSPECT TAB (Authentic Figma UI3 Above-the-Fold Flow) ================= */}
        {tab === 'inspect' && (
          <>
            {/* 1. Layer Identity Header + Compare Changes (Inspector top) */}
            <div className="insp-block">
              <div className="insp-node-row">
                <span className="insp-node-name" title={layer.name}>
                  {layer.name}
                </span>
                <PopoverSelect
                  value={bundle.status}
                  compact
                  align="right"
                  options={[
                    { value: 'ready', label: 'Ready for dev', dotColor: '#14AE5C' },
                    { value: 'in-progress', label: 'In progress', dotColor: '#F59E0B' },
                    { value: 'done', label: 'Completed', dotColor: '#0D99FF' }
                  ]}
                  onChange={onStatusChange}
                />
              </div>

              <div className="insp-type-meta-row">
                <span className="insp-type-tag">
                  # {layer.type.charAt(0) + layer.type.slice(1).toLowerCase()} · {fmtEditedShort(bundle.updatedAt)}
                </span>
                {(bundle.history?.some((h, idx) => Boolean(h.rootSnapshot) && !(idx === 0 && h.rootSnapshot === bundle.root)) ||
                  false) && (
                  <button
                    className="compare-changes-inline"
                    onClick={() => onOpenCompareChanges()}
                    title="Compare current design with previous versions"
                  >
                    <GitCompareArrows size={11} />
                    <span>Compare changes</span>
                  </button>
                )}
              </div>

              {compKey && (
                <div className="comp-meta-row">
                  <div className="comp-meta">
                    <Component size={11} />
                    <span>{compKey}</span>
                  </div>
                  <div className="comp-actions">
                    <button
                      className="cc-pill-btn"
                      onClick={() => setShowPlayground(true)}
                      title="Open Component Playground"
                    >
                      <Play size={9} />
                      <span>Playground</span>
                    </button>
                    <button
                      className={`cc-pill-btn ${connectedEntry ? 'is-connected' : ''}`}
                      onClick={() => setShowConnectModal(true)}
                      title={connectedEntry ? 'Edit Code Connect mapping' : 'Map to real codebase component'}
                    >
                      {connectedEntry ? 'Connected' : '+ Connect'}
                    </button>
                  </div>
                </div>
              )}

              {(photoNeedsFilling || photoIsLocal) && (
                <div className="layer-quick-export">
                  <span className="lqe-label">
                    <ImageIcon size={11} />
                    <span>{photoIsLocal ? 'Uploaded photo' : 'Photo not from Figma'}</span>
                  </span>
                  <div className="lqe-actions">
                    <button
                      type="button"
                      className="asset-act-btn primary"
                      disabled={photoBusy}
                      onClick={() => photoInputRef.current?.click()}
                      title="Fill this layer with a file from your computer — no Figma request is made"
                    >
                      {photoBusy ? <Loader2 size={10} className="spin" /> : <Upload size={10} />}
                      <span>{photoIsLocal ? 'Replace' : 'Add photo'}</span>
                    </button>
                    {photoIsLocal && (
                      <button
                        type="button"
                        className="asset-act-btn"
                        onClick={() => onLayerPhoto?.(null)}
                        title="Take the photo back out of this deck"
                      >
                        <Trash2 size={10} />
                        <span>Remove</span>
                      </button>
                    )}
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                      style={{ display: 'none' }}
                      onChange={e => void attachPhoto(e.target.files?.[0])}
                    />
                  </div>
                  <p className="lqe-note">
                    {photoIsLocal
                      ? 'Stored in this deck on this device. Share codes carry the marker, never these bytes — a deck file keeps the picture.'
                      : 'Figma can be asked for this photo, or you can put the file in yourself. Either way it stays in your deck, not in a share code.'}
                  </p>
                </div>
              )}

              {selectedLayerAsset && (
                <div className="layer-quick-export">
                  <span className="lqe-label">
                    <ImageIcon size={11} />
                    <span>Export asset</span>
                  </span>
                  <div className="lqe-actions">
                    {selectedLayerAsset.svg && (
                      <>
                        <button
                          type="button"
                          className="asset-act-btn primary"
                          onClick={() =>
                            copyText(
                              svgToReactTsx(selectedLayerAsset.svg!, selectedLayerAsset.name),
                              `lqe-tsx-${selectedLayerAsset.id}`,
                              `${toPascalComponentName(selectedLayerAsset.name)}.tsx`
                            )
                          }
                          title="Copy typed React TSX component"
                        >
                          {copiedKey === `lqe-tsx-${selectedLayerAsset.id}` ? <Check size={10} /> : <FileCode2 size={10} />}
                          <span>TSX</span>
                        </button>
                        <button
                          type="button"
                          className="asset-act-btn"
                          onClick={() =>
                            copyText(
                              selectedLayerAsset.svg!,
                              `lqe-svg-${selectedLayerAsset.id}`,
                              `${selectedLayerAsset.name}.svg`
                            )
                          }
                          title="Copy raw SVG"
                        >
                          {copiedKey === `lqe-svg-${selectedLayerAsset.id}` ? <Check size={10} /> : <Copy size={10} />}
                          <span>SVG</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="asset-act-btn"
                      disabled={exportingPngId === selectedLayerAsset.id}
                      onClick={() => handleExportAssetPng(selectedLayerAsset)}
                      title={`Rasterize & download ${primaryScale}× ${primaryRaster.toUpperCase()}`}
                    >
                      {exportingPngId === selectedLayerAsset.id ? (
                        <Loader2 size={10} className="spin" />
                      ) : (
                        <Download size={10} />
                      )}
                      <span>{primaryScale}× {primaryRaster.toUpperCase()}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Code Section ABOVE THE FOLD: Full 3-Layer Figma Box Model + Clean Layout & Style Cards */}
            <div className="insp-block">
              <div className="block-head">
                <span className="block-title">Code</span>
                <div className="insp-code-controls">
                  <button
                    type="button"
                    className="live-preview-pill"
                    onClick={() => setShowPlayground(true)}
                    title="Open Live Interactive Code Preview (Design ↔ Live Rendered HTML/CSS)"
                  >
                    <Play size={9} />
                    <span>Live</span>
                  </button>
                  <div className="seg-inline">
                    <button
                      className={inspectDisplayMode === 'list' ? 'active' : ''}
                      onClick={() => setInspectDisplayMode('list')}
                    >
                      List
                    </button>
                    <button
                      className={inspectDisplayMode === 'code' ? 'active' : ''}
                      onClick={() => setInspectDisplayMode('code')}
                    >
                      Code
                    </button>
                  </div>
                  {inspectDisplayMode === 'code' ? (
                    <PopoverSelect<DiffCodeLang>
                      compact
                      align="right"
                      ariaLabel="Inspect snippet language"
                      value={inspectLang}
                      onChange={setInspectLang}
                      options={[
                        { value: 'css', label: 'CSS' },
                        { value: 'tailwind', label: 'Tailwind' },
                        { value: 'swiftui', label: 'SwiftUI' },
                        { value: 'compose', label: 'Compose' }
                      ]}
                    />
                  ) : (
                    <button className="text-action" onClick={() => copyText(cssSnippet, 'css-inline', 'CSS')}>
                      {copiedKey === 'css-inline' ? 'Copied' : 'Copy all'}
                    </button>
                  )}
                </div>
              </div>

              {/* Context-Aware Inspect Specimen: Unified Typography Card (TEXT) vs Full 3-Layer Figma Box Model */}
              {layer.type === 'TEXT' && layer.typography ? (
                <div className="fig-typo-wrap">
                  <div className="fig-typo-specimen">
                    <div
                      className="fig-typo-aa"
                      style={{
                        fontFamily: fontFamilyStack(layer.typography),
                        fontWeight: layer.typography.fontWeight
                      }}
                    >
                      Aa
                    </div>
                    <div className="fig-typo-meta">
                      <div className="fig-typo-family">{layer.typography.fontFamily}</div>
                      <div className="fig-typo-stats mono">
                        {layer.typography.fontWeight} · {formatUnit(layer.typography.fontSize, unit)} /{' '}
                        {formatUnit(layer.typography.lineHeight, unit)}
                        {layer.typography.letterSpacing ? ` · ${layer.typography.letterSpacing}px` : ''}
                      </div>
                    </div>
                  </div>
                  {layer.text && (
                    <button
                      className="text-preview-line clickable"
                      onClick={() => copyText(layer.text!, 'txt-val', 'text')}
                      title="Click to copy text content"
                    >
                      “{layer.text}”
                    </button>
                  )}
                </div>
              ) : (() => {
                const radii: [number, number, number, number] = Array.isArray(layer.radius)
                  ? [layer.radius[0], layer.radius[1], layer.radius[2], layer.radius[3]]
                  : typeof layer.radius === 'number'
                    ? [layer.radius, layer.radius, layer.radius, layer.radius]
                    : [0, 0, 0, 0];
                const hasRadius = radii.some(r => r > 0);
                const strokeW = layer.strokes?.[0]?.width || 0;
                const gapVal = layer.autoLayout?.gap || 0;
                const padTop = layer.autoLayout?.paddingTop || 0;
                const padRight = layer.autoLayout?.paddingRight || 0;
                const padBottom = layer.autoLayout?.paddingBottom || 0;
                const padLeft = layer.autoLayout?.paddingLeft || 0;
                const isRow = layer.autoLayout?.direction === 'HORIZONTAL';
                const outerV = !isRow && gapVal > 0 ? gapVal : padTop;
                const outerH = isRow && gapVal > 0 ? gapVal : padLeft;

                return (
                  <div className="fig-box-model-v2" onMouseLeave={() => onHoverPadSide(null)}>
                    {/* Outer Pink Top Spacing Badge */}
                    <button
                      type="button"
                      className={`fbm2-outer-pill is-pink top mono ${outerV > 0 ? '' : 'is-zero'}`}
                      onMouseEnter={() => onHoverPadSide(gapVal > 0 && !isRow ? 'gap' : 'top')}
                      onClick={() => copyText(`${Math.round(outerV)}px`, 'bm-ov-t', 'vertical spacing')}
                      title={gapVal > 0 && !isRow ? `Auto layout gap: ${Math.round(gapVal)}px` : `Top spacing: ${Math.round(outerV)}px`}
                    >
                      {Math.round(outerV)}
                    </button>

                    <div className="fbm2-mid-row">
                      {/* Outer Blue Left Spacing Badge */}
                      <button
                        type="button"
                        className={`fbm2-outer-pill is-blue left mono ${outerH > 0 ? '' : 'is-zero'}`}
                        onMouseEnter={() => onHoverPadSide(gapVal > 0 && isRow ? 'gap' : 'left')}
                        onClick={() => copyText(`${Math.round(outerH)}px`, 'bm-oh-l', 'horizontal spacing')}
                        title={gapVal > 0 && isRow ? `Auto layout gap: ${Math.round(gapVal)}px` : `Left spacing: ${Math.round(outerH)}px`}
                      >
                        {Math.round(outerH)}
                      </button>

                      {/* Border Layer with 4 Corner Radii + Border Width */}
                      <div className="fbm2-border-box">
                        <span className="fbm2-layer-tag is-border">Border</span>
                        {hasRadius && (
                          <>
                            <span className="fbm2-corner tl mono" title="Top-left radius">{Math.round(radii[0])}</span>
                            <span className="fbm2-corner tr mono" title="Top-right radius">{Math.round(radii[1])}</span>
                            <span className="fbm2-corner br mono" title="Bottom-right radius">{Math.round(radii[2])}</span>
                            <span className="fbm2-corner bl mono" title="Bottom-left radius">{Math.round(radii[3])}</span>
                          </>
                        )}
                        <span className="fbm2-stroke-val top mono" title="Border width">{strokeW > 0 ? Math.round(strokeW) : '–'}</span>
                        <span className="fbm2-stroke-val bottom mono" title="Border width">{strokeW > 0 ? Math.round(strokeW) : '–'}</span>

                        {/* Dashed Padding Layer (interactive hover highlights blue hatch on canvas!) */}
                        <div className="fbm2-pad-box">
                          <span className="fbm2-layer-tag is-pad">Padding</span>
                          {([
                            ['top', padTop],
                            ['right', padRight],
                            ['bottom', padBottom],
                            ['left', padLeft]
                          ] as const).map(([side, val]) => (
                            <button
                              key={side}
                              type="button"
                              className={`fbm2-pad-num ${side} mono ${val > 0 ? 'has-val' : ''}`}
                              onMouseEnter={() => onHoverPadSide(side)}
                              onClick={() =>
                                copyText(`padding-${side}: ${formatUnit(val, unit)};`, `pad-${side}`, `padding-${side}`)
                              }
                              title={`Hover to highlight · Click to copy padding-${side}`}
                            >
                              {Math.round(val)}
                            </button>
                          ))}
                          <button
                            type="button"
                            className="fbm2-inner-dims mono"
                            onClick={() =>
                              copyText(
                                `width: ${formatUnit(layer.width, unit)}; height: ${formatUnit(layer.height, unit)};`,
                                'bm-dims',
                                'dimensions'
                              )
                            }
                            title="Click to copy width & height"
                          >
                            {Math.round(layer.width)}×{Math.round(layer.height)}
                          </button>
                        </div>
                      </div>

                      {/* Outer Blue Right Spacing Badge */}
                      <button
                        type="button"
                        className={`fbm2-outer-pill is-blue right mono ${outerH > 0 ? '' : 'is-zero'}`}
                        onMouseEnter={() => onHoverPadSide(gapVal > 0 && isRow ? 'gap' : 'right')}
                        onClick={() => copyText(`${Math.round(outerH)}px`, 'bm-oh-r', 'horizontal spacing')}
                        title={`Right spacing: ${Math.round(outerH)}px`}
                      >
                        {Math.round(outerH)}
                      </button>
                    </div>

                    {/* Outer Pink Bottom Spacing Badge */}
                    <button
                      type="button"
                      className={`fbm2-outer-pill is-pink bottom mono ${outerV > 0 ? '' : 'is-zero'}`}
                      onMouseEnter={() => onHoverPadSide(gapVal > 0 && !isRow ? 'gap' : 'bottom')}
                      onClick={() => copyText(`${Math.round(outerV)}px`, 'bm-ov-b', 'vertical spacing')}
                      title={`Bottom spacing: ${Math.round(outerV)}px`}
                    >
                      {Math.round(outerV)}
                    </button>
                  </div>
                );
              })()}

              {/* Clean, Gutter-Free Layout & Style Code Cards (1-click single-line copy + Figma syntax colors) */}
              {inspectDisplayMode === 'code' ? (
                <div className="fig-split-code-cards">
                  <div className="fig-code-card">
                    <div className="fig-code-card-head">
                      <span>Layout</span>
                      <button
                        className="quiet-icon-btn"
                        onClick={() =>
                          copyText(
                            inspectCards.layout.map(l => l.text).join('\n'),
                            'insp-layout-code',
                            `Layout ${inspectLang.toUpperCase()}`
                          )
                        }
                        title="Copy Layout snippet"
                      >
                        {copiedKey === 'insp-layout-code' ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </div>
                    <div className="fig-code-lines is-clean">
                      {inspectCards.layout.map((l, idx) => (
                        <div
                          key={`il-${idx}`}
                          className="fig-code-line is-copyable"
                          onClick={() => copyText(l.text, `il-${idx}`, l.text)}
                          title="Click to copy line"
                        >
                          <span className="fig-lc mono">{renderInspectLineContent(l.text)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {inspectCards.style.length > 0 && (
                    <div className="fig-code-card">
                      <div className="fig-code-card-head">
                        <span>Style</span>
                        <button
                          className="quiet-icon-btn"
                          onClick={() =>
                            copyText(
                              inspectCards.style.map(l => l.text).join('\n'),
                              'insp-style-code',
                              `Style ${inspectLang.toUpperCase()}`
                            )
                          }
                          title="Copy Style snippet"
                        >
                          {copiedKey === 'insp-style-code' ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                      <div className="fig-code-lines is-clean">
                        {inspectCards.style.map((l, idx) => (
                          <div
                            key={`is-${idx}`}
                            className="fig-code-line is-copyable"
                            onClick={() => copyText(l.text, `is-${idx}`, l.text)}
                            title="Click to copy line"
                          >
                            <span className="fig-lc mono">
                              {l.swatch && (
                                <span
                                  className="cmp-inline-swatch"
                                  style={{ background: l.swatch }}
                                />
                              )}
                              {renderInspectLineContent(l.text)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="fig-prop-list">
                  {inspectListRows.map((row, idx) => (
                    <button
                      key={`pr-${idx}`}
                      className="fig-prop-row"
                      onClick={() => copyText(row.value, `pl-${idx}`, row.label)}
                      title={`Click to copy ${row.value}`}
                    >
                      <span className="fig-prop-k">{row.label}</span>
                      <span className="fig-prop-v mono">
                        {row.swatch && (
                          <span className="cmp-inline-swatch" style={{ background: row.swatch }} />
                        )}
                        <span className={row.token ? 'has-var-dash' : ''}>{row.value}</span>
                        <span className="fig-prop-copy">
                          {copiedKey === `pl-${idx}` ? <Check size={10} /> : <Copy size={10} />}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 3. Inline Assets Strip (Inspector Assets preview inside Inspect) */}
            {(bundle.assets?.length || 0) > 0 && (
              <div className="insp-block">
                <div className="block-head">
                  <span className="block-title">Assets</span>
                  <button className="text-action" onClick={() => setTab('tokens')}>
                    All ({bundle.assets!.length})
                  </button>
                </div>
                <div className="insp-assets-mini">
                  {bundle.assets!.slice(0, 3).map(a => (
                    <div key={a.id} className="insp-asset-row">
                      <div
                        className="insp-asset-thumb"
                        dangerouslySetInnerHTML={{ __html: sanitizeSvg(a.svg) || '' }}
                      />
                      <div className="insp-asset-info">
                        <span className="insp-asset-name">{a.name}</span>
                        <span className="insp-asset-sub mono">
                          SVG · {a.width}×{a.height}
                        </span>
                      </div>
                      {a.svg && (
                        <button
                          className="quiet-icon-btn"
                          onClick={() =>
                            downloadBlob(new Blob([a.svg!], { type: 'image/svg+xml' }), `${a.name}.svg`)
                          }
                          title={`Download ${a.name}.svg`}
                        >
                          <Download size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 4. Collapsible Geometry, Auto Layout & Colors/Variables Details */}
            <div className={`insp-block ${!secOpen.details ? 'is-collapsed' : ''}`}>
              <div className="block-head insp-acc-head">
                <button
                  type="button"
                  className="insp-acc-btn"
                  onClick={() => toggleSec('details')}
                  aria-expanded={secOpen.details}
                >
                  <span className="insp-acc-chev">
                    {secOpen.details ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                  <span className="block-title">Properties &amp; colors</span>
                </button>
                {secOpen.details && (
                  <div className="seg-inline">
                    {(['HEX', 'RGB', 'HSL'] as const).map(f => (
                      <button key={f} className={colorFmt === f ? 'active' : ''} onClick={() => setColorFmt(f)}>
                        {f}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {secOpen.details && (
                <div className="insp-details-stack">
                  <div className="flat-grid-2">
                    {[
                      ['X', formatUnit(layer.x, unit)],
                      ['Y', formatUnit(layer.y, unit)],
                      ['W', formatUnit(layer.width, unit)],
                      ['H', formatUnit(layer.height, unit)],
                      ['R', formatRadius(layer.radius, unit)],
                      ['α', `${Math.round((layer.opacity ?? 1) * 100)}%`]
                    ].map(([k, v]) => (
                      <button
                        key={k}
                        className="flat-input"
                        onClick={() => copyText(v, `geo-${k}`, `${k}: ${v}`)}
                        title={`Click to copy ${v}`}
                      >
                        <span className="fi-k">{k}</span>
                        <span className="fi-v mono">{v}</span>
                      </button>
                    ))}
                  </div>

                  {layer.autoLayout && (
                    <div className="al-row">
                      <AlignmentMatrix al={layer.autoLayout} />
                      <div className="al-fields">
                        <button
                          className="flat-input"
                          onClick={() => copyText(formatUnit(layer.autoLayout!.gap, unit), 'al-gap', 'gap')}
                        >
                          <span className="fi-k">Gap</span>
                          <span className="fi-v mono">{formatUnit(layer.autoLayout.gap, unit)}</span>
                        </button>
                        <button
                          className="flat-input"
                          onClick={() =>
                            copyText(
                              `${layer.autoLayout!.paddingTop}px ${layer.autoLayout!.paddingRight}px`,
                              'al-pad',
                              'padding'
                            )
                          }
                        >
                          <span className="fi-k">Pad</span>
                          <span className="fi-v mono">
                            {layer.autoLayout.paddingTop} · {layer.autoLayout.paddingLeft}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {(layer.fills?.length || layer.strokes?.length || layer.effects?.length) ? (
                    <div className="flat-list">
                      {layer.fills?.map((f, i) => {
                        const formatted = f.type === 'LINEAR_GRADIENT' ? 'Gradient' : formatColorValue(f.color, colorFmt);
                        const varSyntax = f.token
                          ? formatVariableSyntax(f.token, codeTarget, layer.type === 'TEXT' ? 'text' : 'bg')
                          : null;
                        const boundToken = f.token ? findTokenByRef(f.token, bundle.tokens) : null;
                        const suggested = !f.token ? findSuggestedToken(f.color, bundle.tokens, activeMode) : null;
                        const suggestedSyntax = suggested
                          ? formatVariableSyntax(suggested.name, codeTarget, layer.type === 'TEXT' ? 'text' : 'bg')
                          : null;
                        return (
                          <div key={`f-${i}`} className="swatch-row-group">
                            <div className="flat-swatch-row">
                              <span className="swatch-sq" style={{ background: f.gradient || f.color || '#ccc' }} />
                              <div className="swatch-text">
                                {varSyntax ? (
                                  <button
                                    className="var-link-btn mono"
                                    onClick={() => onOpenVariablesTable(boundToken?.name || f.token?.replace(/^--/, ''))}
                                    title="Inspect variable details & modes"
                                  >
                                    {varSyntax}
                                  </button>
                                ) : (
                                  <span className="swatch-primary mono">{formatted}</span>
                                )}
                                {varSyntax && f.color && (
                                  <span className="swatch-sec mono">
                                    {f.token} · {formatted}
                                  </span>
                                )}
                              </div>
                              <button
                                className="quiet-icon-btn row-copy"
                                onClick={() => copyText(varSyntax || f.gradient || formatted, `f-${i}`, varSyntax ? 'variable syntax' : 'color')}
                                title={varSyntax ? `Copy ${varSyntax}` : 'Copy'}
                              >
                                {copiedKey === `f-${i}` ? <Check size={12} /> : <Copy size={12} />}
                              </button>
                            </div>
                            {suggested && suggestedSyntax && (
                              <div className="suggested-var-row">
                                <span className="suggested-var-tag">Suggested</span>
                                <button
                                  className="suggested-var-chip mono"
                                  onClick={() => copyText(suggestedSyntax, `sug-f-${i}`, suggestedSyntax)}
                                  title={`Raw ${formatted} matches local variable "${suggested.name}" — click to copy`}
                                >
                                  <span>{suggestedSyntax}</span>
                                  {copiedKey === `sug-f-${i}` ? <Check size={10} /> : <Copy size={10} />}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {layer.strokes?.map((s, i) => {
                        const varSyntax = s.token ? formatVariableSyntax(s.token, codeTarget, 'border') : null;
                        const boundToken = s.token ? findTokenByRef(s.token, bundle.tokens) : null;
                        const suggested = !s.token ? findSuggestedToken(s.color, bundle.tokens, activeMode) : null;
                        const suggestedSyntax = suggested
                          ? formatVariableSyntax(suggested.name, codeTarget, 'border')
                          : null;
                        return (
                          <div key={`s-${i}`} className="swatch-row-group">
                            <div className="flat-swatch-row">
                              <span className="swatch-sq" style={{ background: s.color }} />
                              <div className="swatch-text">
                                {varSyntax ? (
                                  <button
                                    className="var-link-btn mono"
                                    onClick={() => onOpenVariablesTable(boundToken?.name || s.token?.replace(/^--/, ''))}
                                    title="Inspect variable details & modes"
                                  >
                                    {varSyntax}
                                  </button>
                                ) : (
                                  <span className="swatch-primary mono">{formatColorValue(s.color, colorFmt)}</span>
                                )}
                                <span className="swatch-sec mono">Border {s.width}px</span>
                              </div>
                              <button
                                className="quiet-icon-btn row-copy"
                                onClick={() => copyText(varSyntax || formatColorValue(s.color, colorFmt), `s-${i}`, 'border color')}
                                title="Copy"
                              >
                                {copiedKey === `s-${i}` ? <Check size={12} /> : <Copy size={12} />}
                              </button>
                            </div>
                            {suggested && suggestedSyntax && (
                              <div className="suggested-var-row">
                                <span className="suggested-var-tag">Suggested</span>
                                <button
                                  className="suggested-var-chip mono"
                                  onClick={() => copyText(suggestedSyntax, `sug-s-${i}`, suggestedSyntax)}
                                  title={`Raw border matches "${suggested.name}" — click to copy`}
                                >
                                  <span>{suggestedSyntax}</span>
                                  {copiedKey === `sug-s-${i}` ? <Check size={10} /> : <Copy size={10} />}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {layer.effects?.map((e, i) => (
                        <div key={`e-${i}`} className="flat-swatch-row">
                          <span className="swatch-sq shadow-sq" />
                          <div className="swatch-text">
                            <span className="swatch-primary">Drop shadow</span>
                            <span className="swatch-sec mono">{e.x || 0} {e.y || 0} {e.blur}px</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* Canvas Annotations for Selected Layer (Collapsible Figma Section) */}
            <div className={`insp-block ${!secOpen.annotations ? 'is-collapsed' : ''}`}>
              <div className="block-head insp-acc-head">
                <button
                  type="button"
                  className="insp-acc-btn"
                  onClick={() => toggleSec('annotations')}
                  aria-expanded={secOpen.annotations}
                >
                  <span className="insp-acc-chev">
                    {secOpen.annotations ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                  <span className="block-title">Annotations</span>
                  <span className="insp-acc-count mono">
                    {layerAnnotations.length > 0 ? layerAnnotations.length : allAnnotations.length}
                  </span>
                </button>
                <span className="block-sub mono">
                  {layerAnnotations.length > 0 ? 'on layer' : 'screen'}
                </span>
              </div>

              {secOpen.annotations && (
                <>
                  {bundle.source === 'cloud-link' && (
                    <div className="insp-local-note" role="note">
                      <Info size={11} />
                      <span>
                        This is a shared copy, so your annotations stay on this device — only status and comments
                        travel. Send the <b>.devready.json</b> export back to the designer, or ask for a team
                        workspace link to edit one file together.
                      </span>
                    </div>
                  )}
                  {layerAnnotations.length > 0 && (
                    <div className="ann-list">
                      {layerAnnotations.map(ann => (
                        <div key={ann.id} className="ann-row">
                          <span className={`ann-tag cat-${ann.category}`}>{ann.category}</span>
                          <span className="ann-row-text">{ann.text}</span>
                          <button
                            className="quiet-icon-btn ann-del"
                            onClick={() => removeAnnotation(ann.id)}
                            title="Remove annotation"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="ann-cat-pills">
                    {(['dev', 'a11y', 'interaction', 'content'] as AnnotationCategory[]).map(cat => (
                      <button
                        key={cat}
                        type="button"
                        className={`ann-cat-pill cat-${cat} ${newAnnCat === cat ? 'active' : ''}`}
                        onClick={() => setNewAnnCat(cat)}
                      >
                        {cat === 'a11y' ? 'A11y' : cat[0].toUpperCase() + cat.slice(1)}
                      </button>
                    ))}
                  </div>
                  <form className="chk-add-form" onSubmit={addAnnotation}>
                    <input
                      type="text"
                      placeholder={`Annotate ${layer.name}…`}
                      value={newAnnText}
                      onChange={e => setNewAnnText(e.target.value)}
                    />
                    <button type="submit" className="quiet-icon-btn" title="Pin annotation" disabled={!newAnnText.trim()}>
                      <Plus size={12} />
                    </button>
                  </form>

                  {otherAnnotations.length > 0 && (
                    <div className="ann-others">
                      <div className="ann-others-label">Other pinned specs</div>
                      {otherAnnotations.map(ann => (
                        <button
                          key={ann.id}
                          className="ann-other-row"
                          onClick={() => onSelectLayer(ann.layerId)}
                          title="Jump to annotated layer"
                        >
                          <span className={`ann-dot cat-${ann.category}`} />
                          <span className="ann-other-txt">{ann.text}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Dev Resources (GitHub · Linear · Jira · Storybook) */}
            <div className={`insp-block ${!secOpen.resources && !showAddRes ? 'is-collapsed' : ''}`}>
              <div className="block-head insp-acc-head">
                <button
                  type="button"
                  className="insp-acc-btn"
                  onClick={() => toggleSec('resources')}
                  aria-expanded={secOpen.resources || showAddRes}
                >
                  <span className="insp-acc-chev">
                    {secOpen.resources || showAddRes ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                  <span className="block-title">Dev resources</span>
                  {visibleResources.length > 0 && (
                    <span className="insp-acc-count mono">{visibleResources.length}</span>
                  )}
                </button>
                <button
                  className="text-action"
                  onClick={() => {
                    const next = !showAddRes;
                    setShowAddRes(next);
                    if (next) setSecOpen(prev => ({ ...prev, resources: true }));
                  }}
                >
                  {showAddRes ? 'Cancel' : '+ Add link'}
                </button>
              </div>

              {(secOpen.resources || showAddRes) && (
                <>
                  {visibleResources.length > 0 ? (
                    <div className="res-list">
                      {visibleResources.map(res => (
                        <div key={res.id} className="res-row">
                          <a
                            href={res.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="res-link"
                            title={res.url}
                          >
                            <span className={`res-ic kind-${res.kind}`}>
                              <ResourceIcon kind={res.kind} />
                            </span>
                            <span className="res-text">
                              <span className="res-label">{res.label}</span>
                              <span className="res-meta">
                                {res.kind} · {res.layerId ? 'layer' : 'screen'}
                              </span>
                            </span>
                            <ExternalLink size={11} className="res-ext" />
                          </a>
                          <button
                            className="quiet-icon-btn ann-del"
                            onClick={() => removeResource(res.id)}
                            title="Remove link"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    !showAddRes && (
                      <div className="quiet-empty">
                        Link GitHub files, Storybook stories, or Linear/Jira tickets.
                      </div>
                    )
                  )}

                  {showAddRes && (
                    <form className="res-add-form" onSubmit={addResource}>
                      <input
                        type="text"
                        className="fig-input"
                        placeholder="Paste GitHub, Storybook, or Linear URL…"
                        value={newResUrl}
                        onChange={e => setNewResUrl(e.target.value)}
                        autoFocus
                      />
                      <input
                        type="text"
                        className="fig-input"
                        placeholder="Label (optional)"
                        value={newResLabel}
                        onChange={e => setNewResLabel(e.target.value)}
                      />
                      <div className="res-add-foot">
                        <div className="seg-inline">
                          <button
                            type="button"
                            className={newResScope === 'layer' ? 'active' : ''}
                            onClick={() => setNewResScope('layer')}
                          >
                            This layer
                          </button>
                          <button
                            type="button"
                            className={newResScope === 'screen' ? 'active' : ''}
                            onClick={() => setNewResScope('screen')}
                          >
                            Screen
                          </button>
                        </div>
                        <button type="submit" className="fig-btn-primary sm" disabled={!newResUrl.trim()}>
                          Save
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>

            {/* Interactive Dev Checklist */}
            <div className={`insp-block ${!secOpen.checklist ? 'is-collapsed' : ''}`}>
              <div className="block-head insp-acc-head">
                <button
                  type="button"
                  className="insp-acc-btn"
                  onClick={() => toggleSec('checklist')}
                  aria-expanded={secOpen.checklist}
                >
                  <span className="insp-acc-chev">
                    {secOpen.checklist ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                  </span>
                  <span className="block-title">Dev checklist</span>
                </button>
                <span className="insp-acc-count mono">
                  {checklist.filter(c => c.done).length}/{checklist.length}
                </span>
              </div>
              {secOpen.checklist && (
                <>
                  {bundle.notes && <p className="quiet-note">{bundle.notes}</p>}
                  <div className="checklist-list">
                    {checklist.map(item => (
                      <label key={item.id} className={`chk-row ${item.done ? 'done' : ''}`}>
                        <input
                          type="checkbox"
                          checked={item.done}
                          onChange={() => toggleChecklistItem(item.id)}
                        />
                        <span>{item.text}</span>
                      </label>
                    ))}
                  </div>
                  <form className="chk-add-form" onSubmit={addChecklistItem}>
                    <input
                      type="text"
                      placeholder="Add dev task…"
                      value={newTask}
                      onChange={e => setNewTask(e.target.value)}
                    />
                    <button type="submit" className="quiet-icon-btn" title="Add task" disabled={!newTask.trim()}>
                      <Plus size={12} />
                    </button>
                  </form>
                </>
              )}
            </div>

            {/* Shared Team Sync Comments (Milestone 4B) */}
            {onAddTeamComment && (
              <div className={`insp-block ${!secOpen.comments ? 'is-collapsed' : ''}`}>
                <div className="block-head insp-acc-head">
                  <button
                    type="button"
                    className="insp-acc-btn"
                    onClick={() => toggleSec('comments')}
                    aria-expanded={secOpen.comments}
                  >
                    <span className="insp-acc-chev">
                      {secOpen.comments ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    </span>
                    <span className="block-title inline-ic">
                      <MessageSquare size={11} />
                      <span>Team comments</span>
                    </span>
                    {(teamSync?.comments?.length || 0) > 0 && (
                      <span className="insp-acc-count mono">
                        {teamSync!.comments.filter(c => !c.resolved).length}/{teamSync!.comments.length}
                      </span>
                    )}
                  </button>
                  <div className="sync-head-right">
                    {teamSyncLive && (
                      <span className="sync-live-pill" title="Live status & comments synced on this shared link">
                        <span className="sync-live-dot" />
                        <span>Live</span>
                      </span>
                    )}
                    {onRefreshTeamSync && (
                      <button
                        type="button"
                        className="quiet-icon-btn"
                        onClick={() => onRefreshTeamSync()}
                        title="Refresh team status & comments"
                      >
                        <RefreshCw size={11} />
                      </button>
                    )}
                  </div>
                </div>
                {secOpen.comments && (
                  <div className="team-sync-body">
                    {teamSync?.syncNotice && (
                      <div className="team-sync-notice" role="status">
                        <span>{teamSync.syncNotice}</span>
                        {onRefreshTeamSync && (
                          <button type="button" onClick={() => onRefreshTeamSync()}>
                            Retry
                          </button>
                        )}
                      </div>
                    )}
                    <div className="team-author-row">
                      <span className="team-author-lbl">Posting as</span>
                      <input
                        type="text"
                        className="team-author-input"
                        placeholder="Your name (e.g. Alex)"
                        value={teamAuthor}
                        onChange={e => onTeamAuthorChange?.(e.target.value)}
                        maxLength={40}
                      />
                    </div>

                    <form className="team-cmt-form" onSubmit={handleSubmitTeamComment}>
                      <input
                        type="text"
                        className="fig-input"
                        placeholder={pinCommentLayer ? `Comment on "${layer.name}"…` : 'Comment on this screen…'}
                        value={newCommentText}
                        onChange={e => setNewCommentText(e.target.value)}
                        disabled={postingComment}
                      />
                      <div className="team-cmt-foot">
                        <label className="team-pin-toggle">
                          <input
                            type="checkbox"
                            checked={pinCommentLayer}
                            onChange={e => setPinCommentLayer(e.target.checked)}
                          />
                          <span>Pin to layer</span>
                        </label>
                        <button
                          type="submit"
                          className="fig-btn-primary sm"
                          disabled={!newCommentText.trim() || postingComment}
                        >
                          {postingComment ? 'Posting…' : 'Post'}
                        </button>
                      </div>
                    </form>

                    {(teamSync?.comments?.length || 0) > 0 ? (
                      <div className="team-cmt-list">
                        {teamSync!.comments.map(c => (
                          <div key={c.id} className={`team-cmt-card ${c.resolved ? 'is-resolved' : ''}`}>
                            <div className="team-cmt-meta">
                              <span className="team-cmt-author">{c.author}</span>
                              <span className="team-cmt-time mono">
                                {new Date(c.createdAt).toLocaleTimeString(undefined, {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                              <div className="team-cmt-actions">
                                {onToggleResolveTeamComment && (
                                  <button
                                    type="button"
                                    className={`quiet-icon-btn ${c.resolved ? 'ic-ok' : ''}`}
                                    onClick={() => onToggleResolveTeamComment(c.id)}
                                    title={c.resolved ? 'Reopen comment' : 'Mark resolved'}
                                  >
                                    <CheckCircle2 size={11} />
                                  </button>
                                )}
                                {onDeleteTeamComment && (
                                  <button
                                    type="button"
                                    className="quiet-icon-btn"
                                    onClick={() => onDeleteTeamComment(c.id)}
                                    title="Delete comment"
                                  >
                                    <Trash2 size={10} />
                                  </button>
                                )}
                              </div>
                            </div>
                            {c.layerId && (
                              <button
                                type="button"
                                className="team-cmt-layer-pill"
                                onClick={() => onSelectLayer(c.layerId!)}
                                title="Select pinned layer"
                              >
                                # {c.layerName || c.layerId}
                              </button>
                            )}
                            <div className="team-cmt-text">{c.text}</div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="quiet-empty">
                        No team comments yet. Status &amp; comments sync live across shared links.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Screen Version History */}
            {(bundle.history?.length || 0) > 0 && (
              <div className={`insp-block ${!secOpen.history ? 'is-collapsed' : ''}`}>
                <div className="block-head insp-acc-head">
                  <button
                    type="button"
                    className="insp-acc-btn"
                    onClick={() => toggleSec('history')}
                    aria-expanded={secOpen.history}
                  >
                    <span className="insp-acc-chev">
                      {secOpen.history ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    </span>
                    <span className="block-title inline-ic">
                      <History size={11} />
                      <span>Version history</span>
                    </span>
                    <span className="insp-acc-count mono">{bundle.history!.length}</span>
                  </button>
                  <div className="hist-head-actions">
                    {bundle.history!.some(
                      (h, idx) => Boolean(h.rootSnapshot) && !(idx === 0 && h.rootSnapshot === bundle.root)
                    ) && (
                      <button
                        className="text-action"
                        onClick={() => onOpenCompareChanges()}
                      >
                        Compare
                      </button>
                    )}
                  </div>
                </div>
                {secOpen.history && (
                  <div className="hist-list">
                    {bundle.history!.slice(0, 6).map((item, idx) => {
                      const canCompare = Boolean(item.rootSnapshot) && !(idx === 0 && item.rootSnapshot === bundle.root);
                      return (
                        <div key={item.id} className="hist-row">
                          <span className={`hist-dot st-${item.status || 'note'}`} />
                          <div className="hist-body">
                            <div className="hist-summary">{item.summary}</div>
                            <div className="hist-meta-line">
                              <span className="hist-time mono">
                                {new Date(item.timestamp).toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric'
                                })}{' '}
                                ·{' '}
                                {new Date(item.timestamp).toLocaleTimeString(undefined, {
                                  hour: '2-digit',
                                  minute: '2-digit'
                                })}
                              </span>
                              {canCompare && (
                                <button
                                  className="hist-cmp-btn"
                                  onClick={() => onOpenCompareChanges(item.id)}
                                  title="Compare this version to latest"
                                >
                                  Compare
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {/* ================= CODE TAB ================= */}
        {tab === 'code' && (
          <div className="insp-block borderless">
            {compKey && (
              <div className="cc-banner">
                {connectedEntry ? (
                  <>
                    <div className="seg-inline">
                      <button
                        className={codeSourceMode === 'connect' ? 'active' : ''}
                        onClick={() => setCodeSourceMode('connect')}
                      >
                        Code Connect
                      </button>
                      <button
                        className={codeSourceMode === 'auto' ? 'active' : ''}
                        onClick={() => setCodeSourceMode('auto')}
                      >
                        Auto-generated
                      </button>
                    </div>
                    <button className="text-action" onClick={() => setShowConnectModal(true)}>
                      Edit
                    </button>
                  </>
                ) : (
                  <>
                    <span className="cc-banner-hint">Component: {compKey}</span>
                    <button className="text-action" onClick={() => setShowConnectModal(true)}>
                      + Connect to codebase
                    </button>
                  </>
                )}
              </div>
            )}

            {preflight && <PreflightPanel report={preflight} scope={preflightScope} />}

            <div className="code-top-controls">
              <PopoverSelect
                value={codeTarget}
                options={targetOptions}
                onChange={setCodeTarget}
                className="flex-1"
                ariaLabel="Code language"
              />
              {MOBILE_CODE_TARGETS.has(codeTarget) ? null : (
                <div className="seg-inline" role="group" aria-label="Generated code sizing">
                  <button
                    type="button"
                    className={!responsiveCode ? 'active' : ''}
                    onClick={() => {
                      setResponsiveCode(false);
                      saveCodegenResponsive(false);
                    }}
                    title="Fixed: every box keeps the artboard's px size — pixel-exact against the design"
                  >
                    Fixed
                  </button>
                  <button
                    type="button"
                    className={responsiveCode ? 'active' : ''}
                    onClick={() => {
                      setResponsiveCode(true);
                      saveCodegenResponsive(true);
                    }}
                    title="Responsive: width:100% + max-width, wrapping rows, min-height and clamp() type — fluid values, no breakpoint blocks to keep in sync. A frame whose children overlap in two dimensions keeps its geometry, and the stylesheet says why."
                  >
                    Responsive
                  </button>
                </div>
              )}
              <button
                className="quiet-icon-btn"
                onClick={() => setShowPlayground(true)}
                title="Live Interactive Code Preview (Design ↔ Rendered Code)"
              >
                <Play size={13} />
              </button>
              <button
                className="quiet-icon-btn"
                onClick={() => copyText(activeCodeText, 'gen-code', connectedEntry && codeSourceMode === 'connect' ? 'Code Connect snippet' : 'code')}
                title="Copy code"
              >
                {copiedKey === 'gen-code' ? <Check size={13} /> : <Copy size={13} />}
              </button>
              <button className="quiet-icon-btn" onClick={handleDownloadCodeFile} title="Download file">
                <Download size={13} />
              </button>
              <button
                className="quiet-icon-btn"
                onClick={handleDownloadProjectZip}
                disabled={exportingStarter}
                title="Download 1-Click Dev Starter Pack (.zip)"
              >
                {exportingStarter ? <Loader2 size={13} className="spin" /> : <Archive size={13} />}
              </button>
            </div>

            {/* AI / MCP Context Strip (Cursor · Claude Code · Codex) */}
            <div className="ai-mcp-bar">
              <div className="ai-mcp-top">
                <span className="ai-mcp-label">
                  <Sparkles size={11} />
                  <span>AI / MCP Context</span>
                </span>
                <div className="seg-inline">
                  <button
                    className={aiScope === 'layer' ? 'active' : ''}
                    onClick={() => setAiScope('layer')}
                    title="Export context for selected layer"
                  >
                    Layer
                  </button>
                  <button
                    className={aiScope === 'screen' ? 'active' : ''}
                    onClick={() => setAiScope('screen')}
                    title="Export context for entire screen"
                  >
                    Screen
                  </button>
                </div>
              </div>
              <div className="ai-mcp-actions">
                <button
                  className="ai-mcp-btn primary"
                  onClick={() =>
                    copyText(
                      buildAiPrompt(bundle, layer, unit, codeTarget, aiScope, sizingMode.responsive),
                      'ai-prompt',
                      `AI prompt (${aiScope})`
                    )
                  }
                  title="Copy structured Markdown design context for Cursor, Claude Code, or Codex — specs, tokens, a11y, and the conversion pre-flight, so the agent is told which values not to guess at"
                >
                  {copiedKey === 'ai-prompt' ? <Check size={11} /> : <FileCode2 size={11} />}
                  <span>{copiedKey === 'ai-prompt' ? 'Copied prompt' : 'Copy for AI'}</span>
                </button>
                <button
                  className="ai-mcp-btn"
                  onClick={() =>
                    copyText(
                      buildMcpJson(bundle, layer, unit, aiScope, sizingMode.responsive),
                      'ai-mcp-json',
                      `MCP JSON (${aiScope})`
                    )
                  }
                  title="Copy structured MCP JSON context, including the conversion pre-flight (get_design_context forwards it when you ask for the whole screen)"
                >
                  {copiedKey === 'ai-mcp-json' ? <Check size={11} /> : <FileJson size={11} />}
                  <span>{copiedKey === 'ai-mcp-json' ? 'Copied JSON' : 'MCP JSON'}</span>
                </button>
              </div>

              {/* Milestone 4A: Live Streamable HTTP MCP Endpoint (/api/mcp) */}
              <div className="live-mcp-box">
                {!liveMcp ? (
                  <button
                    type="button"
                    className="live-mcp-publish-btn"
                    onClick={handlePublishLiveMcp}
                    disabled={publishingMcp}
                    title="Publish a live read-only MCP URL for Cursor, Claude Code, and Windsurf"
                  >
                    {publishingMcp ? <Loader2 size={11} className="spin" /> : <Radio size={11} />}
                    <span>{publishingMcp ? 'Publishing Live MCP…' : 'Create Live MCP URL'}</span>
                  </button>
                ) : (
                  <div className="live-mcp-active">
                    <div className="live-mcp-head">
                      <span className="live-mcp-badge">
                        <span className="sync-live-dot" />
                        <span>Live MCP Endpoint</span>
                      </span>
                      <div className="live-mcp-head-actions">
                        <button
                          type="button"
                          className="live-mcp-rotate"
                          onClick={handleRotateLiveMcp}
                          disabled={rotatingMcp || revokingMcp}
                          title="Rotate capability URL immediately (invalidates previous URL)"
                        >
                          <RefreshCw size={9} className={rotatingMcp ? 'spin' : ''} />
                          <span>{rotatingMcp ? 'Rotating…' : 'Rotate'}</span>
                        </button>
                        <button
                          type="button"
                          className="live-mcp-revoke"
                          onClick={handleRevokeLiveMcp}
                          disabled={revokingMcp || rotatingMcp}
                          title="Revoke live MCP access immediately"
                        >
                          {revokingMcp ? 'Revoking…' : 'Revoke'}
                        </button>
                      </div>
                    </div>
                    <div className="live-mcp-url-row">
                      <input
                        type="text"
                        readOnly
                        value={liveMcp.endpoint}
                        className="live-mcp-input mono"
                        onFocus={e => e.currentTarget.select()}
                        aria-label="Live MCP endpoint URL"
                      />
                      <button
                        type="button"
                        className="quiet-icon-btn"
                        onClick={() => copyText(liveMcp.endpoint, 'live-mcp-url', 'Live MCP URL')}
                        title="Copy MCP URL"
                      >
                        {copiedKey === 'live-mcp-url' ? <Check size={11} /> : <Copy size={11} />}
                      </button>
                    </div>
                    <div className="live-mcp-snippets">
                      <button
                        type="button"
                        className="asset-act-btn"
                        onClick={() =>
                          copyText(
                            buildCursorMcpConfig(liveMcp.endpoint, bundle.name),
                            'mcp-cursor-cfg',
                            'Cursor .cursor/mcp.json'
                          )
                        }
                        title="Copy .cursor/mcp.json configuration"
                      >
                        {copiedKey === 'mcp-cursor-cfg' ? <Check size={10} /> : <Copy size={10} />}
                        <span>Cursor mcp.json</span>
                      </button>
                      <button
                        type="button"
                        className="asset-act-btn"
                        onClick={() =>
                          copyText(
                            buildClaudeCodeMcpCommand(liveMcp.endpoint, bundle.name),
                            'mcp-claude-cmd',
                            'Claude Code CLI command'
                          )
                        }
                        title="Copy Claude Code MCP CLI command"
                      >
                        {copiedKey === 'mcp-claude-cmd' ? <Check size={10} /> : <Terminal size={10} />}
                        <span>Claude CLI</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="code-well full">
              <SyntaxCode code={activeCodeText} showLineNumbers />
            </div>
          </div>
        )}

        {/* ================= TOKENS TAB ================= */}
        {tab === 'tokens' && (
          <>
            <div className="insp-block">
              <div className="block-head">
                <span className="block-title">Variables</span>
                <span className="block-sub mono">{bundle.tokens.length}</span>
              </div>
              <div className="vars-quick-actions">
                <button
                  className="open-vars-table-btn"
                  onClick={() => onOpenVariablesTable()}
                >
                  <Table2 size={13} />
                  <span>Variables table</span>
                </button>
                <button
                  className="open-vars-table-btn is-accent"
                  onClick={handleDownloadTokenPackZip}
                  title="Download W3C DTCG JSON, CSS, Tailwind v4, SCSS, TypeScript, iOS SwiftUI, Android XML & Compose (.zip)"
                >
                  <Archive size={13} />
                  <span>Token Pack (.zip)</span>
                </button>
              </div>
            </div>

            {bundle.tokenModes && bundle.tokenModes.length > 0 && (
              <div className="insp-block">
                <div className="block-head">
                  <span className="block-title">Variable mode</span>
                  <div className="seg-inline">
                    {bundle.tokenModes.map(m => (
                      <button
                        key={m}
                        className={activeMode === m ? 'active' : ''}
                        onClick={() => onModeChange(m)}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="insp-block">
              <div className="block-head">
                <span className="block-title">Code syntax</span>
                <span className="block-sub mono">
                  {codeTarget}
                  {sizingMode.responsive ? ' · fluid' : ''}
                </span>
              </div>
              <div className="flat-list">
                {bundle.tokens.map(t => {
                  const resolved = (activeMode && t.modes?.[activeMode]) || t.value;
                  const syntax = formatVariableSyntax(t.name, codeTarget, t.category === 'color' ? 'bg' : 'raw');
                  return (
                    <button
                      key={t.name}
                      className="flat-swatch-row clickable"
                      onClick={() => copyText(syntax, `tk-${t.name}`, syntax)}
                      title={`Click to copy ${syntax}`}
                    >
                      {t.category === 'color' ? (
                        <span className="swatch-sq" style={{ background: resolved }} />
                      ) : (
                        <span className="tok-kind mono">{t.category.slice(0, 3)}</span>
                      )}
                      <span className="tok-name mono">{syntax}</span>
                      <span className="tok-val mono">{resolved}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="insp-block">
              <div className="block-head">
                <PopoverSelect<MultiTokenFormat>
                  compact
                  ariaLabel="Token export format"
                  value={tokenFmt}
                  onChange={setTokenFmt}
                  options={TOKEN_EXPORT_FORMATS.map(f => ({ value: f.id, label: f.label }))}
                />
                <div className="tok-export-btns">
                  <button
                    className="quiet-icon-btn"
                    onClick={handleDownloadSingleTokenFile}
                    title="Download current token file"
                  >
                    <Download size={12} />
                  </button>
                  <button
                    className="text-action"
                    onClick={() => copyText(tokensOutput, 'tok-all', 'tokens')}
                  >
                    {copiedKey === 'tok-all' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
              <div className="code-well compact">
                <SyntaxCode code={tokensOutput} showLineNumbers={false} />
              </div>
            </div>
          </>
        )}

        {/* ================= ASSETS TAB (Pro Asset Exporter + 1-Click Dev Starter Pack) ================= */}
        {tab === 'assets' && (
          <>
            {/* 1-Click Dev Starter Pack .zip */}
            <div className="insp-block">
              <div className="starter-pack-card">
                <div className="starter-pack-head">
                  <div className="starter-pack-icon">
                    <Package size={14} />
                  </div>
                  <div className="starter-pack-copy">
                    <div className="starter-pack-title">Dev Starter Pack (.zip)</div>
                    <div className="starter-pack-sub">
                      Drop-in bundle ready for Vite, Next.js, or React
                    </div>
                  </div>
                </div>
                <div className="starter-pack-pills mono">
                  <span>tokens.css</span>
                  <span>tailwind.theme.css</span>
                  <span>{toPascalComponentName(bundle.name, 'Screen')}.tsx</span>
                  {screenAssets.some(a => a.svg) && <span>icons/*.tsx</span>}
                  <span>HANDOFF.md</span>
                </div>
                <button
                  type="button"
                  className="starter-pack-btn"
                  onClick={handleDownloadProjectZip}
                  disabled={exportingStarter}
                >
                  {exportingStarter ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  <span>{exportingStarter ? 'Packaging starter pack…' : 'Download Starter Pack .zip'}</span>
                </button>
              </div>
            </div>

            {/* Pro Asset Exporter */}
            <div className="insp-block borderless">
              <div className="block-head">
                <span className="block-title">Assets ({screenAssets.length})</span>
                <div className="asset-head-controls">
                  <div className="seg-inline" role="group" aria-label="Raster export format">
                    {(['png', 'webp', 'jpeg', 'avif'] as const).map(f => {
                      const supported = f === 'png' || canEncodeRasterFormat(f);
                      return (
                        <button
                          key={f}
                          type="button"
                          className={rasterFormats.includes(f) ? 'active' : ''}
                          onClick={() => toggleRasterFormat(f)}
                          disabled={!supported}
                          title={
                            supported
                              ? `Include ${f.toUpperCase()} in the asset exports` +
                                (f === 'jpeg' ? ' — no alpha, so vector icons are refused' : '')
                              : `This browser cannot encode ${f.toUpperCase()}: canvas returns PNG bytes for an unknown type, so a .${f} file would be a mislabelled PNG`
                          }
                          aria-pressed={rasterFormats.includes(f)}
                        >
                          {f.toUpperCase()}
                        </button>
                      );
                    })}
                  </div>
                  <div className="seg-inline" role="group" aria-label="Raster export densities">
                    {([1, 2, 3] as const).map(s => {
                      const on = pngScales.includes(s);
                      return (
                        <button
                          key={s}
                          type="button"
                          className={on ? 'active' : ''}
                          onClick={() => toggleScale(s)}
                          // The last density cannot be switched off: a ZIP with no density holds no rasters at all,
                          // and a control that silently empties the archive is worse than one that refuses.
                          disabled={on && pngScales.length === 1}
                          title={
                            on && pngScales.length === 1
                              ? `${s}× is the only density left — turn another one on before switching this off`
                              : `Include ${s}× rasters in the exports (${pngScales.join('\u00d7/')}\u00d7 selected)`
                          }
                          aria-pressed={on}
                        >
                          {s}×
                        </button>
                      );
                    })}
                  </div>
                  {screenAssets.length > 0 && (
                    <button
                      type="button"
                      className="text-action"
                      onClick={handleDownloadAssetsZip}
                      disabled={exportingAssetsZip}
                      title={`Download all SVGs, React TSX icons & ${scaleLabel} ${rasterLabel} as ZIP`}
                    >
                      {exportingAssetsZip ? 'Packing…' : 'All .zip'}
                    </button>
                  )}
                </div>
              </div>

              {(lastRaster || mislabelledAssets.length > 0) && (
                <p className="asset-format-note">
                  {mislabelledAssets.length > 0 && (
                    <>
                      {mislabelledAssets.length} asset{mislabelledAssets.length === 1 ? '' : 's'} arrive
                      {mislabelledAssets.length === 1 ? 's' : ''} as{' '}
                      <strong>{[...new Set(mislabelledAssets.map(a => String(a.sourceFormat).toUpperCase()))].join(', ')}</strong>{' '}
                      though the design tool declared PNG — the ZIP ships the original bytes instead of re-encoding
                      a lossy photo into PNG.{' '}
                    </>
                  )}
                  {lastRaster &&
                    (lastRaster.ran
                      ? `Last ZIP: ${lastRaster.files.length} raster file(s) at ${lastRaster.scales.join('/')}× in ${
                          lastRaster.formats.join('/').toUpperCase() || '—'
                        }` +
                        (lastRaster.skipped.length ? `; ${lastRaster.skipped.length} skipped (see MANIFEST.md)` : '') +
                        (lastRaster.failed.length ? `; ${lastRaster.failed.length} failed` : '')
                      : 'Last ZIP carried no rasters: this browser has no canvas to encode with.')}
                </p>
              )}

              {screenAssets.length > 0 ? (
                <div className="asset-pro-list">
                  {screenAssets.map(a => {
                    const compName = toPascalComponentName(a.name, 'IconAsset');
                    const isPngBusy = exportingPngId === a.id;
                    return (
                      <div key={a.id} className="asset-pro-card">
                        <div className="asset-pro-top">
                          <div className="asset-pro-prev">
                            {a.svg ? (
                              <div className="asset-pro-svg" dangerouslySetInnerHTML={{ __html: sanitizeSvg(a.svg) || '' }} />
                            ) : a.dataUrl ? (
                              <img src={a.dataUrl} alt={a.name} />
                            ) : (
                              <ImageIcon size={12} />
                            )}
                          </div>
                          <div className="asset-pro-meta">
                            <div className="asset-pro-name" title={`${a.name}.${a.format.toLowerCase()}`}>
                              {a.name}
                            </div>
                            <div className="asset-pro-dim mono">
                              {a.width}×{a.height}px · {a.format}
                              {a.svg ? ` · <${compName} />` : ''}
                            </div>
                          </div>
                        </div>

                        <div className="asset-pro-actions">
                          {a.svg && (
                            <button
                              type="button"
                              className="asset-act-btn primary"
                              onClick={() =>
                                copyText(svgToReactTsx(a.svg!, a.name), `tsx-${a.id}`, `${compName}.tsx`)
                              }
                              title={`Copy React TypeScript component <${compName} />`}
                            >
                              {copiedKey === `tsx-${a.id}` ? <Check size={10} /> : <FileCode2 size={10} />}
                              <span>{copiedKey === `tsx-${a.id}` ? 'Copied' : 'React TSX'}</span>
                            </button>
                          )}
                          {a.svg && (
                            <button
                              type="button"
                              className="asset-act-btn"
                              onClick={() => copyText(a.svg!, `svg-${a.id}`, `${a.name}.svg`)}
                              title="Copy clean SVG markup"
                            >
                              {copiedKey === `svg-${a.id}` ? <Check size={10} /> : <Copy size={10} />}
                              <span>SVG</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="asset-act-btn"
                            disabled={isPngBusy}
                            onClick={() => handleExportAssetPng(a)}
                            title={`Render & download ${a.name} at ${primaryScale}× (${primaryRaster.toUpperCase()}) — ${a.width * primaryScale}×${a.height * primaryScale}px, or the source's own pixels if it holds fewer`}
                          >
                            {isPngBusy ? <Loader2 size={10} className="spin" /> : <Download size={10} />}
                            <span>{primaryScale}× {primaryRaster.toUpperCase()}</span>
                          </button>
                          {a.svg && (
                            <button
                              type="button"
                              className="quiet-icon-btn asset-dl-svg"
                              onClick={() => {
                                downloadBlob(new Blob([a.svg!], { type: 'image/svg+xml;charset=utf-8' }), `${a.name}.svg`);
                                onNotify(`Downloaded ${a.name}.svg`);
                              }}
                              title={`Download ${a.name}.svg`}
                              aria-label={`Download ${a.name}.svg`}
                            >
                              <Download size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="quiet-empty">
                  No vector or image assets detected in this screen. Use the Starter Pack above to export tokens, React TSX, and HANDOFF.md.
                </div>
              )}
            </div>
          </>
        )}

        {/* ================= A11Y TAB ================= */}
        {tab === 'a11y' && (
          <div className="insp-block borderless">
            <div className="block-head">
              <span className="block-title">Accessibility</span>
              <span className="block-sub mono">{a11yIssues} issues</span>
            </div>
            <div className="a11y-flat-list">
              {a11yFindings.map(f => (
                <button
                  key={f.id}
                  className="a11y-flat-row"
                  onClick={() => onSelectLayer(f.layerId)}
                >
                  {f.severity === 'error' ? (
                    <XCircle size={13} className="ic-err" />
                  ) : f.severity === 'warning' ? (
                    <AlertTriangle size={13} className="ic-warn" />
                  ) : (
                    <CheckCircle2 size={13} className="ic-ok" />
                  )}
                  <div className="a11y-row-body">
                    <div className="a11y-row-title">{f.title}</div>
                    <div className="a11y-row-layer">{f.layerName}</div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {showConnectModal &&
        compKey &&
        createPortal(
          <Suspense fallback={null}>
            <CodeConnectModal
              componentName={compKey}
              initial={connectedEntry}
              onSave={saveCodeConnect}
              onRemove={connectedEntry ? () => removeCodeConnect(compKey) : undefined}
              onClose={() => setShowConnectModal(false)}
            />
          </Suspense>,
          document.body
        )}

      {showPlayground &&
        createPortal(
          <Suspense fallback={null}>
            <ComponentPlaygroundModal
              bundle={bundle}
              layer={layer}
              componentName={compKey || layer.name}
              initialMode={activeMode}
              codeTarget={codeTarget}
              unit={unit}
              responsive={sizingMode.responsive}
              connectedEntry={connectedEntry}
              onClose={() => setShowPlayground(false)}
              onNotify={onNotify}
            />
          </Suspense>,
          document.body
        )}
    </aside>
  );
};
