import React from 'react';
import { COLOR, RADIUS, SPACE, TYPE } from '@/design/tokens';

export type StatusPillStatus = 'valid' | 'warning' | 'error' | 'info' | 'neutral';

export interface StatusPillProps {
  status: StatusPillStatus;
  children: React.ReactNode;
  icon?: React.ReactNode;
}

const STATUS_COLORS: Record<StatusPillStatus, { bg: string; text: string; border: string }> = {
  valid: {
    bg: `color-mix(in oklch, ${COLOR.success.css} 15%, transparent)`,
    text: COLOR.success.css,
    border: `color-mix(in oklch, ${COLOR.success.css} 40%, transparent)`,
  },
  warning: {
    bg: `color-mix(in oklch, ${COLOR.warning.css} 15%, transparent)`,
    text: COLOR.warning.css,
    border: `color-mix(in oklch, ${COLOR.warning.css} 40%, transparent)`,
  },
  error: {
    bg: `color-mix(in oklch, ${COLOR.danger.css} 15%, transparent)`,
    text: COLOR.danger.css,
    border: `color-mix(in oklch, ${COLOR.danger.css} 40%, transparent)`,
  },
  info: {
    bg: `color-mix(in oklch, ${COLOR.info.css} 15%, transparent)`,
    text: COLOR.info.css,
    border: `color-mix(in oklch, ${COLOR.info.css} 40%, transparent)`,
  },
  neutral: {
    bg: `color-mix(in oklch, ${COLOR.textDim.css} 10%, transparent)`,
    text: COLOR.textDim.css,
    border: `color-mix(in oklch, ${COLOR.border.css} 30%, transparent)`,
  },
};

export function StatusPill({ status, children, icon }: StatusPillProps) {
  const colors = STATUS_COLORS[status];

  return (
    <span
      role="status"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: SPACE.xs,
        padding: `${SPACE.xs}px ${SPACE.sm}px`,
        borderRadius: RADIUS.pill,
        fontSize: TYPE.MICRO,
        fontFamily: 'var(--font-mono)',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        background: colors.bg,
        color: colors.text,
        border: `1px solid ${colors.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {icon && <span aria-hidden="true">{icon}</span>}
      {children}
    </span>
  );
}
