import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { isPhysiologicalRR } from '@/utils/physio';
import { median } from '@/utils/stats';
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

export interface BeatFiducials {
  systolicIdx: number;
  notchIdx?: number;
  reflectedIdx?: number;
}

export interface EnsembleBeat {
  /** Milisegundos desde el pie del latido. */
  t: number[];
  /** Amplitud observada, relativa al pie del propio latido. */
  v: number[];
  durationMs: number;
  fiducials?: BeatFiducials;
  crestTimeMs?: number;
  reflectionIndexPct?: number;
  outlier?: boolean;
}

export interface BeatEnvelope {
  t: number[];
  low: number[];
  high: number[];
  isQuartile: boolean;
}

export interface BeatEnsemble {
  beats: EnsembleBeat[];
  /** Duración media y dispersión (desvío estándar) de los ciclos mostrados. */
  meanMs: number;
  spreadMs: number;
  /** Extremos comunes para una escala vertical única. */
  min: number;
  max: number;
  envelope?: BeatEnvelope;
  medianCrestTimeMs: number | null;
  medianRiPct: number | null;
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
  const empty: BeatEnsemble = { beats: [], meanMs: 0, spreadMs: 0, min: 0, max: 0, medianCrestTimeMs: null, medianRiPct: null };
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

  // Fiduciales reales por latido (pico sistólico, muesca dicrótica, onda reflejada)
  const crestTimes: number[] = [];
  const riValues: number[] = [];
  const durMedian = median(shown.map(b => b.durationMs));
  for (const beat of shown) {
    const len = beat.v.length;
    if (len < 6) continue;
    const sysLimit = Math.max(2, Math.floor(len * 0.65));
    let sysIdx = 1;
    let sysVal = beat.v[1];
    for (let i = 2; i < sysLimit; i++) {
      if (beat.v[i] > sysVal) { sysVal = beat.v[i]; sysIdx = i; }
    }
    if (sysVal <= 0 || beat.t[sysIdx] < 40 || beat.t[sysIdx] > 420) continue;

    let notchIdx: number | undefined;
    let reflectedIdx: number | undefined;
    const searchEnd = Math.min(len - 2, Math.floor(len * 0.85));
    for (let i = sysIdx + 1; i < searchEnd; i++) {
      if (beat.v[i] <= beat.v[i - 1] && beat.v[i] <= beat.v[i + 1] && beat.v[i] < sysVal * 0.96) {
        notchIdx = i;
        break;
      }
    }
    if (notchIdx !== undefined) {
      let maxAfter = beat.v[notchIdx];
      let maxIdx = -1;
      for (let i = notchIdx + 1; i < len - 1; i++) {
        if (beat.v[i] > maxAfter) { maxAfter = beat.v[i]; maxIdx = i; }
      }
      if (maxIdx > notchIdx && maxAfter > beat.v[notchIdx] && maxAfter <= sysVal * 1.05) {
        reflectedIdx = maxIdx;
      }
    }
    beat.fiducials = { systolicIdx: sysIdx, notchIdx, reflectedIdx };
    beat.crestTimeMs = beat.t[sysIdx];
    crestTimes.push(beat.t[sysIdx]);
    if (reflectedIdx !== undefined) {
      const ri = (beat.v[reflectedIdx] / sysVal) * 100;
      if (Number.isFinite(ri) && ri >= 5 && ri <= 105) {
        beat.reflectionIndexPct = ri;
        riValues.push(ri);
      }
    }
  }

  // Envolvente P25-P75 (o mín/máx si <4 latidos) sobre rejilla temporal común
  const GRID_N = 28;
  const maxDur = Math.max(...shown.map(b => b.durationMs));
  const envT: number[] = [];
  const envLow: number[] = [];
  const envHigh: number[] = [];
  const envMed: number[] = [];
  const sampleAt = (beat: EnsembleBeat, targetT: number): number | null => {
    const bt = beat.t;
    if (targetT > bt[bt.length - 1]) return null;
    for (let i = 1; i < bt.length; i++) {
      if (bt[i] >= targetT) {
        const dt = bt[i] - bt[i - 1];
        const frac = dt > 0 ? (targetT - bt[i - 1]) / dt : 0;
        return beat.v[i - 1] + (beat.v[i] - beat.v[i - 1]) * frac;
      }
    }
    return null;
  };
  const colVals: number[] = [];
  for (let g = 0; g < GRID_N; g++) {
    const tg = (g / (GRID_N - 1)) * maxDur;
    colVals.length = 0;
    for (const beat of shown) {
      const valAt = sampleAt(beat, tg);
      if (valAt !== null) colVals.push(valAt);
    }
    if (colVals.length >= 2) {
      colVals.sort((a, b) => a - b);
      envT.push(tg);
      if (colVals.length >= 4) {
        envLow.push(colVals[Math.floor((colVals.length - 1) * 0.25)]);
        envHigh.push(colVals[Math.floor((colVals.length - 1) * 0.75)]);
      } else {
        envLow.push(colVals[0]);
        envHigh.push(colVals[colVals.length - 1]);
      }
      envMed.push(colVals[Math.floor(colVals.length / 2)]);
    }
  }

  // Marcar outliers por duración (>22% de la mediana) o desviación de forma respecto a la mediana
  const ampSpan = Math.max(1e-6, max - min);
  for (const beat of shown) {
    const durDev = durMedian > 0 ? Math.abs(beat.durationMs - durMedian) / durMedian : 0;
    let rmsDev = 0;
    let matched = 0;
    for (let g = 0; g < envT.length; g++) {
      const vAt = sampleAt(beat, envT[g]);
      if (vAt !== null) {
        rmsDev += ((vAt - envMed[g]) / ampSpan) ** 2;
        matched++;
      }
    }
    const rmsNorm = matched > 0 ? Math.sqrt(rmsDev / matched) : 0;
    beat.outlier = durDev > 0.22 || rmsNorm > 0.22;
  }

  return {
    beats: shown,
    meanMs,
    spreadMs: Math.sqrt(variance / shown.length),
    min,
    max,
    envelope: envT.length >= 4 ? { t: envT, low: envLow, high: envHigh, isQuartile: shown.length >= 4 } : undefined,
    medianCrestTimeMs: crestTimes.length >= 2 ? median(crestTimes) : null,
    medianRiPct: riValues.length >= 2 ? median(riValues) : null,
  };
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
  const qualityOk = (state.props.quality ?? 0) >= VITAL_THRESHOLDS.QUALITY.MIN_FOR_HR;
  const ctLabel = qualityOk && ensemble.medianCrestTimeMs !== null ? `${Math.round(ensemble.medianCrestTimeMs)}ms` : '—';
  const riLabel = qualityOk && ensemble.medianRiPct !== null ? `${Math.round(ensemble.medianRiPct)}%` : '—';
  ctx.fillText(
    ensemble.beats.length
      ? `n=${ensemble.beats.length} · CT ${ctLabel} · RI ${riLabel}`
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

  // Banda de dispersión real (P25-P75 o mín/máx)
  if (ensemble.envelope && ensemble.envelope.t.length >= 2) {
    const { t: et, low, high } = ensemble.envelope;
    ctx.beginPath();
    ctx.moveTo(xOf(et[0]), yOf(high[0]));
    for (let i = 1; i < et.length; i++) ctx.lineTo(xOf(et[i]), yOf(high[i]));
    for (let i = et.length - 1; i >= 0; i--) ctx.lineTo(xOf(et[i]), yOf(low[i]));
    ctx.closePath();
    ctx.fillStyle = 'rgba(126, 224, 180, 0.11)';
    ctx.fill();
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
    if (beat.outlier) {
      ctx.strokeStyle = 'rgba(240, 177, 92, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      return;
    }
    if (newest) {
      ctx.strokeStyle = 'rgba(126, 224, 180, 0.22)';
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.strokeStyle = newest ? '#c4f5dc' : `rgba(126, 224, 180, ${(0.14 + 0.34 * age).toFixed(3)})`;
    ctx.lineWidth = newest ? 1.8 : 1.1;
    ctx.stroke();

    // Fiduciales del latido más reciente si es limpio
    if (newest && beat.fiducials) {
      const f = beat.fiducials;
      const drawDot = (idx: number, color: string, label: string) => {
        const px = xOf(beat.t[idx]);
        const py = yOf(beat.v[idx]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(px, py, 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(label, px, py - 5);
      };
      drawDot(0, '#5f7d86', 'pie');
      drawDot(f.systolicIdx, '#8fd3e8', 'S');
      if (f.notchIdx !== undefined) drawDot(f.notchIdx, '#f0b15c', 'D');
      if (f.reflectedIdx !== undefined) drawDot(f.reflectedIdx, '#c3a6e8', 'R');
    }
  });
  ctx.restore();
}
