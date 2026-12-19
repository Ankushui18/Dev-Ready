import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ClipboardPaste,
  Layers,
  PanelLeftOpen,
  RefreshCw,
  SlidersHorizontal,
  Upload,
  WifiOff,
  X
} from 'lucide-react';
import type {
  CanvasMeasurement,
  CanvasViewMode,
  ChecklistItem,
  CodeConnectEntry,
  DevReadyBundle,
  DevResource,
  InspectLayer,
  LayerAnnotation,
  ReviewAck,
  ScreenStatus,
  UnitMode
} from './types';
import { DEMO_SCREENS } from './data/demoScreens';
import { findLayerById, findParentMap } from './lib/measure';
import { computePageArtboardLayout } from './lib/pageLayout';
import { projectKeyOf, sameImportedScreen } from './lib/projects';
import {
  deleteScreen,
  hasWorkspaceHistory,
  loadTheme,
  markWorkspaceUsed,
  saveTheme,
  loadPinnedIds,
  loadRecentsMap,
  loadBootHint,
  loadInspectedLayer,
  loadViewPrefs,
  loadSavedScreens,
  saveBootHint,
  saveInspectedLayer,
  saveViewPrefs,
  saveScreen,
  togglePinScreen,
  touchRecentScreen
} from './lib/storage';
import { decodeClipboardOrJsonMany, decodeHashBundles, dropLocalPhotos, isPasteable, loadCloudShareLinks, workspaceJoinIdFromLink } from './lib/transfer';
import {
  bundleImageKey,
  fetchFigmaBundle,
  hydrateImageFills,
  imageLayersNeedingUrl,
  parseFigmaUrl,
  releaseFigmaQuotaHold
} from './lib/figmaApi';
import { consumeFigmaOAuthCallbackFromUrl, ensureFigmaSession } from './lib/figmaAuth';
import { isCanvasFocused, isControlTarget, isTextEntryTarget, readKeyboardNav, writeKeyboardNav } from './lib/keys';
import {
  addTeamComment,
  createStatusSyncGuard,
  deleteTeamComment,
  fetchTeamSync,
  getSavedAuthorName,
  makeSyncRoomId,
  saveAuthorName,
  syncScreenStatus,
  toggleResolveTeamComment,
  type TeamSyncState
} from './lib/teamSync';
import { buildAiPrompt, buildMcpJson } from './lib/aiContext';
import { fmtMod } from './lib/platform';
import { decideHandoffLanding, hasUserWork, pasteFailureNote, pickActiveScreen, withoutSampleDeck } from './lib/handoff';
import { registerFileLaunchHandler, usePwaState } from './lib/pwa';
import { bootInputFromUrl, decideBoot, mergeHydration, viewLocationHref, type BootDecision } from './lib/boot';
import { InspectCanvas, type PadSide } from './components/InspectCanvas';
import { LeftSidebar } from './components/LeftSidebar';
import { RightInspector } from './components/RightInspector';
import type { ImportTab } from './components/TransferModal';
import { WorkspaceHome } from './components/WorkspaceHome';
import { useTeamWorkspace } from './lib/useTeamWorkspace';

const TransferModal = lazy(() =>
  import('./components/TransferModal').then(m => ({ default: m.TransferModal }))
);
const ShareModal = lazy(() =>
  import('./components/ShareModal').then(m => ({ default: m.ShareModal }))
);
const TeamWorkspacePanel = lazy(() =>
  import('./components/TeamWorkspacePanel').then(m => ({ default: m.TeamWorkspacePanel }))
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then(m => ({ default: m.CommandPalette }))
);
const ShortcutsModal = lazy(() =>
  import('./components/ShortcutsModal').then(m => ({ default: m.ShortcutsModal }))
);
const CompareChangesModal = lazy(() =>
  import('./components/CompareChangesModal').then(m => ({ default: m.CompareChangesModal }))
);
const VariablesTableModal = lazy(() =>
  import('./components/VariablesTableModal').then(m => ({ default: m.VariablesTableModal }))
);
const ReadyForDevFeed = lazy(() =>
  import('./components/ReadyForDevFeed').then(m => ({ default: m.ReadyForDevFeed }))
);

function hasIncomingUrlBundle(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const url = new URL(window.location.href);
    if (/^\/s\/[A-Za-z0-9_-]{4,32}$/.test(url.pathname)) return true;
    if (url.searchParams.has('s')) return true;
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
    if (hashParams.has('b')) return true;
  } catch {
    return false;
  }
  return false;
}

/** Plugin builds whose payload the app understands without the "re-download" nag. */
const LATEST_PLUGIN_VERSIONS = ['2.2.0', '2.3.0', '2.4.0', '2.4.1', '2.4.2', '2.4.3', '2.4.4', '2.4.5', '2.4.6', '2.4.7', '2.4.8', '2.4.9', '2.4.10', '2.4.11'];

/**
 * The first-paint decision, computed once and shared by every useState initializer below. It is memoised
 * because a decision that changes between two initialisers is how a reload ends up on the dashboard with the
 * editor's canvas mounted, or vice versa. `loadBootHint` is synchronous localStorage on purpose: IndexedDB
 * has not answered yet, and the whole point is what to show *before* it does.
 */
let bootDecisionCache: BootDecision | null = null;
function bootDecision(): BootDecision {
  if (typeof window === 'undefined') return { view: 'home', screenId: null, veil: false, why: 'empty' };
  if (!bootDecisionCache) {
    try {
      bootDecisionCache = decideBoot(bootInputFromUrl(window.location.href, loadBootHint()));
    } catch {
      bootDecisionCache = { view: 'home', screenId: null, veil: false, why: 'empty' };
    }
  }
  return bootDecisionCache;
}

/**
 * What the workspace holds on the very first paint, before IndexedDB has answered.
 *
 * The sample deck is a first-run affordance, so it is seeded only for a browser that has never held work of
 * its own. "Never" has two proofs, and the second one exists for the upgrade: the mark below is new, so a
 * reader who deleted their files on an earlier build has no mark — but opening a screen of their own wrote an
 * entry into the recents mirror, and nothing prunes it. That map is therefore evidence of a workspace that
 * existed, and the first boot on this build turns it into the mark so every later one is exact.
 */
function initialScreens(): DevReadyBundle[] {
  if (!hasWorkspaceHistory()) {
    const demoIds = new Set(DEMO_SCREENS.map(d => d.id));
    if (Object.keys(loadRecentsMap()).some(id => typeof id === 'string' && !demoIds.has(id))) markWorkspaceUsed();
  }
  return hasWorkspaceHistory() ? [] : DEMO_SCREENS;
}

export const App: React.FC = () => {
  const [activeView, setActiveView] = useState<'home' | 'editor'>(() => bootDecision().view);
  const [hasVisitedEditor, setHasVisitedEditor] = useState<boolean>(() => bootDecision().view === 'editor');
  /** True until the stored workspace has been read: the sample design must not paint before that. */
  const [hydrating, setHydrating] = useState<boolean>(() => bootDecision().veil);
  const [recentsMap, setRecentsMap] = useState<Record<string, number>>(() => loadRecentsMap());
  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedIds());
  const [screens, setScreens] = useState<DevReadyBundle[]>(initialScreens);
  const pwa = usePwaState();
  const [offlineBannerDismissed, setOfflineBannerDismissed] = useState(false);

  useEffect(() => {
    if (pwa.isOnline) setOfflineBannerDismissed(false);
  }, [pwa.isOnline]);

  const [activeScreenId, setActiveScreenId] = useState<string>(
    () => bootDecision().screenId || (hasWorkspaceHistory() ? '' : DEMO_SCREENS[0].id)
  );
  // The sample deck's third child, which is only ever right on a first run: a reload used to drop the inspector
  // back to that constant, so the layer you were measuring was gone and the frame root was selected instead.
  const [selectedLayerId, setSelectedLayerId] = useState<string>(() => {
    const screen = bootDecision().screenId;
    return (screen && loadInspectedLayer(screen)) || DEMO_SCREENS[0].root.id;
  });
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null);
  const [highlightPadSide, setHighlightPadSide] = useState<PadSide>(null);
  const [unit, setUnit] = useState<UnitMode>(() => loadViewPrefs().unit);
  const [viewMode, setViewMode] = useState<CanvasViewMode>(() => loadViewPrefs().viewMode);
  const [canvasLayout, setCanvasLayout] = useState<'page' | 'focus'>(() => loadViewPrefs().canvasLayout);
  // Read from storage, not hardcoded: three controls can change the theme, and a user who picked light mode
  // and reloaded into a dark shell had effectively been told their choice was temporary.
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadTheme());
  useEffect(() => {
    saveTheme(theme);
  }, [theme]);
  const [mobileDrawer, setMobileDrawer] = useState<'none' | 'layers' | 'inspect'>('none');
  const [zoom, setZoom] = useState(0.82);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [animateTransform, setAnimateTransform] = useState(false);
  const [leftWidth, setLeftWidth] = useState(() => loadViewPrefs().leftWidth);
  const [rightWidth, setRightWidth] = useState(() => loadViewPrefs().rightWidth);
  const [showRulers, setShowRulers] = useState(() => loadViewPrefs().showRulers);
  const [showOutlines, setShowOutlines] = useState(() => loadViewPrefs().showOutlines);
  const [showPadding, setShowPadding] = useState(() => loadViewPrefs().showPadding);
  const [showAnnotations, setShowAnnotations] = useState(() => loadViewPrefs().showAnnotations);
  const [activeTokenMode, setActiveTokenMode] = useState<string>(DEMO_SCREENS[0].tokenModes?.[0] || '');
  const [hidePanels, setHidePanels] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importTab, setImportTab] = useState<ImportTab>('figma-url');
  const [importInitialUrl, setImportInitialUrl] = useState('');
  const [syncingFigma, setSyncingFigma] = useState(false);
  const [quickImporting, setQuickImporting] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showTeamWorkspace, setShowTeamWorkspace] = useState(false);
  const [compareHistoryId, setCompareHistoryId] = useState<string | null>(null);
  const [showCompareChanges, setShowCompareChanges] = useState(false);
  const [showVarsTable, setShowVarsTable] = useState(false);
  const [initialVarName, setInitialVarName] = useState<string | undefined>(undefined);
  const [showReadyFeed, setShowReadyFeed] = useState(false);
  const [showCmdK, setShowCmdK] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  /**
   * A-01's off switch. Canvas keys are the studio's Figma muscle memory and most people want them, but a shortcut
   * set that cannot be declined is what turns "press Tab" into "cannot leave the canvas" for anyone whose
   * navigation depends on Tab doing what the browser says. Persisted, and honoured by the handler below.
   */
  const [keyboardNav, setKeyboardNav] = useState(() => readKeyboardNav());
  const toggleKeyboardNav = useCallback((next: boolean) => {
    setKeyboardNav(next);
    writeKeyboardNav(next);
  }, []);
  const [showSamplePill, setShowSamplePill] = useState(true);
  // Whether a handoff is still waiting for its transfer. Derived instead of pushed, because the boot
  // effect is async: it used to run `setFigmaBanner(true)` *after* a quick ⌘V had already imported the
  // bundle, so the prompt came back by itself and the sample design took the canvas back — the two
  // "nothing happened" symptoms in one race. Now a landed transfer can never be overwritten by the boot.
  const [handoffPrompt, setHandoffPrompt] = useState<'waiting' | 'off'>('off');
  const transferLandedRef = useRef(false);
  /** One clipboard read per page load, at most — see `adoptClipboardHandoff`. */
  const handoffAutoPasteRef = useRef(false);
  const figmaBanner = handoffPrompt === 'waiting';
  // True while a handoff is in flight and the workspace still holds nothing of the user's own: the
  // sample design must not be presented as their project while we wait for the paste. Scoped to the
  // editor — on the workspace home the small pill is the right amount of prompting.
  const handoffWaiting = figmaBanner && !hasUserWork(screens) && activeView === 'editor';
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toast, setToast] = useState<{ msg: string; onUndo?: () => void; actionLabel?: string } | null>(null);
  const [loadingCloud, setLoadingCloud] = useState<boolean>(() => hasIncomingUrlBundle());
  const [relayedNotice, setRelayedNotice] = useState<{ bundles: DevReadyBundle[]; shareId?: string } | null>(null);
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const [teamSync, setTeamSync] = useState<TeamSyncState | null>(null);
  const statusSyncGuardRef = useRef(createStatusSyncGuard());
  const [teamAuthor, setTeamAuthor] = useState<string>(() => getSavedAuthorName());
  const vpRef = useRef({ w: 1280, h: 800 });
  const skipNextAutoFitRef = useRef(false);
  const fitPageOnNextEffectRef = useRef(true);
  const tabIdRef = useRef<string>(`tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const isRelayingRef = useRef<boolean>(hasIncomingUrlBundle());

  // The id to open is a hint, not a promise: it comes from a localStorage mirror that can outlive the row
  // it named, and on a handoff entry it is the seed value — the sample deck. `pickActiveScreen` keeps that
  // from ever putting the sample on the canvas of someone who has their own work here.
  // `workspaceHasHistory` is read per render rather than cached: it flips the moment this session stores its
  // first real screen, and every rule below wants the current answer.
  const workspaceHasHistory = hasWorkspaceHistory();
  const activeScreen = useMemo(
    () => pickActiveScreen(screens, activeScreenId) || DEMO_SCREENS[0],
    [screens, activeScreenId]
  );
  // An emptied workspace still needs *a* bundle to satisfy the editor's props, and `DEMO_SCREENS[0]` above is
  // that placeholder — never what the user is shown, because every surface that could render it is gated on
  // `screens` holding it: the editor bounces to Home, `editorScreens` returns nothing, and Home's
  // "return to" chip only names a screen that still exists.
  const activeScreenExists = screens.some(s => s.id === activeScreen.id);

  // Scope the Inspect Editor sidebar & Ready-for-dev feed strictly to the active project:
  // Real imported files NEVER mix built-in sample files into their sidebar.
  const editorScreens = useMemo(() => {
    if (activeScreen.source === 'demo') {
      return screens.filter(s => s.source === 'demo');
    }
    const realScreens = screens.filter(s => s.source !== 'demo');
    if (activeScreen.fileKey || activeScreen.figmaUrl || activeScreen.fileName) {
      const activeProjectKey = projectKeyOf(activeScreen);
      const sameFile = realScreens.filter(s => projectKeyOf(s) === activeProjectKey);
      if (sameFile.length > 0) return sameFile;
    }
    if (realScreens.length > 0) return realScreens;
    // A first run shows the sample in the sidebar because it is the only thing there. An emptied workspace
    // shows nothing — that hole is the honest answer, and the waiting card explains it.
    return workspaceHasHistory ? [] : [activeScreen];
  }, [screens, activeScreen, workspaceHasHistory]);

  useEffect(() => {
    setActiveTokenMode(activeScreen.tokenModes?.[0] || '');
  }, [activeScreen.id, activeScreen.tokenModes]);

  // ...and never leave the user standing in an editor whose screen was just deleted out from under them. The
  // two loading flags are in the condition because an import in flight has not put its screen in `screens`
  // yet — bouncing to Home while a bundle is decrypting would land the user one click away from their own file.
  useEffect(() => {
    if (
      activeView === 'editor' &&
      !activeScreenExists &&
      !hydrating &&
      !loadingCloud &&
      !screens.some(s => s.source === 'demo')
    ) {
      setActiveView('home');
    }
  }, [activeView, activeScreenExists, hydrating, loadingCloud, screens]);

  // One debounced writer for the nine arrangement controls. Debounced because two of them (the panel widths)
  // change on every mouse-move frame of a drag, and localStorage is synchronous.
  useEffect(() => {
    const timer = setTimeout(() => saveViewPrefs({
      unit,
      viewMode,
      canvasLayout,
      showRulers,
      showOutlines,
      showPadding,
      showAnnotations,
      leftWidth,
      rightWidth
    }), 200);
    return () => clearTimeout(timer);
  }, [unit, viewMode, canvasLayout, showRulers, showOutlines, showPadding, showAnnotations, leftWidth, rightWidth]);

  const selectedLayer = useMemo(
    () => findLayerById(activeScreen.root, selectedLayerId) || activeScreen.root,
    [activeScreen.root, selectedLayerId]
  );

  // Only a selection that resolves inside this screen is worth remembering — the fallback above lands on the
  // frame root, and storing that would make a real selection unrecoverable after one accidental reload.
  useEffect(() => {
    if (activeScreenId && activeScreen.source !== 'demo' && selectedLayer.id === selectedLayerId) {
      saveInspectedLayer(activeScreenId, selectedLayerId);
    }
  }, [activeScreenId, activeScreen.source, selectedLayerId, selectedLayer.id]);

  const parentMap = useMemo(() => findParentMap(activeScreen.root), [activeScreen.root]);

  // The second argument is an *action*, and the button has to name it. It used to be hardcoded "Undo", so any
  // non-undo action (retry a photo fetch, reopen a dialog) would have lied about what clicking it does.
  const notify = useCallback((msg: string, onAction?: () => void, actionLabel = 'Undo') => {
    setToast({ msg, onUndo: onAction, actionLabel });
  }, []);

  // Shared team workspace: joining from a ?p= link, debounced pushes, presence, and the conflict hold.
  // Lives in a hook because those timers have one job nobody else may do — never overwrite a teammate.
  const team = useTeamWorkspace({
    screens,
    setScreens,
    notify,
    workspaceName: activeScreen?.name,
    // An expired or deleted workspace link should read as "nothing to open here", not as the built-in
    // sample project — that mismatch is what makes a shared link look like the app ignored you.
    onJoinFailed: () => {
      setHydrating(false);
      setHandoffPrompt('waiting');
      setShowSamplePill(false);
    }
  });

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.onUndo ? 5200 : 2400);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    registerFileLaunchHandler(async (text, filename) => {
      try {
        const bundles = await decodeClipboardOrJsonMany(text);
        await upsertScreens(
          bundles,
          bundles.length > 1
            ? `Opened ${bundles.length} artboards (${filename})`
            : `Opened "${bundles[0].name}" (${filename})`
        );
      } catch {
        notify(`Could not open ${filename} as a DevReady bundle`);
      }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const triggerSmoothView = useCallback((nextZoom: number, nextPan: { x: number; y: number }) => {
    setAnimateTransform(true);
    setZoom(nextZoom);
    setPan(nextPan);
    setTimeout(() => setAnimateTransform(false), 260);
  }, []);

  const fitToScreen = useCallback(
    (bundle?: DevReadyBundle) => {
      const target = bundle || activeScreen;
      const sideAllowance = hidePanels ? 100 : leftWidth + rightWidth + 72;
      const availW = Math.max(320, vpRef.current.w - sideAllowance);
      const availH = Math.max(260, vpRef.current.h - 150);
      const next = Math.max(0.25, Math.min(1, Math.min(availW / target.width, availH / target.height)));
      const offsetX = hidePanels ? 0 : (leftWidth - rightWidth) / 2;
      triggerSmoothView(Math.round(next * 100) / 100, { x: offsetX, y: -10 });
    },
    [activeScreen, hidePanels, leftWidth, rightWidth, triggerSmoothView]
  );

  const fitPageToScreen = useCallback(
    (pageList?: DevReadyBundle[], active?: DevReadyBundle) => {
      const list = (pageList || editorScreens).slice(0, 16);
      const target = active || activeScreen;
      if (list.length <= 1) {
        fitToScreen(target);
        return;
      }
      const layout = computePageArtboardLayout(list);
      const activePlacement = layout.items.find(i => i.screen.id === target.id) || layout.items[0];
      if (!activePlacement || layout.bounds.width <= 0 || layout.bounds.height <= 0) {
        fitToScreen(target);
        return;
      }
      const sideAllowance = hidePanels ? 100 : leftWidth + rightWidth + 96;
      const availW = Math.max(320, vpRef.current.w - sideAllowance);
      const availH = Math.max(260, vpRef.current.h - 170);
      const nextZoom = Math.max(
        0.14,
        Math.min(1, Math.min(availW / layout.bounds.width, availH / layout.bounds.height))
      );
      const rounded = Math.round(nextZoom * 100) / 100;
      const groupCx = layout.bounds.minX + layout.bounds.width / 2;
      const groupCy = layout.bounds.minY + layout.bounds.height / 2;
      const activeCx = activePlacement.x + activePlacement.width / 2;
      const activeCy = activePlacement.y + activePlacement.height / 2;
      const offsetX = hidePanels ? 0 : (leftWidth - rightWidth) / 2;
      triggerSmoothView(rounded, {
        x: offsetX - (groupCx - activeCx) * rounded,
        y: -10 - (groupCy - activeCy) * rounded
      });
    },
    [editorScreens, activeScreen, hidePanels, leftWidth, rightWidth, fitToScreen, triggerSmoothView]
  );

  const fitCurrentCanvas = useCallback(() => {
    if (canvasLayout === 'page' && viewMode === 'inspect' && editorScreens.length > 1) {
      fitPageToScreen();
    } else {
      fitToScreen();
    }
  }, [canvasLayout, viewMode, editorScreens.length, fitPageToScreen, fitToScreen]);

  // Smooth Figma Shift+2 "Zoom to Selection"
  const zoomToSelection = useCallback(() => {
    const l = selectedLayer;
    const sideAllowance = hidePanels ? 120 : leftWidth + rightWidth + 100;
    const availW = Math.max(260, vpRef.current.w - sideAllowance);
    const availH = Math.max(220, vpRef.current.h - 180);
    const nextZoom = Math.max(0.4, Math.min(2.4, Math.min(availW / Math.max(l.width, 40), availH / Math.max(l.height, 40)) * 0.65));
    const rounded = Math.round(nextZoom * 100) / 100;
    const cx = l.x + l.width / 2 - activeScreen.width / 2;
    const cy = l.y + l.height / 2 - activeScreen.height / 2;
    const offsetX = hidePanels ? 0 : (leftWidth - rightWidth) / 2;
    triggerSmoothView(rounded, { x: offsetX - cx * rounded, y: -cy * rounded });
  }, [selectedLayer, activeScreen.width, activeScreen.height, hidePanels, leftWidth, rightWidth, triggerSmoothView]);

  useEffect(() => {
    if (activeView !== 'editor') {
      fitPageOnNextEffectRef.current = true;
      return;
    }
    if (skipNextAutoFitRef.current) {
      skipNextAutoFitRef.current = false;
      return;
    }
    if (fitPageOnNextEffectRef.current && canvasLayout === 'page' && viewMode === 'inspect' && editorScreens.length > 1) {
      fitPageOnNextEffectRef.current = false;
      fitPageToScreen(editorScreens, activeScreen);
      return;
    }
    fitPageOnNextEffectRef.current = false;
    fitToScreen(activeScreen);
  }, [activeScreen.id, hidePanels, activeView]); // eslint-disable-line react-hooks/exhaustive-deps

  // Full Figma Keyboard Muscle Memory
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Realm-safe and role-aware: the old `instanceof HTMLInputElement || HTMLTextAreaElement` test named two
      // elements, so a focused <select> fell through and every letter typed to jump between options also zoomed
      // the canvas or toggled rulers (`0`, `1`, `+`, `-`, `A`, `Shift+R`).
      if (isTextEntryTarget(e.target)) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setShowCmdK(v => !v);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        if (activeView !== 'editor') return;
        e.preventDefault();
        setHidePanels(v => !v);
        return;
      }
      if (e.metaKey || e.ctrlKey) return;

      if (e.key === '?') {
        e.preventDefault();
        setShowShortcuts(v => !v);
      } else if (e.key === 'Escape') {
        if (showShortcuts) { setShowShortcuts(false); return; }
        if (showImport) { setShowImport(false); return; }
        if (showShare) { setShowShare(false); return; }
        if (showTeamWorkspace) { setShowTeamWorkspace(false); return; }
        if (showCompareChanges) { setShowCompareChanges(false); return; }
        if (showVarsTable) { setShowVarsTable(false); return; }
        if (showReadyFeed) { setShowReadyFeed(false); return; }
        if (showCmdK) { setShowCmdK(false); return; }
        if (activeView !== 'editor') return;
        // Step UP to parent layer just like Figma!
        const parent = parentMap.get(selectedLayer.id);
        if (parent) setSelectedLayerId(parent.id);
        return;
      }

      // Do not hijack Tab / Enter / canvas shortcuts while on Workspace Home or a modal/hub is open
      if (
        activeView !== 'editor' ||
        showShortcuts ||
        showImport ||
        showShare ||
        showTeamWorkspace ||
        showCompareChanges ||
        showVarsTable ||
        showReadyFeed ||
        showCmdK
      ) {
        return;
      }

      // Canvas navigation, declined or out of scope: pass the key back to the browser.
      if (!keyboardNav) return;

      const isInteractiveFocus = isControlTarget(e.target);

      // Tab and Enter are the two keys a keyboard-only visitor needs in order to move around the *page*, so they
      // are now bound to the canvas rather than to "anywhere that isn't a button". Before, focus on the document —
      // where everyone starts — meant Tab was swallowed and the selection moved instead of the focus: the studio
      // was unreachable by keyboard past the canvas. `data-canvas-focus-root` is the canvas viewport, which takes
      // focus on click because it is tabbable, so pointer users keep the muscle memory and keyboard users keep
      // their Tab.
      const inCanvas = isCanvasFocused(e.target);

      if (e.key === 'Enter' && e.shiftKey) {
        if (isInteractiveFocus || !inCanvas) return;
        // Step UP to parent layer just like Figma!
        e.preventDefault();
        const parent = parentMap.get(selectedLayer.id);
        if (parent) setSelectedLayerId(parent.id);
      } else if (e.key === 'Enter' && selectedLayer.children?.length) {
        if (isInteractiveFocus || !inCanvas) return;
        // Step DOWN into first child layer just like Figma!
        e.preventDefault();
        setSelectedLayerId(selectedLayer.children[0].id);
      } else if (e.key === 'Tab') {
        if (isInteractiveFocus || !inCanvas) return;
        // Cycle sibling layers just like Figma!
        const parent = parentMap.get(selectedLayer.id);
        if (parent?.children && parent.children.length > 1) {
          e.preventDefault();
          const idx = parent.children.findIndex(c => c.id === selectedLayer.id);
          const nextIdx = e.shiftKey
            ? (idx - 1 + parent.children.length) % parent.children.length
            : (idx + 1) % parent.children.length;
          setSelectedLayerId(parent.children[nextIdx].id);
        }
      } else if (e.key === '=' || e.key === '+') {
        setZoom(z => Math.min(8, Math.round((z + 0.25) * 100) / 100));
      } else if (e.key === '-') {
        setZoom(z => Math.max(0.2, Math.round((z - 0.15) * 100) / 100));
      } else if (e.key === '0') {
        fitCurrentCanvas();
      } else if (e.key === '1') {
        triggerSmoothView(1, { x: hidePanels ? 0 : (leftWidth - rightWidth) / 2, y: 0 });
      } else if (e.shiftKey && (e.key === '@' || e.code === 'Digit2')) {
        e.preventDefault();
        zoomToSelection();
      } else if (e.shiftKey && (e.key === 'R' || e.key === 'r')) {
        setShowRulers(v => !v);
      } else if (e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        setShowOutlines(v => !v);
      } else if (!e.shiftKey && !e.metaKey && !e.ctrlKey && (e.key === 'a' || e.key === 'A')) {
        setShowAnnotations(v => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeView,
    parentMap,
    selectedLayer,
    showShortcuts,
    showImport,
    showShare,
    // A-02. The guard below returns early while the team workspace is open, so the value has to be a dependency:
    // without it the bound closure still holds the previous render's `false`, and keys keep driving the canvas
    // behind a panel that covers it. A stale closure is exactly why the guard looked correct when read.
    showTeamWorkspace,
    keyboardNav,
    showCompareChanges,
    showVarsTable,
    showReadyFeed,
    showCmdK,
    fitCurrentCanvas,
    zoomToSelection,
    triggerSmoothView,
    hidePanels,
    leftWidth,
    rightWidth
  ]);

  /**
   * Bring the photos that the clipboard was not allowed to carry.
   *
   * Copy-for-Web marks an image fill (`{type:'IMAGE'}`) and leaves the bytes in Figma — base64 per photo is what
   * made handoff codes too heavy to paste. The mark plus the deck's file key is enough to resolve them here, in
   * this browser, with the Figma credential the user already connected for a file-link import. So a deck arrives
   * lean and then fills in: each chunk that lands re-saves the screen, because the user should see the photo
   * rather than wait for all thirty, and the URLs belong to the *local* deck only — a share link still carries
   * the marker, never a pixel, and the clipboard stays exactly as lean as it was.
   *
   * Silent when there is no credential: a placeholder that says "the photo stayed in Figma" is a better answer
   * than a toast on every paste telling someone to sign in for an image they may not care about.
   */
  const pullDeckImages = useCallback(
    async (bundles: DevReadyBundle[], opts: { retry?: boolean } = {}) => {
      // `ensureFigmaSession`, not the synchronous read: a deck pulled the morning after an overnight expiry has a
      // refresh token in storage and no live token, and the old behaviour was to return 0 photos and say nothing.
      const session = await ensureFigmaSession();
      if (!session?.token) return 0;
      // "Try again" is the user asking once more after Figma's window; a bucket loop is not. Only the explicit
      // request may lift the pause, so one paste cannot turn a single 429 into thirty more of them.
      if (opts.retry) releaseFigmaQuotaHold();
      let total = 0;
      const failed: DevReadyBundle[] = [];
      let missingTotal = 0;
      let firstReason: string | null = null;
      for (const bundle of bundles) {
        if (bundle.source === 'demo') continue;
        const fileKey = bundleImageKey(bundle);
        if (!fileKey) continue;
        let reason: string | null = null;
        const done = await hydrateImageFills(
          bundle.root,
          { fileKey, token: session.token, authType: session.authType },
          count => {
            if (!count) return;
            void saveScreen(bundle);
            // A new identity for the row, not a mutation: the canvas memo compares references.
            setScreens(prev => prev.map(item => (item.id === bundle.id ? { ...item } : item)));
          },
          message => {
            reason = message;
          }
        );
        total += done;
        const stillMissing = imageLayersNeedingUrl(bundle.root).length;
        if (stillMissing) {
          failed.push(bundle);
          missingTotal += stillMissing;
          if (reason && !firstReason) firstReason = reason;
        }
      }
      if (failed.length) {
        // The whole reason this took four rounds of screenshots to diagnose: an import could lose every photo and
        // look merely "different". So the count, Figma's own reason and a way to try again are said out loud —
        // once for the paste, with a retry that covers every deck that lost something.
        notify(
          `${missingTotal} photo${missingTotal === 1 ? '' : 's'} could not come from Figma${
            firstReason ? ` — ${firstReason}` : ''
          }`,
          () => {
            void pullDeckImages(failed, { retry: true });
          },
          'Try again'
        );
      }
      return total;
    },
    [notify]
  );

  const upsertScreens = useCallback(async (incoming: DevReadyBundle[], announce?: string, opts: { retirePrompt?: boolean } = {}) => {
    if (!incoming.length) return;
    // The prompt is a promise about the *next* transfer, so a transfer is what retires it — here, at the top,
    // ahead of every await below. Retiring it late is the bug the browser E2E kept catching: a landed paste puts
    // real work into `screens`, which hides the waiting card (`hasUserWork` is what keeps the card and the pill
    // from ever showing together), while `handoffPrompt` was still 'waiting' for one more render — so the pill
    // repainted in that gap and looked stuck, "Ready from Figma" sitting over a transfer that had already
    // worked. Retiring it in this one place instead of in each caller is what keeps the promise from surviving
    // a paste that landed by any door: clipboard, pill button, link, file drop.
    if (opts.retirePrompt !== false) {
      transferLandedRef.current = true;
      setHandoffPrompt('off');
    }
    const savedList: DevReadyBundle[] = [];
    setScreens(prev => {
      const nextList = [...prev];
      const inserted: DevReadyBundle[] = [];
      for (const bundle of incoming) {
        // Names repeat across separate Figma files. Reuse an older row only when the stable bundle id
        // matches, or both file keys and the page/node identity match exactly.
        const existingIdx = nextList.findIndex(s => sameImportedScreen(s, bundle));
        if (existingIdx >= 0) {
          const existing = nextList[existingIdx];
          const prevEntry = {
            id: `h-snap-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            summary: `Previous snapshot before re-import`,
            status: existing.status,
            timestamp: existing.updatedAt,
            rootSnapshot: dropLocalPhotos(existing.root)
          };
          const mergedHistory = [
            {
              id: `h-cur-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              summary: `Updated "${bundle.name}" from ${bundle.source}`,
              status: bundle.status,
              timestamp: bundle.updatedAt,
              rootSnapshot: dropLocalPhotos(bundle.root)
            },
            prevEntry,
            ...(existing.history || [])
          ]
            .slice(0, 12)
            .map((item, idx) => (idx < 4 ? item : { ...item, rootSnapshot: undefined }));
          const mergedBundle: DevReadyBundle = {
            ...bundle,
            id: existing.id,
            history: bundle.history?.length ? bundle.history : mergedHistory
          };
          nextList[existingIdx] = mergedBundle;
          savedList.push(mergedBundle);
        } else {
          inserted.push(bundle);
          savedList.push(bundle);
        }
      }
      return withoutSampleDeck(inserted.length > 0 ? [...inserted, ...nextList] : nextList);
    });
    const toPersist = savedList.length > 0 ? savedList : incoming;
    const primary = toPersist[0];
    // Open it first, save it after. The await used to sit in front of every line below, so a browser that
    // stalls on IndexedDB — a second tab of this app holding the store, a private window, a full quota —
    // left the transfer folded into the workspace but never moved the canvas to it, which is exactly
    // "I pasted and it opened the old file". `saveScreen` already falls back to localStorage on failure,
    // so persistence is an optimisation here and must not be a gate on what you can see.
    if (toPersist.length > 1) {
      // A transfer that landed while the workspace was still loading must not hide behind the veil.
      setHydrating(false);
      setCanvasLayout('page');
      fitPageOnNextEffectRef.current = true;
      // If activeScreenId didn't change (e.g. re-syncing the same 4 artboards), fit all artboards explicitly
      if (primary.id === activeScreenId && activeView === 'editor') {
        fitPageToScreen(toPersist, primary);
      }
    }
    setRecentsMap(touchRecentScreen(primary.id));
    setActiveScreenId(primary.id);
    setSelectedLayerId(primary.root.id);
    setHoveredLayerId(null);
    setActiveView('editor');
    setHasVisitedEditor(true);
    setShowReadyFeed(false);
    if (toPersist.some(b => b.source !== 'demo')) setShowSamplePill(false);
    if (announce) notify(announce);
    await Promise.all(toPersist.map(item => saveScreen(item)));
    // After the save, never before: the deck has to be on the user's screen first, so a slow Figma round trip
    // cannot delay the paste they can already see.
    void pullDeckImages(toPersist);
    // The mirror the next first paint reads, written again on purpose. The effect that normally owns it
    // (`saveBootHint` at the bottom of this component) fires from the state updates above — but `saveScreen`
    // is what records the id list it refuses to write a hint against, and that has only now settled. Without
    // this line a transfer that landed would be on screen and never promised to the next reload, which is
    // how "I pasted it, then ⌘R lost it" gets reported.
    saveBootHint('editor', primary.id);
  }, [notify, activeScreenId, activeView, fitPageToScreen]);

  const upsertScreen = useCallback(async (bundle: DevReadyBundle, announce?: string) => {
    await upsertScreens([bundle], announce);
  }, [upsertScreens]);

  /**
   * `upsertScreens` is recreated whenever `activeView` or `activeScreenId` changes — and a successful import is
   * what sets those. The boot effect used to list it as a dependency, so the act of landing a shared design
   * re-ran the effect, unmounted the run that had just fetched it, and that run's `finally` was the only place
   * the decrypt overlay got released (and its sibling had already cleaned `?s=` from the URL, so nobody came
   * back). One-shot boot work reads its collaborators through this ref instead: always the current function,
   * never a reason to re-run. `teamRef` exists for the same reason one effect earlier in this file.
   */
  const upsertScreensRef = useRef(upsertScreens);
  useEffect(() => {
    upsertScreensRef.current = upsertScreens;
  });

  /**
   * "Copy for Web" has exactly one channel into the browser: the clipboard. It can put the design there and
   * open this tab, but it cannot hand it to a page that is already open — so the tab the plugin opens used
   * to paint whatever screen you had last looked at while the design you just copied sat unread, and the
   * whole handoff read as "it opened my old file". Reading the clipboard once on a handoff entry closes
   * that: the new artboard opens by itself, with no keystroke.
   *
   * Every failure is silent on purpose. `readText` needs the tab to have focus and the browser to allow it
   * (Chrome does both for the tab Figma just opened; Firefox and Safari ask), and a refusal is normal — the
   * waiting card and the floating pill are still there asking for ⌘V. Only the paste path is improved; a
   * link on the clipboard is deliberately not adopted, because a workspace link is a join request and a
   * Figma link wants the Import modal, and neither belongs in a silent auto-import.
   */
  const adoptClipboardHandoff = useCallback(async (): Promise<boolean> => {
    if (handoffAutoPasteRef.current) return false;
    handoffAutoPasteRef.current = true;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return false;
    // Assigned on every path that reaches here (the catch returns), so no empty value is ever observed.
    let text: string;
    try {
      text = ((await navigator.clipboard.readText()) || '').trim();
    } catch {
      return false;
    }
    if (!text || /^https?:\/\//i.test(text) || !isPasteable(text)) return false;
    let bundles: DevReadyBundle[];
    try {
      bundles = await decodeClipboardOrJsonMany(text);
    } catch {
      // Whatever is on the clipboard is not a design. Say nothing — the pill is the ask.
      return false;
    }
    if (!bundles.length) return false;
    await upsertScreensRef.current(
      bundles,
      bundles.length > 1
        ? `Opened the ${bundles.length} artboards you copied in Figma`
        : `Opened "${bundles[0].name}" you copied in Figma`
    );
    return true;
  }, []);

  // Listen for incoming plugin/link handoffs relayed from a newly opened duplicate browser tab
  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('devready-studio-handoff');
    } catch {
      return;
    }
    const onMessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      const incomingList: DevReadyBundle[] = Array.isArray(msg.bundles)
        ? (msg.bundles as DevReadyBundle[])
        : msg.bundle
          ? [msg.bundle as DevReadyBundle]
          : [];
      if (msg.type === 'handoff-bundle' && msg.senderId !== tabIdRef.current && !isRelayingRef.current && incomingList.length > 0) {
        if (msg.shareId) setActiveShareId(msg.shareId);
        const label =
          incomingList.length > 1
            ? `Synced ${incomingList.length} artboards in this tab`
            : `Updated "${incomingList[0].name}" in this tab`;
        upsertScreens(incomingList, label).catch(() => {});
        try {
          channel?.postMessage({ type: 'handoff-ack', targetSenderId: msg.senderId });
          window.focus();
        } catch {
          // ignore
        }
      }
    };
    channel.addEventListener('message', onMessage);
    return () => {
      channel?.removeEventListener('message', onMessage);
      channel?.close();
    };
  }, [upsertScreens]);

  const tryRelayToExistingTab = useCallback(
    async (bundles: DevReadyBundle[], shareId?: string): Promise<boolean> => {
      if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return false;
      return new Promise<boolean>(resolve => {
        let ch: BroadcastChannel | null = null;
        try {
          ch = new BroadcastChannel('devready-studio-handoff');
        } catch {
          resolve(false);
          return;
        }
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            ch?.close();
          } catch {
            // ignore
          }
          resolve(ok);
        };
        const timer = window.setTimeout(() => finish(false), 320);
        ch.addEventListener('message', (ev: MessageEvent) => {
          if (ev.data && ev.data.type === 'handoff-ack' && ev.data.targetSenderId === tabIdRef.current) {
            finish(true);
          }
        });
        ch.postMessage({
          type: 'handoff-bundle',
          senderId: tabIdRef.current,
          bundle: bundles[0],
          bundles,
          shareId
        });
      });
    },
    []
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      const saved = await loadSavedScreens();
      if (!alive) return;
      let mergedScreens = DEMO_SCREENS;
      if (saved.length > 0) {
        const merged = saved.map(sc => {
          const demoMatch = DEMO_SCREENS.find(d => d.id === sc.id);
          if (!demoMatch) return sc;
          const hasSnapshots = sc.history?.some(h => Boolean(h.rootSnapshot));
          return {
            ...sc,
            annotations: sc.annotations === undefined ? demoMatch.annotations : sc.annotations,
            devResources: sc.devResources === undefined ? demoMatch.devResources : sc.devResources,
            codeConnect: sc.codeConnect === undefined ? demoMatch.codeConnect : sc.codeConnect,
            history: !hasSnapshots ? demoMatch.history : sc.history
          };
        });
        // The sample is a first-run affordance, not a dependency. It used to be re-appended here, so a
        // design you deleted came back on the next reload — and it is what flashed on screen while this
        // read was in flight. mergeHydration keeps anything that arrived *during* the read (a ⌘V paste is
        // the usual one, and the pill on this very screen invites it), which a plain replace threw away.
        // `withoutSampleDeck` is the other half of that rule: the seed in `screens` is exactly a live item
        // the store read will never return, so the deck survived as three extra rows in every sidebar after
        // yours — and when the restored screen id still pointed at one of them, the sidebar filtered itself
        // down to the sample and your own files disappeared from it.
        mergedScreens = withoutSampleDeck(merged);
        setScreens(prev => withoutSampleDeck(mergeHydration(withoutSampleDeck(prev, true), mergedScreens), true));
        // The id has to follow the list, or the next reload reads a mirror that names a screen no longer
        // here and `pickActiveScreen` has to cover for it on every single paint.
        setActiveScreenId(cur => pickActiveScreen(mergedScreens, cur)?.id ?? cur);
      } else if (hasWorkspaceHistory()) {
        // Nothing came back because the owner deleted it all — not because this is a first run. The seed is
        // the only thing in `screens` here, and dropping it is the whole fix; a ⌘V that landed mid-read is a
        // real row, so `withoutSampleDeck` keeps it.
        setScreens(prev => withoutSampleDeck(prev, true));
      }
      setHydrating(false);

      // Consume Figma OAuth callback fragment if returning from /api/figma-auth
      const oauthRes = consumeFigmaOAuthCallbackFromUrl();
      if (oauthRes.connected) {
        notify(`Connected Figma as ${oauthRes.connected.user?.handle || 'your account'}`);
        setImportTab('figma-url');
        setShowImport(true);
      } else if (oauthRes.unconfigured) {
        notify('Figma OAuth is not configured on this server — use a Personal Access Token instead');
        setImportTab('figma-url');
        setShowImport(true);
      } else if (oauthRes.error) {
        notify(oauthRes.error);
      }

      const url = new URL(window.location.href);
      const pathMatch = url.pathname.match(/^\/s\/([A-Za-z0-9_-]{4,32})$/);
      const shareId = url.searchParams.get('s') || (pathMatch ? pathMatch[1] : null);
      const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
      const key = hashParams.get('k') || undefined;
      const inlineBundle = hashParams.get('b');

      // A link from the plugin is a handoff, not a visit: ask for the paste, and never present the
      // built-in sample file as if it were the user's project.
      const handoff = url.searchParams.get('from') === 'figma';
      if (handoff && !transferLandedRef.current) {
        setHandoffPrompt('waiting');
        setShowSamplePill(false);
      }

      const handleIncomingBundles = async (loadedList: DevReadyBundle[], incomingShareId?: string) => {
        if (!loadedList.length) return;
        const relayed = await tryRelayToExistingTab(loadedList, incomingShareId);
        if (!alive) return;
        if (relayed) {
          window.history.replaceState(null, '', '/');
          setRelayedNotice({ bundles: loadedList, shareId: incomingShareId });
          try {
            window.close();
          } catch {
            // Browser prevented auto-close; relayedNotice card gives a clean fallback
          }
          return;
        }
        isRelayingRef.current = false;
        if (incomingShareId) setActiveShareId(incomingShareId);
        const first = loadedList[0];
        const isLatestPlugin = LATEST_PLUGIN_VERSIONS.includes(first.pluginVersion || '');
        const announceMsg =
          loadedList.length > 1
            ? `Synced ${loadedList.length} artboards from Figma`
            : first.source === 'figma-plugin' && !isLatestPlugin
              ? `Loaded "${first.name}" — re-download Bridge Plugin v2.3 (.zip) in Import for multi-artboard sync & UPPERCASE textCase`
              : `Loaded "${first.name}"`;
        // A store read is not a transfer: only a payload that actually arrived (a `?s=`/`#b=` link) may retire
        // the prompt, or the sample design that happens to be saved silences the ask for a paste.
        await upsertScreensRef.current(loadedList, announceMsg, {
          retirePrompt: Boolean(incomingShareId)
        });
        // Clean the query/hash payload from the address bar so refreshes never duplicate or re-import
        if (window.location.search || window.location.hash) {
          window.history.replaceState(null, '', '/inspect');
        }
      };

      if (shareId) {
        setLoadingCloud(true);
        setShowSamplePill(false);
        try {
          const loadedList = await loadCloudShareLinks(shareId, key);
          if (!alive) return;
          await handleIncomingBundles(loadedList, shareId);
        } catch (err) {
          isRelayingRef.current = false;
          if (alive) notify(err instanceof Error ? err.message : 'Failed to load shared screen');
        } finally {
          // Unconditional, and that is the whole point: `loadingCloud` is not a toast. While it is true the app
          // renders nothing at all (`loadingCloud || relayedNotice ? null : …`), so a run that was aborted on the
          // way out left the person you shared with staring at "Decrypting shared design…" forever while the
          // design sat saved underneath them. Releasing a full-screen gate on `alive` is the bug — the run that
          // did the work is precisely the run that gets unmounted, because its own landing re-runs this effect.
          setLoadingCloud(false);
        }
      } else if (inlineBundle) {
        setShowSamplePill(false);
        setLoadingCloud(true);
        try {
          const loadedList = await decodeHashBundles(inlineBundle);
          if (!alive) return;
          await handleIncomingBundles(loadedList);
        } catch {
          isRelayingRef.current = false;
          if (alive) notify('Invalid bundle in URL');
        } finally {
          setLoadingCloud(false);  // same reason as the `?s=` branch: never gated on `alive`
        }
      } else {
        isRelayingRef.current = false;
        // On a handoff entry (?from=figma) or an /inspect reload, open the user's own most recently
        // opened screen. Before this, only /inspect did — so a handoff link to `/` landed on the sample
        // project and looked like the paste had failed.
        if ((url.pathname === '/inspect' || handoff) && !transferLandedRef.current) {
          // A handoff gets one attempt to fetch its own payload before we fall back to "open something".
          if (handoff && (await adoptClipboardHandoff())) {
            // The code is consumed; leaving `?from=figma` in the address bar would make a reload ask for
            // the clipboard again — and by then it may hold something you copied for another app.
            window.history.replaceState(null, '', url.pathname);
            return;
          }
          const landing = decideHandoffLanding(mergedScreens, loadRecentsMap());
          if (landing.kind === 'screen') {
            const best = mergedScreens.find(sc => sc.id === landing.id);
            if (best) {
              setActiveScreenId(best.id);
              setSelectedLayerId(best.root.id);
              setShowSamplePill(false);
            }
          }
        }
      }
    })();
    return () => {
      alive = false;
    };
    // Once per mount, on purpose. `notify` and `tryRelayToExistingTab` are already stable, and the one value
    // that was not is now behind a ref — see upsertScreensRef.
  }, []);

  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      // Same helper as the keydown path, for the same reason: pasting into a contenteditable (the annotation
      // draft) used to fall through the two-tag test and import a design the user was pasting into a field.
      if (isTextEntryTarget(e.target)) return;
      const text = e.clipboardData?.getData('text/plain');
      if (!isPasteable(text)) return;
      // A Figma design link is a request to import, not a bundle. Before this it fell through the
      // startsWith('{') gate and did nothing at all, which is exactly "I pasted and the app ignored me".
      const trimmed = (text || '').trim();
      // A teammate's workspace link pasted on the page is a join request. It has no bundle in it, so the
      // decoder would only be able to fail on it.
      if (workspaceJoinIdFromLink(trimmed)) {
        setHydrating(false);
        await teamRef.current.join(trimmed);
        return;
      }
      if (/^https?:\/\/(?:www\.|design\.)?figma\.com\//i.test(trimmed)) {
        openImportModal('figma-url', trimmed);
        notify('Figma link recognised — press Import to pull those frames in');
        return;
      }
      try {
        const bundles = await decodeClipboardOrJsonMany(trimmed);
        await upsertScreens(
          bundles,
          bundles.length > 1
            ? `Transferred ${bundles.length} artboards from Figma`
            : `Transferred "${bundles[0].name}" from Figma`
        );
      } catch {
        // Never silent: a swallowed decode error is what made "press ⌘V" look like a broken promise.
        notify(pasteFailureNote(trimmed));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [upsertScreens, notify]);

  // The paste listener is registered once; it reaches the current workspace actions through this ref
  // rather than re-subscribing on every render (and every keystroke inside a shared workspace re-renders).
  const teamRef = useRef(team);
  teamRef.current = team;

  // The mirror the next first paint reads. Written here rather than inside saveScreen/deleteScreen because
  // what has to be true is the *view*, and that is only known at this level.
  useEffect(() => {
    if (hydrating) return;
    saveBootHint(activeView, activeScreenId);
    // Written in the same breath as the session mirror, because both answer one question — where is the user?
    // An address bar that disagrees with the screen is what made a reload open the file someone had just
    // left. `replaceState`, not `pushState`: these are views, not pages, and Back must keep leaving the app
    // rather than walking through every card they clicked.
    const nextHref = viewLocationHref(activeView, window.location.href);
    if (nextHref) window.history.replaceState(null, '', nextHref);
  }, [activeView, activeScreenId, screens.length, hydrating]);

  const handleSelectScreen = (id: string) => {
    const target = screens.find(s => s.id === id);
    if (!target) return;
    setRecentsMap(touchRecentScreen(id));
    setActiveScreenId(id);
    setSelectedLayerId(target.root.id);
    setHoveredLayerId(null);
    setShowReadyFeed(false);
    setActiveView('editor');
    setHasVisitedEditor(true);
  };

  const handleSelectScreenLayerFromCanvas = useCallback(
    (screenId: string, layerId: string, panShift?: { x: number; y: number }) => {
      const target = screens.find(s => s.id === screenId);
      if (!target) return;
      skipNextAutoFitRef.current = true;
      setAnimateTransform(false);
      if (panShift) {
        setPan(prev => ({ x: prev.x + panShift.x, y: prev.y + panShift.y }));
      }
      setRecentsMap(touchRecentScreen(screenId));
      setActiveScreenId(screenId);
      setSelectedLayerId(layerId);
      setHoveredLayerId(null);
      setShowReadyFeed(false);
    },
    [screens]
  );

  const handleCanvasLayoutChange = useCallback(
    (nextMode: 'page' | 'focus') => {
      setCanvasLayout(nextMode);
      if (nextMode === 'page') {
        fitPageToScreen();
      } else {
        fitToScreen(activeScreen);
      }
    },
    [fitPageToScreen, fitToScreen, activeScreen]
  );

  const handleRenameScreen = async (id: string, name: string) => {
    const target = screens.find(s => s.id === id);
    if (!target || target.name === name) return;
    const updated: DevReadyBundle = {
      ...target,
      name,
      updatedAt: new Date().toISOString()
    };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === id ? updated : s)));
    notify(`Renamed to "${name}"`);
  };

  const openImportModal = (tab: ImportTab = 'figma-url', initialUrl = '') => {
    setImportTab(tab);
    setImportInitialUrl(initialUrl);
    setShowImport(true);
  };

  const handleTogglePin = (id: string) => {
    const next = togglePinScreen(id);
    setPinnedIds(next);
    notify(next.includes(id) ? 'Pinned to top' : 'Unpinned');
  };

  const handleDuplicateScreen = async (id: string) => {
    const target = screens.find(s => s.id === id);
    if (!target) return;
    const now = new Date().toISOString();
    const copy: DevReadyBundle = {
      ...JSON.parse(JSON.stringify(target)),
      id: `copy-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${target.name} (Copy)`,
      source: 'file',
      updatedAt: now
    };
    await saveScreen(copy);
    setScreens(prev => [copy, ...prev]);
    setRecentsMap(touchRecentScreen(copy.id));
    notify(`Duplicated "${target.name}"`);
  };

  const handleImportBatch = async (bundles: DevReadyBundle[]) => {
    if (bundles.length === 0) return;
    await upsertScreens(bundles, `Imported ${bundles.length} frames from Figma`);
  };

  const handleQuickImportUrl = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      openImportModal('figma-url');
      return;
    }

    // 1. DevReady share URL (#b=... or ?s=...) -> open directly!
    if (/[#&]b=|[?&]s=/.test(trimmed)) {
      setQuickImporting(true);
      try {
        const bundles = await decodeClipboardOrJsonMany(trimmed);
        await upsertScreens(
          bundles,
          bundles.length > 1 ? `Opened ${bundles.length} artboards` : `Opened "${bundles[0].name}"`
        );
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Could not load share link');
      } finally {
        setQuickImporting(false);
      }
      return;
    }

    // 2. Figma URL with node-id + active Figma session (OAuth or saved PAT) -> 1-step direct import!
    const parsed = parseFigmaUrl(trimmed);
    const session = await ensureFigmaSession();
    if (parsed?.nodeId && session?.token) {
      setQuickImporting(true);
      try {
        const bundle = await fetchFigmaBundle({
          fileKey: parsed.fileKey,
          nodeId: parsed.nodeId,
          canonicalUrl: parsed.canonicalUrl,
          token: session.token,
          authType: session.authType
        });
        await upsertScreen(bundle, `Imported "${bundle.name}" from Figma`);
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Could not import Figma frame');
        openImportModal('figma-url', trimmed);
      } finally {
        setQuickImporting(false);
      }
      return;
    }

    // 3. Otherwise pre-fill TransferModal with the exact URL (frame picker or token/OAuth setup)
    openImportModal('figma-url', trimmed);
  };

  const handleSyncFromFigma = async () => {
    if (!activeScreen.figmaUrl || syncingFigma) return;
    const parsed = parseFigmaUrl(activeScreen.figmaUrl);
    if (!parsed || !parsed.nodeId) {
      openImportModal('figma-url', activeScreen.figmaUrl);
      return;
    }
    // Sync is the path where an expired-but-refreshable session hurt most: the message told people to paste their
    // token again while the browser still held a credential that could renew itself. One await first.
    const session = await ensureFigmaSession();
    if (!session?.token) {
      openImportModal('figma-url', activeScreen.figmaUrl);
      notify('Connect Figma or enter your token once to sync latest changes');
      return;
    }
    setSyncingFigma(true);
    try {
      const fresh = await fetchFigmaBundle({
        fileKey: parsed.fileKey,
        nodeId: parsed.nodeId,
        fileName: activeScreen.fileName,
        pageName: activeScreen.pageName,
        canonicalUrl: activeScreen.figmaUrl,
        token: session.token,
        authType: session.authType
      });
      await upsertScreen(
        { ...fresh, id: activeScreen.id },
        `Synced "${fresh.name}" — open Compare Changes to inspect diffs`
      );
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed to sync from Figma');
    } finally {
      setSyncingFigma(false);
    }
  };

  const handleShareScreen = (id: string) => {
    const target = screens.find(s => s.id === id);
    if (target) {
      setActiveScreenId(target.id);
      setSelectedLayerId(target.root.id);
    }
    setShowShare(true);
  };

  const handleSelectLayer = useCallback((id: string) => {
    setSelectedLayerId(id);
    setShowReadyFeed(false);
  }, []);

  const activeSyncRoom = useMemo(
    () => makeSyncRoomId(activeScreen.id, activeScreen.source === 'cloud-link' ? activeShareId : null),
    [activeScreen.id, activeScreen.source, activeShareId]
  );

  const refreshTeamSync = useCallback(async () => {
    const statusGuard = statusSyncGuardRef.current;
    const readRevision = statusGuard.beginRead(activeSyncRoom);
    const synced = await fetchTeamSync(activeSyncRoom);
    setTeamSync(synced);
    if (
      statusGuard.canApplyRead(activeSyncRoom, readRevision) &&
      synced.status &&
      synced.status !== activeScreen.status
    ) {
      setScreens(prev =>
        prev.map(s => (s.id === activeScreen.id ? { ...s, status: synced.status! } : s))
      );
    }
  }, [activeSyncRoom, activeScreen.id, activeScreen.status]);

  useEffect(() => {
    if (activeView !== 'editor') return;
    let alive = true;
    const statusGuard = statusSyncGuardRef.current;
    const readRevision = statusGuard.beginRead(activeSyncRoom);
    fetchTeamSync(activeSyncRoom).then(synced => {
      if (!alive) return;
      setTeamSync(synced);
      if (
        statusGuard.canApplyRead(activeSyncRoom, readRevision) &&
        synced.status &&
        synced.status !== activeScreen.status
      ) {
        setScreens(prev =>
          prev.map(s => (s.id === activeScreen.id ? { ...s, status: synced.status! } : s))
        );
      }
    });

    // Poll every 15s on shared links + refresh on tab focus
    const onFocus = () => {
      refreshTeamSync().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    const interval = activeShareId
      ? window.setInterval(() => {
          refreshTeamSync().catch(() => {});
        }, 15000)
      : undefined;

    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [activeView, activeSyncRoom, activeShareId, activeScreen.id, activeScreen.status, refreshTeamSync]);

  const handleTeamAuthorChange = (name: string) => {
    setTeamAuthor(name);
    saveAuthorName(name);
  };

  const handleAddTeamComment = async (opts: { text: string; pinToLayer: boolean }) => {
    const next = await addTeamComment(activeSyncRoom, {
      author: teamAuthor || 'Developer',
      text: opts.text,
      layerId: opts.pinToLayer ? selectedLayer.id : undefined,
      layerName: opts.pinToLayer ? selectedLayer.name : undefined
    });
    setTeamSync(next);
    notify(opts.pinToLayer ? `Commented on "${selectedLayer.name}"` : 'Posted team comment');
  };

  const handleToggleResolveTeamComment = async (commentId: string) => {
    const next = await toggleResolveTeamComment(activeSyncRoom, commentId, teamAuthor || 'Developer');
    setTeamSync(next);
  };

  const handleDeleteTeamComment = async (commentId: string) => {
    const next = await deleteTeamComment(activeSyncRoom, commentId, teamAuthor || 'Developer');
    setTeamSync(next);
    notify('Deleted comment');
  };

  const handleStatusChange = async (id: string, status: ScreenStatus) => {
    const target = screens.find(s => s.id === id);
    if (!target || target.status === status) return;
    const room = makeSyncRoomId(id, target.source === 'cloud-link' ? activeShareId : null);
    const statusGuard = statusSyncGuardRef.current;
    // Block status reads that started before or while this local change is being saved/sent. A delayed old GET
    // otherwise wins the race and can put the screen back in its previous column (often Ready).
    statusGuard.beginWrite(room);
    try {
      const statusLabel = status === 'ready' ? 'Ready for dev' : status === 'in-progress' ? 'In progress' : 'Completed';
      const now = new Date().toISOString();
      const entry = {
        id: `h-${Date.now()}`,
        summary: `Status changed to ${statusLabel}`,
        status,
        timestamp: now
      };
      const updated: DevReadyBundle = {
        ...target,
        status,
        updatedAt: now,
        history: [entry, ...(target.history || [])].slice(0, 20)
      };
      await saveScreen(updated);
      setScreens(prev => prev.map(s => (s.id === id ? updated : s)));
      const synced = await syncScreenStatus(room, status, teamAuthor || 'Developer');
      if (id === activeScreen.id) setTeamSync(synced);
    } finally {
      statusGuard.finishWrite(room);
    }
  };

  const handleChecklistChange = async (items: ChecklistItem[]) => {
    const updated: DevReadyBundle = { ...activeScreen, checklist: items, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  /**
   * Accepted review exceptions, saved the way the dev checklist is: onto the screen, into IndexedDB, and back
   * through state so the share dialog re-derives the review with the exception in place. The artefact is the
   * product here — an ack that only lived in this dialog would still print the complaint on the next export.
   */
  const handleReviewAcksChange = async (reviewAcks: ReviewAck[]) => {
    const updated: DevReadyBundle = { ...activeScreen, reviewAcks, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  const handleAnnotationsChange = async (annotations: LayerAnnotation[]) => {
    const updated: DevReadyBundle = { ...activeScreen, annotations, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  const handleMeasurementsChange = async (measurements: CanvasMeasurement[]) => {
    const updated: DevReadyBundle = { ...activeScreen, measurements, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  /**
   * Row 20, the half that needs no Figma quota: a photo the designer attaches themselves.
   *
   * The bytes go onto the layer as a `data:` url, which is exactly what `usableImageUrl` already paints and what
   * `imageNodesNeedingUrl` already treats as resolved — so no render path changes here, and the deck stops
   * asking Figma for a photo it now has. `leanShareBundle` strips these on the way out, so the share code keeps
   * its marker and its size; the deck file keeps the picture.
   */
  const handleLayerPhoto = async (dataUrl: string | null) => {
    const layerId = selectedLayer?.id;
    if (!layerId) return;
    let hit = false;
    const patch = (layer: InspectLayer): InspectLayer => {
      if (layer.id === layerId) {
        hit = true;
        const next: InspectLayer = { ...layer };
        if (dataUrl) next.imageUrl = dataUrl;
        else delete next.imageUrl;
        return next;
      }
      if (!layer.children?.length) return layer;
      const children = layer.children.map(patch);
      return children.some((child, i) => child !== layer.children![i]) ? { ...layer, children } : layer;
    };
    const root = patch(activeScreen.root);
    if (!hit) {
      notify('That layer is no longer in this file — select it again.');
      return;
    }
    const updated: DevReadyBundle = { ...activeScreen, root, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(screen => (screen.id === activeScreen.id ? updated : screen)));
    notify(dataUrl ? 'Photo added — it lives in this deck; share codes still carry only the marker.' : 'Photo removed from this layer.');
  };

  const handleDevResourcesChange = async (devResources: DevResource[]) => {
    const updated: DevReadyBundle = { ...activeScreen, devResources, updatedAt: new Date().toISOString() };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  const handleCodeConnectChange = async (codeConnect: Record<string, CodeConnectEntry>) => {
    const now = new Date().toISOString();
    const entry = {
      id: `h-${Date.now()}`,
      summary: `Updated Code Connect mappings (${Object.keys(codeConnect).length})`,
      timestamp: now
    };
    const updated: DevReadyBundle = {
      ...activeScreen,
      codeConnect,
      updatedAt: now,
      history: [entry, ...(activeScreen.history || [])].slice(0, 20)
    };
    await saveScreen(updated);
    setScreens(prev => prev.map(s => (s.id === activeScreen.id ? updated : s)));
  };

  const handleDeleteScreen = async (id: string) => {
    const removed = screens.find(s => s.id === id);
    // Deleting your own work is still using the workspace: after the last row goes, the store reads as empty
    // and only this mark tells the next boot "empty", not "unused".
    if (removed && removed.source !== 'demo') markWorkspaceUsed();
    await deleteScreen(id);
    setScreens(prev => {
      const next = prev.filter(s => s.id !== id);
      if (id === activeScreenId) {
        const fallback =
          removed && removed.source !== 'demo'
            ? next.find(s => s.source !== 'demo' && projectKeyOf(s) === projectKeyOf(removed)) ||
              next.find(s => s.source !== 'demo')
            : next[0];
        if (fallback) {
          setActiveScreenId(fallback.id);
          setSelectedLayerId(fallback.root.id);
        } else {
          setActiveView('home');
          if (next[0]) {
            setActiveScreenId(next[0].id);
            setSelectedLayerId(next[0].root.id);
          }
        }
      }
      return next;
    });
    if (removed) {
      notify(`Removed "${removed.name}"`, async () => {
        await saveScreen(removed);
        setScreens(prev => (prev.some(s => s.id === removed.id) ? prev : [removed, ...prev]));
        setToast({ msg: `Restored "${removed.name}"` });
      });
    } else {
      notify('Removed screen');
    }
  };

  const handleQuickPasteBanner = async () => {
    let txt: string;
    try {
      txt = await navigator.clipboard.readText();
    } catch {
      notify('Clipboard is locked — press ' + fmtMod('V') + ' on this page instead.');
      return;
    }
    if (!txt.trim()) {
      notify(pasteFailureNote(txt));
      return;
    }
    try {
      const bundles = await decodeClipboardOrJsonMany(txt);
      await upsertScreens(
        bundles,
        bundles.length > 1
          ? `Transferred ${bundles.length} artboards from Figma`
          : `Transferred "${bundles[0].name}" from Figma`
      );
    } catch {
      notify(pasteFailureNote(txt));
    }
  };

  const handleDropFile = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const bundles = await decodeClipboardOrJsonMany(txt);
      await upsertScreens(
        bundles,
        bundles.length > 1 ? `Imported ${bundles.length} artboards` : `Imported "${bundles[0].name}"`
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Not a valid .devready.json file');
    }
  };

  const handleViewportResize = useCallback((size: { w: number; h: number }) => {
    vpRef.current = size;
  }, []);

  return (
    <div
      className="ui3-stage"
      data-mobile-drawer={mobileDrawer}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDraggingFile(true);
        }
      }}
      onDragLeave={e => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={handleDropFile}
    >
      {hydrating || team.state.attaching ? (
        <div className="global-drop-overlay boot-veil" role="status" aria-live="polite">
          <div className="drop-card">
            <span className="boot-veil-dot" />
            <strong>Opening your workspace…</strong>
          </div>
        </div>
      ) : activeView === 'home' ? (
        <WorkspaceHome
          screens={screens}
          recentsMap={recentsMap}
          pinnedIds={pinnedIds}
          lastActiveScreen={activeScreenExists ? activeScreen : null}
          hasVisitedEditor={hasVisitedEditor}
          theme={theme}
          onOpenScreen={handleSelectScreen}
          onShareScreen={handleShareScreen}
          onTogglePin={handleTogglePin}
          onDuplicateScreen={handleDuplicateScreen}
          onRenameScreen={handleRenameScreen}
          onStatusChange={handleStatusChange}
          onDeleteScreen={handleDeleteScreen}
          onOpenImport={openImportModal}
          onQuickImportUrl={handleQuickImportUrl}
          quickImporting={quickImporting}
          onNotify={notify}
          onToggleTheme={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
          onOpenCmdK={() => setShowCmdK(true)}
          onOpenShortcuts={() => setShowShortcuts(true)}
          isOnline={pwa.isOnline}
          isInstalled={pwa.isInstalled}
          canInstall={pwa.canInstall}
          swStatus={pwa.swStatus}
          onInstallApp={async () => {
            const outcome = await pwa.promptInstall();
            if (outcome === 'accepted') {
              notify('DevReady Studio installed as a desktop app');
            }
          }}
        />
      ) : loadingCloud || relayedNotice ? null : (
        <>
          <InspectCanvas
            bundle={activeScreen}
            pageScreens={editorScreens}
            canvasLayout={canvasLayout}
            onCanvasLayoutChange={handleCanvasLayoutChange}
            onSelectScreenLayer={handleSelectScreenLayerFromCanvas}
            onSiblingStatusChange={handleStatusChange}
            onFitAll={() => fitPageToScreen()}
            selectedId={selectedLayer.id}
            hoveredId={hoveredLayerId}
            highlightPadSide={highlightPadSide}
            unit={unit}
            viewMode={viewMode}
            zoom={zoom}
            pan={pan}
            animateTransform={animateTransform}
            showRulers={showRulers}
            showOutlines={showOutlines}
            showPadding={showPadding}
            showAnnotations={showAnnotations}
            rulerOffsetLeft={hidePanels ? 0 : leftWidth + 20}
            rulerOffsetRight={hidePanels ? 0 : rightWidth + 20}
            activeMode={activeTokenMode}
            onModeChange={setActiveTokenMode}
            onZoomChange={setZoom}
            onPanChange={setPan}
            onViewModeChange={setViewMode}
            onToggleAnnotations={() => setShowAnnotations(v => !v)}
            onAnnotationsChange={handleAnnotationsChange}
            onMeasurementsChange={handleMeasurementsChange}
            onStatusChange={status => handleStatusChange(activeScreen.id, status)}
            onNotify={notify}
            onViewportResize={handleViewportResize}
            onSelect={setSelectedLayerId}
            onHover={setHoveredLayerId}
          />

          {/* Quiet Non-Blocking Sample File Pill (hidden automatically when a real Figma file is loaded or in Preview/Compare mode) */}
          {!showReadyFeed && viewMode === 'inspect' && showSamplePill && !figmaBanner && activeScreen.source === 'demo' && !hidePanels && (
            <div className="sample-onboarding-pill">
              <span className="sample-dot" />
              <span>Sample design file · Hover any layer to measure</span>
              <button className="sample-cta" onClick={() => openImportModal('figma-url')}>
                <span>Import your design</span>
                <ArrowRight size={11} />
              </button>
              <button className="sample-close" onClick={() => setShowSamplePill(false)} aria-label="Dismiss">
                <X size={11} />
              </button>
            </div>
          )}

          {/* The one always-visible proof of what this browser is syncing — and of a save that is stuck. */}
          {(team.state.enabled || team.state.conflict) && (
            <button
              className={`team-canvas-pill${team.state.conflict ? ' is-conflict' : ''}`}
              onClick={() => setShowTeamWorkspace(true)}
              title="Team workspace"
            >
              <span className="team-canvas-dot" />
              <span>
                {team.state.conflict
                  ? 'Save blocked · resolve'
                  : team.state.saving
                    ? 'Saving…'
                    : team.state.dirty
                      ? 'Unsaved changes'
                      : `Shared · rev ${team.state.rev}`}
              </span>
              {team.state.viewers.length > 1 && <span className="team-canvas-count">{team.state.viewers.length}</span>}
            </button>
          )}

          {/* Mobile / narrow tablet drawer backdrop & quick toggle bar (hidden on desktop > 820px) */}
          {mobileDrawer !== 'none' && (
            <div
              className="mobile-drawer-backdrop"
              onClick={() => setMobileDrawer('none')}
              aria-hidden="true"
            />
          )}
          {!showReadyFeed && !hidePanels && (
            <div className="mobile-inspect-dock" role="toolbar" aria-label="Inspector panels">
              <button
                type="button"
                className={mobileDrawer === 'layers' ? 'active' : ''}
                onClick={() => setMobileDrawer(d => (d === 'layers' ? 'none' : 'layers'))}
              >
                <Layers size={13} />
                <span>Layers</span>
              </button>
              <button
                type="button"
                className={mobileDrawer === 'inspect' ? 'active' : ''}
                onClick={() => setMobileDrawer(d => (d === 'inspect' ? 'none' : 'inspect'))}
              >
                <SlidersHorizontal size={13} />
                <span>Inspect</span>
              </button>
            </div>
          )}

          {!hidePanels ? (
            <LeftSidebar
              width={leftWidth}
              screens={editorScreens}
              activeScreen={activeScreen}
              selectedId={selectedLayer.id}
              hoveredId={hoveredLayerId}
              unit={unit}
              theme={theme}
              showReadyFeed={showReadyFeed}
              onToggleReadyFeed={() => setShowReadyFeed(v => !v)}
              onGoHome={() => {
                setShowReadyFeed(false);
                setActiveView('home');
              }}
              onResizeWidth={setLeftWidth}
              onUnitChange={setUnit}
              onToggleTheme={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
              onCollapse={() => setHidePanels(true)}
              onOpenCmdK={() => setShowCmdK(true)}
              onOpenShortcuts={() => setShowShortcuts(true)}
              onSelectLayer={handleSelectLayer}
              onHoverLayer={setHoveredLayerId}
              onSelectScreen={handleSelectScreen}
              onStatusChange={handleStatusChange}
              onDeleteScreen={handleDeleteScreen}
              onOpenImport={() => openImportModal('figma-url')}
            />
          ) : (
            <button
              className="floating-restore-btn"
              onClick={() => setHidePanels(false)}
              title={`Show UI (${fmtMod('\\')})`}
            >
              <PanelLeftOpen size={15} />
            </button>
          )}

          {showReadyFeed ? (
            <Suspense fallback={null}>
              <ReadyForDevFeed
                screens={editorScreens}
                leftOffset={hidePanels ? 54 : leftWidth + 24}
                onInspectScreen={handleSelectScreen}
                onStatusChange={handleStatusChange}
                onCompareScreen={id => {
                  handleSelectScreen(id);
                  setCompareHistoryId(null);
                  setShowCompareChanges(true);
                }}
                onOpenImport={() => openImportModal('figma-url')}
                onClose={() => setShowReadyFeed(false)}
              />
            </Suspense>
          ) : (
            !hidePanels && (
              <RightInspector
                width={rightWidth}
                bundle={activeScreen}
                layer={selectedLayer}
                unit={unit}
                zoom={zoom}
                showRulers={showRulers}
                showOutlines={showOutlines}
                showPadding={showPadding}
                activeMode={activeTokenMode}
                onModeChange={setActiveTokenMode}
                onResizeWidth={setRightWidth}
                onHoverPadSide={setHighlightPadSide}
                onZoomChange={setZoom}
                onFitToScreen={() => fitCurrentCanvas()}
                onZoomToSelection={zoomToSelection}
                onToggleRulers={() => setShowRulers(v => !v)}
                onToggleOutlines={() => setShowOutlines(v => !v)}
                onTogglePadding={() => setShowPadding(v => !v)}
                onStatusChange={st => handleStatusChange(activeScreen.id, st)}
                onChecklistChange={handleChecklistChange}
                onAnnotationsChange={handleAnnotationsChange}
                onDevResourcesChange={handleDevResourcesChange}
                onCodeConnectChange={handleCodeConnectChange}
                onOpenImport={() => openImportModal('figma-url')}
                onOpenShare={() => setShowShare(true)}
                onOpenTeamWorkspace={() => setShowTeamWorkspace(true)}
                onLayerPhoto={handleLayerPhoto}
                onSyncFromFigma={handleSyncFromFigma}
                syncingFigma={syncingFigma}
                onOpenCompareChanges={histId => {
                  setCompareHistoryId(histId || null);
                  setShowCompareChanges(true);
                }}
                onOpenVariablesTable={tokenName => {
                  setInitialVarName(tokenName);
                  setShowVarsTable(true);
                }}
                onSelectLayer={setSelectedLayerId}
                onNotify={notify}
                teamSync={teamSync}
                teamSyncLive={Boolean(teamSync && teamSync.backend !== 'local')}
                teamAuthor={teamAuthor}
                onTeamAuthorChange={handleTeamAuthorChange}
                onAddTeamComment={handleAddTeamComment}
                onToggleResolveTeamComment={handleToggleResolveTeamComment}
                onDeleteTeamComment={handleDeleteTeamComment}
                onRefreshTeamSync={refreshTeamSync}
              />
            )
          )}
        </>
      )}

      {handoffWaiting && (
        <div className="handoff-waiting" role="status">
          <div className="handoff-card">
            <ClipboardPaste size={20} />
            <strong>Waiting for your Figma handoff</strong>
            <p>
              Nothing has been imported yet, so the workspace is blank rather than the sample design.
              Press <kbd>{fmtMod('V')}</kbd> on this page to paste the code you copied in Figma.
            </p>
            <div className="handoff-actions">
              <button className="btn-figma-blue" onClick={handleQuickPasteBanner}>
                Paste now
              </button>
              <button className="text-action" onClick={() => openImportModal('figma-url')}>
                Import instead
              </button>
              <button className="text-action" onClick={() => setHandoffPrompt('off')}>
                Use the sample design
              </button>
            </div>
          </div>
        </div>
      )}

      {figmaBanner && !handoffWaiting && (
        <div className="floating-paste-pill">
          <ClipboardPaste size={13} />
          <span>Ready from Figma — press <kbd>{fmtMod('V')}</kbd></span>
          <button className="btn-figma-blue" onClick={handleQuickPasteBanner}>
            Paste
          </button>
          <button className="text-action" onClick={() => setHandoffPrompt('off')}>
            Dismiss
          </button>
        </div>
      )}

      {isDraggingFile && (
        <div className="global-drop-overlay">
          <div className="drop-card">
            <Upload size={24} />
            <strong>Drop .devready.json to inspect</strong>
          </div>
        </div>
      )}

      {loadingCloud && (
        <div className="global-drop-overlay">
          <div className="drop-card">
            <strong>Decrypting shared design…</strong>
          </div>
        </div>
      )}

      {relayedNotice && (
        <div className="global-drop-overlay" role="status" aria-live="polite">
          <div className="drop-card relay-card">
            <strong>
              {relayedNotice.bundles.length > 1
                ? `Sent ${relayedNotice.bundles.length} artboards to your open DevReady Studio tab`
                : `Sent “${relayedNotice.bundles[0].name}” to your open DevReady Studio tab`}
            </strong>
            <span className="relay-sub">
              You can close this tab and switch back to your existing DevReady Studio tab.
            </span>
            <button
              type="button"
              className="btn-figma-blue"
              onClick={async () => {
                const { bundles, shareId } = relayedNotice;
                isRelayingRef.current = false;
                setRelayedNotice(null);
                if (shareId) setActiveShareId(shareId);
                await upsertScreens(
                  bundles,
                  bundles.length > 1
                    ? `Opened ${bundles.length} artboards`
                    : `Opened "${bundles[0].name}"`
                );
                window.history.replaceState(null, '', '/inspect');
              }}
            >
              Open in this tab instead
            </button>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {showImport && (
          <TransferModal
            initialTab={importTab}
            initialFigmaUrl={importInitialUrl}
            onClose={() => setShowImport(false)}
            onImport={b => upsertScreen(b, `Imported "${b.name}"`)}
            onImportBatch={handleImportBatch}
          />
        )}
        {showShare && (
          <ShareModal
            bundle={activeScreen}
            onClose={() => setShowShare(false)}
            onNotify={notify}
            onOpenTeamWorkspace={() => setShowTeamWorkspace(true)}
            onReviewAcksChange={handleReviewAcksChange}
          />
        )}
        {showTeamWorkspace && (
          <TeamWorkspacePanel
            state={team.state}
            editToken={team.settings?.token || ''}
            author={team.author}
            onAuthorChange={team.setAuthor}
            screenCount={(activeView === 'editor' ? editorScreens : screens).length}
            onClose={() => setShowTeamWorkspace(false)}
            onCreate={() => void team.create()}
            onJoin={link => void team.join(link)}
            onPushNow={() => void team.pushNow()}
            onPullNow={() => void team.pullNow()}
            onResolve={choice => void team.resolve(choice)}
            onDisable={team.unlink}
            onDelete={() => void team.remove()}
            onNotify={notify}
          />
        )}
        {showCmdK && (
          <CommandPalette
            screens={activeView === 'editor' ? editorScreens : screens}
            activeScreen={activeScreen}
            theme={theme}
            onClose={() => setShowCmdK(false)}
            onSelectLayer={id => {
              setActiveView('editor');
              setHasVisitedEditor(true);
              handleSelectLayer(id);
            }}
            onSelectScreen={handleSelectScreen}
            onToggleTheme={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
            onToggleRulers={() => setShowRulers(v => !v)}
            onOpenImport={() => openImportModal('figma-url')}
            onOpenShare={() => setShowShare(true)}
            onOpenTeamWorkspace={() => setShowTeamWorkspace(true)}
            onOpenCompareChanges={() => {
              setActiveView('editor');
              setHasVisitedEditor(true);
              setCompareHistoryId(null);
              setShowCompareChanges(true);
            }}
            onOpenVariablesTable={() => {
              setActiveView('editor');
              setHasVisitedEditor(true);
              setInitialVarName(undefined);
              setShowVarsTable(true);
            }}
            onOpenReadyFeed={() => {
              setActiveView('editor');
              setHasVisitedEditor(true);
              setShowReadyFeed(true);
            }}
            onGoHome={() => {
              setShowReadyFeed(false);
              setActiveView('home');
            }}
            onCopyAiPrompt={async () => {
              const text = buildAiPrompt(activeScreen, selectedLayer, unit, 'react-tailwind-ts', 'layer');
              await navigator.clipboard.writeText(text).catch(() => {});
              notify(`Copied AI prompt for "${selectedLayer.name}"`);
            }}
            onCopyMcpJson={async () => {
              const text = buildMcpJson(activeScreen, selectedLayer, unit, 'layer');
              await navigator.clipboard.writeText(text).catch(() => {});
              notify(`Copied MCP JSON for "${selectedLayer.name}"`);
            }}
          />
        )}
        {showCompareChanges && (
          <CompareChangesModal
            bundle={activeScreen}
            unit={unit}
            activeMode={activeTokenMode}
            initialHistoryId={compareHistoryId || undefined}
            initialLayerId={selectedLayer.id}
            onClose={() => setShowCompareChanges(false)}
            onNotify={notify}
          />
        )}
        {showVarsTable && (
          <VariablesTableModal
            bundle={activeScreen}
            activeMode={activeTokenMode}
            initialTarget="css"
            initialTokenName={initialVarName}
            onModeChange={setActiveTokenMode}
            onSelectLayer={layerId => {
              handleSelectLayer(layerId);
              setShowVarsTable(false);
            }}
            onClose={() => setShowVarsTable(false)}
            onNotify={notify}
          />
        )}
        {showShortcuts && (
          <ShortcutsModal
            onClose={() => setShowShortcuts(false)}
            keyboardNav={keyboardNav}
            onToggleKeyboardNav={toggleKeyboardNav}
          />
        )}
      </Suspense>

      {!pwa.isOnline && !offlineBannerDismissed && (
        <div className="pwa-status-pill pwa-offline" role="status" aria-live="polite" data-offline-banner="true">
          <WifiOff size={12} />
          <span>Offline mode · Local workspaces, redlines, Live Preview &amp; exports work offline</span>
          <button
            type="button"
            className="pwa-pill-close"
            onClick={() => setOfflineBannerDismissed(true)}
            aria-label="Dismiss offline notice"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {pwa.isOnline && pwa.swStatus === 'update-available' && (
        <div className="pwa-status-pill pwa-update" role="status" aria-live="polite">
          <RefreshCw size={12} />
          <span>Update ready for DevReady Studio</span>
          <button type="button" className="pwa-pill-action" onClick={pwa.applyUpdate}>
            Reload
          </button>
        </div>
      )}

      {toast && (
        <div className="studio-toast" role="status" aria-live="polite">
          <span>{toast.msg}</span>
          {toast.onUndo && (
            <button
              type="button"
              className="studio-toast-undo"
              onClick={() => {
                const fn = toast.onUndo;
                setToast(null);
                fn?.();
              }}
            >
              {toast.actionLabel || 'Undo'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
