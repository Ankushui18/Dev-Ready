import { memo, useState } from 'react';
import { AlertTriangle, Check, Info } from 'lucide-react';
import type { PreflightFinding, PreflightReport } from '../lib/preflight';

const ICON = { fix: AlertTriangle, note: Info, pass: Check } as const;

function FindingRow({ finding }: { finding: PreflightFinding }) {
  const Icon = ICON[finding.level];
  return (
    <li className={`pf-row pf-${finding.level}`}>
      <span className="pf-icon" aria-hidden="true">
        <Icon size={11} />
      </span>
      <div className="pf-body">
        <span className="pf-label">{finding.label}</span>
        <span className="pf-detail">{finding.detail}</span>
        {finding.how ? <span className="pf-how">{finding.how}</span> : null}
      </div>
      {finding.penalty > 0 ? <span className="pf-cost mono">−{finding.penalty}</span> : null}
    </li>
  );
}

/**
 * "Will this convert cleanly", answered before the code is copied. The score and the verdict are always visible;
 * the rows that cost points are open by default, because they are the actionable ones, and the passes fold away
 * — a list that says "fine, fine, fine" trains people to skip the panel.
 *
 * Deliberately no gauge, ring or colour-by-number animation: the number is only useful if the rows underneath it
 * can be read in the same glance, and each row already names its own deduction.
 */
export const PreflightPanel = memo(function PreflightPanel({
  report,
  scope
}: {
  report: PreflightReport;
  /** What is being scored, so a number over a selected layer is not read as a grade for the screen. */
  scope: 'selection' | 'screen';
}) {
  const [open, setOpen] = useState(false);
  const blockers = report.findings.filter(f => f.level !== 'pass');
  const passes = report.findings.filter(f => f.level === 'pass');
  const shown = open ? report.findings : blockers.length ? blockers : passes;

  return (
    <section className={`pf-panel pf-${report.counts.fix ? 'fix' : report.counts.note ? 'note' : 'clean'}`}>
      <header className="pf-head">
        <span className="pf-score mono" aria-hidden="true">
          {report.score}
        </span>
        <div className="pf-verdict">
          <span className="pf-title">
            Conversion check
            <span className="pf-scope">{scope === 'selection' ? 'this layer' : 'whole screen'}</span>
          </span>
          <span className="pf-line">{report.verdict}</span>
        </div>
        {blockers.length > 0 && passes.length > 0 && (
          <button type="button" className="pf-toggle" onClick={() => setOpen(o => !o)}>
            {open ? 'Hide passes' : `${passes.length} pass${passes.length === 1 ? '' : 'es'}`}
          </button>
        )}
      </header>
      <ul className="pf-list">
        {shown.map(f => (
          <FindingRow key={f.id} finding={f} />
        ))}
      </ul>
      <p className="pf-foot">
        Structure read from {report.layers} {report.layers === 1 ? 'layer' : 'layers'} of this {scope}; contrast,
        colour and spacing come from the whole screen. Nothing here is a promise about your repo or your design
        system.
      </p>
    </section>
  );
});
