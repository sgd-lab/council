import { memo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, Loader2 } from 'lucide-react';
import type { ChatMessage } from '../../council/types';
import { COUNCIL_MOTION } from '../../design/motion';

export const TopicPlanCard = memo(function TopicPlanCard({ msg }: { msg: ChatMessage }) {
  const [expanded, setExpanded] = useState(msg.stage !== 'done' && msg.stage !== 'stopped');
  const plan = msg.topicPlan;
  if (!plan && !msg.thinkingSummary) return null;

  const isRunning =
    msg.stage === 'planning' ||
    msg.stage === 'researching' ||
    msg.stage === 'synthesizing' ||
    msg.stage === 'auditing';

  return (
    <div className="mt-3 rounded-xl border border-hairline bg-desk overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-recessed/70 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <ChevronDown
            className={`w-3.5 h-3.5 text-ink-muted shrink-0 transition-transform duration-150 ${
              expanded ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="text-[12px] font-medium text-ink truncate">
            {isRunning
              ? msg.stage === 'planning'
                ? 'Designing anchored research tracks'
                : msg.stage === 'researching'
                  ? 'Council scouts exploring & synthesizing sub-topics'
                  : msg.stage === 'synthesizing'
                    ? 'Compiling report & grounded visuals'
                    : 'Adversarially auditing inline citations'
              : msg.stage === 'stopped'
                ? `Run stopped · ${plan?.branches.length ?? 0} tracks planned`
                : `Research architecture · ${plan?.branches.length ?? 0} tracks explored`}
          </span>
        </div>
        {isRunning && <Loader2 className="w-3.5 h-3.5 text-accent animate-spin shrink-0" />}
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={COUNCIL_MOTION.springDrawer}
            className="overflow-hidden"
          >
            <div className="px-4 pb-3.5 pt-2.5 border-t border-hairline space-y-3 text-[12.5px]">
              {msg.thinkingSummary && (
                <p className="text-ink-secondary leading-relaxed">{msg.thinkingSummary}</p>
              )}

              {plan?.mainThesis && (
                <div className="py-2.5 border-y border-hairline space-y-0.5">
                  <div className="text-[11px] font-medium text-ink-muted">Main Thesis Anchor</div>
                  <div className="font-editorial text-[13.5px] text-ink leading-snug">
                    {plan.mainThesis}
                  </div>
                </div>
              )}

              {plan && plan.branches.length > 0 && (
                <ol className="divide-y divide-hairline">
                  {plan.branches.map((branch, idx) => (
                    <li key={branch.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-ink">
                          <span className="font-mono text-[11px] text-ink-faint mr-1.5 tabular-nums">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          {branch.topic}
                        </span>
                        <span
                          className={`text-[11px] font-mono tabular-nums shrink-0 ${
                            branch.status === 'synthesized'
                              ? 'text-signal-done'
                              : branch.status === 'researching'
                                ? 'text-accent'
                                : 'text-ink-muted'
                          }`}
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
                      </div>
                      <div className="text-[11.5px] text-ink-muted pl-5">
                        {branch.subtopics.join(' · ')}
                      </div>
                      {branch.researchQuestions && branch.researchQuestions.length > 0 && (
                        <ul className="pl-5 pt-1 space-y-0.5 text-[11.5px] text-ink-secondary">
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
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
