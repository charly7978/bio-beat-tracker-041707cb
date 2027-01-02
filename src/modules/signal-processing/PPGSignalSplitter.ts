/**
 * PPG SIGNAL SPLITTER — Banco de filtros por canal vital.
 *
 * Divide la señal PPG cruda en 5 canales independientes, cada uno optimizado
 * para los requisitos específicos del signo vital que alimenta.
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │  Señal PPG cruda (rawRed, rawGreen, rawBlue)                            │
 * │           │                                                              │
 * │  ┌──────────────────────────────────────────────────────────────────┐  │
 * │  │ CANAL 1: LATIDOS (HR)                                            │  │
 * │  │   • Butterworth BP 0.5–4.5 Hz — rango cardíaco estándar         │  │
 * │  │   • Hampel online (ventana 7, σ=3) — spikes de micro-movimiento  │  │
 * │  │   → filteredHR: señal para HeartBeatProcessor y PPGSignalMeter   │  │
 * │  └──────────────────────────────────────────────────────────────────┘  │
 * │                                                                          │
 * │  ┌──────────────────────────────────────────────────────────────────┐  │
 * │  │ CANAL 2: SpO2 (AC/DC separados)                                  │  │
 * │  │   • AC:  Butterworth BP 0.5–3.5 Hz + Hampel online (ventana 5)   │  │
 * │  │   • DC:  doble media exponencial, constante de tiempo ≈2,2 s     │  │
 * │  │   → { acRed, dcRed, acGreen, dcGreen } limpios para ratio R/G    │  │
 * │  └──────────────────────────────────────────────────────────────────┘  │
 * │                                                                          │
 * │  ┌──────────────────────────────────────────────────────────────────┐  │
 * │  │ CANAL 3: MORFOLOGÍA / PRESIÓN ARTERIAL                           │  │
 * │  │   • Bessel BP 0.5–12 Hz (fase lineal ≈) — preserva fiduciales   │  │
 * │  │   • Detrend online (resta MA 180 samples) — elimina drift        │  │
 * │  │   • Hampel suave (ventana 9, σ=2.8) — spikes sin borrar picos    │  │
 * │  │   → morphology: para PPGFeatureExtractor y BloodPressureProcessor │  │
 * │  └──────────────────────────────────────────────────────────────────┘  │
 * │                                                                          │
 * │  ┌──────────────────────────────────────────────────────────────────┐  │
 * │  │ CANAL 4: RESPIRACIÓN                                             │  │
 * │  │   • Butterworth BP 0.08–0.55 Hz (5–33 resp/min) + HPF 0.08 Hz   │  │
 * │  │   • Dual-path RIIV: modulación de amplitud del pulso cardiaco    │  │
 * │  │   → respiration: modalidad RIIV de la Smart Fusion respiratoria  │  │
 * │  └──────────────────────────────────────────────────────────────────┘  │
 * │                                                                          │
 * │  ┌──────────────────────────────────────────────────────────────────┐  │
 * │  │ CANAL 5: ARRITMIAS / INTERVALOS RR                               │  │
 * │  │   • Butterworth BP 0.5–3.5 Hz (estrecho, sin armónicos altos)   │  │
 * │  │   • Notch adaptativo en 2×f_HR (elimina muesca dicrota)          │  │
 * │  │   • Hampel suave (ventana 11, σ=3.5) — preserva PVC reales      │  │
 * │  │   → arrhythmia: canal limpio para detección de RR intervals      │  │
 * │  └──────────────────────────────────────────────────────────────────┘  │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * PRINCIPIOS DE DISEÑO:
 *   1. No-op seguro: NaN/Inf en cualquier canal retorna 0 (sin propagar error)
 *   2. Stateful: cada instancia mantiene estado entre frames
 *   3. Bajo acoplamiento: no conoce HeartBeatProcessor ni VitalSignsProcessor
 *   4. Adaptativo a fs: TODA ventana se define en segundos y se re-sintoniza
 *      con la cadencia real (los teléfonos entregan 13–30 cuadros/s)
 *   6. Cebado: tras un reinicio cada pasabanda arranca en el nivel de la
 *      primera muestra, no en cero (sin escalón de arranque)
 *   7. Mismo trato a los tres colores del canal de SpO2: lo que se compara
 *      es su cociente, y un tratamiento distinto lo sesga
 *   5. Sin ANC inter-canal: NO se usa el azul como referencia LMS. En PPG de
 *      dedo con flash los 3 canales R/G/B están dominados por el MISMO pulso y
 *      altamente correlacionados, así que un LMS con referencia azul converge a
 *      cancelar el pulso real (AC→0) en vez de ruido. Cada canal se filtra de
 *      forma independiente (la ANC con referencia azul es técnica de rPPG de
 *      rostro y NO aplica al PPG de contacto).
 *
 * Referencias:
 *   - De Haan & Jeanne 2013 (CHROM/POS para rPPG)
 *   - Elgendi 2016 (detección de picos PPG — Skewness SQI)
 *   - MIT Media Lab RIIV (Respiration-Induced Intensity Variations)
 *   - NIH 2024: multirate filter banks for vital signs
 */

import { BandpassFilter } from './BandpassFilter';
import { BesselFilter } from './shared/BesselFilter';
import {
  createHampelState,
  applyHampelOnline,
  resetHampelState,
  type HampelOnlineState,
} from './shared/HampelOnline';
import {
  createAdaptiveNotchState,
  applyAdaptiveNotch,
  updateNotchFromBpm,
  resetAdaptiveNotch,
  type AdaptiveNotchState,
} from './shared/AdaptiveNotch';
import { clamp } from '../../utils/math';
import { DSP_CONSTANTS } from '../../config/signalProcessing';

// ─── Tipos de salida ──────────────────────────────────────────────────────────

export interface SplitterSpO2Channels {
  /** Componente AC del canal rojo (pulsátil, filtrada BP 0.5–3.5 Hz) */
  acRed: number;
  /** Componente DC del canal rojo (baseline, promedio móvil largo) */
  dcRed: number;
  /** Componente AC del canal verde (pulsátil, filtrada BP 0.5–3.5 Hz) */
  acGreen: number;
  /** Componente DC del canal verde (baseline, promedio móvil largo) */
  dcGreen: number;
  /** Componente AC del canal azul (pulsátil, filtrada BP 0.5–3.5 Hz) */
  acBlue: number;
  /** Componente DC del canal azul (baseline, promedio móvil largo) */
  dcBlue: number;
}

export interface SplitterOutput {
  /** Canal 1: señal para detección de latidos (Butterworth BP + Hampel) */
  filteredHR: number;
  /** Canal 2: componentes AC/DC limpios para ratio-of-ratios SpO2 */
  spo2: SplitterSpO2Channels;
  /** Canal 3: señal preservando morfología de pulso (Bessel + detrend) */
  morphology: number;
  /** Canal 4: señal de modulación lenta para estimación de FR */
  respiration: number;
  /** Canal 5: señal limpia de arritmias (BP estrecho + notch + Hampel suave) */
  arrhythmia: number;
}

// ─── Promedio Móvil estacionario (sin Array.shift) ───────────────────────────

class RunningMean {
  private readonly buf: Float64Array;
  private head = 0;
  private sum = 0;
  private count = 0;
  private n: number;

  /** `capacity` fija la memoria reservada; `windowSize` puede cambiar con la cadencia. */
  constructor(windowSize: number, capacity = windowSize) {
    this.buf = new Float64Array(Math.max(1, capacity, windowSize));
    this.n = Math.max(1, windowSize);
  }

  /** Cambia la ventana (en muestras). Empieza de nuevo: no mezcla dos cadencias. */
  resize(windowSize: number): void {
    const next = Math.min(this.buf.length, Math.max(1, Math.round(windowSize)));
    if (next === this.n) return;
    this.n = next;
    this.reset();
  }

  push(v: number): number {
    if (!isFinite(v)) return this.count > 0 ? this.sum / this.count : 0;
    const old = this.buf[this.head] ?? 0;
    this.buf[this.head] = v;
    this.head = (this.head + 1) % this.n;
    this.sum += v - old;
    if (this.count < this.n) this.count++;
    return this.count > 0 ? this.sum / this.count : v;
  }

  reset(): void {
    this.buf.fill(0);
    this.head = 0;
    this.sum = 0;
    this.count = 0;
  }

  get length(): number { return this.count; }
}

// ─── Double Exponential Moving Average (DEMA) Tracker con compensación de deriva ───

export class DoubleEmaTracker {
  private ema1 = 0;
  private ema2 = 0;
  private initialized = false;
  private alpha: number;

  constructor(alpha = 0.015) {
    this.alpha = alpha;
  }

  /** Ajusta el coeficiente por muestra (para mantener la constante de tiempo al cambiar la cadencia). */
  setAlpha(alpha: number): void {
    if (Number.isFinite(alpha) && alpha > 0 && alpha < 1) this.alpha = alpha;
  }

  push(x: number): number {
    if (!isFinite(x)) return this.initialized ? 2 * this.ema1 - this.ema2 : 0;
    if (!this.initialized) {
      this.ema1 = x;
      this.ema2 = x;
      this.initialized = true;
      return x;
    }

    // Compensación de deriva adaptativa: ante cambios bruscos (>15%),
    // aceleramos la convergencia aumentando temporalmente el alpha.
    let currentAlpha = this.alpha;
    if (this.ema1 > 0) {
      const diffFrac = Math.abs(x - this.ema1) / this.ema1;
      if (diffFrac > 0.15) {
        currentAlpha = Math.min(0.5, this.alpha * 10);
      }
    }

    this.ema1 = (1 - currentAlpha) * this.ema1 + currentAlpha * x;
    this.ema2 = (1 - currentAlpha) * this.ema2 + currentAlpha * this.ema1;
    const dc = 2 * this.ema1 - this.ema2;
    return isFinite(dc) ? dc : x;
  }

  reset(): void {
    this.ema1 = 0;
    this.ema2 = 0;
    this.initialized = false;
  }
}

// ─── HPF de primer orden simple (DC blocker) ─────────────────────────────────

class SimpleHPF {
  private prev = 0;
  private prevOut = 0;
  private alpha = 0;
  private readonly fc: number;

  /** @param fc Frecuencia de corte en Hz */
  constructor(fc: number, fs: number) {
    this.fc = fc;
    this.setSampleRate(fs);
  }

  setSampleRate(fs: number): void {
    const rc = 1 / (2 * Math.PI * this.fc);
    this.alpha = rc / (rc + 1 / fs);
  }

  filter(x: number): number {
    if (!isFinite(x)) return 0;
    const y = this.alpha * (this.prevOut + x - this.prev);
    this.prev = x;
    this.prevOut = isFinite(y) ? y : 0;
    return this.prevOut;
  }

  reset(): void { this.prev = 0; this.prevOut = 0; }
}

// ─── Clase principal ──────────────────────────────────────────────────────────

/** Ventanas en segundos: valen igual a cualquier cadencia de cámara. */
const SPLITTER_WINDOWS = {
  /** Cadencia máxima para la que se reserva memoria. */
  maxSampleRateHz: 120,
  /** Constante de tiempo del nivel de continua (equivale a alpha 0,015 a 30 cuadros/s). */
  dcTimeConstantS: -1 / (30 * Math.log(1 - 0.015)),
  morphDetrendS: 6,
  riivEnvelopeS: 2,
  arrhythmiaIntegrationS: 0.18,
  respirationLowHz: 0.08,
  respirationHighHz: 0.55,
} as const;

function dcAlpha(fs: number): number {
  return 1 - Math.exp(-1 / (SPLITTER_WINDOWS.dcTimeConstantS * fs));
}

export class PPGSignalSplitter {
  private readonly morphHPF: SimpleHPF;

  // === Canal 1: HR ===
  private readonly hrBP: BandpassFilter;         // Butterworth BP 0.5–4.5 Hz
  private readonly hrHampel: HampelOnlineState;  // Ventana 7, σ=3

  // === Canal 2: SpO2 ===
  private readonly spo2BpRed: BandpassFilter;    // BP 0.5–3.5 Hz canal rojo
  private readonly spo2BpGreen: BandpassFilter;  // BP 0.5–3.5 Hz canal verde
  private readonly spo2BpBlue: BandpassFilter;   // BP 0.5–3.5 Hz canal azul
  private readonly spo2DcRed: DoubleEmaTracker;  // DEMA con compensación de deriva
  private readonly spo2DcGreen: DoubleEmaTracker;
  private readonly spo2DcBlue: DoubleEmaTracker;
  private readonly spo2HampelRed: HampelOnlineState;   // Ventana 5, σ=2.5
  private readonly spo2HampelGreen: HampelOnlineState; // Ventana 5, σ=2.5
  private readonly spo2HampelBlue: HampelOnlineState;  // Ventana 5, σ=2.5

  // === Canal 3: Morfología/PA ===
  private readonly morphBessel: BesselFilter;    // Bessel BP 0.5–12 Hz
  private readonly morphDcMa: RunningMean;       // MA 180 samples (detrend)
  private readonly morphHampel: HampelOnlineState; // Ventana 9, σ=2.8

  // === Canal 4: Respiración ===
  // LP Butterworth construido con HPF y LPF separados para la banda respiratoria
  private readonly respLP: BandpassFilter;       // Trick: BP muy bajo (0.08–0.55 Hz)
  private readonly respHPF: SimpleHPF;           // Blocker de deriva ultra-lenta
  // RIIV: modulación de amplitud (envolvente del pulso cardiaco)
  private readonly riivMa: RunningMean;          // Suavizado de |filteredHR|

  // === Canal 5: Arritmias ===
  private readonly arrBP: BandpassFilter;        // Butterworth BP 0.5–3.5 Hz
  private readonly arrNotch: AdaptiveNotchState; // Notch adaptativo en 2×f_HR
  private readonly arrHampel: HampelOnlineState; // Ventana 11, σ=3.5
  private readonly arrMwi: RunningMean;          // Moving Window Integration 180 ms (~6 frames a 30fps)

  private fs: number;

  constructor(sampleRate = DSP_CONSTANTS.DEFAULT_SAMPLE_RATE) {
    const W = SPLITTER_WINDOWS;
    this.fs = sampleRate;

    // Canal 1 — HR
    this.hrBP = new BandpassFilter(sampleRate, 4.5, 0.5, true);
    this.hrHampel = createHampelState(7);

    // Canal 2 — SpO2
    const spo2HighCut = 3.5;
    this.spo2BpRed = new BandpassFilter(sampleRate, spo2HighCut, 0.5, true);
    this.spo2BpGreen = new BandpassFilter(sampleRate, spo2HighCut, 0.5, true);
    this.spo2BpBlue = new BandpassFilter(sampleRate, spo2HighCut, 0.5, true);
    this.spo2DcRed = new DoubleEmaTracker(dcAlpha(sampleRate));
    this.spo2DcGreen = new DoubleEmaTracker(dcAlpha(sampleRate));
    this.spo2DcBlue = new DoubleEmaTracker(dcAlpha(sampleRate));
    this.spo2HampelRed = createHampelState(5);
    this.spo2HampelGreen = createHampelState(5);
    this.spo2HampelBlue = createHampelState(5);

    // Canal 3 — Morfología/PA (Bessel para fase lineal)
    this.morphBessel = new BesselFilter(sampleRate, 0.5, 12.0);
    this.morphDcMa = new RunningMean(
      Math.round(sampleRate * W.morphDetrendS), W.maxSampleRateHz * W.morphDetrendS);
    this.morphHampel = createHampelState(7);
    this.morphHPF = new SimpleHPF(0.5, sampleRate);

    // Canal 4 — Respiración: banda 0.08–0.55 Hz. El pasa-altos debe ir en 0.08 Hz:
    // con el de 0.5 Hz por defecto la banda quedaba en 0.5–0.55 Hz y una
    // respiración de 12 por minuto salía atenuada 40 veces.
    this.respLP = new BandpassFilter(sampleRate, W.respirationHighHz, W.respirationLowHz, true);
    this.respHPF = new SimpleHPF(W.respirationLowHz, sampleRate);
    this.riivMa = new RunningMean(
      Math.round(sampleRate * W.riivEnvelopeS), W.maxSampleRateHz * W.riivEnvelopeS);

    // Canal 5 — Arritmias
    this.arrBP = new BandpassFilter(sampleRate, 3.5, 0.5, true);
    this.arrNotch = createAdaptiveNotchState(sampleRate, 18);
    this.arrHampel = createHampelState(11);
    // MWI: ventana ~180 ms
    this.arrMwi = new RunningMean(
      Math.max(3, Math.round(sampleRate * W.arrhythmiaIntegrationS)),
      Math.ceil(W.maxSampleRateHz * W.arrhythmiaIntegrationS));
  }

  /**
   * Procesa un frame de la cámara y retorna las 5 salidas del banco de filtros.
   */
  process(
    rawRed: number,
    rawGreen: number,
    rawBlue: number,
    currentBpm = 0,
  ): SplitterOutput {
    const r = isFinite(rawRed) ? rawRed : 0;
    const g = isFinite(rawGreen) ? rawGreen : 0;
    const b = isFinite(rawBlue) ? rawBlue : 0;


    // Canal 1: HR — Butterworth BP + Hampel, filtrado independiente (sin ANC).
    const rHampel = applyHampelOnline(this.hrHampel, r, 3.0);
    const filteredHR = safeFilter(() => this.hrBP.filter(rHampel));

    // Canal 2: SpO2
    const dcRed = this.spo2DcRed.push(r);
    const dcGreen = this.spo2DcGreen.push(g);
    const dcBlue = this.spo2DcBlue.push(b);
    const rHampelSpo2 = applyHampelOnline(this.spo2HampelRed, r, 2.5);
    const gHampelSpo2 = applyHampelOnline(this.spo2HampelGreen, g, 2.5);
    const bHampelSpo2 = applyHampelOnline(this.spo2HampelBlue, b, 2.5);
    const acRed = safeFilter(() => this.spo2BpRed.filter(rHampelSpo2));
    const acGreen = safeFilter(() => this.spo2BpGreen.filter(gHampelSpo2));
    const acBlue = safeFilter(() => this.spo2BpBlue.filter(bHampelSpo2));

    // Canal 3: Morfología/PA
    const morphDc = this.morphDcMa.push(r);
    const morphDetrended = r - morphDc;
    const morphHampeled = applyHampelOnline(this.morphHampel, morphDetrended, 2.8);
    let morphology = safeFilter(() => this.morphBessel.filter(morphHampeled));
    morphology = this.morphHPF.filter(morphology);

    // Canal 4: Respiración
    const respPathA = safeFilter(() => {
      const lpOut = this.respLP.filter(r);
      return this.respHPF.filter(lpOut);
    });
    const riivInstant = Math.abs(filteredHR);
    const riivSmoothed = this.riivMa.push(riivInstant);
    const respPathB = riivSmoothed;
    // Peso por la envolvente suavizada, no por el valor instantáneo: |pulso|
    // oscila al doble del ritmo cardíaco y metía el latido en este canal.
    const pulseStrength = clamp(riivSmoothed / 10, 0, 1);
    const respiration = respPathA * (1 - pulseStrength * 0.4) + respPathB * (pulseStrength * 0.4);

    // Canal 5: Arritmias
    updateNotchFromBpm(this.arrNotch, currentBpm);
    const arrBpFiltered = safeFilter(() => this.arrBP.filter(r));
    const arrNotched = applyAdaptiveNotch(this.arrNotch, arrBpFiltered);
    const arrHampeled = applyHampelOnline(this.arrHampel, arrNotched, 3.5);
    const arrhythmia = this.arrMwi.push(arrHampeled);

    return {
      filteredHR,
      spo2: {
        acRed:   clampFinite(acRed),
        dcRed:   clampFinite(dcRed),
        acGreen: clampFinite(acGreen),
        dcGreen: clampFinite(dcGreen),
        acBlue:  clampFinite(acBlue),
        dcBlue:  clampFinite(dcBlue),
      },
      morphology:  clampFinite(morphology),
      respiration: clampFinite(respiration),
      arrhythmia:  clampFinite(arrhythmia),
    };
  }

  setSampleRate(fs: number): void {
    if (Math.abs(fs - this.fs) < 1) return;
    this.fs = fs;
    this.hrBP.setSampleRate(fs);
    this.spo2BpRed.setSampleRate(fs);
    this.spo2BpGreen.setSampleRate(fs);
    this.spo2BpBlue.setSampleRate(fs);
    this.morphBessel.setSampleRate(fs);
    this.respLP.setSampleRate(fs);
    this.arrBP.setSampleRate(fs);
    // Todo lo que estaba definido en muestras se vuelve a expresar en segundos.
    const W = SPLITTER_WINDOWS;
    const alpha = dcAlpha(fs);
    this.spo2DcRed.setAlpha(alpha);
    this.spo2DcGreen.setAlpha(alpha);
    this.spo2DcBlue.setAlpha(alpha);
    this.morphDcMa.resize(fs * W.morphDetrendS);
    this.riivMa.resize(fs * W.riivEnvelopeS);
    this.arrMwi.resize(Math.max(3, Math.round(fs * W.arrhythmiaIntegrationS)));
    this.morphHPF.setSampleRate(fs);
    this.respHPF.setSampleRate(fs);
    this.respHPF.reset();
    this.arrNotch.fs = fs;
    this.arrNotch.currentNotchHz = 0; // se recalcula con el próximo BPM
  }

  reset(): void {
    this.hrBP.reset();
    resetHampelState(this.hrHampel);
    this.spo2BpRed.reset();
    this.spo2BpGreen.reset();
    this.spo2BpBlue.reset();
    this.spo2DcRed.reset();
    this.spo2DcGreen.reset();
    this.spo2DcBlue.reset();
    resetHampelState(this.spo2HampelRed);
    resetHampelState(this.spo2HampelGreen);
    resetHampelState(this.spo2HampelBlue);
    this.morphBessel.reset();
    this.morphDcMa.reset();
    resetHampelState(this.morphHampel);
    this.morphHPF.reset();
    this.respLP.reset();
    this.respHPF.reset();
    this.riivMa.reset();
    this.arrBP.reset();
    resetAdaptiveNotch(this.arrNotch);
    resetHampelState(this.arrHampel);
    this.arrMwi.reset();
  }
}

function safeFilter(fn: () => number): number {
  try {
    const v = fn();
    return isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function clampFinite(v: number): number {
  return isFinite(v) ? v : 0;
}
