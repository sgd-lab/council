import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;
export const SelectGroup = SelectPrimitive.Group;
export const SelectGroupLabel = SelectPrimitive.GroupLabel;

export function SelectTrigger({ className, children, ...props }: SelectPrimitive.Trigger.Props) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        'inline-flex h-8 items-center justify-between gap-2 rounded-lg border border-hairline-strong bg-paper px-2.5 text-[12.5px] text-ink outline-none transition-colors hover:bg-desk focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-55',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <SelectPrimitive.Icon>
        <ChevronDown className="size-3.5 text-ink-muted shrink-0" aria-hidden="true" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectPopup({
  className,
  sideOffset = 6,
  align = 'start',
  children,
  ...props
}: SelectPrimitive.Popup.Props & {
  sideOffset?: number;
  align?: SelectPrimitive.Positioner.Props['align'];
}) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner sideOffset={sideOffset} align={align} className="z-50">
        <SelectPrimitive.Popup
          data-slot="select-popup"
          className={cn(
            'min-w-[160px] max-h-72 overflow-y-auto rounded-xl border border-hairline-strong bg-elevated text-ink shadow-[var(--shadow-popover)] p-1 outline-none',
            className,
          )}
          {...props}
        >
          {children}
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({ className, children, ...props }: SelectPrimitive.Item.Props) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        'relative flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-secondary outline-none data-[highlighted]:bg-recessed data-[highlighted]:text-ink data-[selected]:font-medium data-[selected]:text-ink data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemIndicator className="text-accent shrink-0">
        <Check className="size-3.5" aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
      <SelectPrimitive.ItemText className="truncate flex-1">{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}
