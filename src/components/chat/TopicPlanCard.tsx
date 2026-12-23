import { memo, useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ChatMessage } from '../../council/types';
import { cn } from '../../lib/utils';
import { Spinner } from '../ui';

export interface TopicPlanCardProps {
  msg: ChatMessage;
  onSelectBranch?: (branchTopic: string) => void;
}

export const TopicPlanCard = memo(function TopicPlanCard({
  msg,
  onSelectBranch,
}: TopicPlanCardProps) {
  const isTerminal = msg.stage === 'done' || msg.stage === 'stopped';
  const [expanded, setExpanded] = useState(!isTerminal);
  const prevTerminalRef = useRef(isTerminal);

  // Auto-collapse once a run transitions into done/stopped so the final response takes focus.
  useEffect(() => {
    if (!prevTerminalRef.current && isTerminal) {
      setExpanded(false);
    }
    prevTerminalRef.current = isTerminal;
  }, [isTerminal]);

  const plan = msg.topicPlan;
  if (!plan && !msg.thinkingSummary) return null;

  const isRunning =
    msg.stage === 'planning' ||
    msg.stage === 'researching' ||
    msg.stage === 'synthesizing' ||
    msg.stage === 'auditing';

  const handleJumpBranch = (topic: string) => {
    if (onSelectBranch) {
      onSelectBranch(topic);
      return;
    }
    // Attempt to jump smoothly to a matching heading in the visible document/report.
    const needle = topic.trim().toLowerCase();
    if (!needle) return;
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4'));
    const match = headings.find((h) => h.textContent?.toLowerCase().includes(needle.slice(0, 24)));
    match?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <div className="mt-2.5 rounded-lg border border-hairline bg-desk/60 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-recessed/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ChevronRight
            className={cn(
              'size-3.5 text-ink-muted shrink-0 transition-transform duration-150',
              expanded && 'rotate-90',
            )}
            aria-hidden="true"
          />
          <span className="text-[12px] font-medium text-ink truncate">
            {isRunning
              ? msg.stage === 'planning'
                ? 'Designing anchored research tracks'
                : msg.stage === 'researching'
                  ? 'Exploring & synthesizing sub-topics'
                  : msg.stage === 'synthesizing'
                    ? 'Compiling report & grounded visuals'
                    : 'Auditing inline citations'
              : msg.stage === 'stopped'
                ? `Run stopped · ${plan?.branches.length ?? 0} tracks planned`
                : `Research plan · ${plan?.branches.length ?? 0} tracks`}
          </span>
        </div>
        {isRunning && <Spinner size="xs" className="text-accent shrink-0" />}
      </button>

      {expanded && (
        <div className="px-3.5 pb-3 pt-2 border-t border-hairline space-y-2.5 text-[12px]">
          {msg.thinkingSummary && (
            <p className="text-ink-secondary leading-relaxed">{msg.thinkingSummary}</p>
          )}

          {plan?.mainThesis && (
            <div className="py-2 border-y border-hairline space-y-0.5">
              <div className="text-[10.5px] font-medium uppercase tracking-[0.04em] text-ink-muted">
                Main Thesis
              </div>
              <div className="font-editorial text-[13.5px] text-ink leading-snug">
                {plan.mainThesis}
              </div>
            </div>
          )}

          {plan && plan.branches.length > 0 && (
            <ol className="divide-y divide-hairline">
              {plan.branches.map((branch, idx) => (
                <li key={branch.id} className="py-2 first:pt-0 last:pb-0 space-y-1">
                  <button
                    type="button"
                    onClick={() => handleJumpBranch(branch.topic)}
                    className="w-full text-left flex items-baseline justify-between gap-2 rounded px-1 -mx-1 py-0.5 hover:bg-recessed/70 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                  >
                    <span className="font-medium text-ink">
                      <span className="font-mono text-[11px] text-ink-faint mr-1.5 tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      {branch.topic}
                    </span>
                    <span
                      className={cn(
                        'text-[11px] font-mono tabular-nums shrink-0',
                        branch.status === 'synthesized'
                          ? 'text-signal-done'
                          : branch.status === 'researching'
                            ? 'text-accent'
                            : 'text-ink-muted',
                      )}
                    >
                      {branch.totalRounds && branch.totalRounds > 1
                        ? `R${branch.roundsCompleted ?? 0}/${branch.totalRounds} · `
                        : ''}
                      {branch.status === 'synthesized'
                        ? 'Done'
                        : branch.status === 'researching'
                          ? 'Active'
                          : 'Queued'}
                    </span>
                  </button>
                  <div className="text-[11.5px] text-ink-muted pl-5">
                    {branch.subtopics.join(' · ')}
                  </div>
                  {branch.researchQuestions && branch.researchQuestions.length > 0 && (
                    <ul className="pl-5 pt-0.5 space-y-0.5 text-[11.5px] text-ink-secondary">
                      {branch.researchQuestions.map((question, qIdx) => (
                        <li key={qIdx} className="leading-snug flex items-baseline gap-1.5">
                          <span className="font-mono text-[10px] text-ink-faint shrink-0 tabular-nums">
                            Q{qIdx + 1}
                          </span>
                          <span>{question}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
});
