/**
 * PRESUPUESTO DE RENDER POR SECCIÓN — Instrumentación del hot path de dibujo.
 *
 * PROBLEMA QUE RESUELVE: `renderPacing` mide el coste TOTAL de un frame, así que
 * cuando el frame se pasa de presupuesto no se sabe qué capa lo está causando.
 * Esa información es imprescindible: sin ella, cualquier "optimización" es una
 * conjetura. Este módulo descompone el coste del frame en secciones y expone
 * EMA + p95 por sección, para poder atacar la capa correcta.
 *
 * FUNDAMENTO:
 * - Android "Slow rendering" (Core Web Vitals): presupuesto de 16.67 ms a 60 Hz
 *   (8.3 ms a 120 Hz). Una sección que se lleva >2 ms de media roba una cuarta
 *   parte del frame antes de que la siguiente capa llegue a dibujarse.
 * - MDN "Optimizing canvas": el coste dominante suele ser la *creación de estado*
 *   (gradientes, rutas, `measureText`), no el trazo en sí. Medir por sección es
 *   lo que permite localizar esos culpables en lugar de adivinarlos.
 *
 * DISEÑO (requisito: cero asignaciones en el camino caliente):
 * - El estado vive en `Float64Array`/`Uint16Array` preasignados, uno por eje.
 *   `section()` no crea objetos ni arrays: es un índice y dos escrituras.
 * - El percentil se calcula LAZILY en `snapshot()`/`overBudget()` (diagnóstico,
 *   no frame) reutilizando un único buffer de scratch.
 * - Mismo criterio defensivo que `updateRenderPacing`: una entrada inválida
 *   (NaN / Infinity / negativa) se sanea, nunca envenena el EMA.
 */

export type RenderSection =
  | 'staticBlit'
  | 'lens'
  | 'traceGeometry'
  | 'traceStroke'
  | 'fiducials'
  | 'chromeText'
  | 'chromeMetrics'
  | 'trend'
  | 'footer'
  | 'overlay'
  | 'vision';

/** Orden canónico de secciones. El índice en este array es el índice interno. */
export const RENDER_SECTIONS: readonly RenderSection[] = Object.freeze([
  'staticBlit',
  'lens',
  'traceGeometry',
  'traceStroke',
  'fiducials',
  'chromeText',
  'chromeMetrics',
  'trend',
  'footer',
  'overlay',
  'vision',
] as const);

/** Índice por sección para evitar búsquedas lineales en el hot path. */
const SECTION_INDEX: Readonly<Record<RenderSection, number>> = Object.freeze(
  RENDER_SECTIONS.reduce<Record<string, number>>((acc, name, i) => {
    acc[name] = i;
    return acc;
  }, {}),
);

export const RENDER_BUDGET = Object.freeze({
  /** Muestras retenidas por sección para el percentil. */
  RING_SIZE: 64,
  /** Alpha del EMA del coste por sección. */
  EMA_ALPHA: 0.08,
  /** Techo de una muestra: por encima es ruido del profiler, no coste real. */
  MAX_SAMPLE_MS: 250,
  /**
   * Presupuesto por sección en ms. Suman 14.0 ms, dejando ~2.6 ms de holgura
   * dentro del frame de 16.67 ms a 60 Hz para el trabajo de React y el resto.
   * `vision` mide el overlay de guía ML (canvas propio, rAF propio): corre en
   * paralelo al monitor, pero comparte el presupuesto para que un exceso suyo
   * también dispare el pacing adaptativo.
   */
  BUDGET_MS: Object.freeze({
    staticBlit: 0.6,
    lens: 2.5,
    traceGeometry: 1.5,
    traceStroke: 2.0,
    fiducials: 1.0,
    chromeText: 1.0,
    chromeMetrics: 1.5,
    trend: 1.5,
    footer: 0.8,
    overlay: 0.6,
    vision: 1.0,
  } as Record<RenderSection, number>),
});

/** Presupuesto total de dibujo por frame (suma de BUDGET_MS). */
export const RENDER_TOTAL_BUDGET_MS = RENDER_SECTIONS.reduce(
  (sum, name) => sum + RENDER_BUDGET.BUDGET_MS[name],
  0,
);

export interface RenderSectionStat {
  /** Media exponencial del coste, en ms. */
  emaMs: number;
  /** Percentil 95 del coste, en ms (0 si no hay muestras). */
  p95Ms: number;
  /** Muestras retenidas en el anillo. */
  calls: number;
  /** Presupuesto asignado a la sección, en ms. */
  budgetMs: number;
  /** emaMs / budgetMs. > 1 significa que la sección está en el límite. */
  load: number;
}

export interface RenderBudget {
  /** Registra el coste de una sección. Hot path: O(1), cero asignaciones. */
  section(name: RenderSection, costMs: number): void;
  /** Instantánea completa. Diagnóstico: puede asignar. */
  snapshot(): Record<RenderSection, RenderSectionStat>;
  /** Secciones cuyo p95 excede su presupuesto, peor primero. */
  overBudget(): RenderSection[];
  /** Suma de las EMAs: el coste medio de dibujo por frame. */
  totalEmaMs(): number;
  reset(): void;
}

class RenderBudgetImpl implements RenderBudget {
  /** [i] = EMA de la sección i. */
  private readonly ema: Float64Array;
  /** [i * RING_SIZE + c] = muestra cruda. */
  private readonly ring: Float32Array;
  /** [i] = siguiente posición de escritura en el anillo de la sección i. */
  private readonly cursor: Uint16Array;
  /** [i] = muestras efectivamente almacenadas (satura en RING_SIZE). */
  private readonly filled: Uint16Array;
  /** Buffer reutilizado para ordenar al calcular el percentil. */
  private readonly scratch: Float32Array;

  constructor() {
    const n = RENDER_SECTIONS.length;
    this.ema = new Float64Array(n);
    this.ring = new Float32Array(n * RENDER_BUDGET.RING_SIZE);
    this.cursor = new Uint16Array(n);
    this.filled = new Uint16Array(n);
    this.scratch = new Float32Array(RENDER_BUDGET.RING_SIZE);
  }

  section(name: RenderSection, costMs: number): void {
    const i = SECTION_INDEX[name];
    // Sección desconocida: se ignora en vez de romper el frame de dibujo.
    if (i === undefined) return;
    const ceiling = RENDER_BUDGET.MAX_SAMPLE_MS;
    // Sanear: un NaN haría falsas todas las comparaciones del EMA para siempre.
    const cost =
      typeof costMs === 'number' && Number.isFinite(costMs)
        ? costMs < 0
          ? 0
          : costMs > ceiling
            ? ceiling
            : costMs
        : 0;

    this.ema[i] += (cost - this.ema[i]) * RENDER_BUDGET.EMA_ALPHA;

    const base = i * RENDER_BUDGET.RING_SIZE;
    const c = this.cursor[i];
    this.ring[base + c] = cost;
    const next = c + 1;
    this.cursor[i] = next >= RENDER_BUDGET.RING_SIZE ? 0 : next;
    if (this.filled[i] < RENDER_BUDGET.RING_SIZE) this.filled[i]++;
  }

  /** Percentil 95 de la sección `i`. Reutiliza `scratch`. */
  private percentile95(i: number): number {
    const n = this.filled[i];
    if (n === 0) return 0;
    const base = i * RENDER_BUDGET.RING_SIZE;
    for (let k = 0; k < n; k++) this.scratch[k] = this.ring[base + k];
    const view = this.scratch.subarray(0, n);
    view.sort();
    return view[Math.min(n - 1, Math.floor(n * 0.95))];
  }

  snapshot(): Record<RenderSection, RenderSectionStat> {
    const out = {} as Record<RenderSection, RenderSectionStat>;
    for (let i = 0; i < RENDER_SECTIONS.length; i++) {
      const name = RENDER_SECTIONS[i];
      const budgetMs = RENDER_BUDGET.BUDGET_MS[name];
      const emaMs = this.ema[i];
      out[name] = {
        emaMs,
        p95Ms: this.percentile95(i),
        calls: this.filled[i],
        budgetMs,
        load: budgetMs > 0 ? emaMs / budgetMs : 0,
      };
    }
    return out;
  }

  overBudget(): RenderSection[] {
    const stats = this.snapshot();
    const out: RenderSection[] = [];
    for (let i = 0; i < RENDER_SECTIONS.length; i++) {
      const name = RENDER_SECTIONS[i];
      // p95 en vez de EMA: el objetivo es cazar el pico, no el promedio.
      if (stats[name].p95Ms > stats[name].budgetMs) out.push(name);
    }
    // Peor primero: la sección que más presupuesto roba va arriba.
    out.sort(
      (a, b) => stats[b].p95Ms / stats[b].budgetMs - stats[a].p95Ms / stats[a].budgetMs,
    );
    return out;
  }

  totalEmaMs(): number {
    let sum = 0;
    for (let i = 0; i < RENDER_SECTIONS.length; i++) sum += this.ema[i];
    return sum;
  }

  reset(): void {
    this.ema.fill(0);
    this.ring.fill(0);
    this.cursor.fill(0);
    this.filled.fill(0);
  }
}

/**
 * Crea un presupuesto de render. Uno por host de canvas: el estado es mutable
 * por diseño y no debe compartirse entre instancias.
 */
export function createRenderBudget(): RenderBudget {
  return new RenderBudgetImpl();
}

/**
 * Cronómetro de una sección. Uso: `timed(budget, 'trend', () => drawTrend(...))`.
 *
 * Existe para que el hot path no repita el patrón try/finally + performance.now()
 * en doce sitios distintos, y para que nadie olvide el `finally` — que es
 * exactamente lo que dejaría el budget congelado si una sección lanzara.
 */
export function timed<T>(budget: RenderBudget, name: RenderSection, fn: () => T): T {
  if (typeof performance === 'undefined' || typeof performance.now !== 'function') {
    return fn();
  }
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    budget.section(name, performance.now() - t0);
  }
}

declare global {
  interface Window {
    /**
     * Diagnóstico en dispositivo: presupuesto de render del host de canvas.
     * Expuesto para medir el coste real por sección desde la consola o desde
     * `chrome://inspect` — el simulador no reproduce el coste de GPU real.
     */
    __ppgRenderBudget?: RenderBudget | null;
  }
}
