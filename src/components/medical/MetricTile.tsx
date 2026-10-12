import React from 'react';
import { COLOR, RADIUS, SPACE, TYPE } from '@/design/tokens';

export interface MetricTileProps {
  label: string;
  value: string | number;
  unit?: string;
  status?: 'normal' | 'warning' | 'danger' | 'info';
  ariaLabel?: string;
}

export function MetricTile({ label, value, unit, status = 'normal', ariaLabel }: MetricTileProps) {
  const statusColor = {
    normal: COLOR.signalTrace,
    warning: COLOR.alarmMedium,
    danger: COLOR.alarmHigh,
    info: COLOR.alarmLow,
  }[status];

  return (
    <div
      role="group"
      aria-live="polite"
      aria-atomic="true"
      aria-label={ariaLabel ?? `${label}: ${value} ${unit ?? ''}`}
      style={{
        background: `color-mix(in oklch, ${COLOR.surface.css} 70%, transparent)`,
        border: `1px solid color-mix(in oklch, ${statusColor.css} 30%, transparent)`,
        borderRadius: RADIUS.md,
        padding: SPACE.sm,
        minWidth: 80,
      }}
    >
      <div
        style={{
          fontSize: TYPE.MICRO,
          fontFamily: 'var(--font-mono)',
          color: COLOR.textDim.css,
          textTransform: 'uppercase',
          letterSpacing: '0.08em',
          marginBottom: SPACE.xs,
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontSize: TYPE.METRIC,
          fontFamily: 'var(--font-display)',
          fontWeight: 700,
          color: statusColor.css,
          lineHeight: 1.1,
        }}
      >
        {value}
        {unit && (
          <span
            style={{
              fontSize: TYPE.MICRO,
              color: COLOR.textDim.css,
              marginLeft: SPACE.xs,
            }}
          >
            {unit}
          </span>
        )}
      </div>
    </div>
  );
}
