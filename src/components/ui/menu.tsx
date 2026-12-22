import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { cn } from '../../lib/utils';

export const Menu = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;
export const MenuGroup = MenuPrimitive.Group;
export const MenuGroupLabel = MenuPrimitive.GroupLabel;
export const MenuSub = MenuPrimitive.SubmenuRoot;
export const MenuSubTrigger = MenuPrimitive.SubmenuTrigger;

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
      <MenuPrimitive.Positioner sideOffset={sideOffset} align={align} side={side} className="z-50">
        <MenuPrimitive.Popup
          data-slot="menu-popup"
          className={cn(
            'min-w-[168px] rounded-xl border border-hairline-strong bg-elevated text-ink shadow-[var(--shadow-popover)] p-1 outline-none transition-[opacity,transform] duration-120 data-[starting-style]:opacity-0 data-[starting-style]:scale-97 data-[ending-style]:opacity-0 data-[ending-style]:scale-97',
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

export function MenuItem({ className, ...props }: MenuPrimitive.Item.Props) {
  return (
    <MenuPrimitive.Item
      data-slot="menu-item"
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-secondary outline-none transition-colors data-[highlighted]:bg-recessed data-[highlighted]:text-ink data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    />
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
