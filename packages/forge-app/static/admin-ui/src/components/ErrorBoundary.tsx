import React from 'react';
import { AlertTriangle, RotateCcw, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scope?: string;
  resetKey?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Production React Error Boundary matching VaultS3 dark/light tokens.
 * Deliberately renders a safe, non-sensitive fallback with zero stack-trace
 * exposure or internal implementation details.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  public componentDidCatch(): void {
    // Do not log customer data, tokens, or stack details to external sinks.
  }

  private handleReset = () => {
    this.setState({ hasError: false });
    this.props.onReset?.();
  };

  private handleReload = () => {
    window.location.reload();
  };

  public render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const label = this.props.scope ? `in ${this.props.scope}` : 'while rendering this view';

    return (
      <div className="error-boundary-wrap" role="alert">
        <div className="error-boundary-card">
          <div className="error-boundary-icon" aria-hidden="true">
            <AlertTriangle size={18} strokeWidth={1.6} />
          </div>
          <div className="error-boundary-body">
            <h2 className="error-boundary-title">Something went wrong {label}</h2>
            <p className="error-boundary-desc">
              VaultS3 intercepted an unexpected rendering issue to protect your session. Your backups and bucket data are unaffected.
            </p>
            <div className="error-boundary-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={this.handleReset}>
                <RotateCcw size={13} strokeWidth={1.6} />
                Try again
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={this.handleReload}>
                <RefreshCw size={13} strokeWidth={1.6} />
                Reload app
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
