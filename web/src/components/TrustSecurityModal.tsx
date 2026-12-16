import React, { useRef } from 'react';
import { Globe, KeyRound, Lock, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useFocusTrap } from '../lib/useFocusTrap';

interface TrustSecurityModalProps {
  onClose: () => void;
}

export const TrustSecurityModal: React.FC<TrustSecurityModalProps> = ({ onClose }) => {
  const modalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, onClose);

  const pillars = [
    {
      icon: Lock,
      title: 'Encrypted in your browser, before upload',
      body: 'Cloud share links are encrypted client-side with AES-256-GCM. The key stays in the URL hash (#k=...) and is never sent to us, so the design is readable only by someone you gave the link to. The link itself is the secret, and the server does keep in the clear that it exists, its name, its permissions, its view count and one audit entry per open. So share the URL, not the fact of it.'
    },
    {
      icon: KeyRound,
      title: 'Client-Side Figma Credentials',
      body: 'Read-only Figma tokens stay in your browser (with a 1-click session-only mode that wipes automatically on tab close) and talk directly to api.figma.com.'
    },
    {
      icon: ShieldCheck,
      title: 'Sandboxed Previews & Strict CSP',
      body: 'Live Code Previews render inside a zero-script <iframe sandbox="">. Imported SVGs pass a strict DOMParser tag/attribute allowlist under CSP (script-src self, frame-ancestors none).'
    },
    {
      icon: RefreshCw,
      title: 'Burn-After-N Links & Atomic MCP Rotation',
      body: 'Share links support 24h/7d/30d expiration, max-view burn limits, and owner-only audit logs. Live MCP URLs can be rotated or revoked in one click.'
    },
    {
      icon: Globe,
      title: 'Independent Local-First Architecture',
      body: 'Runs independently in your browser or as an offline desktop PWA via direct URL import, .devready.json files, or the optional local desktop bridge plugin.'
    }
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={modalRef}
        tabIndex={-1}
        className="fig-modal trust-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Security and privacy architecture"
        onClick={e => e.stopPropagation()}
      >
        <div className="fig-modal-head">
          <div className="trust-head-title">
            <ShieldCheck size={15} className="trust-head-ic" />
            <h2>Security &amp; Privacy</h2>
          </div>
          <button className="fig-modal-close" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>

        <div className="fig-modal-body trust-body">
          <p className="trust-intro">
            DevReady Studio is engineered for private product teams. Designs are inspected locally in your browser by default with no mandatory account or telemetry tracking.
          </p>

          <div className="trust-grid">
            {pillars.map(item => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="trust-card">
                  <div className="trust-card-ic">
                    <Icon size={14} />
                  </div>
                  <div className="trust-card-copy">
                    <div className="trust-card-title">{item.title}</div>
                    <div className="trust-card-desc">{item.body}</div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="trust-foot">
            <span>
              Headers: CSP · HSTS · XFO: DENY · Independent tool, not affiliated with or endorsed by Figma, Inc.
            </span>
            <button type="button" className="fig-btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
