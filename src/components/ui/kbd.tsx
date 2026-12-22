import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

export function Kbd({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn('kbd-keycap', className)}
      {...props}
    />
  );
}
