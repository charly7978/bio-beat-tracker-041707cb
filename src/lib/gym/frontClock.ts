/**
 * Reloj inyectable del dominio de retroalimentación frontal (modo gym / rPPG).
 *
 * Por qué inyectable: la envolvente de animación y la medición de latencia
 * necesitan un instante "ahora". Fijar `performance.now()` en el cuerpo de las
 * funciones puras las volvería no deterministas en test. Este módulo expone un
 * `Clock` (() => ms monotónicos) y el reloj del sistema, de modo que los tests
 * inyectan un reloj controlado y la producción usa `getMonotonicNow`.
 */
import { getMonotonicNow } from '@/utils/physio';

/** Reloj inyectable: () => ms monotónicos. Permite tests deterministas. */
export type Clock = () => number;

/** Reloj del sistema (performance.now con respaldo Date.now, vía getMonotonicNow). */
export const systemClock: Clock = () => getMonotonicNow();
