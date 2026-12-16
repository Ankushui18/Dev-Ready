import React from 'react';
import { clearLocalStudioData, describeScopes } from '../lib/localData';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';

interface State {
  error: Error | null;
  /** The destructive action is two clicks apart, and only the second one reaches storage. */
  confirming: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null, confirming: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    // `confirming` goes back to false with it: a re-render after a crash is not a continuation of the conversation
    // where somebody had already agreed to delete their designs.
    return { error, confirming: false };
  }

  componentDidCatch(error: Error) {
    // Keep lightweight diagnostics in dev console without leaking secrets
    console.error('[DevReady Studio] UI error boundary caught:', error);
  }

  private handleReload = () => {
    window.location.hash = '';
    window.location.reload();
  };

  private handleResetCache = () => {
    this.setState({ confirming: true });
  };

  /**
   * The button used to wipe the design database on the first click, while removing `devready:recents` and
   * `devready:pinned` — key names the app stopped using a long time ago, so it destroyed the work and skipped
   * the two things it advertised. `clearLocalStudioData` refuses to delete anything it was not confirmed into,
   * and the design scope deliberately excludes credentials: being stuck is not a request to be signed out.
   */
  private handleConfirmReset = () => {
    const result = clearLocalStudioData(['designs', 'prefs', 'sync'], { confirmed: true });
    console.warn('[DevReady Studio] local data cleared:', result.clearedKeys.length, 'keys, database', result.databaseDropped ? 'dropped' : 'kept');
    this.handleReload();
  };

  private handleCancelReset = () => {
    this.setState({ confirming: false });
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="eb-shell">
        <div className="eb-card">
          <div className="eb-ic">
            <AlertTriangle size={22} />
          </div>
          <h1>Something went wrong</h1>
          <p>
            DevReady Studio encountered an unexpected rendering error. Your Figma files are safe.
          </p>
          <pre className="eb-msg mono">{this.state.error.message || 'Unknown error'}</pre>
          <div className="eb-actions">
            <button type="button" className="fig-btn-primary" onClick={this.handleReload}>
              <RefreshCw size={13} />
              <span>Reload Studio</span>
            </button>
            <button
              type="button"
              className="fig-btn-ghost"
              onClick={this.state.confirming ? this.handleConfirmReset : this.handleResetCache}
            >
              <RotateCcw size={13} />
              <span>{this.state.confirming ? 'Yes, delete my saved designs' : 'Reset local cache…'}</span>
            </button>
            {this.state.confirming ? (
              <div className="eb-confirm" role="alert">
                <strong>This cannot be undone.</strong> It removes{' '}
                {describeScopes(['designs', 'prefs', 'sync']).join('; ')} from this browser. Your Figma file and
                anything you shared as a link are untouched, and you stay signed in.{' '}
                <button type="button" className="eb-cancel" onClick={this.handleCancelReset}>
                  Keep my data
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
