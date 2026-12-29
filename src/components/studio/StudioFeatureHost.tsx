import {
  Component,
  Suspense,
  useEffect,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { Button } from '../ui';
import { WorkspaceViewFallback } from '../app/WorkspaceViewFallback';
import {
  studioFeatureRegistry,
  useStudioFeature,
  type StudioFeatureComponentProps,
} from './featurePanelRegistry';

interface FeatureErrorBoundaryProps {
  featureId: string;
  featureLabel: string;
  onClose: () => void;
  children: ReactNode;
}

interface FeatureErrorBoundaryState {
  error: Error | null;
}

class StudioFeatureErrorBoundary extends Component<
  FeatureErrorBoundaryProps,
  FeatureErrorBoundaryState
> {
  override state: FeatureErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): FeatureErrorBoundaryState {
    return { error };
  }

  override componentDidUpdate(prevProps: FeatureErrorBoundaryProps): void {
    if (prevProps.featureId !== this.props.featureId && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[StudioFeatureHost] Feature "${this.props.featureId}" crashed:`, error, info);
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <aside
          data-testid={`studio-feature-error-${this.props.featureId}`}
          className="w-[360px] max-w-[92vw] shrink-0 h-full border-l border-hairline bg-surface flex flex-col z-30"
        >
          <div className="h-10 px-3 border-b border-hairline flex items-center justify-between gap-2 bg-desk">
            <span className="text-xs font-medium text-ink truncate">
              {this.props.featureLabel}
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={this.props.onClose}
              aria-label={`Close ${this.props.featureLabel}`}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <div className="p-4 space-y-3">
            <div className="rounded-lg border border-error-border bg-error-tint p-3 flex items-start gap-2.5">
              <AlertTriangle className="size-4 text-signal-error shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium text-ink">
                  Unable to render {this.props.featureLabel}
                </p>
                <p className="text-xs text-ink-muted break-words">
                  {this.state.error.message || 'An unexpected rendering error occurred.'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="xs"
                onClick={() => this.setState({ error: null })}
              >
                Retry
              </Button>
              <Button variant="ghost" size="xs" onClick={this.props.onClose}>
                Close
              </Button>
            </div>
          </div>
        </aside>
      );
    }
    return this.props.children;
  }
}

export interface StudioFeatureHostProps extends StudioFeatureComponentProps {
  featureId: string | null;
}

export function StudioFeatureHost({
  featureId,
  session,
  draftMarkdown,
  summaries,
  onClose,
  onSelectSession,
  onSessionUpdated,
  onInsertMarkdown,
  onOpenLibraryPassage,
  onShowToast,
  onOpenWholeThesisExport,
  initialClaimText,
}: StudioFeatureHostProps) {
  const feature = useStudioFeature(featureId);

  useEffect(() => {
    if (!feature) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [feature, onClose]);

  if (!feature) return null;

  const LazyComponent = studioFeatureRegistry.getLazyComponent(feature.id);
  if (!LazyComponent) return null;

  const fallback = (
    <aside
      data-testid={`studio-feature-loading-${feature.id}`}
      className="w-[360px] max-w-[92vw] shrink-0 h-full border-l border-hairline bg-surface flex flex-col z-30"
    >
      <div className="h-10 px-3 border-b border-hairline flex items-center justify-between bg-desk">
        <span className="text-xs font-medium text-ink">{feature.label}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={onClose}
          aria-label={`Close ${feature.label}`}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="flex-1 overflow-hidden">
        <WorkspaceViewFallback label={feature.label} />
      </div>
    </aside>
  );

  return (
    <StudioFeatureErrorBoundary
      featureId={feature.id}
      featureLabel={feature.label}
      onClose={onClose}
    >
      <Suspense fallback={fallback}>
        <LazyComponent
          session={session}
          draftMarkdown={draftMarkdown}
          summaries={summaries}
          onClose={onClose}
          onSelectSession={onSelectSession}
          onSessionUpdated={onSessionUpdated}
          onInsertMarkdown={onInsertMarkdown}
          onOpenLibraryPassage={onOpenLibraryPassage}
          onShowToast={onShowToast}
          onOpenWholeThesisExport={onOpenWholeThesisExport}
          initialClaimText={initialClaimText}
        />
      </Suspense>
    </StudioFeatureErrorBoundary>
  );
}
