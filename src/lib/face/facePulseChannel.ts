/**
 * FACE PULSE CHANNEL — rPPG facial como canal cardíaco independiente.
 *
 * Segundo stream (cámara frontal) en paralelo al dedo: NO toca el pipeline de
 * contacto ni puede bloquearlo. Su única función es aportar una verdad cardíaca
 * cruzada: si el dedo da PA/SpO₂ pero el pulso duda, la cara confirma el ritmo
 * (y viceversa). Cuando no hay cara o la señal es insuficiente, reporta
 * NO_FACE / WEAK_SIGNAL — nunca un número inventado.
 *
 * Procesamiento (todo medido, nada estimado):
 *  - máscara de piel por crominancia (R>G>B con pisos) sobre una grilla reducida;
 *  - señal = canal verde medio sobre píxeles de piel (estándar rPPG);
 *  - bandpass Butterworth 4º orden 0.7–3.5 Hz (reusa BandpassFilter canónico);
 *  - cadencia por autocorrelación sobre ventana deslizante;
 *  - PI = std(AC)/media(DC) en unidades de cámara — índice interno, no clínico.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp01 } from '@/utils/math';
import { mean } from '@/utils/stats';
import { BandpassFilter } from '@/modules/signal-processing/BandpassFilter';

export type FacePulseState =
  | 'UNAVAILABLE'   // sin cámara frontal o stream falló
  | 'NO_FACE'       // stream vivo pero sin suficiente piel en cuadro
  | 'WARMUP'        // piel detectada, ventana DSP aún no llena
  | 'WEAK_SIGNAL'   // señal muestreada pero PI/periodicidad insuficientes
  | 'TRACKING';     // cadencia cardíaca estimada con calidad declarada

export interface FacePulseReading {
  state: FacePulseState;
  /** BPM estimado por autocorrelación; 0 cuando no hay lectura honesta. */
  bpm: number;
  /** Índice de modulación interna [0..1] (std AC / media DC, normalizado). */
  quality: number;
  /** Fracción de píxeles de piel en la zona de muestreo [0..1]. */
  skinFraction: number;
  /** FPS efectivos del muestreo facial. */
  fps: number;
  /** Muestras válidas acumuladas en la ventana actual. */
  samples: number;
}

/** Geometría de muestreo: centro del cuadro, donde está la cara en selfie. */
const SAMPLE_W = 64;
const SAMPLE_H = 48;
const SKIN_CENTER_X = 0.5;
const SKIN_CENTER_Y = 0.42;
const SKIN_RADIUS_X = 0.34;
const SKIN_RADIUS_Y = 0.30;
const MIN_SKIN_FRACTION = 0.25;
const WINDOW_MS = 8000;
const TARGET_FPS = 15;
const MIN_SAMPLES = 90;
const BPM_MIN = VITAL_THRESHOLDS.HR.MIN;
const BPM_MAX = VITAL_THRESHOLDS.HR.MAX;
/** PI (stdAC/mediaDC) que se considera modulación plena en este canal. */
const PI_FULL = 0.02;

interface SkinStats {
  greenSum: number;
  skinPixels: number;
  totalPixels: number;
}

/**
 * Clasificador de piel por crominancia simple (regla R>G>B con pisos).
 * NO es detección facial: es una máscara de tejido cutáneo. Funciona porque
 * la cara ocupa el centro del selfie; si el usuario se aleja o gira, la
 * fracción de piel cae y el estado lo declara.
 */
function skinStats(data: Uint8ClampedArray, width: number, height: number): SkinStats {
  let greenSum = 0;
  let skinPixels = 0;
  let totalPixels = 0;
  const cx = width * SKIN_CENTER_X;
  const cy = height * SKIN_CENTER_Y;
  const rx = width * SKIN_RADIUS_X;
  const ry = height * SKIN_RADIUS_Y;
  for (let y = 0; y < height; y++) {
    const ny = (y - cy) / ry;
    if (Math.abs(ny) > 1) continue;
    for (let x = 0; x < width; x++) {
      const nx = (x - cx) / rx;
      if (nx * nx + ny * ny > 1) continue;
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // Piel: rojo dominante sobre verde y azul, con piso de brillo para
      // excluir sombras y techo para excluir blancos saturados.
      if (r > 60 && r > g && g > b && r - b > 15 && r < 250) {
        greenSum += g;
        skinPixels++;
      }
      totalPixels++;
    }
  }
  return { greenSum, skinPixels, totalPixels };
}

export class FacePulseChannel {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private filter = new BandpassFilter(15, 3.5);
  private samples: number[] = [];
  private timestamps: number[] = [];
  private dcValues: number[] = [];
  private lastBpm = 0;
  private state: FacePulseState = 'UNAVAILABLE';
  private generation = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** Abre el stream frontal y arranca el muestreo. Nunca lanza: devuelve el estado. */
  async start(): Promise<FacePulseState> {
    this.stop();
    const gen = ++this.generation;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.state = 'UNAVAILABLE';
      return this.state;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'user' },
          width: { ideal: 320, max: 640 },
          height: { ideal: 240, max: 480 },
          frameRate: { ideal: TARGET_FPS, max: 30 },
        },
      });
      if (gen !== this.generation) {
        stream.getTracks().forEach(t => t.stop());
        return this.state;
      }
      this.stream = stream;
      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.srcObject = stream;
      this.video = video;
      await video.play().catch(() => undefined);
      const canvas = document.createElement('canvas');
      canvas.width = SAMPLE_W;
      canvas.height = SAMPLE_H;
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { willReadFrequently: true });
      this.state = 'NO_FACE';
      this.timer = setInterval(() => this.tick(), 1000 / TARGET_FPS);
      return this.state;
    } catch {
      this.state = 'UNAVAILABLE';
      return this.state;
    }
  }

  stop(): void {
    this.generation++;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const video = this.video;
    this.video = null;
    this.canvas = null;
    this.ctx = null;
    const stream = this.stream;
    this.stream = null;
    if (video) video.srcObject = null;
    stream?.getTracks().forEach(t => t.stop());
    this.samples = [];
    this.timestamps = [];
    this.dcValues = [];
    this.filter = new BandpassFilter(15, 3.5);
    this.lastBpm = 0;
    this.state = 'UNAVAILABLE';
  }

  getReading(): FacePulseReading {
    const now = performance.now();
    const cutoff = now - WINDOW_MS;
    while (this.timestamps.length > 0 && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
      this.samples.shift();
      this.dcValues.shift();
    }
    const bpm = this.lastBpm;
    const n = this.samples.length;
    const state = this.state;
    return {
      state,
      bpm,
      quality: state === 'TRACKING' ? this.computeQuality() : 0,
      skinFraction: this.lastSkinFraction,
      fps: n > 1 ? ((n - 1) * 1000) / Math.max(1, this.timestamps[n - 1] - this.timestamps[0]) : 0,
      samples: n,
    };
  }

  private lastSkinFraction = 0;

  private computeQuality(): number {
    const n = this.samples.length;
    if (n < MIN_SAMPLES) return 0;
    let dcSum = 0;
    let acSum = 0;
    for (let i = 0; i < n; i++) {
      dcSum += this.dcValues[i];
      acSum += this.samples[i];
    }
    const meanDc = dcSum / n;
    const meanAc = acSum / n;
    if (meanDc <= 0) return 0;
    let variance = 0;
    for (let i = 0; i < n; i++) variance += (this.samples[i] - meanAc) ** 2;
    variance /= n;
    return clamp01(Math.sqrt(variance) / meanDc / PI_FULL);
  }

  private tick(): void {
    const video = this.video;
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!video || !ctx || !canvas || video.readyState < 2 || video.videoWidth === 0) {
      if (this.state !== 'UNAVAILABLE') this.state = 'NO_FACE';
      return;
    }
    try {
      ctx.drawImage(video, 0, 0, SAMPLE_W, SAMPLE_H);
      const imageData = ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
      const stats = skinStats(imageData.data, SAMPLE_W, SAMPLE_H);
      this.lastSkinFraction = stats.totalPixels > 0 ? stats.skinPixels / stats.totalPixels : 0;
      if (stats.skinPixels < MIN_SKIN_FRACTION * stats.totalPixels || stats.totalPixels === 0) {
        this.state = 'NO_FACE';
        return;
      }
      const dc = stats.greenSum / stats.skinPixels;
      const ac = this.filter.filter(dc);
      const now = performance.now();
      this.timestamps.push(now);
      this.samples.push(ac);
      this.dcValues.push(dc);
      this.state = 'WARMUP';
      this.lastBpm = this.estimateBpm(now);
      if (this.lastBpm > 0) this.state = 'TRACKING';
      else if (this.samples.length >= MIN_SAMPLES) this.state = 'WEAK_SIGNAL';
    } catch {
      this.state = 'NO_FACE';
    }
  }

  /** Autocorrelación sobre la ventana: el primer pico fuerte fuera del lag 0. */
  private estimateBpm(now: number): number {
    const n = this.samples.length;
    if (n < MIN_SAMPLES) return 0;
    const cutoff = now - WINDOW_MS;
    let start = 0;
    while (start < this.timestamps.length && this.timestamps[start] < cutoff) start++;
    const len = this.timestamps.length - start;
    if (len < MIN_SAMPLES) return 0;
    const sig = this.samples.slice(start);
    const average = mean(sig);
    const centered = sig.map(v => v - average);
    const energy = centered.reduce((a, v) => a + v * v, 0);
    if (energy <= 1e-9) return 0;
    const dt = (this.timestamps[this.timestamps.length - 1] - this.timestamps[start]) / (len - 1);
    if (!(dt > 0)) return 0;
    const minLag = Math.floor((1000 / BPM_MAX) / dt);
    const maxLag = Math.ceil((1000 / BPM_MIN) / dt);
    let bestLag = 0;
    let bestCorr = 0;
    for (let lag = minLag; lag <= Math.min(maxLag, len - 1); lag++) {
      let sum = 0;
      for (let i = 0; i + lag < len; i++) sum += centered[i] * centered[i + lag];
      const corr = sum / energy;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    // Sin correlación mínima no hay cadencia honesta que reportar.
    if (bestLag <= 0 || bestCorr < 0.3) return 0;
    const bpm = 60_000 / (bestLag * dt);
    return bpm >= BPM_MIN && bpm <= BPM_MAX ? bpm : 0;
  }
}
