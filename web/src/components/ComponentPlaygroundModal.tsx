import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Code2, Columns2, Copy, Download, Eye, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { CodeConnectEntry, CodeTarget, DevReadyBundle, InspectLayer, UnitMode } from '../types';
import { generateCode } from '../lib/codegen';
import {
  buildLiveLayerHtmlCss,
  buildSandboxedPreviewDoc,
  type PreviewInteractiveState,
  type PreviewStageSurface
} from '../lib/livePreview';
import { useFocusTrap } from '../lib/useFocusTrap';
import { ArtboardVectorView } from './ArtboardVectorView';

type StageView = 'split' | 'live' | 'design';
type EditorTab = 'html' | 'css' | 'target';

interface ComponentPlaygroundModalProps {
  bundle: DevReadyBundle;
  layer: InspectLayer;
  componentName: string;
  initialMode: string;
  codeTarget: CodeTarget;
  unit: UnitMode;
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
  connectedEntry,
  onClose,
  onNotify
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, onClose);

  const [stageView, setStageView] = useState<StageView>('split');
  const [editorTab, setEditorTab] = useState<EditorTab>('html');
  const [state, setState] = useState<PreviewInteractiveState>('default');
  const [mode, setMode] = useState<string>(initialMode || bundle.tokenModes?.[0] || '');
  const [surface, setSurface] = useState<PreviewStageSurface>('dark');
  const [scale, setScale] = useState<number>(() => {
    if (layer.width <= 180 && layer.height <= 120) return 1.5;
    if (layer.width > 420 || layer.height > 260) return 0.75;
    return 1;
  });
  const [copied, setCopied] = useState(false);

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

  // Build isolated single-layer bundle for the Design reference side
  const isolatedBundle = useMemo<DevReadyBundle>(
    () => ({
      ...bundle,
      width: Math.max(1, Math.round(layer.width)),
      height: Math.max(1, Math.round(layer.height)),
      backgroundColor: 'transparent',
      root: layer
    }),
    [bundle, layer]
  );

  const targetSnippet = useMemo(() => {
    if (connectedEntry) {
      return `${connectedEntry.importPath}\n\n${connectedEntry.snippet}`;
    }
    return generateCode(layer, codeTarget, unit);
  }, [connectedEntry, layer, codeTarget, unit]);

  const srcDoc = useMemo(
    () =>
      buildSandboxedPreviewDoc({
        html: liveHtml,
        css: liveCss,
        state,
        surface,
        scale
      }),
    [liveHtml, liveCss, state, surface, scale]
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
        <div className={`pg-stage-grid view-${stageView}`}>
          {(stageView === 'split' || stageView === 'design') && (
            <div className={`pg-stage surf-${surface}`}>
              <span className="pg-pane-tag">Figma Design</span>
              <div
                className={`pg-comp-wrap state-${state}`}
                style={{
                  width: layer.width * scale,
                  height: layer.height * scale
                }}
              >
                <ArtboardVectorView
                  bundle={isolatedBundle}
                  scale={scale}
                  activeMode={mode || undefined}
                />
              </div>
              <span className="pg-dim-badge mono">
                {Math.round(layer.width)} × {Math.round(layer.height)} · {state}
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
              <div className="seg-inline">
                {[0.75, 1, 1.5, 2].map(sc => (
                  <button key={sc} type="button" className={scale === sc ? 'active' : ''} onClick={() => setScale(sc)}>
                    {sc}×
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Live Editable HTML / CSS / Target Code */}
        <div className="pg-editor-wrap">
          <div className="pg-editor-bar">
            <div className="seg-inline" role="tablist" aria-label="Live code editor tabs">
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'html'}
                className={editorTab === 'html' ? 'active' : ''}
                onClick={() => setEditorTab('html')}
              >
                HTML (Live)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'css'}
                className={editorTab === 'css' ? 'active' : ''}
                onClick={() => setEditorTab('css')}
              >
                CSS (Live)
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={editorTab === 'target'}
                className={editorTab === 'target' ? 'active' : ''}
                onClick={() => setEditorTab('target')}
              >
                {connectedEntry ? 'Code Connect' : codeTarget}
              </button>
            </div>
            <div className="pg-editor-actions">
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

          {editorTab === 'html' ? (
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
          )}
        </div>
      </div>
    </div>
  );
};
