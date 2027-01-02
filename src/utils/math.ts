/**
 * Utilidades matemáticas compartidas.
 * Evita duplicar helpers numéricos en cada módulo del pipeline.
 */

/** Clamp numérico — limita `value` al rango [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Limita a [0, 1]. Un NaN pasa sin cambios: úsala donde la entrada ya es finita. */
export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Limita a [0, 1] y trata todo valor no finito (NaN, ±Infinity) como 0. */
export function finiteClamp01(value: number): number {
  return Number.isFinite(value) ? (value < 0 ? 0 : value > 1 ? 1 : value) : 0;
}
