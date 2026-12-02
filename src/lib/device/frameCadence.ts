/**
 * Cadencia real de muestreo, medida con los MISMOS timestamps que etiquetan
 * cada muestra PPG (captureTime/presentationTime resueltos por `frameClock`).
 *
 * Vive junto al consumidor de las muestras: el DSP corre en un Worker y un
 * contador alimentado en el hilo principal no es visible desde allí. También
 * cuenta como perdidos los cuadros que el hilo principal descartó por
 * contrapresión, porque para la señal son huecos de muestreo igual de reales.
 *
 * Sin asignaciones por cuadro: anillos tipados y estadísticas en caché.
 */
export interface FrameCadenceOptions {
  /** Intervalo mínimo plausible entre muestras (ms). */
  minIntervalMs: number;
  /** Intervalo máximo que todavía describe la cadencia (ms). */
  maxIntervalMs: number;
  /** Una pausa mayor abre un segmento nuevo: no es un cuadro perdido. */
  segmentGapMs: number;
}

const INTERVAL_WINDOW = 64;
const DROP_WINDOW = 256;
const REFRESH_EVERY = 8;
/** Un hueco cuenta como cuadro perdido a partir de 1.5 intervalos medianos. */
const MISSED_INTERVAL_RATIO = 1.5;

export class FrameCadence {
  private readonly intervals = new Float32Array(INTERVAL_WINDOW);
  private readonly scratch = new Float32Array(INTERVAL_WINDOW);
  private readonly missedRing = new Uint8Array(DROP_WINDOW);
  private intervalIdx = 0;
  private intervalFilled = 0;
  private missedIdx = 0;
  private missedFilled = 0;
  private missedSum = 0;
  private lastTimestamp = 0;
  private sinceRefresh = 0;
  private meanMs = 0;
  private medianMs = 0;
  private p95Ms = 0;
  private missedTotal = 0;
  private observedTotal = 0;
  private segmentBreaks = 0;

  constructor(private readonly options: FrameCadenceOptions) {}

  /** Registra el timestamp de una muestra aceptada (ms, base monótona). */
  observe(timestampMs: number): void {
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) return;
    const last = this.lastTimestamp;
    if (last > 0 && timestampMs <= last) return;
    this.lastTimestamp = timestampMs;
    this.observedTotal++;
    if (last === 0) { this.pushMissed(0); return; }

    const delta = timestampMs - last;
    if (delta > this.options.segmentGapMs) {
      this.segmentBreaks++;
      this.pushMissed(0);
      return;
    }
    let missed = 0;
    if (this.medianMs > 0 && delta > this.medianMs * MISSED_INTERVAL_RATIO) {
      missed = Math.min(255, Math.round(delta / this.medianMs) - 1);
    }
    this.pushMissed(missed);
    if (delta < this.options.minIntervalMs || delta > this.options.maxIntervalMs) return;

    this.intervals[this.intervalIdx] = delta;
    this.intervalIdx = (this.intervalIdx + 1) % INTERVAL_WINDOW;
    if (this.intervalFilled < INTERVAL_WINDOW) this.intervalFilled++;
    if (++this.sinceRefresh >= REFRESH_EVERY || this.intervalFilled <= REFRESH_EVERY) this.refresh();
  }

  private pushMissed(missed: number): void {
    if (this.missedFilled === DROP_WINDOW) this.missedSum -= this.missedRing[this.missedIdx];
    else this.missedFilled++;
    this.missedRing[this.missedIdx] = missed;
    this.missedIdx = (this.missedIdx + 1) % DROP_WINDOW;
    this.missedSum += missed;
    this.missedTotal += missed;
  }

  private refresh(): void {
    this.sinceRefresh = 0;
    const n = this.intervalFilled;
    if (n === 0) { this.meanMs = 0; this.medianMs = 0; this.p95Ms = 0; return; }
    const view = this.scratch.subarray(0, n);
    let sum = 0;
    for (let i = 0; i < n; i++) { view[i] = this.intervals[i]; sum += view[i]; }
    view.sort();
    this.meanMs = sum / n;
    this.medianMs = view[n >> 1];
    this.p95Ms = view[Math.min(n - 1, Math.floor(n * 0.95))];
  }

  /** Intervalos válidos acumulados en la ventana. */
  get intervalCount(): number { return this.intervalFilled; }
  /** Intervalo mediano (ms): robusto frente a cuadros perdidos aislados. */
  get medianIntervalMs(): number { return this.medianMs; }
  /** Frecuencia de muestreo de la señal (Hz) = 1000 / mediana. */
  get sampleRateHz(): number { return this.medianMs > 0 ? 1000 / this.medianMs : 0; }
  /** Caudal efectivo de cuadros (Hz) = 1000 / media; cae con cada hueco. */
  get fps(): number { return this.meanMs > 0 ? 1000 / this.meanMs : 0; }
  /** Dispersión temporal p95 − p50 (ms). */
  get jitterMs(): number { return this.intervalFilled > 1 ? this.p95Ms - this.medianMs : 0; }
  /** Fracción de cuadros perdidos en la ventana reciente (0–1). */
  get dropRatio(): number {
    const total = this.missedSum + this.missedFilled;
    return total > 0 ? this.missedSum / total : 0;
  }
  get missedFrames(): number { return this.missedTotal; }
  get observedFrames(): number { return this.observedTotal; }
  get segments(): number { return this.segmentBreaks; }

  /** Olvida el último timestamp sin perder la cadencia aprendida. */
  breakSegment(): void { this.lastTimestamp = 0; }

  reset(): void {
    this.intervalIdx = 0; this.intervalFilled = 0;
    this.missedIdx = 0; this.missedFilled = 0; this.missedSum = 0;
    this.lastTimestamp = 0; this.sinceRefresh = 0;
    this.meanMs = 0; this.medianMs = 0; this.p95Ms = 0;
    this.missedTotal = 0; this.observedTotal = 0; this.segmentBreaks = 0;
  }
}
