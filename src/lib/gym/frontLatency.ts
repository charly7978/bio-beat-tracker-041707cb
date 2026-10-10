/**
 * Latencia detección→presentación y su veredicto (modo gym / rPPG).
 *
 * Extraído de `frontPreview.ts` SIN cambios de comportamiento. Presupuesto
 * extremo a extremo 100 ms (33 ms por frame a 30 fps); por encima de 200 ms la
 * retroalimentación ya es engañosa. Relojes no creíbles (-1/NaN/Infinity) se
 * muestran como inválidos, nunca como OK.
 *
 * Evidencia: ventana de simultaneidad visuo-táctil ~100 ms; 33 ms/frame a 30 fps.
 */

/** Presupuesto extremo a extremo pico→fotón/háptica (ms). */
export const FEEDBACK_LATENCY_BUDGET_MS = 100;
/** Presupuesto por frame a 30 fps (ms). */
export const FEEDBACK_FRAME_BUDGET_MS = 33;
/** Sobre este retardo la retroalimentación ya es engañosa (ms). */
export const FEEDBACK_LATENCY_FAIL_MS = 200;

/**
 * Latencia detección→presentación (ms). Ambos instantes deben venir del mismo
 * reloj. Devuelve -1 si los datos no son creíbles.
 */
export function measureFeedbackLatency(detectMs: number, renderMs: number): number {
  if (!Number.isFinite(detectMs) || !Number.isFinite(renderMs)) return -1;
  if (detectMs <= 0 || renderMs <= 0 || renderMs < detectMs) return -1;
  const dt = renderMs - detectMs;
  if (dt > 10000) return -1;
  return dt;
}

export interface LatencyVerdict {
  ok: boolean;
  budgetMs: number;
  marginMs: number;
  label: string;
}

/** Veredicto de latencia contra el presupuesto de 100 ms. */
export function resolveLatencyVerdict(latencyMs: number): LatencyVerdict {
  if (!Number.isFinite(latencyMs) || latencyMs < 0) {
    return {
      ok: false,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: -FEEDBACK_LATENCY_BUDGET_MS,
      label: 'LATENCIA INVÁLIDA · REVISAR RELOJ',
    };
  }
  if (latencyMs <= FEEDBACK_LATENCY_BUDGET_MS) {
    return {
      ok: true,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
      label: 'LATENCIA OK',
    };
  }
  if (latencyMs <= FEEDBACK_LATENCY_FAIL_MS) {
    return {
      ok: false,
      budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
      marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
      label: 'LATENCIA ALTA · MANTÉN EL MÓVIL QUIETO',
    };
  }
  return {
    ok: false,
    budgetMs: FEEDBACK_LATENCY_BUDGET_MS,
    marginMs: FEEDBACK_LATENCY_BUDGET_MS - latencyMs,
    label: 'LATENCIA CRÍTICA · REINICIA LA MEDICIÓN',
  };
}

/** Colores del chip de latencia (mismo lenguaje cromático que la guía gym). */
const LATENCY_CHIP_OK = 'rgba(16, 185, 129, 0.95)';
const LATENCY_CHIP_HIGH = 'rgba(245, 158, 11, 0.95)';
const LATENCY_CHIP_CRITICAL = 'rgba(239, 68, 68, 0.95)';
const LATENCY_CHIP_INVALID = 'rgba(148, 163, 184, 0.9)';

export interface LatencyChip {
  /** Texto ya formateado para la pastilla ("87 ms", "ALTA 148 ms", …). */
  text: string;
  /** Color CSS del texto (verde/ámbar/rojo/gris según veredicto). */
  color: string;
  /** ¿Dentro del presupuesto de 100 ms? */
  ok: boolean;
  /** Etiqueta completa para `title`/`aria-label` (auditable por el usuario). */
  ariaLabel: string;
}

/**
 * Chip de latencia para la pastilla de guía gym: convierte la medición en
 * veredicto CON COLOR — un móvil lento debe advertirlo, no mostrar un número
 * gris neutro. `null`/ausente = aún sin medición: no se pinta nada (sin dato
 * no hay promesa). Relojes no creíbles (-1/NaN/Infinity) se muestran como
 * "MS ?" en gris: nunca como OK.
 */
export function formatLatencyChip(
  latencyMs: number | null | undefined,
): LatencyChip | null {
  if (latencyMs === null || latencyMs === undefined) return null;
  const verdict = resolveLatencyVerdict(latencyMs);
  if (!Number.isFinite(latencyMs) || latencyMs < 0) {
    return {
      text: 'MS ?',
      color: LATENCY_CHIP_INVALID,
      ok: false,
      ariaLabel: verdict.label,
    };
  }
  const ms = `${Math.round(latencyMs)} ms`;
  if (verdict.ok) {
    return { text: ms, color: LATENCY_CHIP_OK, ok: true, ariaLabel: `${ms} — ${verdict.label}` };
  }
  const critical = verdict.label.includes('CRÍTICA');
  return {
    text: `${critical ? 'CRÍTICA' : 'ALTA'} ${ms}`,
    color: critical ? LATENCY_CHIP_CRITICAL : LATENCY_CHIP_HIGH,
    ok: false,
    ariaLabel: `${ms} — ${verdict.label}`,
  };
}

/**
 * Ventana rolling de latencias reales (últimas N). Sustituye la medición de
 * muestra única: un frame perdido aislado ya no se lee como fallo. El `push`
 * es O(1) y sin allocations (buffer circular preasignado); `median`/`p95`
 * se calculan a baja frecuencia (refresh del chip), no por frame.
 */
export class LatencyWindow {
  private readonly buf: Float64Array;
  private readonly cap: number;
  private len = 0;
  private head = 0; // índice del más antiguo

  constructor(capacity = 8) {
    this.cap = Math.max(2, Math.min(64, Math.floor(capacity)));
    this.buf = new Float64Array(this.cap);
  }

  /** Acepta una latencia válida (>=0, finita). Ignora el resto en silencio. */
  push(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.len < this.cap) {
      this.buf[(this.head + this.len) % this.cap] = ms;
      this.len += 1;
    } else {
      this.buf[this.head] = ms;
      this.head = (this.head + 1) % this.cap;
    }
  }

  private toSorted(): number[] {
    const out: number[] = new Array(this.len);
    for (let i = 0; i < this.len; i += 1) out[i] = this.buf[(this.head + i) % this.cap];
    out.sort((a, b) => a - b);
    return out;
  }

  /** Mediana (robusta a un outlier aislado). -1 si está vacía. */
  median(): number {
    if (this.len === 0) return -1;
    const s = this.toSorted();
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  /** Percentil 95 (nearest-rank) del peor reciente. -1 si está vacía. */
  p95(): number {
    if (this.len === 0) return -1;
    const s = this.toSorted();
    const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(0.95 * s.length) - 1));
    return s[idx];
  }

  /** Máximo reciente. -1 si está vacía. */
  worst(): number {
    if (this.len === 0) return -1;
    let m = -1;
    for (let i = 0; i < this.len; i += 1) {
      const v = this.buf[(this.head + i) % this.cap];
      if (v > m) m = v;
    }
    return m;
  }

  count(): number {
    return this.len;
  }

  reset(): void {
    this.len = 0;
    this.head = 0;
  }
}

/**
 * Chip de latencia derivado de la ventana: muestra la MEDIANA (latencia
 * típica) pero decide el color/veredicto por el p95 (el peor reciente), de
 * modo que un móvil con latencia ocasionalmente mala avisa aunque la mediana
 * sea buena. `null` si aún no hay medición (sin dato no hay promesa).
 */
export function resolveLatencyWindowChip(window: LatencyWindow): LatencyChip | null {
  const median = window.median();
  if (median < 0) return null;
  const p95 = window.p95();
  const worst = p95 >= 0 ? p95 : median;
  const verdict = resolveLatencyVerdict(worst);
  const ms = `${Math.round(median)} ms`;
  const critical = verdict.label.includes('CRÍTICA');
  const high = verdict.label.includes('ALTA');
  const color = critical ? LATENCY_CHIP_CRITICAL : high ? LATENCY_CHIP_HIGH : LATENCY_CHIP_OK;
  const prefix = critical ? 'CRÍTICA' : high ? 'ALTA' : '';
  return {
    text: prefix ? `${prefix} ${ms}` : ms,
    color,
    ok: verdict.ok,
    ariaLabel: `${ms} — ${verdict.label}`,
  };
}
