import { Component, type ErrorInfo, type ReactNode } from 'react';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Council] Uncaught render error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        className="min-h-screen w-full flex items-center justify-center bg-desk text-ink p-6"
      >
        <div className="w-full max-w-md rounded-2xl border border-hairline-strong bg-surface p-6 shadow-lg space-y-4">
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-ink">Something went wrong</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              The workspace encountered an unexpected error. Your saved sessions and drafts remain
              intact.
            </p>
            {this.state.message && (
              <p className="text-[11px] font-mono text-muted-foreground/90 bg-desk/70 border border-hairline rounded-lg px-2.5 py-2 break-words">
                {this.state.message}
              </p>
            )}
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-3 py-1.5 rounded-lg text-xs font-medium border border-hairline-strong bg-surface hover:bg-desk transition-colors"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-accent text-white hover:opacity-95 transition-opacity"
            >
              Reload workspace
            </button>
          </div>
        </div>
      </div>
    );
  }
}
