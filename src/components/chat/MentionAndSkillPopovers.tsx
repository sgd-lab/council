import { memo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { FileText, Folder } from 'lucide-react';
import type { ResearchSkill } from '../../council/researchSkills';
import { COUNCIL_MOTION } from '../../design/motion';
import type { ChatMentionItem } from './types';

export interface ChatAtMentionPopoverProps {
  open: boolean;
  items: ChatMentionItem[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (item: ChatMentionItem) => void;
}

export const ChatAtMentionPopover = memo(function ChatAtMentionPopover({
  open,
  items,
  activeIndex,
  onHoverIndex,
  onSelect,
}: ChatAtMentionPopoverProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={COUNCIL_MOTION.popoverSpring.initial}
          animate={COUNCIL_MOTION.popoverSpring.animate}
          exit={COUNCIL_MOTION.popoverSpring.exit}
          transition={COUNCIL_MOTION.popoverSpring.transition}
          data-testid="chat-at-mention-popover"
          role="listbox"
          aria-label="Scope library file or folder"
          className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5"
        >
          <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
            <span>Scope Library File or Folder</span>
            <span>↑↓ Navigate · Enter to scope</span>
          </div>
          {items.map((item, idx) => {
            const isActive = idx === activeIndex;
            return (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelect(item)}
                className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-center justify-between gap-2 ${
                  isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {item.kind === 'folder' ? (
                    <Folder className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden="true" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-ink-muted shrink-0" aria-hidden="true" />
                  )}
                  <span className="text-[12.5px] font-medium text-ink truncate">
                    {item.label}
                  </span>
                </div>
                <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                  {item.kind === 'folder' ? `Folder · ${item.count}` : item.badge}
                </span>
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );
});

export interface ChatSkillsPopoverProps {
  open: boolean;
  skills: ResearchSkill[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (skill: ResearchSkill) => void;
}

export const ChatSkillsPopover = memo(function ChatSkillsPopover({
  open,
  skills,
  activeIndex,
  onHoverIndex,
  onSelect,
}: ChatSkillsPopoverProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={COUNCIL_MOTION.popoverSpring.initial}
          animate={COUNCIL_MOTION.popoverSpring.animate}
          exit={COUNCIL_MOTION.popoverSpring.exit}
          transition={COUNCIL_MOTION.popoverSpring.transition}
          data-testid="chat-skills-popover"
          role="listbox"
          aria-label="Research skills"
          className="absolute left-0 right-0 bottom-full mb-2 z-40 popover-surface rounded-2xl p-1.5 max-h-72 overflow-y-auto"
        >
          <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-mono uppercase tracking-[0.06em] text-ink-faint">
            <span>Research Skills</span>
            <span>↑↓ Navigate · Enter to use</span>
          </div>
          {skills.map((skill, idx) => {
            const isActive = idx === activeIndex;
            return (
              <button
                key={skill.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelect(skill)}
                className={`w-full text-left px-3 py-2 rounded-xl transition-colors flex items-start justify-between gap-3 ${
                  isActive ? 'bg-recessed text-ink' : 'hover:bg-desk text-ink-secondary'
                }`}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11.5px] font-semibold text-accent">
                      /{skill.slug}
                    </span>
                    <span className="text-[12.5px] font-medium text-ink truncate">
                      {skill.title}
                    </span>
                  </div>
                  <p className="text-[11.5px] text-ink-muted line-clamp-1">
                    {skill.description}
                  </p>
                </div>
                {skill.badge && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-desk border border-hairline font-mono text-[10px] text-ink-muted">
                    {skill.badge}
                  </span>
                )}
              </button>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );
});
