import React from 'react';
import { COLOR, RADIUS, SPACE, SHADOW } from '@/design/tokens';

export interface MedicalCardProps {
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
  role?: string;
  ariaLabel?: string;
}

export function MedicalCard({ children, className = '', onClick, role, ariaLabel }: MedicalCardProps) {
  const Component = onClick ? 'button' : 'div';

  return (
    <Component
      type={onClick ? 'button' : undefined}
      className={className}
      onClick={onClick}
      role={role}
      aria-label={ariaLabel}
      tabIndex={onClick ? 0 : undefined}
      style={{
        background: `color-mix(in oklch, ${COLOR.surface.css} 82%, transparent)`,
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        border: `1px solid color-mix(in oklch, ${COLOR.border.css} 22%, transparent)`,
        borderRadius: RADIUS.lg,
        boxShadow: SHADOW.md,
        padding: SPACE.md,
        outline: 'none',
      }}
    >
      {children}
    </Component>
  );
}
