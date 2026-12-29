import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { Check, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';

export const Menu = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;
export const MenuGroup = MenuPrimitive.Group;
export const MenuGroupLabel = MenuPrimitive.GroupLabel;
export const MenuSub = MenuPrimitive.SubmenuRoot;
export function MenuSubTrigger({
  className,
  children,
  ...props
}: MenuPrimitive.SubmenuTrigger.Props) {
  return (
    <MenuPrimitive.SubmenuTrigger
      data-slot="menu-sub-trigger"
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-secondary outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent data-[highlighted]:bg-recessed/85 data-[highlighted]:text-ink data-[popup-open]:bg-recessed/75 data-[popup-open]:text-ink data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    >
      <span className="flex-1 min-w-0 truncate">{children}</span>
      <ChevronRight className="ml-auto size-3.5 text-ink-faint shrink-0" aria-hidden="true" />
    </MenuPrimitive.SubmenuTrigger>
  );
}
export const MenuRadioGroup = MenuPrimitive.RadioGroup;

export function MenuPopup({
  className,
  sideOffset = 6,
  align = 'start',
  side = 'bottom',
  children,
  ...props
}: MenuPrimitive.Popup.Props & {
  sideOffset?: number;
  align?: MenuPrimitive.Positioner.Props['align'];
  side?: MenuPrimitive.Positioner.Props['side'];
}) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        sideOffset={sideOffset}
        align={align}
        side={side}
        collisionPadding={8}
        className="z-[90]"
      >
        <MenuPrimitive.Popup
          data-slot="menu-popup"
          className={cn(
            'min-w-[168px] max-h-[var(--available-height)] overflow-y-auto overscroll-contain rounded-xl popover-surface border border-hairline-strong text-ink p-1 outline-none origin-[var(--transform-origin)] transition-[opacity,transform] duration-140 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[side=bottom]:data-[starting-style]:-translate-y-1 data-[side=top]:data-[starting-style]:translate-y-1 data-[ending-style]:opacity-0 data-[ending-style]:scale-[0.97]',
            className,
          )}
          {...props}
        >
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function MenuItem({
  className,
  variant = 'default',
  shortcut,
  children,
  ...props
}: MenuPrimitive.Item.Props & {
  variant?: 'default' | 'destructive';
  shortcut?: string;
}) {
  return (
    <MenuPrimitive.Item
      data-slot="menu-item"
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        variant === 'destructive'
          ? 'text-destructive data-[highlighted]:bg-error-tint data-[highlighted]:text-destructive'
          : 'text-ink-secondary data-[highlighted]:bg-recessed/85 data-[highlighted]:text-ink',
        className,
      )}
      {...props}
    >
      {children}
      {shortcut && (
        <kbd className="ml-auto pl-2 font-mono text-[10px] text-ink-faint tracking-[0.02em] shrink-0">
          {shortcut}
        </kbd>
      )}
    </MenuPrimitive.Item>
  );
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: MenuPrimitive.RadioItem.Props) {
  return (
    <MenuPrimitive.RadioItem
      data-slot="menu-radio-item"
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-secondary outline-none transition-colors data-[highlighted]:bg-recessed data-[highlighted]:text-ink data-[checked]:text-foreground data-[checked]:font-medium data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    >
      <MenuPrimitive.RadioItemIndicator className="inline-flex size-3.5 items-center justify-center shrink-0 text-accent">
        <Check className="size-3" aria-hidden="true" />
      </MenuPrimitive.RadioItemIndicator>
      <span className="flex-1 min-w-0 truncate">{children}</span>
    </MenuPrimitive.RadioItem>
  );
}

export function MenuSeparator({ className, ...props }: MenuPrimitive.Separator.Props) {
  return (
    <MenuPrimitive.Separator
      data-slot="menu-separator"
      className={cn('my-1 h-px bg-hairline', className)}
      {...props}
    />
  );
}
