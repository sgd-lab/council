import { Toast as ToastPrimitive } from '@base-ui/react/toast';
import { Check, AlertCircle, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../lib/utils';

export const ToastProvider = ToastPrimitive.Provider;
export const ToastViewport = ToastPrimitive.Viewport;
export const ToastRoot = ToastPrimitive.Root;
export const ToastTitle = ToastPrimitive.Title;
export const ToastDescription = ToastPrimitive.Description;
export const ToastClose = ToastPrimitive.Close;
export const useToastManager = ToastPrimitive.useToastManager;
export const createToastManager = ToastPrimitive.createToastManager;

export interface CouncilToastActionData {
  /** Optional Undo callback; renders an Undo button + hover-to-pause countdown hairline. */
  onUndo?: () => void;
  undoLabel?: string;
  /** Countdown duration in ms for the Undo hairline (default 5000ms). */
  undoDurationMs?: number;
  /** Visual status for promise-morphing toasts (`loading` -> `success` | `error`). */
  status?: 'loading' | 'success' | 'error' | 'info';
}

export function CouncilToastViewport({ className }: { className?: string }) {
  return (
    <ToastPrimitive.Portal>
      <ToastPrimitive.Viewport
        data-slot="toast-viewport"
        className={cn(
          'print-hide fixed bottom-5 right-5 z-[96] flex flex-col gap-2 w-full max-w-sm outline-none',
          className,
        )}
      >
        <CouncilToastList />
      </ToastPrimitive.Viewport>
    </ToastPrimitive.Portal>
  );
}

function CouncilToastItem({ toast }: { toast: ToastPrimitive.Root.ToastObject<object> }) {
  const [paused, setPaused] = useState(false);
  const manager = ToastPrimitive.useToastManager();
  const data = (toast.data ?? {}) as CouncilToastActionData;
  const status =
    data.status ??
    (toast.type === 'loading'
      ? 'loading'
      : toast.type === 'success'
        ? 'success'
        : toast.type === 'error'
          ? 'error'
          : 'info');
  const undoDurationMs = data.undoDurationMs ?? toast.timeout ?? 5000;

  return (
    <ToastPrimitive.Root
      toast={toast}
      data-slot="toast-root"
      data-status={status}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      className={cn(
        'relative overflow-hidden flex items-start gap-2.5 rounded-xl border border-hairline-strong bg-ink text-paper px-3.5 py-2.5 text-[12.5px] shadow-[var(--shadow-popover)] transition-all duration-160',
      )}
    >
      {status === 'loading' && (
        <span
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 rounded-full border-[1.5px] border-paper/30 border-t-paper animate-spin"
        />
      )}
      {status === 'success' && (
        <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
      )}
      {status === 'error' && (
        <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-400" aria-hidden="true" />
      )}

      <div className="flex-1 min-w-0 space-y-0.5">
        {toast.title && <ToastPrimitive.Title className="font-medium leading-snug" />}
        {toast.description && (
          <ToastPrimitive.Description className="text-[12px] text-paper/80 leading-snug" />
        )}
      </div>

      {data.onUndo && (
        <button
          type="button"
          onClick={() => {
            data.onUndo?.();
            manager.close(toast.id);
          }}
          className="shrink-0 inline-flex items-center gap-1 rounded-md border border-paper/20 bg-paper/10 hover:bg-paper/20 px-2 py-0.5 text-[11px] font-medium text-paper transition-colors"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          {data.undoLabel ?? 'Undo'}
        </button>
      )}

      <ToastPrimitive.Close
        aria-label="Dismiss notification"
        className="size-5 rounded inline-flex items-center justify-center text-paper/70 hover:text-paper shrink-0"
      >
        <X className="size-3.5" aria-hidden="true" />
      </ToastPrimitive.Close>

      {data.onUndo && (
        <span
          aria-hidden="true"
          data-slot="toast-undo-bar"
          className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-paper/15 overflow-hidden"
        >
          <span
            className="block h-full bg-paper/75 origin-left"
            style={{
              animation: `council-toast-countdown ${undoDurationMs}ms linear forwards`,
              animationPlayState: paused ? 'paused' : 'running',
            }}
          />
        </span>
      )}
    </ToastPrimitive.Root>
  );
}

function CouncilToastList() {
  const { toasts } = ToastPrimitive.useToastManager();
  return toasts.map((toast) => <CouncilToastItem key={toast.id} toast={toast} />);
}
