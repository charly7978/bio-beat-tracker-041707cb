/**
 * Reloj monotónico compartido por cámara, pipeline y worker.
 * `performance.now()` no salta con cambios de hora; `Date.now()` es solo el
 * respaldo para entornos sin Performance API.
 */
export function getMonotonicNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}
