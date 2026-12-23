import { AnimatePresence, motion } from 'motion/react';
import { AlertCircle, X } from 'lucide-react';
import { COUNCIL_MOTION } from '../../design/motion';
import type { PendingRemoteUpdate } from './studioTypes';

interface StudioBannersProps {
  epistemicToast: string | null;
  onDismissToast: () => void;
  pendingRemoteUpdate: PendingRemoteUpdate | null;
  onApplyRemoteUpdate: () => void;
  onKeepMyDraft: () => void;
  truncated?: boolean;
  truncationWarning?: string;
}

export function StudioBanners({
  epistemicToast,
  onDismissToast,
  pendingRemoteUpdate,
  onApplyRemoteUpdate,
  onKeepMyDraft,
  truncated,
  truncationWarning,
}: StudioBannersProps) {
  return (
    <>
      <AnimatePresence>
        {epistemicToast && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={COUNCIL_MOTION.springSnappy}
            role="status"
            className="print-hide shrink-0 border-b border-hairline bg-paper px-4 py-2 flex items-center justify-between gap-2 text-[12px] text-ink"
          >
            <span>{epistemicToast}</span>
            <button
              type="button"
              onClick={onDismissToast}
              aria-label="Dismiss notification"
              className="text-ink-muted hover:text-ink"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {pendingRemoteUpdate && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={COUNCIL_MOTION.springSnappy}
            role="status"
            data-testid="pending-remote-update-banner"
            className="print-hide shrink-0 border-b border-warn-border bg-warn-tint px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]"
          >
            <div className="flex items-center gap-2 text-ink min-w-0">
              <AlertCircle className="w-3.5 h-3.5 text-signal-warn shrink-0" aria-hidden="true" />
              <span className="font-medium">
                New council revision (Rev {pendingRemoteUpdate.revision}) available — your unsaved draft was preserved.
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="apply-remote-update-btn"
                onClick={onApplyRemoteUpdate}
                className="border border-primary bg-primary text-primary-foreground shadow-xs hover:opacity-92 active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 text-[11.5px] font-medium rounded-md"
              >
                Apply Update
              </button>
              <button
                type="button"
                data-testid="keep-my-draft-btn"
                onClick={onKeepMyDraft}
                className="surface-bevel border border-border-strong bg-surface text-foreground shadow-xs hover:bg-recessed active:scale-[0.97] transition-[background-color,border-color,color,box-shadow,transform,opacity] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent px-2.5 py-1 text-[11.5px] font-medium rounded-md"
              >
                Keep My Draft
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {truncated && (
        <div
          role="alert"
          data-testid="report-truncated-banner"
          className="print-hide shrink-0 border-b border-warn-border bg-warn-tint px-4 py-2 flex items-center gap-2 text-[12px] text-signal-warn"
        >
          <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>
            {truncationWarning ||
              'This report reached the model output limit and may be incomplete.'}
          </span>
        </div>
      )}
    </>
  );
}
