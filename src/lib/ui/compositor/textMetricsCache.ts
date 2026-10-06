/**
 * CACHÉ DE MÉTRICAS DE TEXTO — elimina el `measureText` del camino caliente.
 *
 * EL PROBLEMA (D8). Medir texto en canvas fuerza al motor a recalcular el ancho
 * de los glifos. MDN lo incluye explícitamente entre lo que hay que evitar
 * ("Avoid text rendering whenever possible"). El renderer hacía:
 *
 *     while (px > 14) { ctx.font = …; if (ctx.measureText(v).width <= w-16) break; px -= 2; }
 *
 * Eso son hasta 19 medidas por celda, y con 3 celdas más las de la tendencia y
 * el pie: del orden de 70 por frame, a 60 fps. Todo eso para obtener siempre
 * las mismas respuestas.
 *
 * LA SOLUCIÓN. Un LRU por (fuente, texto). Los valores del monitor son un
 * conjunto pequeño y muy estable: "72", "SpO2 · EXP", "TACOGRAMA INTERVALOS
 * R-R (IBI)". Cachearlos convierte la medición en una lectura de `Map`.
 *
 * MATIZ IMPORTANTE. `measureText` depende del `ctx.font` vigente en el momento
 * de la llamada, así que la clave DEBE incluir la fuente completa (estilo,
 * variante, tamaño, familia). Cachear solo por texto devolvería anchos
 * calculados con otra fuente: el fallo sería silencioso y produciría
 * solapamientos o recortes en el sitio equivocado.
 */

export interface TextMetricsCache {
  /** Ancho del texto con la fuente indicada. */
  measure(ctx: CanvasRenderingContext2D, font: string, text: string): number;
  /**
   * Mayor tamaño en pasos de 2 px con el que `text` cabe en `maxW`.
   * Nunca baja de `minPx`: el texto se recorta, no se escala a lo invisible.
   */
  fitFontPx(
    ctx: CanvasRenderingContext2D,
    family: string,
    weight: number,
    text: string,
    maxW: number,
    maxPx: number,
    minPx: number,
  ): number;
  clear(): void;
  stats(): { hits: number; misses: number; size: number };
}

interface MetricsCacheState {
  widths: Map<string, number>;
  fits: Map<string, number>;
  /** Orden de inserción para la evicción LRU. */
  order: string[];
  /** Membresía de `order`. Sin esto, `remember` no puede evitar duplicados
   *  en O(1): `widths.has` ya es `true` en el momento de llamar. */
  present: Set<string>;
  maxEntries: number;
  hits: number;
  misses: number;
}

function evictIfNeeded(state: MetricsCacheState): void {
  // Margen de holgura: evicta un 12 % por encima del límite para no estar
  // barriendo el mapa en cada inserción una vez lleno.
  const limit = Math.ceil(state.maxEntries * 1.12);
  while (state.order.length > limit) {
    const oldest = state.order.shift();
    if (oldest === undefined) break;
    state.present.delete(oldest);
    state.widths.delete(oldest);
    state.fits.delete(oldest);
  }
}

function remember(state: MetricsCacheState, key: string): void {
  if (state.present.has(key)) return;
  state.present.add(key);
  state.order.push(key);
  evictIfNeeded(state);
}

/**
 * Crea una caché. **Una por contexto de canvas**: las medidas no son
 * intercambiables entre contextos distintos, y compartirla entre el monitor y
 * el gráfico de Poincaré produciría anchos de la fuente equivocada.
 */
export function createTextMetricsCache(maxEntries = 512): TextMetricsCache {
  const state: MetricsCacheState = {
    widths: new Map(),
    fits: new Map(),
    order: [],
    present: new Set(),
    maxEntries: Math.max(16, maxEntries),
    hits: 0,
    misses: 0,
  };

  return {
    measure(ctx, font, text) {
      if (text === '') return 0;
      const key = `${font}\u0000${text}`;
      const cached = state.widths.get(key);
      if (cached !== undefined) {
        state.hits += 1;
        return cached;
      }
      state.misses += 1;
      // Se restaura la fuente previa: `measure` no debe dejar el ctx alterado
      // para quien venga después.
      const prev = ctx.font;
      ctx.font = font;
      const width = ctx.measureText(text).width;
      ctx.font = prev;
      state.widths.set(key, width);
      remember(state, key);
      return width;
    },

    fitFontPx(ctx, family, weight, text, maxW, maxPx, minPx) {
      if (text === '') return minPx;
      const step = 2;
      const key = `${family}\u0000${weight}\u0000${text}\u0000${maxW}\u0000${maxPx}\u0000${minPx}`;
      const cached = state.fits.get(key);
      if (cached !== undefined) {
        state.hits += 1;
        return cached;
      }
      state.misses += 1;

      let px = maxPx;
      for (; px > minPx; px -= step) {
        const width = this.measure(ctx, `${weight} ${px}px ${family}`, text);
        if (width <= maxW) break;
      }
      // Si ni al mínimo cabe, se devuelve el mínimo: el texto se recorta con
      // elipsis, pero jamás se renderiza a un tamaño que lo vuelva inútil.
      const result = px < minPx ? minPx : px;
      state.fits.set(key, result);
      remember(state, key);
      return result;
    },

    clear() {
      state.widths.clear();
      state.fits.clear();
      state.order.length = 0;
      state.present.clear();
      state.hits = 0;
      state.misses = 0;
    },

    stats() {
      return { hits: state.hits, misses: state.misses, size: state.widths.size };
    },
  };
}

/**
 * Caché compartida del monitor. Se crea una sola vez porque el canvas del
 * monitor es único por sesión; el contexto se invalida en cada resize, pero
 * las medidas de texto siguen siendo válidas para la misma fuente.
 */
let sharedCache: TextMetricsCache | null = null;

export function getSharedTextMetricsCache(): TextMetricsCache {
  if (sharedCache === null) sharedCache = createTextMetricsCache();
  return sharedCache;
}

/** Reinicia la caché compartida. Se usa al cambiar de fuente o en tests. */
export function resetSharedTextMetricsCache(): void {
  sharedCache?.clear();
  sharedCache = null;
}
