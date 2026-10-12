import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * ERROR PANEL — cáscara de presentación única para todos los Error Boundaries.
 *
 * POR QUÉ EXISTE (antiduplicación estructural)
 * Los cinco boundaries por dominio (`Camera`, `Network`, `SignalProcessing`,
 * `VitalSigns`, `Root`) renderizaban el MISMO armazón: contenedor centrado con
 * fondo tenido y borde, icono de 64 px, título `text-xl font-semibold`,
 * descripción centrada, bloque mono con el mensaje técnico y una fila de
 * botones. Solo cambiaba el color y el copy. Ese armazón estaba copiado cinco
 * veces, así que un ajuste de accesibilidad o de espaciado había que repetirlo
 * cinco sitios (y de hecho `VitalSigns` había perdido el `min-h`, inconsistencia
 * real). Aquí vive UNA vez y cada boundary solo aporta su contenido.
 *
 * QUÉ NO ABSORBE (a propósito)
 * La lógica de estado —reintentos con backoff, detección de permisos, cola
 * offline, modo degradado— es distinta por dominio y sigue perteneciendo a cada
 * boundary. Este componente es solo presentación; los boundaries conservan toda
 * su conducta.
 *
 * TONO = severidad médica (IEC 60601-1-8)
 * `info` (cian) acceso/permiso accionable · `warning` (ámbar) función degradada
 * o sin conexión, la app sigue operando · `danger` (rojo) fallo de
 * procesamiento/raíz. Unifica también el verde que usaba `VitalSigns`: en
 * monitorización clínica el verde denota normalidad, así que un panel de ERROR
 * en verde contradecía su propio mensaje; con modo degradado disponible, el
 * ámbar (prioridad media) es el tono correcto.
 *
 * ACCESIBILIDAD
 * `role="alert"`: un lector de pantalla anuncia el fallo al aparecer. La
 * metadata secundaria ("Intento 2 de 3", "Sincronizando…") usa tokens neutros
 * (`muted-foreground`/`foreground`) para no teñirse del color de alerta y
 * competir con el mensaje principal.
 */

export type ErrorTone = 'info' | 'warning' | 'danger';

interface ToneClasses {
  /** Fondo tenido + borde del contenedor. */
  panel: string;
  /** Color del icono. */
  icon: string;
  /** Color del título. */
  title: string;
  /** Color de la descripción. */
  description: string;
  /** Color del bloque mono con el mensaje técnico. */
  detail: string;
  /** Botón de acción principal. */
  primaryButton: string;
  /** Botón de acción secundaria. */
  secondaryButton: string;
}

const TONE: Readonly<Record<ErrorTone, ToneClasses>> = Object.freeze({
  info: {
    panel: 'bg-blue-950/20 border-blue-900/30',
    icon: 'text-blue-500',
    title: 'text-blue-400',
    description: 'text-blue-300/70',
    detail: 'text-blue-400/50',
    primaryButton: 'bg-blue-600 hover:bg-blue-700',
    secondaryButton: 'bg-blue-800 hover:bg-blue-900',
  },
  warning: {
    panel: 'bg-yellow-950/20 border-yellow-900/30',
    icon: 'text-yellow-500',
    title: 'text-yellow-400',
    description: 'text-yellow-300/70',
    detail: 'text-yellow-400/50',
    primaryButton: 'bg-yellow-600 hover:bg-yellow-700',
    secondaryButton: 'bg-yellow-800 hover:bg-yellow-900',
  },
  danger: {
    panel: 'bg-red-950/20 border-red-900/30',
    icon: 'text-red-500',
    title: 'text-red-400',
    description: 'text-red-300/70',
    detail: 'text-red-400/50',
    primaryButton: 'bg-red-600 hover:bg-red-700',
    secondaryButton: 'bg-red-800 hover:bg-red-900',
  },
});

/** Base común de todo botón de acción del panel (tamaño táctil 44 px). */
const BUTTON_BASE = 'flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 text-white rounded-lg transition-colors';

/**
 * Clase de botón de acción coherente con el tono del panel.
 * Elimina la clase de botón repetida en cada boundary.
 */
export function errorButtonClass(
  tone: ErrorTone,
  variant: 'primary' | 'secondary' = 'primary',
): string {
  const color =
    variant === 'primary' ? TONE[tone].primaryButton : TONE[tone].secondaryButton;
  return cn(BUTTON_BASE, color);
}

export interface ErrorPanelProps {
  tone: ErrorTone;
  /** Icono (lucide). El tamaño/color lo aplica el panel; pásalo sin clases. */
  icon: ReactNode;
  title: string;
  description: ReactNode;
  /** Mensaje técnico crudo (`error.message`) en mono. */
  detail?: ReactNode;
  /** Metadata y acciones, bajo la descripción. */
  children?: ReactNode;
  /** Sobrescribe la altura mínima (p. ej. `min-h-screen` para el raíz). */
  className?: string;
}

export function ErrorPanel({
  tone,
  icon,
  title,
  description,
  detail,
  children,
  className,
}: ErrorPanelProps) {
  const t = TONE[tone];
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center min-h-[400px] p-6 rounded-lg border',
        t.panel,
        className,
      )}
    >
      <div className={cn('mb-4 [&>svg]:w-16 [&>svg]:h-16', t.icon)}>{icon}</div>
      <h3 className={cn('text-xl font-semibold mb-2', t.title)}>{title}</h3>
      <p className={cn('text-center mb-4 max-w-md', t.description)}>{description}</p>
      {detail ? (
        <div className={cn('text-xs mb-4 font-mono max-w-md break-all', t.detail)}>
          {detail}
        </div>
      ) : null}
      {children}
    </div>
  );
}
