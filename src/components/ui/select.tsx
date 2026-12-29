import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';

export const Select = SelectPrimitive.Root;
export const SelectValue = SelectPrimitive.Value;
export const SelectGroup = SelectPrimitive.Group;
export const SelectGroupLabel = SelectPrimitive.GroupLabel;

export function SelectTrigger({
  className,
  children,
  size = 'default',
  ...props
}: SelectPrimitive.Trigger.Props & { size?: 'xs' | 'sm' | 'default' }) {
  const sizeClass =
    size === 'xs'
      ? 'h-7 sm:h-6 px-2 text-[11px] rounded-md'
      : size === 'sm'
        ? 'h-8 sm:h-7 px-2.5 text-xs rounded-md'
        : 'h-9 sm:h-8 px-2.5 text-[13px] rounded-lg';

  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        'surface-bevel relative inline-flex items-center justify-between gap-2 border border-border-strong bg-surface text-foreground outline-none transition-[background-color,border-color,box-shadow] hover:bg-recessed focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-55 pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11',
        sizeClass,
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <SelectPrimitive.Icon>
        <ChevronDown className="size-3.5 text-muted-foreground shrink-0" aria-hidden="true" />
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
      <SelectPrimitive.Positioner
        sideOffset={sideOffset}
        align={align}
        collisionPadding={8}
        className="z-[90]"
      >
        <SelectPrimitive.Popup
          data-slot="select-popup"
          className={cn(
            'min-w-[160px] max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain rounded-xl popover-surface border border-hairline-strong text-foreground p-1 outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[side=bottom]:data-[starting-style]:-translate-y-1 data-[side=top]:data-[starting-style]:translate-y-1 data-[ending-style]:opacity-0 data-[ending-style]:scale-[0.97]',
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
        'relative flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs text-ink-secondary outline-none data-[highlighted]:bg-recessed data-[highlighted]:text-foreground data-[selected]:font-medium data-[selected]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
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
