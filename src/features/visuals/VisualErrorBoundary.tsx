import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Code2, RotateCcw, Wrench } from 'lucide-react';
import { repairVisualSpecLocally } from './schemas';

interface VisualErrorBoundaryProps {
  engineLabel: string;
  rawSpec: string;
  onRepairSpec?: (repairedJson: string) => void;
  children: ReactNode;
}

interface VisualErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  showRaw: boolean;
  repairFeedback: string | null;
}

export class VisualErrorBoundary extends Component<
  VisualErrorBoundaryProps,
  VisualErrorBoundaryState
> {
  constructor(props: VisualErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      showRaw: false,
      repairFeedback: null,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<VisualErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error.message || 'Visual engine failed to render this specification.',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {}

  componentDidUpdate(prevProps: VisualErrorBoundaryProps): void {
    if (prevProps.rawSpec !== this.props.rawSpec && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '', repairFeedback: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '', repairFeedback: null });
  };

  private handleRepair = (): void => {
    const repaired = repairVisualSpecLocally(this.props.rawSpec);
    if (repaired && this.props.onRepairSpec) {
      this.props.onRepairSpec(repaired);
      this.setState({ hasError: false, errorMessage: '', repairFeedback: 'Spec repaired.' });
      return;
    }
    this.setState({
      showRaw: true,
      repairFeedback: repaired
        ? 'Valid spec reconstructed — copy from Raw Spec below.'
        : 'Automatic repair could not infer missing fields; inspect Raw Spec below.',
    });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        data-testid="visual-error-fallback"
        className="p-5 bg-desk space-y-3 text-[12.5px] text-ink-secondary"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="w-4 h-4 text-signal-warn shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <div className="font-semibold text-ink">
                {this.props.engineLabel} could not render this specification
              </div>
              <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">
                {this.state.errorMessage}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={this.handleRepair}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium"
            >
              <Wrench className="w-3 h-3" aria-hidden="true" />
              Repair Spec
            </button>
            <button
              type="button"
              onClick={this.handleRetry}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              Retry
            </button>
            <button
              type="button"
              onClick={() => this.setState((s) => ({ showRaw: !s.showRaw }))}
              className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium"
            >
              <Code2 className="w-3 h-3" aria-hidden="true" />
              {this.state.showRaw ? 'Hide JSON' : 'Raw JSON'}
            </button>
          </div>
        </div>

        {this.state.repairFeedback && (
          <div className="text-[11.5px] font-mono text-signal-warn bg-warn-tint border border-warn-border rounded-lg px-3 py-1.5">
            {this.state.repairFeedback}
          </div>
        )}

        {this.state.showRaw && (
          <pre
            spellCheck={false}
            className="p-3.5 rounded-xl bg-paper border border-hairline text-[11.5px] font-mono text-ink overflow-x-auto max-h-60 m-0"
          >
            {this.props.rawSpec}
          </pre>
        )}
      </div>
    );
  }
}
