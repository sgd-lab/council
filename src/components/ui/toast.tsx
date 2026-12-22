import { Toast as ToastPrimitive } from '@base-ui/react/toast';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';

export const ToastProvider = ToastPrimitive.Provider;
export const ToastViewport = ToastPrimitive.Viewport;
export const ToastRoot = ToastPrimitive.Root;
export const ToastTitle = ToastPrimitive.Title;
export const ToastDescription = ToastPrimitive.Description;
export const ToastClose = ToastPrimitive.Close;
export const useToastManager = ToastPrimitive.useToastManager;
export const createToastManager = ToastPrimitive.createToastManager;

export function CouncilToastViewport({ className }: { className?: string }) {
  return (
    <ToastPrimitive.Portal>
      <ToastPrimitive.Viewport
        data-slot="toast-viewport"
        className={cn(
          'fixed bottom-5 right-5 z-50 flex flex-col gap-2 w-full max-w-sm outline-none',
          className,
        )}
      >
        <CouncilToastList />
      </ToastPrimitive.Viewport>
    </ToastPrimitive.Portal>
  );
}

function CouncilToastList() {
  const { toasts } = ToastPrimitive.useToastManager();
  return toasts.map((toast) => (
    <ToastPrimitive.Root
      key={toast.id}
      toast={toast}
      data-slot="toast-root"
      className="flex items-start gap-2.5 rounded-xl border border-hairline-strong bg-ink text-paper px-3.5 py-2.5 text-[12.5px] shadow-[var(--shadow-popover)] transition-all"
    >
      <div className="flex-1 min-w-0 space-y-0.5">
        {toast.title && <ToastPrimitive.Title className="font-medium leading-snug" />}
        {toast.description && (
          <ToastPrimitive.Description className="text-[12px] text-paper/80 leading-snug" />
        )}
      </div>
      <ToastPrimitive.Close
        aria-label="Dismiss notification"
        className="size-5 rounded inline-flex items-center justify-center text-paper/70 hover:text-paper shrink-0"
      >
        <X className="size-3.5" aria-hidden="true" />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  ));
}
