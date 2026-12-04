import type { PpgRenderState } from './ppgCanvasRenderer';

const GRADIENT_CACHE_LIMIT = 256;

/**
 * Cache de CanvasGradient por geometría, compartido entre frames del mismo
 * meter a través de `state.gradientCache`. Los gradientes son objetos costosos
 * de crear y la mayoría dependen solo del layout (invariante entre frames).
 * Se limpia al superar el límite para no crecer ante cambios de tamaño
 * continuos. Un solo ctx por meter: las entradas son válidas para él.
 */
export function cachedGradient(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  key: string,
  build: () => CanvasGradient,
): CanvasGradient {
  const cache = state.gradientCache;
  if (!cache) return build();
  const hit = cache.get(key);
  if (hit) return hit;
  const created = build();
  if (cache.size >= GRADIENT_CACHE_LIMIT) cache.clear();
  cache.set(key, created);
  return created;
}
