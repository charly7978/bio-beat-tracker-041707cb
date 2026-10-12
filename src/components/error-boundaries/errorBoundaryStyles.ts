/**
 * PRESENTACIÓN DE LOS ERROR BOUNDARIES — derivada 100 % de `@/design/tokens`.
 *
 * Regla de esta capa: un boundary está en la ruta de FALLO, que es exactamente
 * cuando el usuario más necesita que la app siga hablando el mismo lenguaje
 * visual (y el mismo piso tipográfico) que el monitor. Por eso estos estilos no
 * pueden llevar ni clases de paleta Tailwind ni literales de color: salen de los
 * roles semánticos.
 *
 * Decisión de arquitectura (D1 del plan): el fallback se pinta con estilos
 * inline y NO con los componentes de `components/medical`. Si un componente
 * usado dentro del fallback volviera a lanzar, el boundary reentraría en sí
 * mismo; aquí el fallback solo depende de `tokens.ts`, que no tiene React.
 *
 * El acento por severidad sigue IEC 60601-1-8 (código ya presente en
 * `CLINICAL_PALETTE` del canvas): cian = informativo, ámbar = advertencia,
 * rojo = alarma/error. La redundancia forma+color+texto se mantiene: icono +
 * título + mensaje, nunca color solo.
 */
import type { CSSProperties } from 'react';
import { COLOR, TYPE, RADIUS, SPACE, TOUCH, type ColorToken } from '@/design/tokens';

/** Lavado translúcido de un token: la única forma de hacer alfas aquí. */
function wash(color: ColorToken, percent: number): string {
  return `color-mix(in oklch, ${color.css} ${percent}%, transparent)`;
}

/**
 * Altura mínima del panel de error. Es un valor de LAYOUT (el espacio que
 * necesita el mensaje más largo), no una decisión de la escala de espaciado:
 * por eso vive aquí y no en `SPACE`.
 */
const PANEL_MIN_HEIGHT = 400;

export interface ErrorBoundaryStyles {
  container: CSSProperties;
  icon: CSSProperties;
  iconWrap: CSSProperties;
  title: CSSProperties;
  body: CSSProperties;
  detail: CSSProperties;
  hint: CSSProperties;
  button: CSSProperties;
  buttonRow: CSSProperties;
  spinnerWrap: CSSProperties;
}

/** Estilos del estado de error para un color de acento dado. */
export function errorBoundaryStyles(accent: ColorToken): ErrorBoundaryStyles {
  return {
    container: {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: PANEL_MIN_HEIGHT,
      padding: SPACE.lg,
      background: wash(accent, 8),
      border: `1px solid ${wash(accent, 35)}`,
      borderRadius: RADIUS.lg,
    },
    icon: {
      width: 64,
      height: 64,
      color: accent.css,
      marginBottom: SPACE.md,
      flexShrink: 0,
    },
    iconWrap: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: {
      fontSize: TYPE.TITLE,
      fontFamily: 'var(--font-display)',
      color: COLOR.textPrimary.css,
      marginBottom: SPACE.sm,
      fontWeight: 600,
    },
    body: {
      fontSize: TYPE.BODY,
      color: COLOR.textSecondary.css,
      textAlign: 'center',
      marginBottom: SPACE.md,
      maxWidth: 448,
      lineHeight: 1.5,
    },
    detail: {
      fontSize: TYPE.LABEL,
      fontFamily: 'var(--font-mono)',
      color: COLOR.textDim.css,
      marginBottom: SPACE.md,
      maxWidth: 448,
      wordBreak: 'break-all',
      textAlign: 'center',
    },
    hint: {
      fontSize: TYPE.LABEL,
      color: COLOR.textDim.css,
      marginBottom: SPACE.md,
    },
    button: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: SPACE.xs,
      minHeight: TOUCH.MIN,
      minWidth: TOUCH.MIN,
      padding: `${SPACE.sm}px ${SPACE.lg}px`,
      background: wash(accent, 20),
      border: `1px solid ${wash(accent, 50)}`,
      borderRadius: RADIUS.md,
      color: COLOR.textPrimary.css,
      fontSize: TYPE.LABEL,
      fontFamily: 'var(--font-display)',
      cursor: 'pointer',
    },
    buttonRow: {
      display: 'flex',
      gap: SPACE.md,
      flexWrap: 'wrap',
      justifyContent: 'center',
    },
    spinnerWrap: {
      display: 'flex',
      alignItems: 'center',
      gap: SPACE.xs,
      fontSize: TYPE.LABEL,
      color: COLOR.textSecondary.css,
    },
  };
}

/** Iconos de estado: tamaño de token (no clase), color del acento. */
export const ERROR_ICON_SIZE = 20;
