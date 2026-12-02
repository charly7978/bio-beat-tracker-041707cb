import React from 'react';
import { cn } from '@/lib/utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'outline' | 'ghost';
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', type = 'button', ...props }, ref) => (
    <button ref={ref} type={type} className={cn(
      'inline-flex min-h-10 items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--instrument-accent)] disabled:pointer-events-none disabled:opacity-50',
      variant === 'default' && 'bg-[var(--instrument-accent)] text-[var(--instrument-bg)]',
      variant === 'outline' && 'border border-[var(--instrument-line)] text-[var(--instrument-ink)]',
      variant === 'ghost' && 'text-[var(--instrument-accent)]',
      className,
    )} {...props} />
  ),
);
Button.displayName = 'Button';