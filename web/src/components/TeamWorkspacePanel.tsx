/**
 * Team workspace panel — the control surface for /api/project.
 *
 * Kept deliberately short, because the hard part is the protocol behind it (revision-checked writes, one
 * projection shared with the client). What the UI has to do is state plainly: is this workspace shared, who
 * else is in it, is the copy saved, and — the one case a user must never be left guessing at — whose version
 * wins when two people saved at once.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, RefreshCw, Share2, Trash2, UploadCloud, Users, X } from 'lucide-react';
// One definition of the state shape, living with the code that produces it. A panel-declared copy is how
// a UI silently starts lying about a field the hook renamed.
import type { TeamWorkspaceState } from '../lib/useTeamWorkspace';

export type { TeamWorkspaceState };

interface Props {
  state: TeamWorkspaceState;
  /** Name used for presence and for the `updatedBy` stamp; editable in the panel so two people are distinguishable. */
  author: string;
  onAuthorChange?: (name: string) => void;
  /** Edit token for this workspace, present only on a device that created it or joined with the edit link. */
  editToken: string;
  screenCount: number;
  onClose: () => void;
  onCreate: () => void;
  /** Open a workspace from a pasted link — for links that arrived as text in chat or a ticket. */
  onJoin: (link: string) => void;
  onPushNow: () => void;
  onPullNow: () => void;
  /** 'theirs' reloads the server copy over the local one; 'mine' rebases onto their revision and saves. */
  onResolve: (choice: 'theirs' | 'mine') => void;
  onDisable: () => void;
  onDelete: () => void;
  onNotify: (msg: string) => void;
}

function fmtBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtAgo(ms: number): string {
  if (!ms) return 'never';
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 45) return 'just now';
  if (sec < 90) return 'a minute ago';
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86400)} d ago`;
}

export const TeamWorkspacePanel: React.FC<Props> = ({
  state,
  author,
  onAuthorChange,
  editToken,
  screenCount,
  onClose,
  onCreate,
  onJoin,
  onPushNow,
  onPullNow,
  onResolve,
  onDisable,
  onDelete,
  onNotify
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<'edit' | 'read'>(editToken ? 'edit' : 'read');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [joinLink, setJoinLink] = useState('');
  const [, tick] = useState(0);

  // "3 min ago" has to age while the panel is open, or it lies.
  useEffect(() => {
    const t = setInterval(() => tick(n => n + 1), 20000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    cardRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The fragment is the whole point: `#k=` is never sent to the server by the browser and never appears in
  // access logs, so the same short link can mean "come work here" or "come look" depending on which half you
  // kept. Without a token on this device there is no edit link to show — the creator holds it.
  const baseUrl = state.id ? `${window.location.origin}/?p=${encodeURIComponent(state.id)}` : '';
  const linkValue = mode === 'edit' && editToken ? `${baseUrl}#k=${encodeURIComponent(editToken)}` : baseUrl;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(linkValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
      onNotify(mode === 'edit' ? 'Editable link copied — anyone with it can save to this workspace' : 'Read-only link copied');
    } catch {
      onNotify('Clipboard blocked — select the link and copy it manually');
    }
  };

  const statusTone = state.conflict ? 'warn' : !state.enabled ? 'off' : state.durable ? 'ok' : 'local';
  const statusCopy = state.conflict
    ? 'Your edit is held — someone else saved first'
    : !state.enabled
      ? 'Not shared yet'
      : !state.durable
        ? 'Shared on this instance only — a cold start could drop it'
        : state.saving
          ? 'Saving…'
          : `In sync · rev ${state.rev}`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div ref={cardRef} tabIndex={-1} className="fig-modal team-modal" role="dialog" aria-modal="true" aria-label="Team workspace">
        <div className="fig-modal-head">
          <h2>
            <Share2 size={14} /> Team workspace
          </h2>
          <button className="fig-modal-close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="fig-modal-body">
          <div className={`team-status team-status-${statusTone}`}>
            <span className="team-status-dot" />
            <div className="team-status-copy">
              <strong>{state.enabled ? state.name || 'Shared workspace' : 'Local workspace'}</strong>
              <span>
                {statusCopy}
                {state.enabled ? ` · saved ${fmtAgo(state.lastSyncedAt)}` : ''}
                {state.enabled && state.updatedBy ? ` · by ${state.updatedBy}` : ''}
              </span>
            </div>
            {state.enabled && (
              <span className="team-rev" title="Every accepted write raises the revision. A write based on an older revision is refused.">
                rev {state.rev}
              </span>
            )}
          </div>

          {state.error && (
            <div className="fig-alert-err">
              <X size={13} />
              <span>{state.error}</span>
            </div>
          )}

          {state.conflict && (
            <div className="team-conflict">
              <p>
                The server is at <strong>rev {state.conflictServerRev}</strong> and your copy is based on an older
                one, so nothing has been overwritten. Pick which version this browser should follow.
              </p>
              <div className="team-conflict-actions">
                <button className="fig-btn-primary" onClick={() => onResolve('theirs')} type="button">
                  <Download size={13} /> Load their version
                </button>
                <button className="fig-btn-ghost" onClick={() => onResolve('mine')} type="button">
                  <UploadCloud size={13} /> Keep mine and save
                </button>
              </div>
            </div>
          )}

          {!state.enabled ? (
            <div className="team-off">
              <p>
                A shared workspace keeps these <strong>{screenCount}</strong> imported{' '}
                {screenCount === 1 ? 'screen' : 'screens'} — layers, tokens, redlines, annotations and generated
                code — in one place your team can open from a link. Only structure is stored: the PNG backdrop and
                this browser&rsquo;s change log never leave it, which is what keeps a whole workspace a few hundred
                kilobytes instead of tens of megabytes.
              </p>
              {!state.durable && (
                <p className="team-warn">
                  This deployment has no durable store configured, so a shared workspace would live in a single
                  serverless instance and could vanish between requests. Point the app at Supabase (or Upstash
                  Redis) first — <code>web/supabase/schema.sql</code> is the whole setup.
                </p>
              )}
              <button className="fig-btn-primary full" onClick={onCreate} type="button" disabled={!screenCount || state.saving}>
                {state.saving ? <RefreshCw size={13} className="spin" /> : <Share2 size={13} />}
                <span>{state.saving ? 'Creating…' : `Share ${screenCount ? `these ${screenCount} screens` : 'my workspace'} with my team`}</span>
              </button>
              <div className="fig-input-row team-join-row">
                <input
                  type="url"
                  className="fig-input"
                  placeholder="…or open a teammate's workspace link"
                  value={joinLink}
                  onChange={e => setJoinLink(e.target.value)}
                  aria-label="Workspace link"
                />
                <button
                  className="fig-btn-ghost"
                  type="button"
                  disabled={!joinLink.trim()}
                  onClick={() => {
                    onJoin(joinLink);
                    setJoinLink('');
                  }}
                >
                  <Download size={12} />
                  <span>Open</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="fig-modal-section">
                <div className="fig-modal-sec-label">Link</div>
                <div className="fig-input-row">
                  <input type="text" readOnly value={linkValue} className="fig-input" onFocus={e => e.currentTarget.select()} />
                  <button className="fig-btn-ghost" type="button" onClick={copy}>
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                {editToken && (
                  <div className="team-link-mode">
                    <button type="button" className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>
                      Can edit
                    </button>
                    <button type="button" className={mode === 'read' ? 'on' : ''} onClick={() => setMode('read')}>
                      View only
                    </button>
                  </div>
                )}
                <p className="fig-hint-line">
                  {mode === 'edit' && editToken
                    ? 'Holders can save. The revision check means two people writing at once never silently overwrite each other.'
                    : 'Holders can inspect, annotate and copy code, but cannot save to the workspace.'}
                </p>
              </div>

              <div className="fig-modal-section">
                <div className="fig-modal-sec-label">Who is in it</div>
                <div className="team-viewers">
                  <Users size={13} />
                  {state.viewers.length ? (
                    <span>{state.viewers.map(v => v.name).join(' · ')}</span>
                  ) : (
                    <span className="team-muted">Only you right now</span>
                  )}
                </div>
                {onAuthorChange ? (
                  <label className="team-author-row">
                    <span className="team-author-lbl">You appear as</span>
                    <input
                      className="team-author-input"
                      value={author}
                      maxLength={48}
                      onChange={e => onAuthorChange(e.target.value)}
                      aria-label="Your display name for this workspace"
                    />
                  </label>
                ) : null}
                <p className="fig-hint-line">
                  A 5-minute window, refreshed while the tab is open
                  {state.lastSeen ? ` · last seen ${fmtAgo(state.lastSeen)}` : ''}. That is a presence hint, not a
                  claim about who is watching — there is no account here, only a per-browser id.
                </p>
              </div>

              <div className="fig-modal-section">
                <div className="fig-modal-sec-label">Sync</div>
                <div className="team-sync-row">
                  <button className="fig-btn-ghost" type="button" onClick={onPushNow} disabled={state.saving || !state.editable || state.conflict}>
                    {state.saving ? <RefreshCw size={12} className="spin" /> : <UploadCloud size={12} />}
                    <span>Save now</span>
                  </button>
                  <button className="fig-btn-ghost" type="button" onClick={onPullNow} disabled={state.saving}>
                    <Download size={12} />
                    <span>Reload from server</span>
                  </button>
                  <span className="team-muted">
                    {fmtBytes(state.bytes)} shared
                    {state.strippedBytes ? ` · ${fmtBytes(state.strippedBytes)} kept local` : ''}
                  </span>
                </div>
                <p className="fig-hint-line">
                  {state.dirty ? 'You have changes this browser has not sent yet. ' : ''}
                  {state.conflict
                    ? 'Pushing is paused until you choose above. '
                    : state.editable
                      ? `Server is at rev ${state.rev}; edits are pushed a few seconds after you stop typing. `
                      : 'Read-only: saving needs the edit link from whoever created this workspace. '}
                  {!state.atomic &&
                    'This store cannot arbitrate two saves in one step, so the check is best-effort — one person at a time. '}
                  {state.degraded && 'The durable store is degraded; this instance is serving from memory. '}
                </p>
              </div>

              <div className="fig-modal-section">
                <div className="fig-modal-sec-label">Sharing</div>
                <div className="team-danger-row">
                  <button className="fig-btn-ghost" type="button" onClick={onDisable}>
                    <span>Stop sharing on this device</span>
                  </button>
                  {state.editable &&
                    (confirmDelete ? (
                      <button className="fig-btn-danger" type="button" onClick={onDelete}>
                        <Trash2 size={11} />
                        <span>Yes, delete for everyone</span>
                      </button>
                    ) : (
                      <button className="fig-btn-ghost" type="button" onClick={() => setConfirmDelete(true)}>
                        <span>Delete workspace</span>
                      </button>
                    ))}
                </div>
                <p className="fig-hint-line">
                  Rows expire 90 days after the last write. Backend: <span className="mono">{state.backend}</span> ·{' '}
                  {state.screens} screens · {fmtBytes(state.bytes)}
                </p>
              </div>
            </>
          )}
        </div>

        <div className="fig-modal-foot">
          <button className="fig-btn-ghost" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
