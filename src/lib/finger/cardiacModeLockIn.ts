/**
 * CARDIAC MODE LOCK-IN (CML) — adquisición por bloqueo del modo cardíaco.
 *
 * SUSTITUYE a `pulseCoherenceField.ts` como única prueba fisiológica de contacto
 * y como fuente primaria del pulso. No es un detector de color ni un clasificador
 * de presión: es un demodulador espacialmente coherente que decide si existe un
 * modo óptico cardíaco demostrable.
 *
 * Modelo físico: en densidad óptica, por tesela k y canal c:
 *   y_k,c(t) = a_k,c(t) + b_k,c · p(t) + n_k,c(t)
 *   y = -ln(I); a = estado fotométrico lento; b = sensibilidad pulsátil local;
 *   p = pulso cardíaco común; n = ruido independiente por tesela.
 *
 * El pulso verdadero es el único componente que cumple siete propiedades a la vez:
 * coherencia de fase espacial, concentración de amplitud, consistencia cromática,
 * avance de fase estable, pureza espectral, extensión de tejido y ausencia de
 * artefacto. El ruido, el movimiento, el AE y la luz ambiente fallan al menos una.
 * La evidencia es la media geométrica: un solo cero la anula.
 *
 * Sin evidencia: `pulse = 0` y `proven = false`. Nunca un número inventado.
 *
 * Referencias (springboard, no recipe):
 * - May et al., Physiol. Meas. 2021; Scardulla et al., 2025; Pilt et al., 2024 — presión de contacto y respuesta óptica.
 * - Lambert Cause et al., 2024; WF-PPG, 2025 — PPG multi-longitud de onda.
 * - SQAD, 2026 — calidad y fusión espacial.
 * - Teng & Zhang, 2004; May/Mejía-Mejía, 2021; Sensors, 2024 — modelo transmural (delegado).
 */

import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp01 } from '@/utils/math';

const P = VITAL_THRESHOLDS.CARDIAC_MODE;
const SCAN_FRACTION = VITAL_THRESHOLDS.FINGER.ROI_SIZE_FRACTION;
const GRID = P.GRID;
const N_TILES = GRID * GRID;
const N_CH = 3;
const N_SERIES = N_TILES * N_CH;
const WINDOW = P.WINDOW;
const MAX_CARRIERS = 256;
const MAX_EVAL = P.CARRIER_CANDIDATES;

export type CardiacModeState =
  | 'SEEKING'
  | 'COVERING'
  | 'SETTLING'
  | 'LOCKING'
  | 'TRACKING'
  | 'DEGRADED'
  | 'RELEASED';

export interface CardiacModeAnchor {
  x: number;
  y: number;
  quality?: number;
  motion?: number;
  seal?: number;
}

export interface CardiacModeGuidance {
  dx: number;
  dy: number;
  cover: number;
  confidence: number;
}

export interface CardiacModeReading {
  state: CardiacModeState;
  proven: boolean;
  evidence: number;
  pulse: number;
  pulseScaled: number;
  phaseCoherence: number;
  amplitudeCoherence: number;
  chromaCoherence: number;
  timeCoherence: number;
  purity: number;
  tissueContrast: number;
  artifactRejection: number;
  rateHz: number;
  amplitude: number;
  snr: number;
  activeTiles: number;
  tissueFraction: number;
  registrationQuality: number;
  motionCoherence: number;
  pressureCoherence: number;
  flickerRatio: number;
  phaseGradient: { x: number; y: number };
  reason: string;
  settling: boolean;
  sustainedMs: number;
  guidance: CardiacModeGuidance;
  tileWeights: Float32Array;
}

function ramp(v: number, lo: number, hi: number): number {
  if (!(v > lo)) return 0;
  if (v >= hi) return 1;
  const t = (v - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

function wrapPhase(v: number): number {
  let x = v;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

function medianInPlace(a: Float64Array, n: number): number {
  if (n <= 0) return 0;
  for (let i = 1; i < n; i++) {
    const v = a[i];
    let j = i - 1;
    while (j >= 0 && a[j] > v) {
      a[j + 1] = a[j];
      j--;
    }
    a[j + 1] = v;
  }
  return a[(n - 1) >> 1];
}

function medianOf(values: Float64Array, n: number, scratch: Float64Array): number {
  for (let i = 0; i < n; i++) scratch[i] = values[i];
  return medianInPlace(scratch, n);
}

interface HmmParams {
  mean: number[];
  sigma: number[];
}

const HMM_STATES: CardiacModeState[] = [
  'SEEKING', 'COVERING', 'SETTLING', 'LOCKING', 'TRACKING', 'DEGRADED', 'RELEASED',
];

const HMM_PARAMS: HmmParams[] = [
  { mean: [0.05, 0.05, 0.60, 1.0], sigma: [0.22, 0.22, 0.28, 0.25] },
  { mean: [0.55, 0.10, 0.60, 1.0], sigma: [0.24, 0.20, 0.28, 0.25] },
  { mean: [0.75, 0.25, 0.50, 0.6], sigma: [0.22, 0.22, 0.28, 0.30] },
  { mean: [0.85, 0.55, 0.80, 1.0], sigma: [0.20, 0.24, 0.24, 0.25] },
  { mean: [0.90, 0.85, 0.90, 1.0], sigma: [0.18, 0.20, 0.20, 0.25] },
  { mean: [0.70, 0.30, 0.30, 0.7], sigma: [0.24, 0.24, 0.28, 0.30] },
  { mean: [0.05, 0.02, 0.60, 1.0], sigma: [0.18, 0.16, 0.28, 0.25] },
];

const HMM_TRANSITION: number[][] = [
  [0.75, 0.25, 0.00, 0.00, 0.00, 0.00, 0.00],
  [0.05, 0.65, 0.25, 0.05, 0.00, 0.00, 0.00],
  [0.00, 0.05, 0.65, 0.25, 0.05, 0.00, 0.00],
  [0.00, 0.00, 0.05, 0.55, 0.35, 0.05, 0.00],
  [0.00, 0.00, 0.00, 0.05, 0.85, 0.08, 0.02],
  [0.00, 0.00, 0.05, 0.25, 0.25, 0.40, 0.05],
  [0.35, 0.00, 0.00, 0.00, 0.00, 0.05, 0.60],
];

interface FactorSet {
  primary: number;
  rateHz: number;
  phaseCoherence: number;
  amplitudeCoherence: number;
  chromaCoherence: number;
  timeCoherence: number;
  purity: number;
  tissueContrast: number;
  artifactRejection: number;
  motionCoherence: number;
  pressureCoherence: number;
  flickerRatio: number;
  gx: number;
  gy: number;
  amplitude: number;
  snr: number;
  activeTiles: number;
  tissueFraction: number;
  evidence: number;
}

export class CardiacModeLockIn {
  // ── Fotometría por serie (tesela × canal) ──────────────────────────────────
  private readonly raw = new Float64Array(N_SERIES);
  private readonly prevRaw = new Float64Array(N_SERIES);
  private readonly hasPrev = new Uint8Array(N_SERIES);
  private readonly valid = new Uint8Array(N_SERIES);
  private readonly heldAc = new Float64Array(N_SERIES);
  private readonly delta = new Float64Array(N_SERIES);
  private readonly integ = new Float64Array(N_SERIES);
  private readonly lp = new Float64Array(N_SERIES);
  private readonly dc = new Float64Array(N_SERIES);
  private readonly sampleScratch = new Float64Array(64);
  private readonly deltaScratch = new Float64Array(N_TILES);
  private readonly absScratch = new Float64Array(N_TILES);

  // ── Historia temporal (ring buffer) ───────────────────────────────────────
  private readonly histAc = new Float32Array(WINDOW * N_SERIES);
  private readonly histDc = new Float32Array(WINDOW * N_SERIES);
  private readonly histValid = new Uint8Array(WINDOW * N_SERIES);
  private readonly histTs = new Float64Array(WINDOW);
  private readonly histDx = new Float32Array(WINDOW);
  private readonly histDy = new Float32Array(WINDOW);
  private histHead = 0;
  private histLen = 0;

  // ── Banco de portadoras ───────────────────────────────────────────────────
  private readonly carrierHz = new Float64Array(MAX_CARRIERS);
  private readonly carrierPower = new Float64Array(MAX_CARRIERS);
  private readonly usedCarrierScratch = new Uint8Array(MAX_CARRIERS);
  private carrierCount = 0;

  // ── Tablas de trabajo ─────────────────────────────────────────────────────
  private readonly cosTable = new Float64Array(WINDOW);
  private readonly sinTable = new Float64Array(WINDOW);
  private readonly hannFull = new Float64Array(WINDOW);
  private readonly order = new Int32Array(WINDOW);
  private readonly agg = new Float64Array(WINDOW);
  private readonly purityScratch = new Float64Array(WINDOW);
  private readonly puritySort = new Float64Array(WINDOW);

  // ── Demodulación por candidato ────────────────────────────────────────────
  private readonly candZ = new Float64Array(MAX_EVAL * N_SERIES * 2);
  private readonly candZ1 = new Float64Array(MAX_EVAL * N_SERIES * 2);
  private readonly candZ2 = new Float64Array(MAX_EVAL * N_SERIES * 2);
  private readonly sumWeightScratch = new Float64Array(N_SERIES);
  private readonly sumWeightFirstScratch = new Float64Array(N_SERIES);
  private readonly sumWeightSecondScratch = new Float64Array(N_SERIES);
  private readonly evalHz = new Float64Array(MAX_EVAL);
  private evalCount = 0;

  // ── Demodulado seleccionado ───────────────────────────────────────────────
  private readonly z = new Float64Array(N_SERIES * 2);
  private readonly z1 = new Float64Array(N_SERIES * 2);
  private readonly z2 = new Float64Array(N_SERIES * 2);
  private readonly tileAmp = new Float64Array(N_TILES);
  private readonly tileSigma = new Float64Array(N_TILES);
  private readonly tilePhaseRes = new Float64Array(N_TILES);
  private readonly tileX = new Float64Array(N_TILES);
  private readonly tileY = new Float64Array(N_TILES);
  private readonly tileTissue = new Float64Array(N_TILES);
  private readonly weightScratch = new Float64Array(N_TILES);
  private readonly positiveWeightScratch = new Float64Array(N_TILES);
  private readonly weightsOut = new Float32Array(N_TILES);

  // ── Estado temporal ───────────────────────────────────────────────────────
  private state: CardiacModeState = 'SEEKING';
  private evidence = 0;
  private phaseCoherence = 0;
  private amplitudeCoherence = 0;
  private chromaCoherence = 0;
  private timeCoherence = 0;
  private purity = 0;
  private tissueContrast = 0;
  private artifactRejection = 1;
  private motionCoherence = 0;
  private pressureCoherence = 0;
  private flickerRatio = 0;
  private rateHz = 0;
  private amplitude = 0;
  private snr = 0;
  private activeTiles = 0;
  private tissueFraction = 0;
  private registrationQuality = 1;
  private reason = 'NO_TISSUE';
  private primary = 1;
  private gx = 0;
  private gy = 0;
  private recon = 0;

  private lastTs = 0;
  private dtEma = 1 / 30;
  private evalCounter = 0;
  private hasEvaluated = false;
  private blankUntil = 0;
  private lastFreq = 0;
  private lastFreqTs = 0;
  private lastAnchorX = 0.5;
  private lastAnchorY = 0.5;
  private hasAnchor = false;

  // ── HMM ───────────────────────────────────────────────────────────────────
  private readonly hmmPosterior = new Float64Array(HMM_STATES.length);
  private readonly hmmPrior = new Float64Array(HMM_STATES.length);
  private readonly hmmFeature = new Float64Array(4);
  private stateSinceMs = 0;
  private trackingSinceMs = 0;
  private degradedSinceMs = 0;
  private releasedSinceMs = 0;
  private stateDwellMs = 0;

  // ── Guía ──────────────────────────────────────────────────────────────────
  private readonly guidanceOut: CardiacModeGuidance = { dx: 0, dy: 0, cover: 0, confidence: 0 };

  private readonly factors: FactorSet = {
    primary: 1, rateHz: 0, phaseCoherence: 0, amplitudeCoherence: 0, chromaCoherence: 0,
    timeCoherence: 0, purity: 0, tissueContrast: 0, artifactRejection: 1,
    motionCoherence: 0, pressureCoherence: 0, flickerRatio: 0,
    gx: 0, gy: 0, amplitude: 0, snr: 0, activeTiles: 0, tissueFraction: 0, evidence: 0,
  };

  constructor() {
    for (let ty = 0; ty < GRID; ty++) {
      for (let tx = 0; tx < GRID; tx++) {
        const k = ty * GRID + tx;
        this.tileX[k] = ((tx + 0.5) / GRID) * 2 - 1;
        this.tileY[k] = ((ty + 0.5) / GRID) * 2 - 1;
      }
    }
    for (let t = 0; t < WINDOW; t++) {
      this.hannFull[t] = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / Math.max(1, WINDOW - 1));
    }
    this.reset();
  }

  reset(): void {
    this.raw.fill(0); this.prevRaw.fill(0); this.hasPrev.fill(0); this.valid.fill(0);
    this.heldAc.fill(0); this.delta.fill(0); this.integ.fill(0); this.lp.fill(0); this.dc.fill(0);
    this.histAc.fill(0); this.histDc.fill(0); this.histValid.fill(0); this.histTs.fill(0);
    this.histDx.fill(0); this.histDy.fill(0);
    this.histHead = 0; this.histLen = 0;
    this.lastTs = 0; this.dtEma = 1 / 30; this.evalCounter = 0; this.hasEvaluated = false;
    this.blankUntil = 0; this.lastFreq = 0; this.lastFreqTs = 0;
    this.lastAnchorX = 0.5; this.lastAnchorY = 0.5; this.hasAnchor = false;
    this.weightsOut.fill(0); this.tileAmp.fill(0); this.tilePhaseRes.fill(0);
    this.state = 'SEEKING'; this.evidence = 0;
    this.phaseCoherence = 0; this.amplitudeCoherence = 0; this.chromaCoherence = 0;
    this.timeCoherence = 0; this.purity = 0; this.tissueContrast = 0; this.artifactRejection = 1;
    this.motionCoherence = 0; this.pressureCoherence = 0; this.flickerRatio = 0;
    this.rateHz = 0; this.amplitude = 0; this.snr = 0; this.activeTiles = 0;
    this.tissueFraction = 0; this.registrationQuality = 1; this.reason = 'NO_TISSUE';
    this.primary = 1; this.gx = 0; this.gy = 0; this.recon = 0;
    this.stateSinceMs = 0; this.trackingSinceMs = 0; this.degradedSinceMs = 0;
    this.releasedSinceMs = 0; this.stateDwellMs = 0;
    this.weightsOut.fill(0);
    this.guidanceOut.dx = 0; this.guidanceOut.dy = 0; this.guidanceOut.cover = 0; this.guidanceOut.confidence = 0;
    this.hmmPosterior.fill(0); this.hmmPosterior[HMM_STATES.indexOf('SEEKING')] = 1;
    this.tileAmp.fill(0); this.tilePhaseRes.fill(0); this.tileSigma.fill(0); this.tileTissue.fill(0);
  }

  private resetWindow(): void {
    this.prevRaw.fill(0); this.hasPrev.fill(0); this.valid.fill(0); this.heldAc.fill(0);
    this.delta.fill(0); this.integ.fill(0); this.lp.fill(0); this.dc.fill(0);
    this.histAc.fill(0); this.histDc.fill(0); this.histValid.fill(0); this.histTs.fill(0);
    this.histDx.fill(0); this.histDy.fill(0);
    this.histHead = 0; this.histLen = 0;
    this.evalCounter = 0; this.hasEvaluated = false;
    this.recon = 0; this.evidence = 0; this.state = 'SEEKING';
    this.trackingSinceMs = 0; this.degradedSinceMs = 0; this.releasedSinceMs = 0; this.stateDwellMs = 0;
    this.hmmPosterior.fill(0); this.hmmPosterior[HMM_STATES.indexOf('SEEKING')] = 1;
  }

  observe(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    tsMs: number,
    stride = 3,
    anchor?: CardiacModeAnchor,
  ): CardiacModeReading {
    if (!Number.isFinite(tsMs) || tsMs <= 0 || width <= 0 || height <= 0) {
      return this.invalidSnapshot(tsMs);
    }
    if (this.lastTs > 0 && tsMs <= this.lastTs) {
      return this.invalidSnapshot(tsMs);
    }
    const gapMs = this.lastTs > 0 ? tsMs - this.lastTs : 0;
    if (gapMs > P.MAX_GAP_MS) this.resetWindow();
    const dt = gapMs > 0 ? Math.min(0.25, Math.max(0.004, gapMs / 1000)) : this.dtEma;
    this.lastTs = tsMs;
    this.dtEma += 0.05 * (dt - this.dtEma);

    const ax = clamp01(anchor?.x ?? (this.hasAnchor ? this.lastAnchorX : 0.5));
    const ay = clamp01(anchor?.y ?? (this.hasAnchor ? this.lastAnchorY : 0.5));
    const quality = clamp01(anchor?.quality ?? 1);
    const motion = clamp01(anchor?.motion ?? 0);
    const seal = clamp01(anchor?.seal ?? 1);
    const dxAnchor = this.hasAnchor ? ax - this.lastAnchorX : 0;
    const dyAnchor = this.hasAnchor ? ay - this.lastAnchorY : 0;
    this.lastAnchorX = ax; this.lastAnchorY = ay; this.hasAnchor = true;
    this.registrationQuality = clamp01(quality * (1 - 0.5 * motion));

    this.sampleTiles(data, width, height, stride, ax, ay);
    this.integrate(dt, tsMs);

    const headBase = this.histHead * N_SERIES;
    for (let s = 0; s < N_SERIES; s++) {
      this.histAc[headBase + s] = this.lp[s];
      this.histDc[headBase + s] = this.dc[s];
      this.histValid[headBase + s] = this.valid[s];
    }
    this.histTs[this.histHead] = tsMs / 1000;
    this.histDx[this.histHead] = dxAnchor;
    this.histDy[this.histHead] = dyAnchor;
    this.histHead = (this.histHead + 1) % WINDOW;
    if (this.histLen < WINDOW) this.histLen++;

    if (this.histLen < P.MIN_WINDOW) {
      this.reason = this.histLen < 8 ? 'NO_TISSUE' : 'WARMUP';
      this.updateState(0, 0, 1, true, dt * 1000);
      return this.snapshot(tsMs, true);
    }

    this.evalCounter++;
    if (!this.hasEvaluated || this.evalCounter >= P.EVAL_EVERY) {
      this.evalCounter = 0;
      this.hasEvaluated = true;
      this.evaluate(tsMs, motion, seal);
    }

    this.recon = this.reconstruct();
    return this.snapshot(tsMs, tsMs < this.blankUntil);
  }

  private invalidSnapshot(tsMs: number): CardiacModeReading {
    const r = this.snapshot(tsMs, true);
    r.pulse = 0;
    r.pulseScaled = 0;
    r.proven = false;
    r.settling = true;
    return r;
  }

  // ── Muestreo ──────────────────────────────────────────────────────────────
  private sampleTiles(data: Uint8ClampedArray, width: number, height: number, stride: number, ax: number, ay: number): void {
    const side = Math.max(GRID * 4, Math.floor(Math.min(width, height) * SCAN_FRACTION));
    const half = side / 2;
    const cx = Math.min(width - half, Math.max(half, ax * width));
    const cy = Math.min(height - half, Math.max(half, ay * height));
    const x0 = Math.floor(cx - half);
    const y0 = Math.floor(cy - half);
    const tile = side / GRID;
    const step = Math.max(2, Math.round(stride));
    const nAxis = Math.max(3, Math.min(7, Math.floor(tile / (2 * step))));
    const inset = 0.15;
    const span = 1 - 2 * inset;

    for (let ty = 0; ty < GRID; ty++) {
      const ty0 = y0 + ty * tile + tile * inset;
      const ty1 = ty0 + tile * span;
      for (let tx = 0; tx < GRID; tx++) {
        const k = ty * GRID + tx;
        const tx0 = x0 + tx * tile + tile * inset;
        const tx1 = tx0 + tile * span;
        let medR = 0, medG = 0, medB = 0;
        for (let c = 0; c < N_CH; c++) {
          let n = 0;
          for (let iy = 0; iy < nAxis; iy++) {
            const py = Math.round(ty0 + ((ty1 - ty0) * iy) / Math.max(1, nAxis - 1));
            const row = py * width;
            for (let ix = 0; ix < nAxis; ix++) {
              const px = Math.round(tx0 + ((tx1 - tx0) * ix) / Math.max(1, nAxis - 1));
              const v = data[(row + px) * 4 + c];
              if (n < this.sampleScratch.length) this.sampleScratch[n++] = v;
            }
          }
          const median = medianInPlace(this.sampleScratch, n);
          // Media recortada alrededor de la mediana: la mediana sola es un entero
          // de 8 bits y, en un canal oscuro (verde ~18 cuentas bajo el flash), un
          // pulso del 2 % queda por debajo de 1 LSB y se convierte en escalones
          // de 0,05 OD que el detector de saltos descartaba. Promediar las
          // muestras cercanas conserva la robustez y recupera resolución sub-LSB.
          let trimSum = 0, trimCount = 0;
          for (let i = 0; i < n; i++) {
            const v = this.sampleScratch[i];
            if (Math.abs(v - median) <= P.TILE_TRIM_COUNTS) { trimSum += v; trimCount++; }
          }
          const med = trimCount > 0 ? trimSum / trimCount : median;
          if (c === 0) medR = med;
          else if (c === 1) medG = med;
          else medB = med;
          const s = k * N_CH + c;
          let ok = 0;
          for (let i = 0; i < n; i++) {
            const v = this.sampleScratch[i];
            if (v >= P.TILE_LOW && v <= P.TILE_HIGH) ok++;
          }
          if (n === 0 || ok / n < P.TILE_VALID_FRACTION) {
            this.valid[s] = 0;
          } else {
            this.valid[s] = 1;
            this.raw[s] = -Math.log((med + 1) / 256);
          }
        }
        const dominance = medR - (medG + medB) / 2;
        this.tileTissue[k] = ramp(dominance, 0, 20) * ramp(medR, 20, 60);
      }
    }
  }

  // ── Integración ───────────────────────────────────────────────────────────
  private integrate(dt: number, tsMs: number): void {
    const baseClip = P.STEP_MIN_OD * dt * 30;
    let anyEvent = false;

    for (let c = 0; c < N_CH; c++) {
      let n = 0;
      for (let k = 0; k < N_TILES; k++) {
        const s = k * N_CH + c;
        if (this.valid[s] === 1 && this.hasPrev[s] === 1) {
          const d = this.raw[s] - this.prevRaw[s];
          this.delta[s] = d;
          this.deltaScratch[n++] = d;
        } else {
          this.delta[s] = 0;
        }
      }
      if (n >= 4) {
        const med = medianOf(this.deltaScratch, n, this.absScratch);
        let madSum = 0;
        for (let i = 0; i < n; i++) madSum += Math.abs(this.deltaScratch[i] - med);
        const mad = madSum / n;
        const threshold = Math.max(baseClip, P.STEP_MAD_FACTOR * mad);
        if (Math.abs(med) > threshold) {
          // Salto fotométrico común: se descarta el Δ de todo el frame (el escalón
          // no entra al integrador) en lugar de restarlo, para no corromper el pulso.
          for (let k = 0; k < N_TILES; k++) {
            const s = k * N_CH + c;
            if (this.valid[s] === 1 && this.hasPrev[s] === 1) this.delta[s] = 0;
          }
          if (Math.abs(med) > P.STEP_BLANK_OD) anyEvent = true;
        }
      }
    }
    if (anyEvent) this.blankUntil = Math.max(this.blankUntil, tsMs + P.STEP_BLANK_MS);

    const lambda = Math.exp(-2 * Math.PI * P.HP_HZ * dt);
    const alphaLp = 1 - Math.exp(-2 * Math.PI * P.LP_HZ * dt);
    const alphaDc = 1 - Math.exp(-2 * Math.PI * P.DC_HZ * dt);
    // En un frame con salto fotométrico se congela el integrador (sin decaimiento)
    // para evitar transitorios broadband; solo se actualiza la referencia prevRaw.
    const freeze = anyEvent;
    for (let s = 0; s < N_SERIES; s++) {
      if (this.valid[s] === 1) {
        if (freeze) {
          this.prevRaw[s] = this.raw[s];
          this.hasPrev[s] = 1;
          this.heldAc[s] = this.lp[s];
          continue;
        }
        const d = this.hasPrev[s] === 1 ? this.delta[s] : 0;
        this.integ[s] = this.integ[s] * lambda + d;
        this.lp[s] += alphaLp * (this.integ[s] - this.lp[s]);
        this.dc[s] += alphaDc * (this.raw[s] - this.dc[s]);
        this.prevRaw[s] = this.raw[s];
        this.hasPrev[s] = 1;
        this.heldAc[s] = this.lp[s];
      } else {
        this.lp[s] = this.heldAc[s];
        this.hasPrev[s] = 0;
      }
    }
  }

  // ── Evaluación ────────────────────────────────────────────────────────────
  private evaluate(tsMs: number, externalMotion: number, seal: number): void {
    const n = this.histLen;
    const start = (this.histHead - n + WINDOW) % WINDOW;
    for (let t = 0; t < n; t++) this.order[t] = (start + t) % WINDOW;

    // Canal de agregación.
    let aggCh = 1;
    let aggBest = -1;
    for (let c = 0; c < N_CH; c++) {
      let validCount = 0;
      for (let t = 0; t < n; t++) {
        const base = this.order[t] * N_SERIES;
        for (let k = 0; k < N_TILES; k++) {
          if (this.histValid[base + k * N_CH + c] === 1) validCount++;
        }
      }
      const score = validCount * (c === 1 ? 1.15 : 1);
      if (score > aggBest) { aggBest = score; aggCh = c; }
    }

    let aggMean = 0;
    let aggCount = 0;
    for (let t = 0; t < n; t++) {
      const base = this.order[t] * N_SERIES;
      let sum = 0, count = 0;
      for (let k = 0; k < N_TILES; k++) {
        if (this.histValid[base + k * N_CH + aggCh] === 1) {
          sum += this.histAc[base + k * N_CH + aggCh];
          count++;
        }
      }
      const v = count > 0 ? sum / count : 0;
      this.agg[t] = v;
      aggMean += v;
      aggCount++;
    }
    if (aggCount > 0) aggMean /= aggCount;
    for (let t = 0; t < n; t++) this.agg[t] -= aggMean;

    this.buildCarrierBank(n);
    if (this.carrierCount === 0) {
      this.reason = 'NO_CARRIER';
      this.evidence = 0;
      this.updateState(0, 0, 1, tsMs < this.blankUntil, this.dtEma * 1000);
      return;
    }

    // Top candidatos por potencia.
    this.evalCount = 0;
    const used = this.usedCarrierScratch;
    used.fill(0, 0, this.carrierCount);
    for (let pick = 0; pick < MAX_EVAL; pick++) {
      let best = -1, bestI = -1;
      for (let i = 0; i < this.carrierCount; i++) {
        if (used[i]) continue;
        if (this.carrierPower[i] > best) { best = this.carrierPower[i]; bestI = i; }
      }
      if (bestI < 0) break;
      used[bestI] = 1;
      this.evalHz[this.evalCount++] = this.carrierHz[bestI];
    }

    let bestScore = -1;
    let bestCi = 0;
    let bestHz = this.evalHz[0];
    let bestFactors: FactorSet | null = null;
    for (let ci = 0; ci < this.evalCount; ci++) {
      const hz = this.evalHz[ci];
      this.demodulate(ci, hz, n);
      this.copyCandidate(ci);
      const score = this.computeFactors(hz, n, externalMotion, seal);
      if (score > bestScore) {
        bestScore = score;
        bestCi = ci;
        bestHz = hz;
        bestFactors = { ...this.factors };
      }
    }

    // Seleccionar ganador.
    this.demodulate(bestCi, bestHz, n);
    this.copyCandidate(bestCi);
    this.computeFactors(bestHz, n, externalMotion, seal);
    if (bestFactors) Object.assign(this.factors, bestFactors);

    this.updateFrequency(bestHz, bestScore, tsMs);

    this.phaseCoherence = this.factors.phaseCoherence;
    this.amplitudeCoherence = this.factors.amplitudeCoherence;
    this.chromaCoherence = this.factors.chromaCoherence;
    this.timeCoherence = this.factors.timeCoherence;
    this.purity = this.factors.purity;
    this.tissueContrast = this.factors.tissueContrast;
    this.artifactRejection = this.factors.artifactRejection;
    this.motionCoherence = this.factors.motionCoherence;
    this.pressureCoherence = this.factors.pressureCoherence;
    this.flickerRatio = this.factors.flickerRatio;
    this.gx = this.factors.gx;
    this.gy = this.factors.gy;
    this.amplitude = this.factors.amplitude;
    this.snr = this.factors.snr;
    this.activeTiles = this.factors.activeTiles;
    this.tissueFraction = this.factors.tissueFraction;
    this.primary = this.factors.primary;
    this.rateHz = this.factors.rateHz > 0 ? this.factors.rateHz : this.rateHz;

    const instant = Math.pow(
      Math.max(0, this.phaseCoherence) *
        Math.max(0, this.amplitudeCoherence) *
        Math.max(0, this.chromaCoherence) *
        Math.max(0, this.timeCoherence) *
        Math.max(0, this.purity) *
        Math.max(0, this.tissueContrast) *
        Math.max(0, this.artifactRejection),
      1 / 7,
    );
    this.evidence = instant >= this.evidence ? instant : this.evidence + 0.3 * (instant - this.evidence);

    this.rebuildWeights(n);
    this.updateGuidance();
    this.updateState(this.evidence, this.tissueContrast, this.artifactRejection, tsMs < this.blankUntil, this.dtEma * P.EVAL_EVERY * 1000);
    this.reason = this.explain();
  }

  private buildCarrierBank(n: number): void {
    this.carrierCount = 0;
    const step = P.CARRIER_STEP_HZ;
    for (let f = P.RATE_MIN_HZ; f <= P.RATE_MAX_HZ + 1e-9 && this.carrierCount < MAX_CARRIERS; f += step) {
      this.carrierHz[this.carrierCount++] = f;
    }
    if (this.lastFreq > 0 && this.carrierCount < MAX_CARRIERS) {
      const prior = Math.min(P.RATE_MAX_HZ, Math.max(P.RATE_MIN_HZ, this.lastFreq));
      let exists = false;
      for (let i = 0; i < this.carrierCount; i++) {
        if (Math.abs(this.carrierHz[i] - prior) < step * 0.5) { exists = true; break; }
      }
      if (!exists) this.carrierHz[this.carrierCount++] = prior;
    }
    if (this.carrierCount === 0) return;

    for (let i = 0; i < this.carrierCount; i++) {
      const hz = this.carrierHz[i];
      let re = 0, im = 0, wsum = 0;
      const t0 = this.histTs[this.order[0]];
      for (let t = 0; t < n; t++) {
        const phase = 2 * Math.PI * hz * (this.histTs[this.order[t]] - t0);
        const w = this.hannFull[t];
        re += w * this.agg[t] * Math.cos(phase);
        im -= w * this.agg[t] * Math.sin(phase);
        wsum += w;
      }
      let power = wsum > 1e-9 ? (re * re + im * im) / (wsum * wsum) : 0;
      const half = this.carrierPowerAt(hz / 2);
      if (half > P.CARRIER_HARMONIC_RATIO * power) power *= 0.45;
      const third = this.carrierPowerAt(hz / 3);
      if (third > P.CARRIER_HARMONIC_RATIO * power) power *= 0.7;
      if (this.lastFreq > 0) {
        const d = (hz - this.lastFreq) / P.CARRIER_PRIOR_SIGMA_HZ;
        power *= 1 + 0.6 * Math.exp(-0.5 * d * d);
      }
      this.carrierPower[i] = power;
    }
  }

  private carrierPowerAt(hz: number): number {
    if (hz < P.RATE_MIN_HZ || hz > P.RATE_MAX_HZ) return 0;
    const step = P.CARRIER_STEP_HZ;
    const idx = Math.round((hz - P.RATE_MIN_HZ) / step);
    if (idx < 0 || idx >= this.carrierCount) return 0;
    return this.carrierPower[idx];
  }

  private demodulate(ci: number, hz: number, n: number): void {
    const zOff = ci * N_SERIES * 2;
    const z = this.candZ; const z1 = this.candZ1; const z2 = this.candZ2;
    for (let i = 0; i < N_SERIES * 2; i++) {
      z[zOff + i] = 0; z1[zOff + i] = 0; z2[zOff + i] = 0;
    }
    const t0 = this.histTs[this.order[0]];
    for (let t = 0; t < n; t++) {
      const phase = 2 * Math.PI * hz * (this.histTs[this.order[t]] - t0);
      this.cosTable[t] = Math.cos(phase);
      this.sinTable[t] = Math.sin(phase);
    }
    const half = Math.floor(n / 2);
    const sumW = this.sumWeightScratch;
    const sumW1 = this.sumWeightFirstScratch;
    const sumW2 = this.sumWeightSecondScratch;
    sumW.fill(0);
    sumW1.fill(0);
    sumW2.fill(0);
    for (let t = 0; t < n; t++) {
      const idx = this.order[t] * N_SERIES;
      const c = this.cosTable[t];
      const s = this.sinTable[t];
      const wf = this.hannFull[t];
      const inFirst = t < half;
      const wh = inFirst
        ? 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / Math.max(1, half - 1))
        : 0.5 - 0.5 * Math.cos((2 * Math.PI * (t - half)) / Math.max(1, n - half - 1));
      for (let ser = 0; ser < N_SERIES; ser++) {
        if (this.histValid[idx + ser] === 0) continue;
        const y = this.histAc[idx + ser];
        const o = zOff + ser * 2;
        z[o] += y * wf * c;
        z[o + 1] -= y * wf * s;
        sumW[ser] += wf;
        if (inFirst) {
          z1[o] += y * wh * c;
          z1[o + 1] -= y * wh * s;
          sumW1[ser] += wh;
        } else {
          z2[o] += y * wh * c;
          z2[o + 1] -= y * wh * s;
          sumW2[ser] += wh;
        }
      }
    }
    for (let ser = 0; ser < N_SERIES; ser++) {
      const o = zOff + ser * 2;
      const sw = sumW[ser];
      if (sw > 1e-9) { z[o] /= sw; z[o + 1] /= sw; }
      else { z[o] = 0; z[o + 1] = 0; }
      const sw1 = sumW1[ser];
      if (sw1 > 1e-9) { z1[o] /= sw1; z1[o + 1] /= sw1; }
      else { z1[o] = 0; z1[o + 1] = 0; }
      const sw2 = sumW2[ser];
      if (sw2 > 1e-9) { z2[o] /= sw2; z2[o + 1] /= sw2; }
      else { z2[o] = 0; z2[o + 1] = 0; }
    }
  }

  private copyCandidate(ci: number): void {
    const off = ci * N_SERIES * 2;
    for (let i = 0; i < N_SERIES * 2; i++) {
      this.z[i] = this.candZ[off + i];
      this.z1[i] = this.candZ1[off + i];
      this.z2[i] = this.candZ2[off + i];
    }
  }

  // ── Factores ──────────────────────────────────────────────────────────────
  private computeFactors(hz: number, n: number, externalMotion: number, seal: number): number {
    const z = this.z; const z1 = this.z1; const z2 = this.z2;

    // Canal primario.
    let primary = 1;
    let primaryScore = -1;
    for (let c = 0; c < N_CH; c++) {
      let count = 0, sum = 0;
      for (let k = 0; k < N_TILES; k++) {
        const s = k * N_CH + c;
        const a = 2 * Math.hypot(z[s * 2], z[s * 2 + 1]);
        if (a > P.AMPLITUDE_MIN) { count++; sum += a; }
      }
      const score = count > 0 ? (sum / count) * Math.sqrt(count / N_TILES) : 0;
      const weighted = score * (c === 1 ? 1.12 : 1);
      if (weighted > primaryScore) { primaryScore = weighted; primary = c; }
    }
    this.factors.primary = primary;

    let aMax = 0, sumA = 0, sumA2 = 0, nA = 0, active = 0;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const a = 2 * Math.hypot(z[s * 2], z[s * 2 + 1]);
      this.tileAmp[k] = a;
      this.tilePhaseRes[k] = 0;
      if (a > P.AMPLITUDE_MIN) {
        active++; sumA += a; sumA2 += a * a; nA++;
        if (a > aMax) aMax = a;
      }
    }
    this.factors.activeTiles = active;
    this.factors.amplitude = aMax;
    if (aMax < P.AMPLITUDE_MIN || nA < 3) {
      this.factors.phaseCoherence = 0;
      this.factors.amplitudeCoherence = 0;
      this.factors.chromaCoherence = 0;
      this.factors.timeCoherence = 0;
      this.factors.purity = 0;
      this.factors.tissueContrast = 0;
      this.factors.artifactRejection = 1;
      this.factors.motionCoherence = 0;
      this.factors.pressureCoherence = 0;
      this.factors.flickerRatio = 0;
      this.factors.gx = 0; this.factors.gy = 0;
      this.factors.snr = 0; this.factors.tissueFraction = 0;
      this.factors.evidence = 0;
      this.factors.rateHz = hz;
      return 0;
    }

    // Concentración de amplitud.
    const concentration = nA > 0 ? (sumA * sumA) / (nA * sumA2) : 0;
    this.factors.amplitudeCoherence = ramp(concentration, P.AMP_CONCENTRATION_MIN, P.AMP_CONCENTRATION_GOOD);

    // Fase.
    const phase = this.fitPhasePlane(primary, z);
    this.factors.phaseCoherence = phase.coherence;
    this.factors.gx = phase.gx;
    this.factors.gy = phase.gy;

    // Extensión de tejido.
    let core = 0;
    for (let k = 0; k < N_TILES; k++) {
      if (this.tileAmp[k] >= 0.25 * aMax) core++;
    }
    let coverage = core / N_TILES;
    if (!this.centralCoreHasSignal(aMax)) coverage *= 0.5;
    this.factors.tissueFraction = coverage;
    this.factors.tissueContrast = ramp(coverage, P.TISSUE_MIN, P.TISSUE_GOOD);

    // Croma.
    this.factors.chromaCoherence = this.computeChroma(primary, z, n);

    // Avance de fase.
    this.factors.timeCoherence = this.computeTimeCoherence(primary, z1, z2, n);

    // Pureza.
    this.factors.purity = this.computePurity(hz, n);

    // SNR.
    let signal = 0, noise = 0;
    for (let k = 0; k < N_TILES; k++) {
      if (this.tileAmp[k] <= P.AMPLITUDE_MIN) continue;
      signal += this.tileAmp[k];
      // sigma aproximada por amplitud del residuo: se estima en rebuildWeights;
      // aquí usamos la desviación típica del tile en la ventana.
      noise += this.tileSigma[k];
    }
    // Estimar sigma ahora (varianza de histAc por tesela del canal primario).
    for (let k = 0; k < N_TILES; k++) {
      let sum = 0, sum2 = 0, count = 0;
      for (let t = 0; t < n; t++) {
        const idx = this.order[t] * N_SERIES + k * N_CH + primary;
        if (this.histValid[idx] === 0) continue;
        const v = this.histAc[idx];
        sum += v; sum2 += v * v; count++;
      }
      const mean = count > 0 ? sum / count : 0;
      const variance = count > 0 ? Math.max(0, sum2 / count - mean * mean) : 0;
      this.tileSigma[k] = Math.sqrt(variance);
    }
    noise = 0;
    for (let k = 0; k < N_TILES; k++) {
      if (this.tileAmp[k] <= P.AMPLITUDE_MIN) continue;
      noise += this.tileSigma[k];
    }
    this.factors.snr = noise > 1e-9 ? signal / noise : 0;

    // Artefactos.
    this.updateArtifactDiagnostics(hz, n, externalMotion, seal);
    this.factors.motionCoherence = this.motionCoherence;
    this.factors.pressureCoherence = this.pressureCoherence;
    this.factors.flickerRatio = this.flickerRatio;
    const motionVeto = Math.max(this.motionCoherence, ramp(externalMotion, P.EXTERNAL_MOTION_MIN, P.EXTERNAL_MOTION_GOOD));
    const flickerVeto = seal < P.FLICKER_SEAL_MAX
      ? ramp(this.flickerRatio, P.FLICKER_RATIO_MIN, P.FLICKER_RATIO_GOOD)
      : 0;
    const artifact = Math.max(motionVeto, this.pressureCoherence, flickerVeto);
    this.factors.artifactRejection = clamp01(1 - artifact);

    this.factors.rateHz = hz;
    const ev = Math.pow(
      Math.max(0, this.factors.phaseCoherence) *
        Math.max(0, this.factors.amplitudeCoherence) *
        Math.max(0, this.factors.chromaCoherence) *
        Math.max(0, this.factors.timeCoherence) *
        Math.max(0, this.factors.purity) *
        Math.max(0, this.factors.tissueContrast) *
        Math.max(0, this.factors.artifactRejection),
      1 / 7,
    );
    this.factors.evidence = ev;
    return ev;
  }

  private fitPhasePlane(primary: number, z: Float64Array): { coherence: number; gx: number; gy: number } {
    let sumW = 0, sumCos = 0, sumSin = 0;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const re = z[s * 2]; const im = z[s * 2 + 1];
      const a = 2 * Math.hypot(re, im);
      if (a <= P.AMPLITUDE_MIN) continue;
      const ph = Math.atan2(im, re);
      sumW += a; sumCos += a * Math.cos(ph); sumSin += a * Math.sin(ph);
    }
    if (sumW <= 1e-9) return { coherence: 0, gx: 0, gy: 0 };
    const meanPhase = Math.atan2(sumSin, sumCos);
    let s0 = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, sz = 0, sxz = 0, syz = 0;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const re = z[s * 2]; const im = z[s * 2 + 1];
      const a = 2 * Math.hypot(re, im);
      if (a <= P.AMPLITUDE_MIN) continue;
      const ph = wrapPhase(Math.atan2(im, re) - meanPhase);
      const x = this.tileX[k], y = this.tileY[k];
      s0 += a; sx += a * x; sy += a * y; sxx += a * x * x; sxy += a * x * y;
      syy += a * y * y; sz += a * ph; sxz += a * x * ph; syz += a * y * ph;
    }
    s0 += 1e-9; sxx += 1e-9; syy += 1e-9;
    const det = s0 * (sxx * syy - sxy * sxy) - sx * (sx * syy - sxy * sy) + sy * (sx * sxy - sxx * sy);
    let a0 = 0, gx = 0, gy = 0;
    if (Math.abs(det) > 1e-12) {
      a0 = (sz * (sxx * syy - sxy * sxy) - sx * (sxz * syy - sxy * syz) + sy * (sxz * sxy - sxx * syz)) / det;
      gx = (s0 * (sxz * syy - sxy * syz) - sz * (sx * syy - sxy * sy) + sy * (sx * syz - sxz * sy)) / det;
      gy = (s0 * (sxx * syz - sxz * sxy) - sx * (sx * syz - sxz * sy) + sz * (sx * sxy - sxx * sy)) / det;
    }
    let cohCos = 0, cohSin = 0;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const re = z[s * 2]; const im = z[s * 2 + 1];
      const a = 2 * Math.hypot(re, im);
      if (a <= P.AMPLITUDE_MIN) continue;
      const ph = wrapPhase(Math.atan2(im, re) - meanPhase);
      const res = wrapPhase(ph - (a0 + gx * this.tileX[k] + gy * this.tileY[k]));
      this.tilePhaseRes[k] = res;
      cohCos += a * Math.cos(res);
      cohSin += a * Math.sin(res);
    }
    let coherence = Math.hypot(cohCos, cohSin) / sumW;
    const gradientPenalty = ramp(Math.abs(gx) + Math.abs(gy), 1.2, 2.8);
    coherence *= 1 - 0.5 * gradientPenalty;
    return { coherence: clamp01(coherence), gx, gy };
  }

  private centralCoreHasSignal(aMax: number): boolean {
    const mid = Math.floor(GRID / 2);
    const candidates = [(mid - 1) * GRID + (mid - 1), (mid - 1) * GRID + mid, mid * GRID + (mid - 1), mid * GRID + mid];
    for (const k of candidates) {
      if (k >= 0 && k < N_TILES && this.tileAmp[k] >= 0.25 * aMax) return true;
    }
    return false;
  }

  private computeChroma(primary: number, z: Float64Array, n: number): number {
    let sumW = 0, cosRG = 0, sinRG = 0, cosRB = 0, sinRB = 0;
    let ratioRGSum = 0, ratioRG2 = 0, ratioRBSum = 0, ratioRB2 = 0;
    let count = 0, phaseRGSum = 0, phaseRBSum = 0;
    for (let k = 0; k < N_TILES; k++) {
      const validFrac = this.validFraction(k, primary, n);
      if (validFrac < P.TILE_VALID_FRACTION) continue;
      const sR = k * N_CH + 0, sG = k * N_CH + 1, sB = k * N_CH + 2;
      const ar = 2 * Math.hypot(z[sR * 2], z[sR * 2 + 1]);
      const ag = 2 * Math.hypot(z[sG * 2], z[sG * 2 + 1]);
      const ab = 2 * Math.hypot(z[sB * 2], z[sB * 2 + 1]);
      if (ag <= P.AMPLITUDE_MIN) continue;
      const w = ag;
      sumW += w; count++;
      if (ar > P.AMPLITUDE_MIN) {
        const zrR = z[sR * 2], ziR = z[sR * 2 + 1];
        const zrG = z[sG * 2], ziG = z[sG * 2 + 1];
        const pr = Math.atan2(ziR * zrG - zrR * ziG, zrR * zrG + ziR * ziG);
        cosRG += w * Math.cos(pr); sinRG += w * Math.sin(pr); phaseRGSum += w * Math.abs(pr);
        const lr = Math.log((ar + 1e-9) / (ag + 1e-9));
        ratioRGSum += w * lr; ratioRG2 += w * lr * lr;
      }
      if (ab > P.AMPLITUDE_MIN) {
        const zrR = z[sR * 2], ziR = z[sR * 2 + 1];
        const zrB = z[sB * 2], ziB = z[sB * 2 + 1];
        const pr = Math.atan2(ziR * zrB - zrR * ziB, zrR * zrB + ziR * ziB);
        cosRB += w * Math.cos(pr); sinRB += w * Math.sin(pr); phaseRBSum += w * Math.abs(pr);
        const lr = Math.log((ar + 1e-9) / (ab + 1e-9));
        ratioRBSum += w * lr; ratioRB2 += w * lr * lr;
      }
    }
    if (count < 4 || sumW <= 1e-9) return 0;
    const cohRG = Math.hypot(cosRG, sinRG) / sumW;
    const cohRB = Math.hypot(cosRB, sinRB) / sumW;
    const meanRG = ratioRGSum / sumW;
    const varRG = Math.max(0, ratioRG2 / sumW - meanRG * meanRG);
    const meanRB = ratioRBSum / sumW;
    const varRB = Math.max(0, ratioRB2 / sumW - meanRB * meanRB);
    const cvRG = Math.sqrt(varRG) / (Math.abs(meanRG) + 0.05);
    const cvRB = Math.sqrt(varRB) / (Math.abs(meanRB) + 0.05);
    const consRG = 1 / (1 + cvRG);
    const consRB = 1 / (1 + cvRB);
    const contrast = Math.max(Math.abs(meanRG), Math.abs(meanRB));
    const phaseContrast = Math.max(phaseRGSum / sumW, phaseRBSum / sumW);
    const cContrast = ramp(contrast, P.CHROMA_CONTRAST_MIN, P.CHROMA_CONTRAST_GOOD);
    const cPhase = P.CHROMA_PHASE_GOOD > 0
      ? 0.35 + 0.65 * ramp(phaseContrast, P.CHROMA_PHASE_MIN, P.CHROMA_PHASE_GOOD)
      : 1;
    const cConsistency = Math.sqrt(Math.max(0, cohRG) * Math.max(0, consRG) * Math.max(0, cohRB) * Math.max(0, consRB));
    return clamp01(Math.sqrt(cContrast * cPhase * cConsistency));
  }

  private validFraction(k: number, c: number, n: number): number {
    let valid = 0;
    for (let t = 0; t < n; t++) {
      if (this.histValid[this.order[t] * N_SERIES + k * N_CH + c] === 1) valid++;
    }
    return n > 0 ? valid / n : 0;
  }

  private computeTimeCoherence(primary: number, z1: Float64Array, z2: Float64Array, n: number): number {
    const half = Math.floor(n / 2);
    if (half < 8 || n - half < 8) return 0.5;
    // Las dos mitades se demodulan contra la MISMA portadora (fase referida a
    // t0), así que un tono estable en `hz` da la misma fase en ambas: el avance
    // esperado es 0. Restar además 2π·hz·Δt contaba dos veces la portadora y
    // dejaba este factor al azar según hz·Δt, anulando la evidencia con el
    // pulso presente.
    let sumW = 0, sumCos = 0;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const a = this.tileAmp[k];
      if (a <= P.AMPLITUDE_MIN) continue;
      const re1 = z1[s * 2], im1 = z1[s * 2 + 1];
      const re2 = z2[s * 2], im2 = z2[s * 2 + 1];
      if ((re1 === 0 && im1 === 0) || (re2 === 0 && im2 === 0)) continue;
      const d = wrapPhase(Math.atan2(im2, re2) - Math.atan2(im1, re1));
      sumW += a;
      sumCos += a * Math.cos(d);
    }
    if (sumW <= 1e-9) return 0.5;
    const coherence = sumCos / sumW;
    return clamp01(ramp(coherence, P.TIME_MIN, P.TIME_GOOD));
  }

  private computePurity(hz: number, n: number): number {
    // Un sacudón aislado (el dedo se acomoda) no repite; el latido sí. Las
    // muestras que se alejan de la mediana más que `PURITY_OUTLIER_MAD` veces la
    // dispersión típica se acotan antes de juzgar la pureza: si no, un solo
    // sacudón dejaba sin evidencia toda la ventana (5 a 8 s) aunque el pulso
    // siguiera ahí. Una onda de pulso nunca llega a ese límite (≈3 veces su amplitud).
    const x = this.purityScratch;
    const median = medianOf(this.agg, n, this.puritySort);
    for (let t = 0; t < n; t++) this.puritySort[t] = Math.abs(this.agg[t] - median);
    const limit = P.PURITY_OUTLIER_MAD * 1.4826 * medianInPlace(this.puritySort, n);
    for (let t = 0; t < n; t++) {
      const d = this.agg[t] - median;
      x[t] = limit > 0 ? median + Math.max(-limit, Math.min(limit, d)) : this.agg[t];
    }
    let mean = 0;
    for (let t = 0; t < n; t++) mean += x[t];
    mean /= n;
    let variance = 0;
    for (let t = 0; t < n; t++) { const d = x[t] - mean; variance += d * d; }
    variance /= n;
    if (variance < 1e-14) return 0;
    const t0 = this.histTs[this.order[0]];
    // Un latido no es un tono puro: la subida rápida y la bajada lenta reparten
    // su energía entre la frecuencia cardíaca y sus dos armónicos siguientes.
    // La pureza mide la fracción de la onda explicada por ese peine, no por una
    // sola línea (que castigaba al pulso real por tener forma de pulso).
    const span = this.histTs[this.order[n - 1]] - t0;
    const nyquist = span > 0 ? (0.45 * (n - 1)) / span : 0;
    let narrowband = 0;
    for (let k = 1; k <= P.PURITY_HARMONICS; k++) {
      const f = hz * k;
      if (k > 1 && (f > P.LP_HZ || f > nyquist)) break;
      let re = 0, im = 0, wsum = 0;
      for (let t = 0; t < n; t++) {
        const w = this.hannFull[t];
        const phase = 2 * Math.PI * f * (this.histTs[this.order[t]] - t0);
        const v = x[t] - mean;
        re += w * v * Math.cos(phase);
        im -= w * v * Math.sin(phase);
        wsum += w;
      }
      if (wsum <= 1e-9) return 0;
      const amp = (2 * Math.hypot(re, im)) / wsum;
      // El armónico solo suma si la fundamental está: sin ella no hay latido.
      if (k === 1 && (amp * amp) / 2 / variance < P.PURITY_FUNDAMENTAL_MIN) return 0;
      narrowband += (amp * amp) / 2 / variance;
    }
    return clamp01(ramp(narrowband, P.PURITY_MIN, P.PURITY_GOOD));
  }

  private updateArtifactDiagnostics(hz: number, n: number, externalMotion: number, seal: number): void {
    // Movimiento rítmico del ancla.
    const start = (this.histHead - n + WINDOW) % WINDOW;
    const t0 = this.histTs[start];
    let reX = 0, imX = 0, reY = 0, imY = 0, sumW = 0;
    let varX = 0, varY = 0, meanX = 0, meanY = 0;
    for (let t = 0; t < n; t++) {
      const idx = (start + t) % WINDOW;
      meanX += this.histDx[idx]; meanY += this.histDy[idx];
    }
    meanX /= n; meanY /= n;
    for (let t = 0; t < n; t++) {
      const idx = (start + t) % WINDOW;
      const w = this.hannFull[t];
      const phase = 2 * Math.PI * hz * (this.histTs[idx] - t0);
      const c = Math.cos(phase), s = Math.sin(phase);
      const dx = this.histDx[idx] - meanX;
      const dy = this.histDy[idx] - meanY;
      reX += w * dx * c; imX -= w * dx * s;
      reY += w * dy * c; imY -= w * dy * s;
      sumW += w;
      varX += dx * dx; varY += dy * dy;
    }
    const motionAmp = sumW > 1e-9 ? (2 * Math.hypot(reX, imX) + 2 * Math.hypot(reY, imY)) / sumW : 0;
    const motionStd = Math.sqrt(varX / n) + Math.sqrt(varY / n);
    const motionRatio = motionAmp / (motionAmp + motionStd + 1e-9);
    this.motionCoherence = clamp01(ramp(motionAmp, P.MOTION_AMP_MIN, P.MOTION_AMP_GOOD) * ramp(motionRatio, P.MOTION_RATIO_MIN, P.MOTION_RATIO_GOOD));

    // Modulación de la línea base a la frecuencia cardíaca.
    const t0b = this.histTs[start];
    let dcRe = 0, dcIm = 0, dcW = 0;
    // Canal y amplitud de ESTA evaluación (no los de la anterior).
    const primary = this.factors.primary;
    for (let k = 0; k < N_TILES; k++) {
      const s = k * N_CH + primary;
      const a = this.tileAmp[k];
      if (a <= P.AMPLITUDE_MIN) continue;
      // Media ponderada de la línea base: es una OD absoluta (~2,6 en un verde
      // oscuro). Sin restarla, con cuadros irregulares la ventana no la cancela
      // y su fuga en `hz` superaba al pulso: el veto quedaba activo siempre.
      let meanDc = 0, meanW = 0;
      for (let t = 0; t < n; t++) {
        const idx = this.order[t] * N_SERIES + s;
        if (this.histValid[idx] === 0) continue;
        const w = this.hannFull[t];
        meanDc += w * this.histDc[idx];
        meanW += w;
      }
      if (meanW > 1e-9) meanDc /= meanW;
      let re = 0, im = 0, wsum = 0;
      for (let t = 0; t < n; t++) {
        const idx = this.order[t] * N_SERIES + s;
        if (this.histValid[idx] === 0) continue;
        const w = this.hannFull[t];
        const phase = 2 * Math.PI * hz * (this.histTs[this.order[t]] - t0b);
        const v = this.histDc[idx] - meanDc;
        re += w * v * Math.cos(phase);
        im -= w * v * Math.sin(phase);
        wsum += w;
      }
      if (wsum > 1e-9) {
        dcRe += (a * 2 * re) / wsum;
        dcIm += (a * 2 * im) / wsum;
        dcW += a;
      }
    }
    const dcAmp = dcW > 1e-9 ? Math.hypot(dcRe, dcIm) / dcW : 0;
    const acAmp = Math.max(1e-9, this.factors.amplitude);
    // El pasabajos de la línea base deja pasar una parte conocida del propio
    // pulso (mayor cuanto más lento el corazón). Solo cuenta como modulación de
    // presión lo que excede esa fuga esperada.
    const fHp = hz / P.HP_HZ, fLp = hz / P.LP_HZ, fDc = hz / P.DC_HZ;
    const acGain = (fHp / Math.sqrt(1 + fHp * fHp)) / Math.sqrt(1 + fLp * fLp);
    const dcGain = 1 / Math.sqrt(1 + fDc * fDc);
    const expectedLeak = acGain > 1e-6 ? dcGain / acGain : 0;
    const pressureRatio = Math.max(0, dcAmp / acAmp - expectedLeak);
    this.pressureCoherence = clamp01(
      ramp(pressureRatio, P.PRESSURE_RATIO_MIN, P.PRESSURE_RATIO_GOOD) *
        ramp(dcAmp, P.PRESSURE_MIN_OD, 4 * P.PRESSURE_MIN_OD),
    );

    // Flicker: solo con seal bajo.
    let bgSum = 0, bgCount = 0, coreSum = 0, coreCount = 0;
    const mid = Math.floor(GRID / 2);
    for (let k = 0; k < N_TILES; k++) {
      const tx = k % GRID, ty = Math.floor(k / GRID);
      const border = tx === 0 || ty === 0 || tx === GRID - 1 || ty === GRID - 1;
      if (border) { bgSum += this.tileAmp[k]; bgCount++; }
      if (tx >= mid - 1 && tx <= mid && ty >= mid - 1 && ty <= mid) { coreSum += this.tileAmp[k]; coreCount++; }
    }
    const bgAmp = bgCount > 0 ? bgSum / bgCount : 0;
    const coreAmp = coreCount > 0 ? coreSum / coreCount : 0;
    this.flickerRatio = coreAmp > 1e-9 ? bgAmp / coreAmp : 0;
    void externalMotion; void seal;
  }

  // ── Reconstrucción y guía ─────────────────────────────────────────────────
  private rebuildWeights(n: number): void {
    const primary = this.primary;
    for (let k = 0; k < N_TILES; k++) {
      let sum = 0, sum2 = 0, count = 0;
      for (let t = 0; t < n; t++) {
        const idx = this.order[t] * N_SERIES + k * N_CH + primary;
        if (this.histValid[idx] === 0) continue;
        const v = this.histAc[idx];
        sum += v; sum2 += v * v; count++;
      }
      const mean = count > 0 ? sum / count : 0;
      const variance = count > 0 ? Math.max(0, sum2 / count - mean * mean) : 0;
      this.tileSigma[k] = Math.sqrt(variance);
    }
    let sumW = 0;
    for (let k = 0; k < N_TILES; k++) {
      const a = this.tileAmp[k];
      if (a <= P.AMPLITUDE_MIN) { this.weightScratch[k] = 0; continue; }
      const inPhase = Math.max(0, Math.cos(this.tilePhaseRes[k]));
      const denom = Math.max(this.tileSigma[k] * this.tileSigma[k], P.SIGMA_FLOOR);
      const w = (a * inPhase) / denom;
      this.weightScratch[k] = Number.isFinite(w) ? w : 0;
      sumW += this.weightScratch[k];
    }
    if (sumW <= 1e-12) { this.weightsOut.fill(0); return; }
    const positives = this.positiveWeightScratch;
    let positiveCount = 0;
    for (let k = 0; k < N_TILES; k++) {
      if (this.weightScratch[k] > 0) positives[positiveCount++] = this.weightScratch[k];
    }
    positives.fill(Infinity, positiveCount);
    positives.sort();
    const median = positiveCount > 0 ? positives[positiveCount >> 1] : 0;
    const cap = median > 0 ? median * P.WEIGHT_CAP_RATIO : Infinity;
    let norm = 0;
    for (let k = 0; k < N_TILES; k++) {
      const w = Math.min(this.weightScratch[k], cap);
      this.weightsOut[k] = w;
      norm += w;
    }
    if (norm > 1e-12) {
      for (let k = 0; k < N_TILES; k++) this.weightsOut[k] /= norm;
    } else {
      this.weightsOut.fill(0);
    }
  }

  private reconstruct(): number {
    if (this.evidence < P.PROOF_PROBE) return 0;
    const primary = this.primary;
    let num = 0, den = 0;
    for (let k = 0; k < N_TILES; k++) {
      const w = this.weightsOut[k];
      if (w <= 0) continue;
      if (this.valid[k * N_CH + primary] === 0) continue;
      num += w * this.lp[k * N_CH + primary];
      den += w;
    }
    if (den <= 1e-12) return 0;
    const gain = this.filterGain();
    return gain > 0 ? (num / den) / gain : 0;
  }

  private filterGain(): number {
    if (this.rateHz <= 0) return 1;
    const hp = this.rateHz / P.HP_HZ;
    const lp = this.rateHz / P.LP_HZ;
    const gain = hp / Math.sqrt(1 + hp * hp) / Math.sqrt(1 + lp * lp);
    return Math.min(1, Math.max(0.5, gain));
  }

  private updateGuidance(): void {
    const aMax = this.amplitude;
    if (aMax < P.AMPLITUDE_MIN) {
      this.guidanceOut.dx = 0; this.guidanceOut.dy = 0; this.guidanceOut.cover = this.tissueContrast; this.guidanceOut.confidence = 0;
      return;
    }
    let sum = 0, cx = 0, cy = 0;
    for (let k = 0; k < N_TILES; k++) {
      const a = this.tileAmp[k];
      if (a < 0.25 * aMax) continue;
      sum += a; cx += a * this.tileX[k]; cy += a * this.tileY[k];
    }
    if (sum <= 1e-9) {
      this.guidanceOut.dx = 0; this.guidanceOut.dy = 0; this.guidanceOut.cover = this.tissueContrast; this.guidanceOut.confidence = 0;
      return;
    }
    cx /= sum; cy /= sum;
    this.guidanceOut.dx = Math.max(-1, Math.min(1, -cx * 2));
    this.guidanceOut.dy = Math.max(-1, Math.min(1, -cy * 2));
    this.guidanceOut.cover = this.tissueContrast;
    this.guidanceOut.confidence = clamp01(this.evidence * this.registrationQuality);
  }

  private refineFrequency(bestIdx: number): number {
    const step = P.CARRIER_STEP_HZ;
    if (bestIdx <= 0 || bestIdx >= this.carrierCount - 1) return this.carrierHz[bestIdx];
    const p0 = this.carrierPower[bestIdx - 1];
    const p1 = this.carrierPower[bestIdx];
    const p2 = this.carrierPower[bestIdx + 1];
    const denom = p0 - 2 * p1 + p2;
    if (Math.abs(denom) < 1e-18) return this.carrierHz[bestIdx];
    const delta = (0.5 * (p0 - p2)) / denom;
    const refined = this.carrierHz[bestIdx] + Math.max(-0.5, Math.min(0.5, delta)) * step;
    return Math.min(P.RATE_MAX_HZ, Math.max(P.RATE_MIN_HZ, refined));
  }

  private updateFrequency(measuredHz: number, score: number, tsMs: number): void {
    if (!Number.isFinite(measuredHz) || measuredHz <= 0) return;
    const prev = this.rateHz;
    if (prev <= 0 || tsMs - this.lastFreqTs > P.FREQ_HOLD_MS) {
      this.rateHz = measuredHz;
    } else if (Math.abs(measuredHz - prev) > P.FREQ_JUMP_HZ) {
      if (score >= P.PROOF_ENTER) this.rateHz = measuredHz;
    } else {
      const alpha = P.FREQ_SMOOTH_ALPHA * clamp01(0.5 + score);
      this.rateHz = prev + alpha * (measuredHz - prev);
    }
    this.rateHz = Math.min(P.RATE_MAX_HZ, Math.max(P.RATE_MIN_HZ, this.rateHz));
    this.lastFreq = this.rateHz;
    this.lastFreqTs = tsMs;
    // Refine using parabolic interpolation on the bank (best candidate index).
    // Find best index.
    let bestI = 0, bestP = -1;
    for (let i = 0; i < this.carrierCount; i++) {
      if (this.carrierPower[i] > bestP) { bestP = this.carrierPower[i]; bestI = i; }
    }
    const refined = this.refineFrequency(bestI);
    if (refined > 0) {
      const blend = 0.5;
      this.rateHz = this.rateHz * (1 - blend) + refined * blend;
      this.rateHz = Math.min(P.RATE_MAX_HZ, Math.max(P.RATE_MIN_HZ, this.rateHz));
    }
  }

  private updateState(evidence: number, tissue: number, artifact: number, settling: boolean, dtMs: number): void {
    const calm = clamp01(artifact);
    const photometric = settling ? 0 : 1;
    this.hmmFeature[0] = clamp01(tissue);
    this.hmmFeature[1] = clamp01(evidence);
    this.hmmFeature[2] = calm;
    this.hmmFeature[3] = photometric;

    const current = HMM_STATES.indexOf(this.state);
    for (let s = 0; s < HMM_STATES.length; s++) {
      let prior = 0;
      for (let p = 0; p < HMM_STATES.length; p++) prior += this.hmmPosterior[p] * HMM_TRANSITION[p][s];
      this.hmmPrior[s] = prior;
    }
    if (this.hmmPosterior.reduce((a, b) => a + b, 0) <= 0) this.hmmPrior[current] = 1;
    let total = 0, best = 0, bestIdx = current;
    for (let s = 0; s < HMM_STATES.length; s++) {
      const params = HMM_PARAMS[s];
      let ll = 0;
      for (let f = 0; f < 4; f++) {
        const d = (this.hmmFeature[f] - params.mean[f]) / params.sigma[f];
        ll += d * d;
      }
      const post = this.hmmPrior[s] * Math.exp(-0.5 * ll);
      this.hmmPosterior[s] = post;
      total += post;
      if (post > best) { best = post; bestIdx = s; }
    }
    if (total > 1e-300) {
      for (let s = 0; s < HMM_STATES.length; s++) this.hmmPosterior[s] /= total;
    } else {
      this.hmmPosterior.fill(0); this.hmmPosterior[current] = 1; bestIdx = current;
    }

    let next = HMM_STATES[bestIdx];
    this.stateDwellMs += dtMs;

    if (this.state === 'TRACKING' && next !== 'TRACKING' && next !== 'RELEASED' && this.stateDwellMs < P.TRACKING_DWELL_MS) {
      next = 'TRACKING';
    }
    if (tissue < P.RELEASE_TISSUE && evidence < P.PROOF_PROBE) {
      this.releasedSinceMs += dtMs;
      if (this.releasedSinceMs >= P.RELEASE_MS) next = 'RELEASED';
    } else {
      this.releasedSinceMs = 0;
    }
    if (this.state === 'TRACKING' && evidence < P.PROOF_EXIT) {
      this.degradedSinceMs += dtMs;
      if (this.degradedSinceMs >= P.EXIT_MS) next = 'DEGRADED';
    } else {
      this.degradedSinceMs = 0;
    }
    if (next === 'TRACKING' && (evidence < P.PROOF_ENTER || tissue < P.TISSUE_MIN)) {
      next = 'LOCKING';
    }

    if (next !== this.state) {
      this.state = next;
      this.stateSinceMs = 0;
      this.stateDwellMs = 0;
      if (next === 'TRACKING') this.trackingSinceMs = 0;
    } else {
      this.stateSinceMs += dtMs;
      if (next === 'TRACKING') this.trackingSinceMs += dtMs;
    }
  }

  private explain(): string {
    if (this.state === 'TRACKING') return 'LOCKED';
    if (this.state === 'DEGRADED') return 'DEGRADED';
    if (this.state === 'RELEASED') return 'RELEASED';
    if (this.state === 'SEEKING') return 'NO_TISSUE';
    if (this.state === 'COVERING') return 'INSUFFICIENT_TISSUE';
    if (this.state === 'SETTLING') return 'PHOTOMETRIC_SETTLING';
    const factors: Array<[number, string]> = [
      [this.phaseCoherence, 'PHASE_INCOHERENT'],
      [this.amplitudeCoherence, 'DIFFUSE_AMPLITUDE'],
      [this.chromaCoherence, 'CHROMA_INCONSISTENT'],
      [this.timeCoherence, 'PHASE_UNSTABLE'],
      [this.purity, 'BROADBAND_ARTIFACT'],
      [this.tissueContrast, 'INSUFFICIENT_TISSUE'],
      [this.artifactRejection, 'ARTIFACT'],
    ];
    let weakest = factors[0];
    for (const f of factors) if (f[0] < weakest[0]) weakest = f;
    return weakest[1];
  }

  private snapshot(tsMs: number, settling: boolean): CardiacModeReading {
    const proven = this.state === 'TRACKING';
    const pulse = proven ? this.recon : 0;
    return {
      state: this.state,
      proven,
      evidence: this.evidence,
      pulse,
      pulseScaled: pulse * P.OUTPUT_GAIN,
      phaseCoherence: this.phaseCoherence,
      amplitudeCoherence: this.amplitudeCoherence,
      chromaCoherence: this.chromaCoherence,
      timeCoherence: this.timeCoherence,
      purity: this.purity,
      tissueContrast: this.tissueContrast,
      artifactRejection: this.artifactRejection,
      rateHz: this.rateHz,
      amplitude: this.amplitude,
      snr: this.snr,
      activeTiles: this.activeTiles,
      tissueFraction: this.tissueFraction,
      registrationQuality: this.registrationQuality,
      motionCoherence: this.motionCoherence,
      pressureCoherence: this.pressureCoherence,
      flickerRatio: this.flickerRatio,
      phaseGradient: { x: this.gx, y: this.gy },
      reason: this.reason,
      settling: settling || tsMs < this.blankUntil,
      sustainedMs: this.trackingSinceMs,
      guidance: this.guidanceOut,
      tileWeights: this.weightsOut,
    };
  }
}
