import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { isPhysiologicalRR } from '@/utils/physio';
import type { PPGDataPoint } from '@/utils/CircularBuffer';
import { traceMeasuredPath } from './measuredTrace';
import type { PpgRenderState } from './ppgCanvasRenderer';

/**
 * LATIDOS SUPERPUESTOS (ensemble de pulso).
 *
 * Cada latido medido se recorta de pie a pie y se dibuja sobre los anteriores,
 * todos alineados en su pie. Si el pulso es regular y el contacto estable, las
 * curvas se apilan en una sola forma nítida; si hay movimiento o un latido
 * distinto, esa curva se separa del haz y se ve a simple vista.
 *
 * Sólo usa muestras observadas: no promedia, no rellena huecos y no dibuja una
 * plantilla. Un latido que cruza un corte de captura o cuya duración no es
 * coherente con los intervalos confirmados por el detector se descarta.
 */
export interface EnsemblePoint {
  time: number;
  value: number;
  sourceValue?: number;
  breakBefore?: boolean;
}

export interface EnsembleBeat {
  /** Milisegundos desde el pie del latido. */
  t: number[];
  /** Amplitud observada, relativa al pie del propio latido. */
  v: number[];
  durationMs: number;
}

export interface BeatEnsemble {
  beats: EnsembleBeat[];
  /** Duración media y dispersión (desvío estándar) de los ciclos mostrados. */
  meanMs: number;
  spreadMs: number;
  /** Extremos comunes para una escala vertical única. */
  min: number;
  max: number;
}

export const BEAT_ENSEMBLE = {
  /** Cantidad máxima de latidos superpuestos. */
  MAX_BEATS: 12,
  /** Un pie es el mínimo en ±esta fracción del intervalo esperado. */
  FOOT_HALF_WINDOW: 0.35,
  /** Duración aceptada del ciclo, relativa al intervalo esperado. */
  MIN_CYCLE: 0.6,
  MAX_CYCLE: 1.5,
  /** Muestras mínimas para dibujar un latido. */
  MIN_SAMPLES: 5,
} as const;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Búferes reutilizables de `collectBeatEnsemble`. El render lo llama por frame
 * (30–60 fps) sobre una ventana de 15 s: sin scratch se asignaban un
 * `Int32Array` y dos arrays por latido (cientos de referencias por frame),
 * presión de GC que se traducía en tirones en gama media. El consumo es
 * síncrono dentro del mismo frame, así que reciclar es seguro.
 */
export interface EnsembleScratch {
  runStart: Int32Array;
  feet: number[];
  tPool: number[][];
  vPool: number[][];
}

export function createEnsembleScratch(capacity = 2048): EnsembleScratch {
  return {
    runStart: new Int32Array(Math.max(1, capacity)),
    feet: [],
    tPool: [],
    vPool: [],
  };
}

export function collectBeatEnsemble(
  points: readonly EnsemblePoint[],
  rrIntervals: readonly number[],
  scratch?: EnsembleScratch,
): BeatEnsemble {
  const empty: BeatEnsemble = { beats: [], meanMs: 0, spreadMs: 0, min: 0, max: 0 };
  const rr = rrIntervals.filter(isPhysiologicalRR);
  if (rr.length < 2 || points.length < BEAT_ENSEMBLE.MIN_SAMPLES * 2) return empty;
  const expected = median(rr.slice(-8));
  const half = expected * BEAT_ENSEMBLE.FOOT_HALF_WINDOW;
  const n = points.length;
  const val = (i: number) => points[i].sourceValue ?? points[i].value;

  // Tramos continuos: ni cortes de captura ni saltos de cadencia ni NaN.
  let runStart: Int32Array;
  if (scratch) {
    if (scratch.runStart.length < n) scratch.runStart = new Int32Array(n);
    runStart = scratch.runStart;
  } else {
    runStart = new Int32Array(n);
  }
  for (let i = 0, start = 0; i < n; i++) {
    const broken = i > 0 && (points[i].breakBefore === true
      || points[i].time - points[i - 1].time > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs
      || points[i].time <= points[i - 1].time);
    if (broken || !Number.isFinite(val(i))) start = i;
    runStart[i] = start;
  }

  const feet: number[] = scratch ? scratch.feet : [];
  if (scratch) scratch.feet.length = 0;
  for (let i = 0; i < n; i++) {
    const v = val(i);
    if (!Number.isFinite(v)) continue;
    const t = points[i].time;
    let isFoot = true;
    let coversLeft = false, coversRight = false;
    for (let j = i - 1; j >= runStart[i] && isFoot; j--) {
      if (t - points[j].time > half) { coversLeft = true; break; }
      if (val(j) < v) isFoot = false;
    }
    for (let j = i + 1; j < n && runStart[j] === runStart[i] && isFoot; j++) {
      if (points[j].time - t > half) { coversRight = true; break; }
      if (val(j) <= v) isFoot = false;
    }
    if (isFoot && coversLeft && coversRight) feet.push(i);
  }

  const beats: EnsembleBeat[] = [];
  for (let k = 1; k < feet.length; k++) {
    const a = feet[k - 1], b = feet[k];
    if (runStart[a] !== runStart[b] || b - a + 1 < BEAT_ENSEMBLE.MIN_SAMPLES) continue;
    const durationMs = points[b].time - points[a].time;
    if (durationMs < expected * BEAT_ENSEMBLE.MIN_CYCLE || durationMs > expected * BEAT_ENSEMBLE.MAX_CYCLE) continue;
    const base = val(a);
    let t: number[], v: number[];
    if (scratch) {
      const idx = beats.length;
      t = scratch.tPool[idx] ?? (scratch.tPool[idx] = []);
      v = scratch.vPool[idx] ?? (scratch.vPool[idx] = []);
      t.length = 0;
      v.length = 0;
    } else {
      t = [];
      v = [];
    }
    for (let i = a; i <= b; i++) { t.push(points[i].time - points[a].time); v.push(val(i) - base); }
    beats.push({ t, v, durationMs });
  }
  const shown = beats.slice(-BEAT_ENSEMBLE.MAX_BEATS);
  if (!shown.length) return empty;

  let min = Infinity, max = -Infinity, sum = 0;
  for (const beat of shown) {
    sum += beat.durationMs;
    for (const v of beat.v) { if (v < min) min = v; if (v > max) max = v; }
  }
  const meanMs = sum / shown.length;
  let variance = 0;
  for (const beat of shown) variance += (beat.durationMs - meanMs) ** 2;
  return { beats: shown, meanMs, spreadMs: Math.sqrt(variance / shown.length), min, max };
}

/** Ventana de historia que alimenta la superposición. */
const ENSEMBLE_HISTORY_MS = 15_000;

/** Scratch por frame: `collectBeatEnsemble` lo consume de forma síncrona. */
const ENSEMBLE_POINTS_SCRATCH: PPGDataPoint[] = [];
const ENSEMBLE_SCRATCH: EnsembleScratch = createEnsembleScratch();
/** Pool de coordenadas de trazo: `traceMeasuredPath` lo consume en el frame. */
const ENSEMBLE_PATH_POOL: { x: number; y: number }[] = [];

export function drawBeatEnsemble(ctx: CanvasRenderingContext2D, state: PpgRenderState, showEmpty = true): void {
  const { plot } = state.layout;
  if (plot.w <= 0 || plot.h < 40) return;
  const endMs = state.inspection?.endMs ?? state.now;
  const buffer = state.inspection?.buffer ?? state.buffer;
  const live = state.props.isMonitoring && state.props.isFingerDetected && state.props.contactState !== 'NO_CONTACT';
  let points: readonly EnsemblePoint[] = [];
  if ((state.inspection || live) && buffer) {
    buffer.getRecentPointsSinceInto(endMs - ENSEMBLE_HISTORY_MS, endMs, ENSEMBLE_POINTS_SCRATCH);
    points = ENSEMBLE_POINTS_SCRATCH;
  }
  const ensemble = collectBeatEnsemble(points, state.props.rrIntervals ?? [], ENSEMBLE_SCRATCH);
  if (!showEmpty && !ensemble.beats.length) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.fillStyle = 'rgba(8, 13, 16, 0.94)';
  ctx.fillRect(plot.x, plot.y, plot.w, plot.h);
  ctx.strokeStyle = 'rgba(140, 170, 185, 0.15)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, plot.y + .5);
  ctx.lineTo(plot.x + plot.w, plot.y + .5);
  ctx.stroke();

  const compact = plot.w < 520;
  // En un panel estrecho el resumen baja a una segunda línea: nunca pisa el título.
  const stacked = plot.w < 320;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#7ee0b4';
  ctx.font = '500 11px system-ui, sans-serif';
  ctx.fillText(compact ? 'LATIDOS SUPERPUESTOS' : 'LATIDOS SUPERPUESTOS · alineados en el pie del pulso', plot.x + 8, plot.y + 14);
  ctx.textAlign = stacked ? 'left' : 'right';
  ctx.fillStyle = '#a9c2cc';
  ctx.font = `${compact ? 10 : 11}px ui-monospace, monospace`;
  ctx.fillText(
    ensemble.beats.length
      ? `n=${ensemble.beats.length} · ${Math.round(ensemble.meanMs)} ± ${Math.round(ensemble.spreadMs)} ms`
      : 'n=0',
    stacked ? plot.x + 8 : plot.x + plot.w - 8, plot.y + (stacked ? 28 : 14),
  );

  const top = plot.y + (stacked ? 38 : 24);
  const bottom = plot.y + plot.h - 16;
  const left = plot.x + 10;
  const right = plot.x + plot.w - 10;
  if (!ensemble.beats.length) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#a9c2cc';
    ctx.font = `${compact ? 10 : 11}px system-ui, sans-serif`;
    ctx.fillText(live || state.inspection ? 'Esperando latidos completos y continuos' : 'Esperando señal del dedo',
      plot.x + plot.w / 2, (top + bottom) / 2 + 4);
    ctx.restore();
    return;
  }

  let spanMs = 0;
  for (const beat of ensemble.beats) spanMs = Math.max(spanMs, beat.durationMs);
  const range = ensemble.max - ensemble.min || 1;
  const xOf = (t: number) => left + (t / spanMs) * (right - left);
  const yOf = (v: number) => bottom - ((v - ensemble.min) / range) * (bottom - top);

  // Eje de tiempo del ciclo: marcas cada 250 ms desde el pie.
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (let ms = 0; ms <= spanMs; ms += 250) {
    const x = Math.round(xOf(ms)) + .5;
    ctx.strokeStyle = 'rgba(140, 170, 185, 0.14)';
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.fillStyle = 'rgba(169, 194, 204, 0.8)';
    ctx.textAlign = ms === 0 ? 'left' : 'center';
    ctx.fillText(ms === 0 ? 'pie' : `${ms} ms`, ms === 0 ? x + 2 : x, plot.y + plot.h - 4);
  }

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const count = ensemble.beats.length;
  ensemble.beats.forEach((beat, index) => {
    const newest = index === count - 1;
    const age = count > 1 ? index / (count - 1) : 1;
    const path = ENSEMBLE_PATH_POOL;
    const len = beat.t.length;
    for (let i = 0; i < len; i++) {
      let p = path[i];
      if (p === undefined) { p = { x: 0, y: 0 }; path[i] = p; }
      p.x = xOf(beat.t[i]);
      p.y = yOf(beat.v[i]);
    }
    path.length = len;
    ctx.beginPath();
    ctx.moveTo(path[0].x, path[0].y);
    traceMeasuredPath(ctx, path);
    if (newest) {
      ctx.strokeStyle = 'rgba(126, 224, 180, 0.22)';
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.strokeStyle = newest ? '#c4f5dc' : `rgba(126, 224, 180, ${(0.14 + 0.34 * age).toFixed(3)})`;
    ctx.lineWidth = newest ? 1.8 : 1.1;
    ctx.stroke();
  });
  ctx.restore();
}
