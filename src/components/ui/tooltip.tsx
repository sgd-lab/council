import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { cn } from '../../lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipPopup({
  className,
  sideOffset = 7,
  side = 'top',
  align = 'center',
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  sideOffset?: number;
  side?: TooltipPrimitive.Positioner.Props['side'];
  align?: TooltipPrimitive.Positioner.Props['align'];
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner
        sideOffset={sideOffset}
        side={side}
        align={align}
        collisionPadding={10}
        className="z-[95] pointer-events-none"
      >
        <TooltipPrimitive.Popup
          data-slot="tooltip-popup"
          className={cn(
            'hidden [@media(hover:hover)]:block rounded-lg border border-hairline-strong/80 bg-ink text-paper px-2.5 py-1.5 text-[11px] font-medium leading-snug shadow-[var(--shadow-popover)] outline-none max-w-[248px] origin-[var(--transform-origin)] transition-[opacity,transform] duration-120 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.96] data-[ending-style]:opacity-0 data-[ending-style]:scale-[0.96]',
            className,
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export interface ActionTooltipContentProps {
  title: string;
  description?: string;
  shortcut?: string;
}

/**
 * Concise, structured tooltip body for studio toolbar buttons:
 * bold label + optional shortcut keycap on line 1, single crisp description below.
 */
export function ActionTooltipContent({
  title,
  description,
  shortcut,
}: ActionTooltipContentProps) {
  return (
    <div className="space-y-0.5 text-left">
      <div className="flex items-center justify-between gap-2.5">
        <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-paper leading-tight">
          {title}
        </span>
        {shortcut && (
          <kbd className="shrink-0 rounded bg-paper/14 px-1 py-[1px] font-mono text-[9.5px] font-medium tracking-[0.02em] text-paper/90 border border-paper/15 leading-tight">
            {shortcut}
          </kbd>
        )}
      </div>
      {description && (
        <p className="text-[10.5px] font-normal text-paper/78 leading-[1.35]">
          {description}
        </p>
      )}
    </div>
  );
}

export type TooltipProps = TooltipPrimitive.Root.Props & {
  content?: ReactNode;
  side?: TooltipPrimitive.Positioner.Props['side'];
  align?: TooltipPrimitive.Positioner.Props['align'];
  sideOffset?: number;
  popupClassName?: string;
};

export function Tooltip({
  content,
  side = 'top',
  align = 'center',
  sideOffset = 7,
  popupClassName,
  children,
  ...props
}: TooltipProps) {
  if (content !== undefined) {
    return (
      <TooltipPrimitive.Root {...props}>
        {isValidElement(children) ? (
          <TooltipPrimitive.Trigger render={children as ReactElement} />
        ) : (
          <TooltipPrimitive.Trigger>{children as ReactNode}</TooltipPrimitive.Trigger>
        )}
        <TooltipPopup side={side} align={align} sideOffset={sideOffset} className={popupClassName}>
          {content}
        </TooltipPopup>
      </TooltipPrimitive.Root>
    );
  }
  return <TooltipPrimitive.Root {...props}>{children}</TooltipPrimitive.Root>;
}

