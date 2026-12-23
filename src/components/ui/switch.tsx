import { Switch as SwitchPrimitive } from '@base-ui/react/switch';
import { cn } from '../../lib/utils';

export function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-border-strong bg-recessed p-0.5 outline-none transition-colors data-[checked]:border-accent data-[checked]:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3.5 rounded-full bg-surface shadow-xs transition-transform data-[checked]:translate-x-4"
      />
    </SwitchPrimitive.Root>
  );
}
