import { memo, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Circle, X } from 'lucide-react';
import { Button } from './ui';

export const ONBOARDING_DISMISSED_KEY = 'council.onboardingDismissed.v1';
export const ONBOARDING_AUDIT_SEEN_KEY = 'council.onboardingAuditSeen.v1';

export interface OnboardingState {
  dismissed: boolean;
  auditVisited: boolean;
}

export interface OnboardingStepInput {
  hasProvider: boolean;
  docCount: number;
  sessionCount: number;
  hasAuditedOrVisited: boolean;
}

export interface OnboardingStep {
  id: 'provider' | 'library' | 'prompt' | 'audit';
  title: string;
  description: string;
  actionLabel: string;
  completed: boolean;
}

function resolveStorage(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return null;
}

export function loadOnboardingState(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): OnboardingState {
  const s = resolveStorage(storage);
  if (!s) return { dismissed: false, auditVisited: false };
  try {
    return {
      dismissed: s.getItem(ONBOARDING_DISMISSED_KEY) === 'true',
      auditVisited: s.getItem(ONBOARDING_AUDIT_SEEN_KEY) === 'true',
    };
  } catch {
    return { dismissed: false, auditVisited: false };
  }
}

export function saveOnboardingDismissed(
  dismissed: boolean,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  const s = resolveStorage(storage);
  if (!s) return;
  try {
    s.setItem(ONBOARDING_DISMISSED_KEY, String(dismissed));
  } catch {
    void 0;
  }
}

export function markOnboardingAuditVisited(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  const s = resolveStorage(storage);
  if (!s) return;
  try {
    s.setItem(ONBOARDING_AUDIT_SEEN_KEY, 'true');
  } catch {
    void 0;
  }
}

export function computeOnboardingSteps(input: OnboardingStepInput): OnboardingStep[] {
  return [
    {
      id: 'provider',
      title: 'Configure an LLM provider or local Ollama',
      description: 'Connect an API key or run locally with zero keys.',
      actionLabel: 'Open Providers',
      completed: input.hasProvider,
    },
    {
      id: 'library',
      title: 'Import your first paper to the Library',
      description: 'Drop a PDF, DOCX, Markdown file, or pull by DOI/arXiv/Zotero.',
      actionLabel: 'Import Source',
      completed: input.docCount > 0,
    },
    {
      id: 'prompt',
      title: 'Run your first research prompt',
      description: 'Start a grounded research session above or pick a preset.',
      actionLabel: 'New Research',
      completed: input.sessionCount > 0,
    },
    {
      id: 'audit',
      title: 'Inspect a citation dossier or audit report',
      description: 'Verify inline citations against source passages and verdicts.',
      actionLabel: 'Open Studio',
      completed: input.hasAuditedOrVisited,
    },
  ];
}

export interface OnboardingChecklistCardProps {
  hasProvider: boolean;
  docCount: number;
  sessionCount: number;
  hasAuditedClaim?: boolean;
  onOpenProviders: () => void;
  onOpenImport: () => void;
  onStartResearch: () => void;
  onOpenAudit: () => void;
}

export const OnboardingChecklistCard = memo(function OnboardingChecklistCard({
  hasProvider,
  docCount,
  sessionCount,
  hasAuditedClaim = false,
  onOpenProviders,
  onOpenImport,
  onStartResearch,
  onOpenAudit,
}: OnboardingChecklistCardProps) {
  const [state, setState] = useState<OnboardingState>(() => loadOnboardingState());

  const steps = useMemo(
    () =>
      computeOnboardingSteps({
        hasProvider,
        docCount,
        sessionCount,
        hasAuditedOrVisited: hasAuditedClaim || state.auditVisited,
      }),
    [hasProvider, docCount, sessionCount, hasAuditedClaim, state.auditVisited],
  );

  const completedCount = steps.filter((s) => s.completed).length;
  const pct = Math.round((completedCount / steps.length) * 100);

  if (state.dismissed || completedCount === steps.length) return null;

  const handleDismiss = () => {
    saveOnboardingDismissed(true);
    setState((prev) => ({ ...prev, dismissed: true }));
  };

  const triggerStep = (id: OnboardingStep['id']) => {
    if (id === 'provider') onOpenProviders();
    else if (id === 'library') onOpenImport();
    else if (id === 'prompt') onStartResearch();
    else {
      markOnboardingAuditVisited();
      setState((prev) => ({ ...prev, auditVisited: true }));
      onOpenAudit();
    }
  };

  return (
    <section
      aria-label="Getting started checklist"
      data-testid="onboarding-checklist-card"
      className="rounded-xl border border-border bg-surface-raised/60 p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[13px] font-semibold text-foreground">
              Getting Started
            </h2>
            <span className="font-mono tabular-nums text-[11px] px-1.5 py-0.5 rounded bg-surface border border-border text-muted-foreground">
              {completedCount}/{steps.length} complete
            </span>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Four quick steps to run your first citation-audited research workflow.
          </p>
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={handleDismiss}
          data-testid="onboarding-dismiss-btn"
          aria-label="Dismiss getting started checklist"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <span>Hide</span>
          <X className="w-3 h-3" aria-hidden="true" />
        </Button>
      </div>

      <div className="h-1 w-full rounded-full bg-recessed overflow-hidden" aria-hidden="true">
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {steps.map((step) => (
          <li
            key={step.id}
            className={`rounded-lg border p-3 flex flex-col justify-between gap-2 transition-colors ${
              step.completed
                ? 'bg-done-tint/50 border-done-border'
                : 'bg-surface border-border hover:border-border-strong'
            }`}
          >
            <div className="flex items-start gap-2">
              {step.completed ? (
                <CheckCircle2
                  className="w-4 h-4 text-signal-done shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              ) : (
                <Circle className="w-4 h-4 text-muted-foreground shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div className="min-w-0 space-y-0.5">
                <div
                  className={`text-[12.5px] font-medium leading-snug ${
                    step.completed ? 'text-muted-foreground line-through' : 'text-foreground'
                  }`}
                >
                  {step.title}
                </div>
                <p className="text-[11px] text-muted-foreground leading-snug">{step.description}</p>
              </div>
            </div>
            {!step.completed && (
              <div className="flex justify-end">
                <Button
                  variant="ghost"
                  size="micro"
                  onClick={() => triggerStep(step.id)}
                  data-testid={`onboarding-step-${step.id}`}
                  className="text-accent hover:text-accent"
                >
                  <span>{step.actionLabel}</span>
                  <ArrowRight className="w-3 h-3" aria-hidden="true" />
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
});

export default OnboardingChecklistCard;
