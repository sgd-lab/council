import { memo, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, Circle, X } from 'lucide-react';
import { computeSetupProgress } from '../design/editorialLayoutHelpers';
import { Button, StaggerItem } from './ui';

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
  const [expanded, setExpanded] = useState(false);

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

  const progress = useMemo(
    () => computeSetupProgress(steps.map((s) => ({ done: s.completed }))),
    [steps],
  );

  if (state.dismissed || progress.isComplete) return null;

  const pct = progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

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
      aria-label="Workspace setup checklist"
      data-testid="onboarding-checklist-card"
      className="border-t border-border/80 pt-3"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-testid="onboarding-toggle-btn"
          className="group flex items-center gap-2.5 min-w-0 flex-1 py-1 text-left rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <ChevronDown
            className={`w-3.5 h-3.5 text-muted-foreground group-hover:text-foreground shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="text-[12px] font-medium text-muted-foreground group-hover:text-foreground transition-colors truncate">
            {progress.label}
          </span>
          <span
            className="hidden sm:inline-block h-1 w-16 rounded-full bg-recessed overflow-hidden shrink-0"
            aria-hidden="true"
          >
            <span
              className="block h-full rounded-full bg-accent/80 transition-[width] duration-200"
              style={{ width: `${pct}%` }}
            />
          </span>
        </button>

        <Button
          variant="ghost"
          size="icon-micro"
          onClick={handleDismiss}
          data-testid="onboarding-dismiss-btn"
          aria-label="Dismiss workspace setup checklist"
          title="Dismiss setup checklist"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </Button>
      </div>

      {expanded && (
        <ul className="mt-2 divide-y divide-border/70 border-t border-border/70">
          {steps.map((step, idx) => (
            <li key={step.id} className="py-2.5 last:pb-0">
              <StaggerItem index={idx} className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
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
                    <p className="text-[11.5px] text-muted-foreground leading-snug">{step.description}</p>
                  </div>
                </div>
                {!step.completed && (
                  <Button
                    variant="outline"
                    size="xs"
                    onClick={() => triggerStep(step.id)}
                    data-testid={`onboarding-step-${step.id}`}
                    className="shrink-0"
                  >
                    <span>{step.actionLabel}</span>
                    <ArrowRight className="w-3 h-3" aria-hidden="true" />
                  </Button>
                )}
              </StaggerItem>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
});

export default OnboardingChecklistCard;
