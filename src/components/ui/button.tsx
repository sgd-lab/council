import { mergeProps } from '@base-ui/react/merge-props';
import { useRender } from '@base-ui/react/use-render';
import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../../lib/utils';

const TOUCH_HIT_AREA =
  'after:content-[""] after:absolute after:inset-1/2 after:-translate-x-1/2 after:-translate-y-1/2 after:pointer-events-none pointer-coarse:after:pointer-events-auto pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11';

const FOCUS_RING =
  'outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background';

const buttonVariants = cva(
  cn(
    'relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border font-medium text-[13px] select-none transition-[background-color,border-color,color,box-shadow,transform,opacity] duration-120 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-4',
    TOUCH_HIT_AREA,
    FOCUS_RING,
  ),
  {
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
    variants: {
      variant: {
        default:
          'border-primary bg-primary text-primary-foreground hover:opacity-92 shadow-[inset_0_1px_rgb(255_255_255/16%),0_1px_2px_rgba(0,0,0,0.08)]',
        primary:
          'border-primary bg-primary text-primary-foreground hover:opacity-92 shadow-[inset_0_1px_rgb(255_255_255/16%),0_1px_2px_rgba(0,0,0,0.08)]',
        accent:
          'border-primary bg-primary text-primary-foreground hover:opacity-92 shadow-[inset_0_1px_rgb(255_255_255/16%),0_1px_2px_rgba(0,0,0,0.08)]',
        outline:
          'surface-bevel border-border-strong bg-surface text-foreground hover:bg-hover shadow-xs',
        secondary:
          'surface-bevel border-border bg-recessed text-foreground hover:bg-hover shadow-xs',
        subtle:
          'surface-bevel border-border bg-background text-foreground hover:bg-hover',
        ghost:
          'border-transparent bg-transparent text-ink-secondary hover:bg-hover hover:text-foreground',
        'ghost-muted':
          'border-transparent bg-transparent text-muted-foreground hover:bg-hover hover:text-foreground',
        destructive:
          'border-danger-fill bg-danger-fill text-white hover:opacity-92 shadow-[inset_0_1px_rgb(255_255_255/16%),0_1px_2px_rgba(0,0,0,0.08)]',
        'destructive-outline':
          'surface-bevel border-border-strong bg-surface text-destructive hover:bg-error-tint hover:border-error-border shadow-xs',
        link:
          'border-transparent bg-transparent text-accent underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 sm:h-8 px-3 text-[13px]',
        sm: 'h-8 sm:h-7 px-2.5 text-[12px] rounded-md',
        compact: 'h-7 px-2 text-xs rounded-md gap-1 [&_svg:not([class*="size-"])]:size-3.5',
        xs: 'h-7 sm:h-6 px-2 text-[11px] rounded-md gap-1 [&_svg:not([class*="size-"])]:size-3.5',
        micro: 'h-5 px-1.5 text-[11px] rounded gap-1 [&_svg:not([class*="size-"])]:size-3',
        lg: 'h-10 sm:h-9 px-4 text-[14px]',
        icon: 'size-9 sm:size-8 p-0',
        'icon-sm': 'size-8 sm:size-7 p-0 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
        'icon-xs': 'size-7 sm:size-6 p-0 rounded-md [&_svg:not([class*="size-"])]:size-3.5',
        'icon-micro': 'size-5 p-0 rounded [&_svg:not([class*="size-"])]:size-3',
        'icon-tiny': 'size-4 p-0 rounded [&_svg:not([class*="size-"])]:size-3',
      },
    },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps extends useRender.ComponentProps<'button'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Applies a subtle ambient brand-accent ring to guide visual focus toward the primary flow action. */
  guidedFocus?: boolean;
}

export function Button({ className, variant, size, guidedFocus = false, render, ...props }: ButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>['type'] = render
    ? undefined
    : 'button';
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        className: cn(buttonVariants({ variant, size }), guidedFocus && 'focus-ring-guided', className),
        type: typeValue,
        ...({
          'data-slot': 'button',
          ...(guidedFocus ? { 'data-guided-focus': 'true' } : {}),
        } as Record<string, unknown>),
      },
      props,
    ),
    render,
  });
}

const inlineButtonVariants = cva(
  cn(
    'relative inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium select-none transition-[background-color,color,transform] duration-120 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*="size-"])]:size-3.5',
    TOUCH_HIT_AREA,
    FOCUS_RING,
  ),
  {
    defaultVariants: {
      variant: 'muted',
    },
    variants: {
      variant: {
        picker: 'text-foreground hover:bg-recessed',
        muted: 'text-muted-foreground hover:bg-recessed hover:text-foreground',
        destructive: 'text-destructive hover:bg-error-tint',
      },
    },
  },
);

export type InlineButtonVariant = NonNullable<VariantProps<typeof inlineButtonVariants>['variant']>;

export interface InlineButtonProps extends useRender.ComponentProps<'button'> {
  variant?: InlineButtonVariant;
}

export function InlineButton({ className, variant, render, ...props }: InlineButtonProps) {
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>['type'] = render
    ? undefined
    : 'button';
  return useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        className: cn(inlineButtonVariants({ variant, className })),
        type: typeValue,
        ...({ 'data-slot': 'inline-button' } as Record<string, unknown>),
      },
      props,
    ),
    render,
  });
}

export { buttonVariants, inlineButtonVariants };
