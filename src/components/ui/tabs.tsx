import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { cn } from '../../lib/utils';

export const Tabs = TabsPrimitive.Root;

export type TabsVariant = 'pill' | 'underline';

export function TabsList({
  className,
  variant = 'pill',
  ...props
}: TabsPrimitive.List.Props & { variant?: TabsVariant }) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(
        variant === 'underline'
          ? 'inline-flex items-center gap-1 border-b border-border bg-transparent'
          : 'inline-flex items-center gap-0.5 rounded-lg border border-border bg-background p-0.5',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTab({
  className,
  variant = 'pill',
  ...props
}: TabsPrimitive.Tab.Props & { variant?: TabsVariant }) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-tab"
      data-variant={variant}
      className={cn(
        'relative inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground whitespace-nowrap outline-none transition-[background-color,color,box-shadow,border-color] hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        variant === 'underline'
          ? 'h-9 px-3 -mb-px border-b-2 border-transparent rounded-t-md data-[active]:border-accent data-[active]:text-foreground'
          : 'h-7 sm:h-6 rounded-md px-2.5 data-[active]:bg-surface data-[active]:text-foreground data-[active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}

export function TabsPanel({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-panel"
      className={cn('outline-none flex-1 min-h-0 flex flex-col', className)}
      {...props}
    />
  );
}
