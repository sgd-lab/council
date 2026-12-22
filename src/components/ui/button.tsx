import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../../lib/utils';

const buttonVariants = cva(
  'relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border font-medium text-[13px] outline-none transition-[background-color,border-color,color,box-shadow,transform] active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-paper disabled:pointer-events-none disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
  {
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
    variants: {
      variant: {
        default: 'border-ink bg-ink text-paper hover:opacity-92 shadow-xs',
        accent: 'border-accent bg-accent text-paper hover:bg-accent-bright shadow-xs',
        outline:
          'border-hairline-strong bg-paper text-ink hover:bg-recessed hover:border-hairline-strong shadow-xs',
        subtle: 'border-hairline bg-desk text-ink hover:bg-recessed',
        ghost: 'border-transparent bg-transparent text-ink-secondary hover:bg-recessed hover:text-ink',
        destructive:
          'border-signal-error bg-signal-error text-white hover:opacity-92 shadow-xs',
        'destructive-outline':
          'border-error-border bg-error-tint text-signal-error hover:opacity-90',
        link: 'border-transparent bg-transparent text-accent underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 px-2.5 text-[12px] rounded-md',
        xs: 'h-6 px-2 text-[11px] rounded-md gap-1.5 [&_svg:not([class*="size-"])]:size-3.5',
        compact: 'h-6.5 px-2 text-[11.5px] rounded-md gap-1',
        lg: 'h-9.5 px-4 text-[14px]',
        icon: 'size-8 p-0',
        'icon-sm': 'size-7 p-0 rounded-md',
        'icon-xs': 'size-6 p-0 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
      },
    },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps extends useRender.ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button({ className, variant, size, render, ...props }: ButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>['type'] = render
    ? undefined
    : 'button';
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        className: cn(buttonVariants({ variant, size, className })),
        type: typeValue,
        ...({ 'data-slot': 'button' } as Record<string, unknown>),
      },
      props,
    ),
    render,
  });
}

export { buttonVariants };
