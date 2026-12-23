import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import { cn } from '../../lib/utils';

export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-border bg-background p-0.5',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-tab"
      className={cn(
        'relative inline-flex h-7 sm:h-6 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground whitespace-nowrap outline-none transition-[background-color,color,box-shadow] hover:text-foreground data-[active]:bg-surface data-[active]:text-foreground data-[active]:shadow-xs focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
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
