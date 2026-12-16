import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Code2, Columns2, Copy, Download, Eye, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { CodeConnectEntry, CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { generateCode } from '../lib/codegen';
import { buildGoogleFontsHrefs } from '../lib/googleFonts';
import {
  buildLiveLayerHtmlCss,
  buildSandboxedPreviewDoc,
  suggestPreviewSurface,
  type PreviewInteractiveState,
  type PreviewStageSurface
} from '../lib/livePreview';
import { useFocusTrap } from '../lib/useFocusTrap';
import { ArtboardVectorView } from './ArtboardVectorView';

type StageView = 'split' | 'live' | 'design';
type EditorTab = 'html' | 'css' | 'target';
type ZoomPreset = 'fit' | 0.5 | 0.75 | 1 | 1.5;

interface ComponentPlaygroundModalProps {
  bundle: DevReadyBundle;
  layer: InspectLayer;
  componentName: string;
  initialMode: string;
  codeTarget: CodeTarget;
  unit: UnitMode;
  /** Show the same fluid output the Code panel is showing. */
  responsive?: boolean;
  connectedEntry?: CodeConnectEntry;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export const ComponentPlaygroundModal: React.FC<ComponentPlaygroundModalProps> = ({
  bundle,
  layer,
  componentName,
  initialMode,
  codeTarget,
  unit,
  responsive,
  connectedEntry,
  onClose,
  onNotify
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  const stageGridRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, onClose);

  const [stageView, setStageView] = useState<StageView>('split');
  const [editorTab, setEditorTab] = useState<EditorTab>('html');
  const [codeCollapsed, setCodeCollapsed] = useState<boolean>(false);
  const [state, setState] = useState<PreviewInteractiveState>('default');
  const [mode, setMode] = useState<string>(initialMode || bundle.tokenModes?.[0] || '');
  const [surface, setSurfaceRaw] = useState<PreviewStageSurface>(() => suggestPreviewSurface(layer));
  const [zoomPreset, setZoomPreset] = useState<ZoomPreset>('fit');
  const [stageBox, setStageBox] = useState<{ width: number; height: number }>({ width: 960, height: 480 });
  const [copied, setCopied] = useState(false);
  const surfaceTouched = useRef(false);

  const setSurface = (next: PreviewStageSurface) => {
    surfaceTouched.current = true;
    setSurfaceRaw(next);
  };

  // Re-derive the contrast-safe stage whenever the developer points the playground at another
  // layer — but never override an explicit manual choice.
  useEffect(() => {
    if (!surfaceTouched.current) setSurfaceRaw(suggestPreviewSurface(layer));
  }, [layer]);

  // Measure the live preview grid so "Fit" always displays the entire screen without clipping top/bottom
  useEffect(() => {
    const el = stageGridRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageBox({ width: rect.width, height: rect.height });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageView, codeCollapsed]);

  const effectiveScale = useMemo(() => {
    if (zoomPreset !== 'fit') return zoomPreset;
    const paneW = stageView === 'split' ? stageBox.width / 2 : stageBox.width;
    const paneH = stageBox.height;
    const availW = Math.max(120, paneW - 52);
    const availH = Math.max(140, paneH - 74);
    const raw = Math.min(availW / Math.max(1, layer.width), availH / Math.max(1, layer.height));
    // Upscale tiny components slightly (up to 1.5x) and scale tall screens down cleanly so the full frame fits
    const cap = layer.width <= 180 && layer.height <= 120 ? 1.5 : 1;
    const clamped = Math.max(0.18, Math.min(cap, raw));
    return Math.round(clamped * 1000) / 1000;
  }, [zoomPreset, stageView, stageBox, layer.width, layer.height]);

  // Generate editable HTML + CSS from the selected Figma layer subtree
  const initialLive = useMemo(
    () => buildLiveLayerHtmlCss(layer, bundle, unit, mode || undefined),
    [layer, bundle, unit, mode]
  );

  const [liveHtml, setLiveHtml] = useState(initialLive.html);
  const [liveCss, setLiveCss] = useState(initialLive.css);
  const [isDirty, setIsDirty] = useState(false);

  // Sync regenerated code when layer/mode changes unless the user edited it manually
  useEffect(() => {
    if (!isDirty) {
      setLiveHtml(initialLive.html);
      setLiveCss(initialLive.css);
    }
  }, [initialLive, isDirty]);

  const isWholeScreen = layer.id === bundle.root.id;

  // Build isolated single-layer bundle for the Design reference side
  const isolatedBundle = useMemo<DevReadyBundle>(
    () => ({
      ...bundle,
      width: Math.max(1, Math.round(layer.width)),
      height: Math.max(1, Math.round(layer.height)),
      // Inspecting the artboard itself must keep the screen's real background, otherwise the
      // Design pane goes transparent while Live stays opaque (two visibly different halves).
      backgroundColor: isWholeScreen ? bundle.backgroundColor : 'transparent',
      root: layer
    }),
    [bundle, layer, isWholeScreen]
  );

  const targetSnippet = useMemo(() => {
    if (connectedEntry) {
      return `${connectedEntry.importPath}\n\n${connectedEntry.snippet}`;
    }
    return generateCode(layer, codeTarget, unit, { responsive });
  }, [connectedEntry, layer, codeTarget, unit, responsive]);

  // A srcdoc iframe is an opaque-origin document: it cannot inherit the studio's own <link>,
  // so every family used by this layer (plus the Inter body default) has to be re-declared.
  const fontsHref = useMemo(
    // The live pane is a srcdoc iframe — a fresh opaque-origin document that cannot see the links
    // the studio injects into its own <head> — so it has to ask for every face itself.
    () => buildGoogleFontsHrefs(layer, [{ family: 'Inter', weights: [400, 500, 600, 700] }], true),
    [layer]
  );

  const srcDoc = useMemo(
    () =>
      buildSandboxedPreviewDoc({
        html: liveHtml,
        css: liveCss,
        state,
        surface,
        scale: effectiveScale,
        width: layer.width,
        height: layer.height,
        fontsHref
      }),
    [liveHtml, liveCss, state, surface, effectiveScale, layer.width, layer.height, fontsHref]
  );

  const handleReset = () => {
    setLiveHtml(initialLive.html);
    setLiveCss(initialLive.css);
    setIsDirty(false);
    onNotify('Reset live code to Figma layer');
  };

  const handleCopyActive = async () => {
    const content =
      editorTab === 'html'
        ? liveHtml
        : editorTab === 'css'
          ? liveCss
          : targetSnippet;
    await navigator.clipboard.writeText(content).catch(() => {});
    setCopied(true);
    onNotify(
      editorTab === 'html'
        ? 'Copied live HTML'
        : editorTab === 'css'
          ? 'Copied live CSS'
          : `Copied ${componentName} snippet`
    );
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadHtml = () => {
    const slug = componentName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'component';
    const blob = new Blob([srcDoc], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-preview.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onNotify(`Downloaded ${slug}-preview.html`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="fig-modal pg-modal pg-modal-live"
        role="dialog"
        aria-modal="true"
        aria-label={`Live code preview — ${componentName}`}
        onClick={e => e.stopPropagation()}
      >
        <div className="fig-modal-head">
          <div className="pg-head-left">
            <h2>Live Preview — {componentName}</h2>
            <span className="pg-sandbox-pill" title="Rendered inside a zero-script sandboxed iframe">
              <ShieldCheck size={11} />
              <span>Sandboxed</span>
            </span>
          </div>
          <div className="pg-head-right">
            <div className="seg-inline" role="group" aria-label="Preview layout">
              <button
                type="button"
                className={stageView === 'split' ? 'active' : ''}
                onClick={() => setStageView('split')}
                title="Design vs Live Code side-by-side"
              >
                <Columns2 size={11} />
                <span>Split</span>
              </button>
              <button
                type="button"
                className={stageView === 'live' ? 'active' : ''}
                onClick={() => setStageView('live')}
                title="Live Rendered HTML/CSS"
              >
                <Code2 size={11} />
                <span>Live Code</span>
              </button>
              <button
                type="button"
                className={stageView === 'design' ? 'active' : ''}
                onClick={() => setStageView('design')}
                title="Original Figma Design"
              >
                <Eye size={11} />
                <span>Design</span>
              </button>
            </div>
            <button className="fig-modal-close" onClick={onClose} aria-label="Close">
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Stage: Design <-> Sandboxed Live Rendered Code */}
        <div ref={stageGridRef} className={`pg-stage-grid view-${stageView}`}>
          {(stageView === 'split' || stageView === 'design') && (
            <div className={`pg-stage pg-design-stage surf-${surface}`}>
              <span className="pg-pane-tag">Figma Design</span>
              <div className="pg-stage-scroll">
                <div
                  className={`pg-comp-wrap state-${state}`}
                  style={{
                    width: Math.ceil(layer.width * effectiveScale),
                    height: Math.ceil(layer.height * effectiveScale)
                  }}
                >
                  <ArtboardVectorView
                    bundle={isolatedBundle}
                    scale={effectiveScale}
                    activeMode={mode || undefined}
                  />
                </div>
              </div>
              <span className="pg-dim-badge mono">
                {Math.round(layer.width)} × {Math.round(layer.height)} · {Math.round(effectiveScale * 100)}% · {state}
              </span>
            </div>
          )}

          {(stageView === 'split' || stageView === 'live') && (
            <div className={`pg-stage pg-live-stage surf-${surface}`}>
              <span className="pg-pane-tag is-live">
                Live Rendered HTML/CSS{isDirty ? ' · Edited' : ''}
              </span>
              <iframe
                className="pg-live-iframe"
                title={`Live HTML/CSS preview of ${componentName}`}
                sandbox=""
                srcDoc={srcDoc}
              />
            </div>
          )}
        </div>

        {/* Interactive Controls */}
        <div className="pg-controls">
          <div className="pg-ctrl-row">
            <span className="pg-ctrl-label">State</span>
            <div className="seg-inline">
              {(['default', 'hover', 'focus', 'active', 'disabled'] as PreviewInteractiveState[]).map(st => (
                <button key={st} type="button" className={state === st ? 'active' : ''} onClick={() => setState(st)}>
                  {st[0].toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="pg-ctrl-row">
            <span className="pg-ctrl-label">Stage</span>
            <div className="pg-ctrl-right">
              {bundle.tokenModes && bundle.tokenModes.length > 1 && (
                <div className="seg-inline">
                  {bundle.tokenModes.map(m => (
                    <button key={m} type="button" className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>
                      {m}
                    </button>
                  ))}
                </div>
              )}
              <div className="seg-inline">
                {(['dark', 'light', 'checker'] as PreviewStageSurface[]).map(s => (
                  <button key={s} type="button" className={surface === s ? 'active' : ''} onClick={() => setSurface(s)}>
                    {s[0].toUpperCase() + s.slice(1)}
                  </button>
                ))}
              </div>
              <div className="seg-inline" role="group" aria-label="Preview zoom">
                {(['fit', 0.5, 0.75, 1, 1.5] as ZoomPreset[]).map(sc => (
                  <button
                    key={String(sc)}
                    type="button"
                    className={zoomPreset === sc ? 'active' : ''}
                    onClick={() => setZoomPreset(sc)}
                    title={sc === 'fit' ? 'Auto-fit full frame in viewport' : `Zoom to ${sc}×`}
                  >
                    {sc === 'fit' ? 'Fit' : `${sc}×`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Live Editable HTML / CSS / Target Code */}
        <div className={`pg-editor-wrap${codeCollapsed ? ' is-collapsed' : ''}`}>
          <div className="pg-editor-bar">
            <div className="seg-inline" role="tablist" aria-label="Live code editor tabs">
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'html'}
                className={editorTab === 'html' ? 'active' : ''}
                onClick={() => {
                  setEditorTab('html');
                  setCodeCollapsed(false);
                }}
              >
                HTML (Live)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'css'}
                className={editorTab === 'css' ? 'active' : ''}
                onClick={() => {
                  setEditorTab('css');
                  setCodeCollapsed(false);
                }}
              >
                CSS (Live)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'target'}
                className={editorTab === 'target' ? 'active' : ''}
                onClick={() => {
                  setEditorTab('target');
                  setCodeCollapsed(false);
                }}
              >
                {connectedEntry ? 'Code Connect' : codeTarget}
              </button>
            </div>
            <div className="pg-editor-actions">
              <button
                type="button"
                className="fig-btn-ghost pg-mini-btn"
                onClick={() => setCodeCollapsed(c => !c)}
                title={codeCollapsed ? 'Expand code editor' : 'Collapse code editor for larger full preview'}
              >
                {codeCollapsed ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                <span>{codeCollapsed ? 'Code' : 'Hide'}</span>
              </button>
              {isDirty && (
                <button type="button" className="fig-btn-ghost pg-mini-btn" onClick={handleReset} title="Reset edits">
                  <RotateCcw size={11} />
                  <span>Reset</span>
                </button>
              )}
              <button type="button" className="fig-btn-ghost pg-mini-btn" onClick={handleDownloadHtml} title="Download standalone HTML preview">
                <Download size={11} />
                <span>.html</span>
              </button>
              <button type="button" className="fig-btn-primary pg-mini-btn" onClick={handleCopyActive}>
                {copied ? <Check size={11} /> : <Copy size={11} />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>

          {!codeCollapsed && (
            editorTab === 'html' ? (
              <textarea
                className="pg-editor-textarea mono"
                value={liveHtml}
                onChange={e => {
                  setLiveHtml(e.target.value);
                  setIsDirty(true);
                }}
                spellCheck={false}
                aria-label="Editable live HTML"
              />
            ) : editorTab === 'css' ? (
              <textarea
                className="pg-editor-textarea mono"
                value={liveCss}
                onChange={e => {
                  setLiveCss(e.target.value);
                  setIsDirty(true);
                }}
                spellCheck={false}
                aria-label="Editable live CSS"
              />
            ) : (
              <pre className="pg-editor-pre mono">{targetSnippet}</pre>
            )
          )}
        </div>
      </div>
    </div>
  );
};
