import { Collapsible as CollapsiblePrimitive } from '@base-ui/react/collapsible';
import { cn } from '../../lib/utils';

export const Collapsible = CollapsiblePrimitive.Root;
export const CollapsibleTrigger = CollapsiblePrimitive.Trigger;

export function CollapsiblePanel({ className, ...props }: CollapsiblePrimitive.Panel.Props) {
  return (
    <CollapsiblePrimitive.Panel
      data-slot="collapsible-panel"
      className={cn('overflow-hidden transition-[height,opacity] duration-150', className)}
      {...props}
    />
  );
}
