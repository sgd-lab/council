import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverClose = PopoverPrimitive.Close;

export function PopoverPopup({
  className,
  sideOffset = 6,
  align = 'start',
  side = 'bottom',
  children,
  ...props
}: PopoverPrimitive.Popup.Props & {
  sideOffset?: number;
  align?: PopoverPrimitive.Positioner.Props['align'];
  side?: PopoverPrimitive.Positioner.Props['side'];
}) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner sideOffset={sideOffset} align={align} side={side} className="z-50">
        <PopoverPrimitive.Popup
          data-slot="popover-popup"
          className={cn(
            'rounded-xl border border-hairline-strong bg-elevated text-ink shadow-[var(--shadow-popover)] p-2 outline-none transition-[opacity,transform] duration-120 data-[starting-style]:opacity-0 data-[starting-style]:scale-97 data-[ending-style]:opacity-0 data-[ending-style]:scale-97',
            className,
          )}
          {...props}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

export function PopoverTitle({ className, ...props }: ComponentProps<typeof PopoverPrimitive.Title>) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn('text-[12.5px] font-semibold text-ink', className)}
      {...props}
    />
  );
}
