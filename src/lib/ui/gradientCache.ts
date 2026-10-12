/**
 * CACHÉ DE GRADIENTES — elimina el `create*Gradient` del camino caliente.
 *
 * EL PROBLEMA. MDN "Optimizing canvas" señala la *creación de estado* (entre
 * ella, los gradientes) como el coste dominante del dibujo en canvas, por
 * encima del trazo en sí. El monitor creaba del orden de 25 gradientes por
 * frame a 60 fps (fondo 3D + resplandor de horizonte + ~19 columnas de la
 * grilla + lente + estelas), todos con la misma geometría frame tras frame.
 * Eso son ~1500 asignaciones de estado de pintura por segundo para obtener
 * siempre los mismos objetos.
 *
 * LA SOLUCIÓN. Un LRU por clave de cadena. El llamante describe la geometría
 * (ya cuantizada a enteros o a pasos fijos) en la clave y provee un builder
 * que solo se ejecuta en fallo de caché. En régimen estable (mismo layout)
 * el frame no crea ningún gradiente: son lecturas de `Map`.
 *
 * VALIDEZ ENTRE CONTEXTOS. Un `CanvasGradient` no está ligado al contexto que
 * lo creó (es un paint server independiente): puede usarse como `fillStyle`
 * / `strokeStyle` en cualquier contexto 2D. Por eso la caché es global y no
 * por canvas. La clave SIEMPRE incluye la geometría, así que un resize
 * genera claves nuevas y las viejas se evictan por LRU.
 *
 * REGLAS DE USO (para que la caché no mienta):
 * - La clave debe incluir TODA la geometría del gradiente (origen, fin,
 *   radios) y TODA la variación de color (fase, detectado/no, alfa).
 * - Los valores continuos (pulso, respiración, posiciones suavizadas) deben
 *   cuantizarse ANTES de formar la clave (`quantize`); sin cuantizar, cada
 *   frame generaría una clave nueva y la caché sería churn puro.
 * - Nunca `Math.random` en claves ni builders (prohibido por `check:no-sim`;
 *   además rompería la estabilidad de la caché).
 */

export type GradientBuilder = () => CanvasGradient;

/** Entradas retenidas. Suficiente para layout + ~19 columnas + lente + guía. */
const MAX_ENTRIES = 128;
/** Margen de holgura: evicta un 12 % por encima del límite para no barrer en
 *  cada inserción una vez lleno (mismo criterio que textMetricsCache). */
const EVICT_LIMIT = Math.ceil(MAX_ENTRIES * 1.12);

const cache = new Map<string, CanvasGradient>();
/** Orden de inserción para la evicción (el `Map` ya es ordenado, pero se
 *  mantiene un array paralelo para evictar en bloque sin iteradores). */
const order: string[] = [];
const present = new Set<string>();

function evictIfNeeded(): void {
  while (order.length > EVICT_LIMIT) {
    const oldest = order.shift();
    if (oldest === undefined) break;
    present.delete(oldest);
    cache.delete(oldest);
  }
}

/**
 * Devuelve el gradiente de `key`, construyéndolo con `build` solo en fallo.
 * Hot path: O(1) amortizado, cero asignaciones en acierto.
 */
export function getGradient(key: string, build: GradientBuilder): CanvasGradient {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const built = build();
  cache.set(key, built);
  if (!present.has(key)) {
    present.add(key);
    order.push(key);
    evictIfNeeded();
  }
  return built;
}

/**
 * Cuantiza un valor continuo a pasos de `step` para usarlo en una clave.
 * Sin esto, el pulso/la respiración generarían una clave distinta por frame.
 */
export function quantize(value: number, step: number): number {
  if (!Number.isFinite(value) || step <= 0) return 0;
  return Math.round(value / step) * step;
}

/** Vacía la caché. Se usa en tests y al cambiar de régimen visual. */
export function clearGradientCache(): void {
  cache.clear();
  order.length = 0;
  present.clear();
}

/** Diagnóstico: entradas retenidas. */
export function gradientCacheSize(): number {
  return cache.size;
}
