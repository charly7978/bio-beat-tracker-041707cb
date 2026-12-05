/**
 * Utilidades matemáticas compartidas.
 * Evita duplicar helpers numéricos en cada módulo del pipeline.
 */

/** Clamp numérico — limita `value` al rango [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Clamp al intervalo [0, 1]. Conserva NaN para no inventar una lectura. */
export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Clamp al intervalo [0, 1]; los valores no finitos se resuelven como 0. */
export function clamp01Finite(value: number): number {
  return Number.isFinite(value) ? clamp01(value) : 0;
}

/** Interpolación C¹ sobre un valor normalizado: sin pliegues de pendiente. */
export function smoothstep01(value: number): number {
  const t = clamp01Finite(value);
  return t * t * (3 - 2 * t);
}

/** Interpolación C¹ entre un umbral inferior y uno superior. */
export function smoothstep(value: number, lo: number, hi: number): number {
  if (hi <= lo) return value >= hi ? 1 : 0;
  return smoothstep01((value - lo) / (hi - lo));
}
