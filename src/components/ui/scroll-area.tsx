import { ScrollArea as ScrollAreaPrimitive } from '@base-ui/react/scroll-area';
import { cn } from '../../lib/utils';

export function ScrollArea({ className, children, ...props }: ScrollAreaPrimitive.Root.Props) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn('relative overflow-hidden', className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="h-full w-full overscroll-contain outline-none"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        data-slot="scroll-area-scrollbar"
        orientation="vertical"
        className="flex w-2 select-none touch-none p-0.5 transition-opacity opacity-0 data-[hovering]:opacity-100 data-[scrolling]:opacity-100"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="scroll-area-thumb"
          className="relative flex-1 rounded-full bg-hairline-strong/80 hover:bg-ink-faint"
        />
      </ScrollAreaPrimitive.Scrollbar>
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

export function getVirtualizedScrollFadeClassName(top: boolean, bottom: boolean): string {
  if (top && bottom) return '[mask-image:linear-gradient(to_bottom,transparent,black_20px,black_calc(100%-20px),transparent)]';
  if (top) return '[mask-image:linear-gradient(to_bottom,transparent,black_20px)]';
  if (bottom) return '[mask-image:linear-gradient(to_bottom,black_calc(100%-20px),transparent)]';
  return '';
}
