/**
 * VITAL MOTION — Las señales fisiológicas MEDIDAS, traducidas a movimiento.
 *
 * QUÉ RESUELVE. La interfaz tenía movimiento, pero no significado: un elemento
 * latía porque sí, otro respiraba porque sí. Este módulo convierte la
 * telemetría que el pipeline ya publica en un paquete de números 0..1 con
 * nombre fisiológico. Todo lo que se mueve en pantalla lee de aquí.
 *
 * LA REGLA QUE LO HACE HONESTO: **ningún campo de este paquete se inventa**.
 *   - `beat`      ← `sweepPulse`, que se enciende con un pico DETECTADO.
 *   - `quality`   ← el SQI real.
 *   - `stability` ← la confianza de adquisición del estabilizador.
 *   - `contact`   ← el veredicto del modelo óptico de contacto.
 *   - `alarm`     ← el MISMO evento de arritmia que pinta la insignia clínica
 *                   (`arrActiveUntil`), no una heurística paralela. Dos
 *                   criterios de arritmia en la misma app serían dos verdades.
 *
 * POR QUÉ EL OBJETO SE MUTA Y NO SE CREA. El camino caliente corre a 60 fps y
 * el repo prohíbe asignar por frame (ver `renderBudget.ts`). La API es
 * `createVitalMotion()` + `deriveVitalMotion(state, out, …)`, la misma forma
 * que `createRenderBudget` y `selectRoi`: se construye una vez por host.
 *
 * POR QUÉ SUAVIZA. El SQI y la confianza tienen ruido de un fotograma a otro.
 * Un elemento cuyo brillo saltara con ese ruido se leería como "inestable"
 * justo cuando la señal es buena. `approach` suaviza con constante de tiempo
 * por señal y **sin depender de los fps** (ver `design/motion.ts`).
 *
 * MOVIMIENTO REDUCIDO. Con `prefers-reduced-motion`, `approachRespectingMotion`
 * deja los valores ya asentados y `liveliness = 0`: la pantalla queda quieta y
 * completamente legible, que es exactamente lo que pidió el usuario (WCAG 2.3.3).
 */

import type { PpgRenderState } from './ppgCanvasRenderer';
import {
  TAU,
  approachRespectingMotion,
  beatEnvelope,
  breathEnvelope,
  clamp01,
} from '@/design/motion';

export interface VitalMotion {
  /** Envolvente del latido detectado, 0..1. Se enciende en el pico real. */
  beat: number;
  /** SQI normalizado, suavizado. */
  quality: number;
  /** Confianza de adquisición, suavizada. */
  stability: number;
  /** Calidad del contacto óptico, suavizada. */
  contact: number;
  /** Aviso rítmico: 1 = evento de arritmia activo. Sin suavizar (es seguridad). */
  alarm: number;
  /** Énfasis de fase (0.42 idle → 1 midiendo). Gobierna la opacidad de los datos. */
  emphasis: number;
  /** Envolvente de respiración guiada, 0..1. 0 si la guía está apagada. */
  breath: number;
  /** Hay una guía de respiración activa. */
  breathActive: boolean;
  /** Presencia de dedo/rostro, suavizada: evita el parpadeo del encuadre. */
  presence: number;
  /** prefers-reduced-motion activo. */
  reduced: boolean;
  /**
   * Cuánta "vida" admite la escena: 0 con movimiento reducido, 1 normal.
   * Multiplica SOLO amplitudes decorativas (respiración, flotación, shimmer).
   * Nunca la información: el brillo del trazo y los colores de alarma no se
   * apagan por accesibilidad, porque son datos, no adorno.
   */
  liveliness: number;
}

/** Estado inicial neutro. Se crea UNA vez por host de canvas. */
export function createVitalMotion(): VitalMotion {
  return {
    beat: 0,
    quality: 0,
    stability: 0,
    contact: 0,
    alarm: 0,
    emphasis: 0,
    breath: 0,
    breathActive: false,
    presence: 0,
    reduced: false,
    liveliness: 1,
  };
}

/**
 * Umbral de HR fuera de rango para el aviso rítmico.
 * Son los MISMOS límites que usa la tarjeta de métricas para su acento: si
 * divergieran, el número estaría en ámbar mientras el marco late en verde.
 */
const HR_WARN_LOW = 50;
const HR_WARN_HIGH = 120;

/**
 * Deriva el paquete de movimiento del fotograma actual. Muta `out` y devuelve
 * el mismo objeto: cero asignaciones en el camino caliente.
 *
 * `dtMs` es el tiempo desde la derivación anterior (no el intervalo nominal):
 * con un frame lento, el suavizado avanza lo que corresponde y el elemento no
 * se queda atrás.
 */
export function deriveVitalMotion(
  state: PpgRenderState,
  out: VitalMotion,
  dtMs: number,
  breathPhase: number,
  breathActive: boolean,
): VitalMotion {
  const reduced = state.reducedMotion === true;
  const p = state.props;

  out.reduced = reduced;
  out.liveliness = reduced ? 0 : 1;

  // Latido: envolvente con arranque suave (ver `beatEnvelope`).
  out.beat = reduced ? 0 : beatEnvelope(state.sweepPulse);

  // Calidad y estabilidad: suavizadas, porque su ruido no es señal.
  out.quality = approachRespectingMotion(
    out.quality,
    clamp01((p.quality ?? 0) / 100),
    dtMs,
    TAU.quality,
    reduced,
  );

  const diag = p.diagnostics;
  const stabilityTarget = clamp01(
    diag?.acquisitionConfidence ??
      (state.traceRevealed ? 1 : diag?.acquisitionProgress ?? 0),
  );
  out.stability = approachRespectingMotion(out.stability, stabilityTarget, dtMs, TAU.stability, reduced);

  // Contacto: el veredicto del modelo óptico si está; si no, el estado de
  // contacto como aproximación declarada (nunca un valor inventado: `STABLE`
  // es 1 y `UNSTABLE` es 0.5 porque eso es lo que el pipeline afirma).
  const verdict = p.contactVerdict;
  const contactTarget = clamp01(
    typeof p.contactQuality === 'number'
      ? p.contactQuality
      : verdict === 'OPTIMAL'
        ? 1
        : verdict === 'TOO_LIGHT' || verdict === 'TOO_FIRM'
          ? 0.45
          : p.contactState === 'STABLE_CONTACT'
            ? 1
            : p.contactState === 'UNSTABLE_CONTACT'
              ? 0.5
              : 0,
  );
  out.contact = approachRespectingMotion(out.contact, contactTarget, dtMs, TAU.contact, reduced);

  // Aviso rítmico: evento REAL, sin suavizar. Un evento de arritmia no debe
  // llegar amortiguado a la pantalla — llegaría tarde.
  const arrhythmiaActive = state.now < state.arrActiveUntil;
  const hr = state.displayBpm;
  const hrOutOfRange = hr > 0 && (hr < HR_WARN_LOW || hr > HR_WARN_HIGH);
  out.alarm = arrhythmiaActive ? 1 : hrOutOfRange ? 0.45 : 0;

  // Énfasis de fase: el mismo `traceFade` que atenúa las métricas. No se
  // recalcula la fase aquí: se lee la que la capa de decisión ya resolvió.
  out.emphasis = typeof state.traceFade === 'number'
    ? clamp01(state.traceFade)
    : state.traceRevealed
      ? 1
      : 0.42;

  // Respiración guiada: envuelve una fase 0..1 en la curva inhalar/exhalar.
  out.breathActive = breathActive && !reduced;
  out.breath = out.breathActive ? breathEnvelope(breathPhase) : 0;

  // Presencia: hay algo físico en el encuadre. Suavizado para que el encuadre
  // no parpadee cuando el clasificador duda un fotograma.
  const isGym = p.measurementMode === 'gym';
  const detected = isGym ? (p.faceDetected ?? p.isFingerDetected) : p.isFingerDetected;
  out.presence = approachRespectingMotion(out.presence, detected ? 1 : 0, dtMs, TAU.contact, reduced);

  return out;
}
