import { Input as InputPrimitive } from '@base-ui/react/input';
import type { ComponentProps } from 'react';
import { cn } from '../../lib/utils';

export type InputSize = 'xs' | 'sm' | 'default' | 'lg';

export interface InputProps extends Omit<ComponentProps<typeof InputPrimitive>, 'size'> {
  size?: InputSize;
  htmlSize?: number;
}

const INPUT_SIZE_CLS: Record<InputSize, string> = {
  xs: 'h-6 px-2 text-[11.5px] rounded-md',
  sm: 'h-7 px-2.5 text-[12px] rounded-md',
  default: 'h-9 sm:h-8 px-2.5 text-[13px] rounded-lg',
  lg: 'h-10 sm:h-9 px-3 text-[13.5px] rounded-lg',
};

export function Input({ className, size = 'default', htmlSize, ...props }: InputProps) {
  return (
    <InputPrimitive
      data-slot="input"
      size={htmlSize}
      className={cn(
        'w-full border border-input bg-surface pointer-coarse:text-[16px] text-foreground placeholder:text-ink-faint outline-none focus-visible:outline-none transition-[border-color,box-shadow] focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-55',
        INPUT_SIZE_CLS[size],
        className,
      )}
      {...props}
    />
  );
}
