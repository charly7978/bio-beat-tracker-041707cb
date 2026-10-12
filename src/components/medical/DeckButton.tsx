import React from 'react';
import { COLOR, RADIUS, SPACE, TYPE, TOUCH } from '@/design/tokens';

export interface DeckButtonProps {
  children: React.ReactNode;
  onClick?: () => void;
  /** Firma háptica al PRESIONAR (pointerdown), no al soltar. */
  onPointerDown?: () => void;
  title?: string;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  active?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  ariaPressed?: boolean;
  icon?: React.ReactNode;
}

const VARIANTS = {
  primary: {
    bg: `color-mix(in oklch, ${COLOR.signalTrace.css} 20%, transparent)`,
    text: COLOR.textPrimary.css,
    border: `color-mix(in oklch, ${COLOR.signalTrace.css} 50%, transparent)`,
  },
  secondary: {
    bg: `color-mix(in oklch, ${COLOR.surfaceRaised.css} 60%, transparent)`,
    text: COLOR.textSecondary.css,
    border: `color-mix(in oklch, ${COLOR.border.css} 30%, transparent)`,
  },
  ghost: {
    bg: 'transparent',
    text: COLOR.textDim.css,
    border: 'transparent',
  },
  danger: {
    bg: `color-mix(in oklch, ${COLOR.alarmHigh.css} 15%, transparent)`,
    text: COLOR.alarmHigh.css,
    border: `color-mix(in oklch, ${COLOR.alarmHigh.css} 40%, transparent)`,
  },
} as const;

export function DeckButton({
  children,
  onClick,
  onPointerDown,
  title,
  variant = 'secondary',
  active = false,
  disabled = false,
  ariaLabel,
  ariaPressed,
  icon,
}: DeckButtonProps) {
  const v = VARIANTS[variant];

  return (
    <button
      type="button"
      onClick={onClick}
      onPointerDown={onPointerDown}
      title={title}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={ariaPressed}
      className=""
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: SPACE.xs,
        minHeight: TOUCH.MIN,
        minWidth: TOUCH.MIN,
        padding: `${SPACE.sm}px ${SPACE.md}px`,
        borderRadius: RADIUS.md,
        fontSize: TYPE.MICRO,
        fontFamily: 'var(--font-mono)',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        background: v.bg,
        color: v.text,
        border: `1px solid ${v.border}`,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        transition: 'all 180ms cubic-bezier(0.2, 0, 0, 1)',
        outline: active ? `2px solid ${COLOR.focus.css}` : undefined,
        outlineOffset: 2,
      }}
    >
      {icon && <span aria-hidden="true">{icon}</span>}
      {children}
    </button>
  );
}
