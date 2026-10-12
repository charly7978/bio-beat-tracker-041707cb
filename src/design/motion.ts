/**
 * MOTION — Vocabulario de movimiento del monitor.
 *
 * POR QUÉ EXISTE COMO MÓDULO Y NO COMO NÚMEROS SUELTOS. La interfaz tenía
 * `duration-300` repartidos en el DOM y lerps por frame en el canvas. Tres
 * consecuencias, todas reales:
 *
 *   1. DOS VERDADES. Los tokens ya declaraban `MOTION.DURATION` (`instant`,
 *      `fast`, `phase`, `settle`) y nadie los consumía; el DOM inventaba sus
 *      propias duraciones. Aquí se consumen los tokens: una sola escala.
 *   2. MOVIMIENTO DEPENDIENTE DE FPS. Un `v += (target - v) * 0.2` por frame
 *      avanza distinto a 30 que a 60 fps: en un móvil que baja de 60 a 30 el
 *      elemento se mueve a la mitad de velocidad y el usuario lo lee como
 *      "lentitud". `approach()` corrige la causa: deriva el factor del TIEMPO
 *      transcurrido, no del número de frames.
 *   3. MOVIMIENTO SIN SENTIDO. La animación era adorno. Aquí el movimiento se
 *      calcula a partir de señales fisiológicas medidas (ver `motionSignals`),
 *      así que "está vivo" significa "está midiendo".
 *
 * TODO ES PURO Y SIN DOM: se testea en Node, sin canvas ni reloj real.
 *
 * REFERENCIAS: Freya Holmér, "The Beauty of Bézier Curves" y la convención de
 * suavizado exponencial independiente del frame (`1 − e^(−dt/τ)`) usada en
 * motores de tiempo real; MDN "Optimizing canvas" para la regla de no crear
 * estado por frame (aquí no se crea: son números).
 */

import { MOTION } from './tokens';

/** Duración de una transición, en ms. Nombres del vocabulario, no números. */
export const DURATION = MOTION.DURATION;

/** Curvas de aceleración canónicas (CSS y canvas usan las MISMAS). */
export const EASING = MOTION.EASING;

/** Constantes de tiempo del suavizado exponencial (τ en ms). */
export const TAU = Object.freeze({
  /** Respuesta rápida para señales que cambian por latido. */
  beat: 90,
  /** Señal de calidad: cambia despacio, no debe temblar. */
  quality: 420,
  /** Estabilidad de adquisición: ya viene suavizada por el pipeline. */
  stability: 260,
  /** Contacto óptico: el usuario lo mueve con la mano, acompaña. */
  contact: 200,
  /** Respiración: lenta por definición. */
  breath: 900,
} as const);

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Interpolación lineal simple. `t` no se recorta: quien llama ya lo acota. */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** Mapea `v` de [inMin,inMax] a [outMin,outMax], recortado a la salida. */
export function mapRange(
  v: number,
  inMin: number,
  inMax: number,
  outMin: number,
  outMax: number,
): number {
  const span = inMax - inMin;
  if (span === 0) return outMin;
  return clamp(outMin + ((v - inMin) / span) * (outMax - outMin), Math.min(outMin, outMax), Math.max(outMin, outMax));
}

/** Suavizado de Hermite (C1): 0→0 y 1→1 con derivada nula en los extremos. */
export function smoothstep(edge0: number, edge1: number, v: number): number {
  if (edge1 === edge0) return v < edge0 ? 0 : 1;
  const x = clamp01((v - edge0) / (edge1 - edge0));
  return x * x * (3 - 2 * x);
}

/** Desaceleración cúbica: entra rápido, se posa. Para apariciones. */
export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/** Aceleración/desaceleración seno: la más neutra para bucles. */
export function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * clamp01(t)) - 1) / 2;
}

/**
 * Suavizado exponencial INDEPENDIENTE DEL FRAME.
 *
 * `current` se acerca a `target` cubriendo la fracción de distancia que
 * corresponde al tiempo transcurrido `dtMs`, con constante de tiempo `tauMs`.
 * A 30 fps y a 60 fps el elemento llega en el MISMO tiempo de pared: eso es lo
 * que el usuario percibe como "sólido" en vez de "pesado cuando el móvil va
 * lento".
 *
 * Es O(1), sin estado y sin asignaciones: apto para el camino caliente.
 */
export function approach(
  current: number,
  target: number,
  dtMs: number,
  tauMs: number,
): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) return target;
  if (!Number.isFinite(dtMs) || dtMs <= 0) return current;
  const tau = tauMs > 1e-3 ? tauMs : 1e-3;
  // 1 − e^(−dt/τ): con dt→∞ tiende a 1 (alcanza el objetivo), con dt→0 a 0.
  const k = 1 - Math.exp(-dtMs / tau);
  return current + (target - current) * k;
}

/**
 * Aplica `approach` con el gate de `prefers-reduced-motion`.
 *
 * Con movimiento reducido devuelve el objetivo DIRECTAMENTE: el usuario pidió
 * que nada se mueva, así que el valor aparece ya asentado. No es "menos
 * animación": es ausencia de animación, que es la promesa de la preferencia
 * (WCAG 2.3.3).
 */
export function approachRespectingMotion(
  current: number,
  target: number,
  dtMs: number,
  tauMs: number,
  reducedMotion: boolean,
): number {
  return reducedMotion ? target : approach(current, target, dtMs, tauMs);
}

/**
 * Envolvente de latido: convierte `sweepPulse` (que decae desde 1) en una
 * curva de subida-bajada con derivada suave en el inicio.
 *
 * POR QUÉ NO SE USA `sweepPulse` DIRECTO. El pulso cae con una exponencial
 * (`SWEEP_PULSE_DECAY = 0.91`), así que arranca con un salto vertical: el
 * elemento "salta" al latir. Esta envolvente atenúa ese primer instante
 * (`x^0.6`), lo que produce un latido que empuja y se disuelve en vez de un
 * escalón. Es la diferencia entre "late" y "parpadea".
 */
export function beatEnvelope(sweepPulse: number): number {
  const x = clamp01(sweepPulse);
  if (x <= 0) return 0;
  return Math.pow(x, 0.6) * (1 - x * 0.15);
}

/**
 * Curva de respiración derivada de una fase 0..1: sube en la inhalación
 * (40 % del ciclo) y baja en la espiración (60 %).
 *
 * La asimetría NO es estética: la espiración es más larga que la inhalación en
 * la respiración espontánea, y las guías de respiración lenta usan esa misma
 * proporción. Replicarla hace que el elemento acompañe el ritmo real del
 * usuario en lugar de un compás de metrónomo.
 */
export function breathEnvelope(phase: number): number {
  const p = clamp01(phase);
  const INHALE_FRACTION = 0.4;
  return p < INHALE_FRACTION
    ? easeInOutSine(p / INHALE_FRACTION)
    : 1 - easeInOutSine((p - INHALE_FRACTION) / (1 - INHALE_FRACTION));
}

/**
 * Interpola un color en el tiempo, aproximando por OKLCH.
 *
 * Se apoya en `mix()` de `./color` en vez de mezclar canales sRGB: mezclar
 * `#00ff41` (verde fósforo, croma 0.28) con cualquier gris en sRGB atraviesa
 * el gris y produce un verde sucio. En OKLCH el tono se conserva durante toda
 * la transición.
 */
export function approachColor(
  current: string,
  target: string,
  dtMs: number,
  tauMs: number,
  reducedMotion: boolean,
  mixFn: (a: string, b: string, t: number) => string,
): string {
  if (reducedMotion) return target;
  if (!Number.isFinite(dtMs) || dtMs <= 0) return current;
  const k = 1 - Math.exp(-dtMs / (tauMs > 1e-3 ? tauMs : 1e-3));
  return mixFn(current, target, clamp01(k));
}
