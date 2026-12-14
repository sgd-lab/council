import { AnimatePresence, motion } from 'motion/react';
import { COUNCIL_MOTION } from '../../design/motion';

export interface OutlineHeadingItem {
  id: string;
  level: number;
  text: string;
}

interface StudioOutlineSidebarProps {
  visible: boolean;
  headings: OutlineHeadingItem[];
  activeHeadingText: string | null;
  onJumpToHeading: (headingText: string) => void;
}

export function StudioOutlineSidebar({
  visible,
  headings,
  activeHeadingText,
  onJumpToHeading,
}: StudioOutlineSidebarProps) {
  return (
    <AnimatePresence>
      {visible && headings.length > 0 && (
        <motion.aside
          initial={{ opacity: 0, x: -16 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: -16 }}
          transition={COUNCIL_MOTION.springDrawer}
          aria-label="Document outline"
          className="print-hide w-56 shrink-0 border-r border-hairline bg-paper overflow-y-auto px-3 py-5 hidden md:block"
        >
          <div className="text-[11px] font-medium text-ink-muted px-2.5 mb-2.5">
            Contents
          </div>
          <nav className="space-y-0.5">
            {headings.map((h) => {
              const isActive =
                activeHeadingText !== null &&
                activeHeadingText.toLowerCase() === h.text.trim().toLowerCase();
              return (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => onJumpToHeading(h.text)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] transition-colors truncate ${
                    isActive
                      ? 'bg-accent-tint text-accent font-medium'
                      : 'text-ink-secondary hover:text-ink hover:bg-recessed'
                  } ${
                    h.level === 1
                      ? 'font-semibold'
                      : h.level === 3
                        ? 'pl-5 text-[11.5px]'
                        : 'pl-3'
                  }`}
                >
                  {h.text}
                </button>
              );
            })}
          </nav>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
