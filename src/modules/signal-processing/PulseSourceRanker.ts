/**
 * RANKING DE FUENTES DE PULSO — competencia entre los canales ópticos.
 *
 * Las tres candidatas son absorbancias logarítmicas del mismo soporte de
 * píxeles válidos (rojo, verde y la mezcla fija rojo/verde), en la misma unidad
 * y en fase. Por eso la fuente activa se expresa como el PESO del verde en la
 * mezcla y el cambio de fuente es un fundido gradual, no un salto de señal.
 *
 * Cada candidata se puntúa por evidencia medida en su propia banda cardíaca:
 * periodicidad, fracción de potencia en banda, amplitud pulsátil, cruces por
 * cero, deriva, recorte del canal, movimiento y estabilidad del propio puntaje.
 * Gana la mejor, con histéresis: una ventaja pequeña o breve no cambia la fuente.
 *
 * Sin asignaciones por cuadro: anillos tipados y resultados en caché.
 */
import { BandpassFilter } from './BandpassFilter';
import {
  CAPTURE_TIMING_DEFAULTS,
  DSP_CONSTANTS,
  OPTICAL_ANALYSIS_DEFAULTS,
  PULSE_SOURCE_RANKING,
} from '../../config/signalProcessing';

export const PULSE_SOURCE_IDS = ['RED', 'GREEN', 'RG'] as const;
export type PulseSourceId = (typeof PULSE_SOURCE_IDS)[number];
export type PulseSourceReason = 'WARMING' | 'DEFAULT' | 'HELD' | 'CHALLENGED' | 'SWITCHED' | 'FROZEN';

export interface PulseSourceContext {
  /** Penalización [0..1] por recorte/compresión del canal rojo. */
  redClip: number;
  /** Penalización [0..1] por recorte/cuantización del canal verde. */
  greenClip: number;
  /** Movimiento efectivo [0..1] (IMU o señal). */
  motion: number;
  /** Evidencia no fiable (artefacto, presión excesiva): no se cambia de fuente. */
  frozen: boolean;
}

export interface PulseSourceSnapshot {
  active: PulseSourceId;
  reason: PulseSourceReason;
  /** Peso actual del verde en la mezcla que sale al pipeline [0..1]. */
  greenWeight: number;
  /** Ventaja de la mejor candidata sobre la activa (0 si la activa lidera). */
  margin: number;
  challenger: PulseSourceId | null;
  sqiBySource: Record<PulseSourceId, number>;
  perfusionBySource: Record<PulseSourceId, number>;
  periodicityBySource: Record<PulseSourceId, number>;
}

const RED = 0;
const GREEN = 1;
const RG = 2;
const SOURCES = PULSE_SOURCE_IDS.length;
// Mantener los cuatro segundos completos incluso en sensores de 120 Hz.
const CAPACITY = 1 + Math.ceil(CAPTURE_TIMING_DEFAULTS.maxSampleRateHz * PULSE_SOURCE_RANKING.windowMs / 1000);
const DEFAULT_WEIGHT = OPTICAL_ANALYSIS_DEFAULTS.greenWeight;
const TARGET_WEIGHT = [0, 1, DEFAULT_WEIGHT] as const;

function unit(v: number): number {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

export class PulseSourceRanker {
  private readonly filters: BandpassFilter[];
  private readonly raw = new Float32Array(SOURCES * CAPACITY);
  private readonly band = new Float32Array(SOURCES * CAPACITY);
  private readonly times = new Float64Array(CAPACITY);
  private readonly rawScratch = new Float32Array(CAPACITY);
  private readonly bandScratch = new Float32Array(CAPACITY);
  private head = 0;
  private filled = 0;
  private lastTimestamp = 0;
  private segmentStart = 0;
  private nextRefreshMs = 0;

  private readonly sqi = new Float32Array(SOURCES);
  private readonly perfusion = new Float32Array(SOURCES);
  private readonly periodicity = new Float32Array(SOURCES);
  private scored = false;

  private activeIdx = RG;
  private weight = DEFAULT_WEIGHT;
  private challengerIdx = -1;
  private challengerSince = 0;
  private lastSwitch = 0;
  private marginValue = 0;
  private reasonValue: PulseSourceReason = 'WARMING';

  constructor(sampleRate: number = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE) {
    this.filters = PULSE_SOURCE_IDS.map(
      () => new BandpassFilter(sampleRate, PULSE_SOURCE_RANKING.bandHighHz),
    );
  }

  get active(): PulseSourceId { return PULSE_SOURCE_IDS[this.activeIdx]; }
  get greenWeight(): number { return this.weight; }
  get reason(): PulseSourceReason { return this.reasonValue; }

  setSampleRate(sampleRate: number): void {
    for (let s = 0; s < SOURCES; s++) this.filters[s].setSampleRate(sampleRate);
  }

  /**
   * Registra las absorbancias del cuadro y devuelve el peso del verde con el
   * que debe formarse el pulso de salida.
   */
  observe(redPulse: number, greenPulse: number, timestamp: number, context: PulseSourceContext): number {
    if (!Number.isFinite(redPulse) || !Number.isFinite(greenPulse) || !Number.isFinite(timestamp)) {
      return this.weight;
    }
    if (this.filled && timestamp <= this.lastTimestamp) return this.weight;
    let dt = this.filled ? timestamp - this.lastTimestamp : 0;
    if (dt > PULSE_SOURCE_RANKING.segmentGapMs) {
      this.breakSegment();
      dt = 0;
    }
    if (this.filled === 0) {
      this.segmentStart = timestamp;
      this.nextRefreshMs = timestamp + PULSE_SOURCE_RANKING.settleMs + PULSE_SOURCE_RANKING.minWindowMs;
    }
    this.lastTimestamp = timestamp;

    const h = this.head;
    this.times[h] = timestamp;
    this.push(RED, h, redPulse);
    this.push(GREEN, h, greenPulse);
    this.push(RG, h, redPulse * (1 - DEFAULT_WEIGHT) + greenPulse * DEFAULT_WEIGHT);
    this.head = (h + 1) % CAPACITY;
    if (this.filled < CAPACITY) this.filled++;

    // El movimiento entre dos evaluaciones también interrumpe la permanencia.
    if (context.frozen || dt > CAPTURE_TIMING_DEFAULTS.maxFrameGapMs) this.challengerIdx = -1;
    if (timestamp >= this.nextRefreshMs) {
      this.nextRefreshMs = timestamp + PULSE_SOURCE_RANKING.refreshMs;
      this.refresh(timestamp, context);
    }

    // Fundido hacia la fuente activa: la salida nunca cambia de mezcla de golpe.
    const target = TARGET_WEIGHT[this.activeIdx];
    if (!context.frozen && this.weight !== target) {
      const step = Math.min(dt, PULSE_SOURCE_RANKING.maxStepMs) / PULSE_SOURCE_RANKING.crossfadeMs;
      const delta = target - this.weight;
      this.weight = Math.abs(delta) <= step ? target : this.weight + Math.sign(delta) * step;
    }
    return this.weight;
  }

  /** Segmento nuevo (filtros reiniciados): conserva la fuente elegida. */
  breakSegment(): void {
    this.head = 0;
    this.filled = 0;
    this.lastTimestamp = 0;
    this.segmentStart = 0;
    this.nextRefreshMs = 0;
    this.challengerIdx = -1;
    this.scored = false;
    this.marginValue = 0;
    this.sqi.fill(0); this.perfusion.fill(0); this.periodicity.fill(0);
    for (let s = 0; s < SOURCES; s++) this.filters[s].reset();
    this.reasonValue = this.activeIdx === RG ? 'WARMING' : 'HELD';
  }

  reset(): void {
    this.breakSegment();
    this.activeIdx = RG;
    this.weight = DEFAULT_WEIGHT;
    this.lastSwitch = 0;
    this.reasonValue = 'WARMING';
  }

  snapshot(): PulseSourceSnapshot {
    return {
      active: this.active,
      reason: this.reasonValue,
      greenWeight: this.weight,
      margin: this.marginValue,
      challenger: this.challengerIdx >= 0 ? PULSE_SOURCE_IDS[this.challengerIdx] : null,
      sqiBySource: { RED: this.sqi[RED], GREEN: this.sqi[GREEN], RG: this.sqi[RG] },
      perfusionBySource: { RED: this.perfusion[RED], GREEN: this.perfusion[GREEN], RG: this.perfusion[RG] },
      periodicityBySource: { RED: this.periodicity[RED], GREEN: this.periodicity[GREEN], RG: this.periodicity[RG] },
    };
  }

  private push(source: number, slot: number, value: number): void {
    const at = source * CAPACITY + slot;
    this.raw[at] = value;
    this.band[at] = this.filters[source].filter(value);
  }

  private refresh(timestamp: number, context: PulseSourceContext): void {
    const C = PULSE_SOURCE_RANKING;
    // Ventana: lo más reciente, sin el transitorio de arranque de los filtros.
    const oldestAllowed = Math.max(timestamp - C.windowMs, this.segmentStart + C.settleMs);
    let count = 0;
    let idx = this.head;
    while (count < this.filled) {
      idx = idx === 0 ? CAPACITY - 1 : idx - 1;
      if (this.times[idx] < oldestAllowed) { idx = (idx + 1) % CAPACITY; break; }
      count++;
    }
    const durationMs = count > 1 ? timestamp - this.times[idx] : 0;
    if (durationMs < C.minWindowMs) {
      if (!this.scored) this.reasonValue = this.activeIdx === RG ? 'WARMING' : 'HELD';
      return;
    }
    const sampleRate = ((count - 1) * 1000) / durationMs;
    const motionPenalty = unit((context.motion - C.motionFree) / C.motionSpan);
    const redClip = unit(context.redClip);
    const greenClip = unit(context.greenClip);

    for (let s = 0; s < SOURCES; s++) {
      const clip = s === RED ? redClip : s === GREEN ? greenClip
        : redClip * (1 - DEFAULT_WEIGHT) + greenClip * DEFAULT_WEIGHT;
      const instant = this.scoreSource(s, idx, count, sampleRate, durationMs, clip, motionPenalty);
      // La estabilidad del propio puntaje forma parte del puntaje: una fuente
      // que oscila entre buena y mala no gana a una consistentemente buena.
      const previous = this.scored ? this.sqi[s] : instant;
      const stability = 1 - unit(Math.abs(instant - previous) / C.stabilitySpan);
      const stabilised = instant * (C.stabilityFloor + (1 - C.stabilityFloor) * stability);
      this.sqi[s] = this.scored ? previous + (stabilised - previous) * C.scoreAlpha : stabilised;
    }
    this.scored = true;
    this.select(timestamp, context.frozen);
  }

  private scoreSource(
    source: number, first: number, count: number, sampleRate: number,
    durationMs: number, clip: number, motionPenalty: number,
  ): number {
    const C = PULSE_SOURCE_RANKING;
    const raw = this.rawScratch;
    const band = this.bandScratch;
    const base = source * CAPACITY;
    let at = first;
    let bandSum = 0, rawSum = 0, rawIndexSum = 0;
    for (let i = 0; i < count; i++) {
      const b = this.band[base + at];
      const r = this.raw[base + at];
      band[i] = b; raw[i] = r;
      bandSum += b; rawSum += r; rawIndexSum += r * i;
      at = at + 1 === CAPACITY ? 0 : at + 1;
    }
    const bandMean = bandSum / count;
    // Recta de mínimos cuadrados sobre el crudo: su pendiente es la deriva.
    const indexMean = (count - 1) / 2;
    const indexVar = (count * count - 1) / 12;
    const slope = (rawIndexSum / count - indexMean * (rawSum / count)) / indexVar;
    const intercept = rawSum / count - slope * indexMean;

    let bandVar = 0, rawVar = 0, crossings = 0;
    let previous = band[0] - bandMean;
    band[0] = previous;
    for (let i = 0; i < count; i++) {
      if (i > 0) {
        const v = band[i] - bandMean;
        band[i] = v;
        if ((v >= 0) !== (previous >= 0)) crossings++;
        previous = v;
      }
      bandVar += band[i] * band[i];
      const residual = raw[i] - (intercept + slope * i);
      rawVar += residual * residual;
    }
    bandVar /= count;
    rawVar /= count;
    const rms = Math.sqrt(bandVar);
    // Log-absorbancia de pequeña señal ≈ AC/DC.
    const perfusion = Math.SQRT2 * rms;
    this.perfusion[source] = perfusion;
    if (rms <= C.minRms) {
      this.periodicity[source] = 0;
      return 0;
    }

    const minLag = Math.max(2, Math.round((sampleRate * 60) / C.maxBpm));
    const maxLag = Math.min(count - 8, Math.round((sampleRate * 60) / C.minBpm));
    let periodicity = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let dot = 0, a = 0, b = 0;
      for (let i = 0, n = count - lag; i < n; i++) {
        const x = band[i], y = band[i + lag];
        dot += x * y; a += x * x; b += y * y;
      }
      if (a > 0 && b > 0) {
        const corr = dot / Math.sqrt(a * b);
        if (corr > periodicity) periodicity = corr;
      }
    }
    this.periodicity[source] = periodicity;

    const bandRatio = rawVar > 0 ? unit(bandVar / rawVar) : 0;
    const crossingsPerSecond = (crossings * 1000) / durationMs;
    const zeroCrossPenalty = Math.max(
      unit((crossingsPerSecond - C.maxCrossingsPerSecond) / C.maxCrossingsPerSecond),
      unit((C.minCrossingsPerSecond - crossingsPerSecond) / C.minCrossingsPerSecond),
    );
    const driftRatio = (Math.abs(slope) * (count - 1)) / (2 * Math.SQRT2 * rms);
    const driftPenalty = unit((driftRatio - C.driftFree) / C.driftSpan);

    const quality =
      C.periodicityWeight * unit((periodicity - C.periodicityFloor) / C.periodicitySpan) +
      C.bandWeight * unit(bandRatio / C.bandRatioGood) +
      C.amplitudeWeight * unit((perfusion - C.perfusionFloor) / C.perfusionSpan);
    return quality *
      (1 - clip) *
      (1 - C.zeroCrossWeight * zeroCrossPenalty) *
      (1 - C.driftWeight * driftPenalty) *
      (1 - C.motionWeight * motionPenalty);
  }

  /** Winner-take-all con histéresis de margen, permanencia y retención. */
  private select(timestamp: number, frozen: boolean): void {
    const C = PULSE_SOURCE_RANKING;
    let best = this.activeIdx;
    for (let s = 0; s < SOURCES; s++) if (this.sqi[s] > this.sqi[best]) best = s;
    const activeSqi = this.sqi[this.activeIdx];
    const bestSqi = this.sqi[best];
    this.marginValue = bestSqi - activeSqi;

    if (frozen) {
      this.challengerIdx = -1;
      this.reasonValue = 'FROZEN';
      return;
    }
    const clearlyBetter = best !== this.activeIdx &&
      bestSqi >= C.minSwitchSqi &&
      bestSqi - activeSqi >= C.switchMargin &&
      bestSqi >= activeSqi * C.switchRatio;
    if (!clearlyBetter) {
      this.challengerIdx = -1;
      this.reasonValue = this.activeIdx === RG && this.lastSwitch === 0 ? 'DEFAULT' : 'HELD';
      return;
    }
    if (this.challengerIdx !== best) {
      this.challengerIdx = best;
      this.challengerSince = timestamp;
    }
    const dwelled = timestamp - this.challengerSince >= C.dwellMs;
    const released = this.lastSwitch === 0 || timestamp - this.lastSwitch >= C.holdMs;
    if (dwelled && released) {
      this.activeIdx = best;
      this.lastSwitch = timestamp;
      this.challengerIdx = -1;
      this.marginValue = 0;
      this.reasonValue = 'SWITCHED';
    } else {
      this.reasonValue = 'CHALLENGED';
    }
  }
}
