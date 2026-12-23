import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { cn } from '../../lib/utils';

export const TooltipProvider = TooltipPrimitive.Provider;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipPopup({
  className,
  sideOffset = 6,
  side = 'top',
  children,
  ...props
}: TooltipPrimitive.Popup.Props & {
  sideOffset?: number;
  side?: TooltipPrimitive.Positioner.Props['side'];
}) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner sideOffset={sideOffset} side={side} className="z-50">
        <TooltipPrimitive.Popup
          data-slot="tooltip-popup"
          className={cn(
            'rounded-md border border-hairline-strong bg-ink text-paper px-2 py-1 text-[11px] font-medium leading-tight shadow-[var(--shadow-popover)] outline-none transition-opacity duration-100 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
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

export type TooltipProps = TooltipPrimitive.Root.Props & {
  content?: ReactNode;
  side?: TooltipPrimitive.Positioner.Props['side'];
  sideOffset?: number;
};

export function Tooltip({ content, side = 'top', sideOffset = 6, children, ...props }: TooltipProps) {
  if (content !== undefined) {
    return (
      <TooltipPrimitive.Root {...props}>
        {isValidElement(children) ? (
          <TooltipPrimitive.Trigger render={children as ReactElement} />
        ) : (
          <TooltipPrimitive.Trigger>{children as ReactNode}</TooltipPrimitive.Trigger>
        )}
        <TooltipPopup side={side} sideOffset={sideOffset}>
          {content}
        </TooltipPopup>
      </TooltipPrimitive.Root>
    );
  }
  return <TooltipPrimitive.Root {...props}>{children}</TooltipPrimitive.Root>;
}
