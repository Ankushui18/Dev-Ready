import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileJson,
  Globe,
  Link2,
  Loader2,
  Lock,
  Package,
  Share2,
  ShieldCheck,
  Trash2,
  Users,
  X
} from 'lucide-react';
import type { DevReadyBundle, ReviewAck } from '../types';
import {
  createEncryptedShareLink,
  encodeClipboardBundle,
  fetchShareLinkAudit,
  getSavedShareLinks,
  revokeCloudShareLink,
  shareLinkAdvice,
  type SavedShareLink,
  type ShareLinkAuditSummary
} from '../lib/transfer';
import { buildHandoffReview, reviewMarkdown, withReviewAck, withoutReviewAck } from '../lib/review';
import { buildStandaloneHtml } from '../lib/codegen';
import { buildDevStarterPackZip, triggerBlobDownload } from '../lib/assetExport';
import { fmtMod } from '../lib/platform';
import { useFocusTrap } from '../lib/useFocusTrap';

interface ShareModalProps {
  bundle: DevReadyBundle;
  onClose: () => void;
  onNotify: (msg: string) => void;
  /**
   * The other half of sharing. A handoff link is a frozen snapshot for one reviewer; a team workspace is a
   * live row several people can keep editing. Users pick wrong here constantly, so both are offered side by side.
   */
  onOpenTeamWorkspace?: () => void;
  /**
   * Recording an exception. Optional because the dialog is also mounted from paths that cannot write (a read-only
   * shared view), and a review that cannot save must still show its findings.
   */
  onReviewAcksChange?: (acks: ReviewAck[]) => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  bundle,
  onClose,
  onNotify,
  onOpenTeamWorkspace,
  onReviewAcksChange
}) => {
  const modalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, onClose);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{
    backend: string;
    durable?: boolean;
    ttlDays: number;
    encrypted: boolean;
    strippedScreenshot?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [exportingPack, setExportingPack] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [ttlDays, setTtlDays] = useState<1 | 7 | 30>(7);
  const [maxViews, setMaxViews] = useState<number | null>(null);
  const [auditMap, setAuditMap] = useState<Record<string, ShareLinkAuditSummary>>({});
  const [auditingId, setAuditingId] = useState<string | null>(null);
  const [activeLinks, setActiveLinks] = useState<SavedShareLink[]>(() => getSavedShareLinks(bundle.id));
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setActiveLinks(getSavedShareLinks(bundle.id));
  }, [bundle.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const linkInputRef = useRef<HTMLInputElement>(null);

  /**
   * Copy, and tell the caller whether the clipboard actually took it. Every other copy in this modal is a
   * convenience; this one is the delivery, and a silent `writeText(x).catch(() => {})` next to a "Copied"
   * toast is exactly how "share to Slack" ends with nothing in the message box: the browser refused the
   * write (permission, focus, a document that is not focused because the modal owns it), the toast lied,
   * and ⌘V pasted whatever was there before. The fallback selects the text instead, so ⌘C still works.
   */
  /**
   * The pre-handoff review of exactly the payload about to leave this dialog. Memoised on the bundle because
   * `buildHandoffReview` walks the tree four times (lint, styleguide, a11y, preflight) and this modal re-renders
   * on every keystroke of the name field.
   */
  const review = useMemo(() => buildHandoffReview(bundle), [bundle]);
  // Which row's reason is being written, and the draft. Kept in the dialog rather than in a prompt() because a
  // reason typed into a browser chrome dialog is a reason nobody writes.
  const [ackFor, setAckFor] = useState<string | null>(null);
  const [ackDraft, setAckDraft] = useState('');

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* the selection fallback below is the answer */
    }
    try {
      const scratch = document.createElement('textarea');
      scratch.value = text;
      scratch.setAttribute('readonly', '');
      scratch.style.position = 'fixed';
      scratch.style.top = '-1000px';
      scratch.style.opacity = '0';
      document.body.appendChild(scratch);
      scratch.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(scratch);
      return ok;
    } catch {
      return false;
    }
  };

  const handleCreateLink = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await createEncryptedShareLink(bundle, {
        access: 'comment',
        ttlDays,
        maxViews
      });
      setShareUrl(res.url);
      setMeta({
        backend: res.backend,
        durable: res.durable,
        ttlDays: res.ttlDays,
        encrypted: res.encrypted,
        strippedScreenshot: res.strippedScreenshot
      });
      setActiveLinks(getSavedShareLinks(bundle.id));
      const advice = shareLinkAdvice(res.url, {
        durable: res.durable,
        backend: res.backend,
        strippedScreenshot: res.strippedScreenshot
      });
      if (await copyText(res.url)) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
        onNotify(
          res.backend === 'hash'
            ? `Self-contained link copied · ${advice.chars.toLocaleString('en-US')} characters — paste it into a browser, not a chat window`
            : 'Encrypted link copied to clipboard'
        );
      } else {
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
        onNotify(`Clipboard blocked — the link is selected, press ${fmtMod('C')}`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create share link');
    } finally {
      setLoading(false);
    }
  };

  const handleInspectAudit = async (item: SavedShareLink) => {
    if (!item.revokeToken || auditingId) return;
    setAuditingId(item.id);
    setError(null);
    try {
      const summary = await fetchShareLinkAudit(item.id, item.revokeToken);
      setAuditMap(prev => ({ ...prev, [item.id]: summary }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not fetch link audit log');
    } finally {
      setAuditingId(null);
    }
  };

  const handleRevoke = async (item: SavedShareLink) => {
    if (!item.revokeToken) return;
    setRevokingId(item.id);
    setError(null);
    try {
      await revokeCloudShareLink(item.id, item.revokeToken);
      setActiveLinks(getSavedShareLinks(bundle.id));
      if (shareUrl === item.url) setShareUrl(null);
      onNotify('Shared link revoked — no longer accessible');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to revoke link');
    } finally {
      setRevokingId(null);
    }
  };

  const downloadText = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const slug =
    bundle.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'screen';

  const handleExportStarterPack = async () => {
    if (exportingPack) return;
    setExportingPack(true);
    try {
      const { blob, filename, fileCount, raster } = await buildDevStarterPackZip(bundle, {
        codeTarget: 'react-tailwind-ts',
        unit: 'px',
        includePngs: true,
        // 1× for a developer's own asset pipeline, 2× for retina. The plan clamps each asset to the pixels its
        // source really holds, so asking for both never invents resolution.
        rasterScales: [1, 2] as const,
        // The one-click pack is the artefact a developer actually opens, so it carries the lossless master and the
        // small modern sibling for every raster; MANIFEST.md inside explains whatever was refused.
        rasterFormats: ['png', 'webp']
      });
      triggerBlobDownload(blob, filename);
      onNotify(
        `Exported ${filename} (${fileCount} files${
          raster.ran ? ` · ${raster.files.length} rasters${raster.skipped.length ? `, ${raster.skipped.length} skipped` : ''}` : ''
        })`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to package Dev Starter Pack');
    } finally {
      setExportingPack(false);
    }
  };

  const handleExportHtml = () => {
    const html = buildStandaloneHtml(bundle);
    downloadText(html, `${slug}-devready.html`, 'text/html;charset=utf-8');
    onNotify(`Exported ${slug}-devready.html`);
  };

  const handleExportJson = () => {
    downloadText(JSON.stringify(bundle, null, 2), `${slug}.devready.json`, 'application/json;charset=utf-8');
    onNotify(`Exported ${slug}.devready.json`);
  };

  const handleCopyClipboardBundle = async () => {
    try {
      const encoded = await encodeClipboardBundle(bundle);
      await navigator.clipboard.writeText(encoded);
      // A code this long is pasted into a chat window, so say how long it is and what it left out —
      // the raster backdrop is the one thing that turns a 6 KB code into a 400 KB one.
      const size = `${Math.max(1, Math.round(encoded.length / 1024))} KB`;
      onNotify(bundle.screenshotDataUrl ? `Copied ${size} code · PNG backdrop stays in .devready.json` : `Copied ${size} code`);
    } catch {
      setError('Could not access clipboard — export .devready.json instead.');
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="fig-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Share screen"
        onClick={e => e.stopPropagation()}
      >
        {/* Native Figma UI3 Share Header */}
        <div className="fig-modal-head">
          <h2>Share &ldquo;{bundle.name}&rdquo;</h2>
          <button className="fig-modal-close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        {/* Link Share Block */}
        <div className="fig-modal-body">
          <div className="fig-share-access">
            <div className="fig-access-ic">
              <Globe size={14} />
            </div>
            <div className="fig-access-copy">
              <div className="fig-access-title">Anyone with the link</div>
              <div className="fig-access-sub">
                {meta?.backend === 'hash'
                  ? 'Permanent portable link · Full inspection & codegen · No login needed'
                  : meta?.backend === 'upstash' || meta?.backend === 'supabase' || meta?.durable
                    ? `Can inspect & copy code · ${meta.ttlDays}d · encrypted in your browser · survives restarts`
                    : 'Opens full interactive inspection, redlines & codegen in any browser'}
              </div>
            </div>
          </div>

          {/*
           * The review gate, in the one moment a designer is about to hand work over. This is not a second opinion
           * invented here: it is the *same* function whose output goes into HANDOFF.md and into the agent context,
           * so the number read in this dialog is the number the developer receives. Sharing never stops on a fail —
           * an 8px tap target is sometimes exactly the spec — but it can no longer be invisible.
           */}
          <div className="rg-gate" data-rg-state={review.counts.fix ? 'fix' : review.counts.note ? 'note' : 'clean'}>
            <div className="rg-head">
              <ShieldCheck size={13} aria-hidden="true" />
              <span className="rg-title">Before you share</span>
              <button
                type="button"
                className="fig-btn-ghost"
                onClick={() =>
                  copyText(reviewMarkdown(review).join('\n')).then(ok =>
                    onNotify(ok ? 'Review copied — paste it into the ticket' : 'Clipboard blocked — copy the rows by hand')
                  )
                }
              >
                Copy review
              </button>
            </div>
            <p className="rg-verdict">{review.verdict}</p>
            {review.items.some(item => item.level !== 'ok' || item.ack) ? (
              <ul className="rg-list">
                {review.items
                  .filter(item => item.level !== 'ok' || item.ack)
                  .slice(0, 4)
                  .map(item => (
                    <li key={item.id} className={`rg-row ${item.ack ? 'rg-ack' : `rg-${item.level}`}`}>
                      <span className="rg-chip mono">{item.ack ? 'ok' : item.level}</span>
                      <span className="rg-label">{item.label}</span>
                      {/*
                       * `ackKey` is present only on rows the review allows to be answered. A contrast failure has
                       * no Ignore button, on purpose: WCAG is not a style preference, and a gate that can be
                       * muted on the two findings that hurt people is not a gate.
                       */}
                      {item.ack ? (
                        <span className="rg-ack-note" title={item.ack.reason}>
                          &ldquo;{item.ack.reason}&rdquo;
                          {onReviewAcksChange ? (
                            <button
                              type="button"
                              className="rg-ack-undo"
                              onClick={() => {
                                onReviewAcksChange(withoutReviewAck(bundle.reviewAcks, item.ackKey || ''));
                                onNotify('Exception cleared — the finding is back');
                              }}
                            >
                              undo
                            </button>
                          ) : null}
                        </span>
                      ) : item.ackKey && onReviewAcksChange ? (
                        <button
                          type="button"
                          className="rg-ack-open"
                          onClick={() => {
                            setAckFor(item.ackKey || null);
                            setAckDraft('');
                          }}
                        >
                          intentional?
                        </button>
                      ) : null}
                      {ackFor && item.ackKey === ackFor ? (
                        <span className="rg-ack-form">
                          <input
                            className="fig-input rg-ack-input"
                            autoFocus
                            value={ackDraft}
                            maxLength={240}
                            placeholder="Why is this on purpose? It goes into HANDOFF.md."
                            onChange={e => setAckDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                const next = withReviewAck(bundle.reviewAcks, ackFor, ackDraft);
                                onReviewAcksChange?.(next);
                                setAckFor(null);
                                onNotify(ackDraft.trim() ? 'Recorded as intentional' : 'Nothing recorded — a reason is required');
                              }
                              if (e.key === 'Escape') setAckFor(null);
                            }}
                          />
                          <button
                            type="button"
                            className="fig-btn-ghost"
                            onClick={() => {
                              onReviewAcksChange?.(withReviewAck(bundle.reviewAcks, ackFor, ackDraft));
                              setAckFor(null);
                              onNotify(ackDraft.trim() ? 'Recorded as intentional' : 'Nothing recorded — a reason is required');
                            }}
                          >
                            Save
                          </button>
                        </span>
                      ) : null}
                    </li>
                  ))}
              </ul>
            ) : null}
          </div>

          {!shareUrl ? (
            <>
              <div className="share-perm-row">
                <div className="share-perm-group">
                  <span className="share-perm-lbl">Expires</span>
                  <div className="seg-inline">
                    {([1, 7, 30] as const).map(d => (
                      <button
                        key={d}
                        type="button"
                        className={ttlDays === d ? 'active' : ''}
                        onClick={() => setTtlDays(d)}
                      >
                        {d === 1 ? '24h' : `${d}d`}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="share-perm-group">
                  <span className="share-perm-lbl">View limit</span>
                  <div className="seg-inline">
                    {([
                      [null, '∞'],
                      [5, '5'],
                      [25, '25']
                    ] as const).map(([val, lbl]) => (
                      <button
                        key={lbl}
                        type="button"
                        className={maxViews === val ? 'active' : ''}
                        onClick={() => setMaxViews(val)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <button
                className="fig-btn-primary full"
                onClick={handleCreateLink}
                disabled={loading}
              >
                {loading ? <Loader2 size={13} className="spin" /> : <Link2 size={13} />}
                <span>{loading ? 'Creating share link…' : 'Create & copy share link'}</span>
              </button>
            </>
          ) : (
            <>
              <div className="fig-input-row">
                <input
                  ref={linkInputRef}
                  type="text"
                  readOnly
                  value={shareUrl}
                  className="fig-input"
                  onFocus={e => e.currentTarget.select()}
                />
                <button
                  className="fig-btn-primary"
                  onClick={async () => {
                    if (await copyText(shareUrl)) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1600);
                      onNotify('Link copied');
                    } else {
                      linkInputRef.current?.focus();
                      linkInputRef.current?.select();
                      onNotify(`Clipboard blocked — the link is selected, press ${fmtMod('C')}`);
                    }
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              {(() => {
                const advice = shareLinkAdvice(shareUrl, {
                  durable: Boolean(meta?.durable),
                  backend: meta?.backend || 'hash',
                  strippedScreenshot: meta?.strippedScreenshot
                });
                const canShare =
                  typeof navigator !== 'undefined' &&
                  typeof navigator.share === 'function' &&
                  (!navigator.canShare || navigator.canShare({ url: shareUrl, title: bundle.name }));
                return (
                  <>
                    <p className={`fig-hint-line${advice.tooLongForChat ? ' share-too-long' : ''}`} style={{ marginTop: 8 }}>
                      {advice.note}
                    </p>
                    <div className="share-alt-row">
                      {canShare && (
                        <button
                          type="button"
                          className="fig-btn-clipboard"
                          title="Hand the link to your system's share sheet, so no chat client has to paste it"
                          onClick={() => {
                            navigator
                              .share({ title: 'DevReady', text: bundle.name, url: shareUrl })
                              .then(() => onNotify('Shared'))
                              .catch(() => {
                                /* dismissed — not an error worth a toast */
                              });
                          }}
                        >
                          <Share2 size={12} />
                          <span>Share…</span>
                        </button>
                      )}
                      <button type="button" className="fig-btn-clipboard" onClick={handleExportJson}>
                        <Download size={12} />
                        <span>Send the .devready.json file instead</span>
                      </button>
                    </div>
                  </>
                );
              })()}
            </>
          )}

          {error && (
            <div className="fig-alert-err">
              <AlertCircle size={13} />
              <span>{error}</span>
            </div>
          )}

          {activeLinks.length > 0 && (
            <div className="share-active-list">
              <div className="share-active-label">
                <span>Active links ({activeLinks.length})</span>
                <span className="mono">Revoke anytime</span>
              </div>
              {activeLinks.slice(0, 4).map(item => (
                <div key={item.id} className="share-active-row">
                  <div className="share-active-info">
                    <span className="share-active-id mono">?s={item.id}</span>
                    <span className="share-active-meta">
                      Created{' '}
                      {new Date(item.createdAt).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric'
                      })}
                      {auditMap[item.id] ? ` · ${auditMap[item.id].viewCount} views` : ''}
                    </span>
                  </div>
                  <div className="share-active-actions">
                    {item.revokeToken && (
                      <button
                        type="button"
                        className="quiet-icon-btn"
                        disabled={auditingId === item.id}
                        onClick={() => handleInspectAudit(item)}
                        title="Check link views & access audit"
                      >
                        {auditingId === item.id ? <Loader2 size={11} className="spin" /> : <Eye size={11} />}
                      </button>
                    )}
                    <button
                      type="button"
                      className="quiet-icon-btn"
                      onClick={() => {
                        copyText(item.url).then(ok => onNotify(ok ? 'Link copied' : `Clipboard blocked — copy the link from the row, or press ${fmtMod('C')}`));
                        onNotify('Link copied');
                      }}
                      title="Copy link"
                    >
                      <Copy size={11} />
                    </button>
                    {item.revokeToken && (
                      <button
                        type="button"
                        className="share-revoke-btn"
                        disabled={revokingId === item.id}
                        onClick={() => handleRevoke(item)}
                        title="Revoke link immediately"
                      >
                        {revokingId === item.id ? (
                          <Loader2 size={11} className="spin" />
                        ) : (
                          <Trash2 size={11} />
                        )}
                        <span>Revoke</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Hairline Section Divider + Flat Offline Export Rows */}
        <div className="fig-modal-section">
          <div className="fig-modal-sec-label">Offline export</div>

          <button className="fig-menu-row" onClick={handleExportStarterPack} disabled={exportingPack}>
            {exportingPack ? (
              <Loader2 size={14} className="fig-menu-ic spin" />
            ) : (
              <Package size={14} className="fig-menu-ic" />
            )}
            <div className="fig-menu-text">
              <span className="fig-menu-title">Dev Starter Pack (.zip)</span>
              <span className="fig-menu-sub">tokens.css · tailwind.theme.css · React TSX · assets · HANDOFF.md</span>
            </div>
            <Download size={13} className="fig-menu-trail" />
          </button>

          <button className="fig-menu-row" onClick={handleExportHtml}>
            <FileCode2 size={14} className="fig-menu-ic" />
            <div className="fig-menu-text">
              <span className="fig-menu-title">Interactive HTML</span>
              <span className="fig-menu-sub">Standalone inspect file for Slack or Drive</span>
            </div>
            <Download size={13} className="fig-menu-trail" />
          </button>

          <button className="fig-menu-row" onClick={handleExportJson}>
            <FileJson size={14} className="fig-menu-ic" />
            <div className="fig-menu-text">
              <span className="fig-menu-title">.devready.json</span>
              <span className="fig-menu-sub">Drop into any DevReady Studio tab</span>
            </div>
            <Download size={13} className="fig-menu-trail" />
          </button>

          <button className="fig-menu-row" onClick={handleCopyClipboardBundle}>
            <Copy size={14} className="fig-menu-ic" />
            <div className="fig-menu-text">
              <span className="fig-menu-title">Copy share code</span>
              <span className="fig-menu-sub">Layers, tokens &amp; code · paste with {fmtMod('V')} anywhere</span>
            </div>
            <Copy size={12} className="fig-menu-trail" />
          </button>
        </div>

        {/* Hairline Footer */}
        <div className="fig-modal-foot">
          <span className="fig-foot-meta">
            <Lock size={11} />
            <span>Key stays in URL #hash · Never sent to server</span>
          </span>
          {onOpenTeamWorkspace && (
            <button
              className="fig-btn-ghost share-team-cta"
              onClick={onOpenTeamWorkspace}
              title="A link several people can keep editing — redlines, annotations and saves — instead of one frozen snapshot"
            >
              <Users size={11} />
              <span>Share the whole workspace</span>
            </button>
          )}
          <button className="fig-btn-ghost" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
