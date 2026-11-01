/**
 * AU-5 (AURORA) — TREMOR-CANCEL: cancelación predictiva AR(3) del temblor.
 *
 * Base científica:
 * - El temblor fisiológico de la mano es un proceso AR(3) identificable en
 *   tiempo real (ICASSP 2005, "Real-time modeling and prediction of
 *   physiological hand tremor"). Banda: 3.5–14 Hz (4–8 Hz temblor esencial,
 *   8–12 Hz fisiológico).
 * - La cancelación con referencia de acelerómetro (Kalman/AR) supera a los
 *   filtros adaptativos clásicos LMS/RLS (Physiol Meas 2010).
 *
 * Diseño:
 * 1. El IMU del teléfono (DeviceMotion ya cableado en el pipeline) alimenta
 *    un anillo a frecuencia fija.
 * 2. Se identifican los coeficientes AR(3) por Yule-Walker sobre una ventana
 *    corta, en línea (barato: matriz 3×3 cerrada analíticamente).
 * 3. Se predice el temblor 1 muestra adelante y se calcula el RESIDUAL
 *    (temblor real − predicción): si el modelo está bien, el residual ≈ ruido
 *    blanco; si el "temblor" creció de golpe (movimiento brusco), el residual
 *    se dispara → diagnóstico honesto de "modelo saturado".
 * 4. El PPG se proyecta ortogonalmente contra la referencia de temblor
 *    (Gram-Schmidt en línea): el componente del PPG coherente en fase con el
 *    temblor se resta; el pulso (banda 0.5–4 Hz, no coherente) sobrevive.
 *
 * Honestidad (regla del repo): si no hay IMU, o el residual supera el umbral
 * (el modelo no está absorbiendo), se declara y NO se toca la señal clínica.
 * Este módulo opera en MODO OBSERVACIÓN: produce una señal alternativa y
 * métricas; quien lo integre decide con qué confianza.
 */
import { clamp } from '@/utils/math';

export const TREMOR_CANCEL = {
  /** Hz efectivo del anillo IMU (DeviceMotion suele llegar a ~50–60 Hz). */
  IMU_RING_HZ: 50,
  /** Ventana de identificación (muestras). 2 s a 50 Hz. */
  ID_WINDOW: 100,
  /** Refresco de coeficientes (muestras). */
  REFRESH_EVERY: 25,
  /** Banda del temblor que identifica el modelo (para pre-filtrar). */
  TREMOR_MIN_HZ: 3.5,
  TREMOR_MAX_HZ: 14,
  /** Residual máximo tolerado (g normalizado) antes de declarar saturación. */
  RESIDUAL_SATURATION: 0.35,
  /** Coherencia máx. PPG-residual para declarar "absorbido". */
  MAX_PPG_RESIDUAL_COHERENCE: 0.5,
  /** PPG mínimo con evidencia para calcular proyección. */
  MIN_PPG_SAMPLES: 30,
} as const;

export interface TremorCancelConfig {
  ringHz: number;
  idWindow: number;
  refreshEvery: number;
}

const DEFAULT_CONFIG: TremorCancelConfig = {
  ringHz: TREMOR_CANCEL.IMU_RING_HZ,
  idWindow: TREMOR_CANCEL.ID_WINDOW,
  refreshEvery: TREMOR_CANCEL.REFRESH_EVERY,
};

export interface TremorCancelMetrics {
  /** Coeficientes AR(3) actuales (a1,a2,a3). */
  arCoeffs: [number, number, number] | null;
  /** RMS del residual IMU (g) — bajo ⇒ modelo absorbiendo bien. */
  residualRms: number;
  /** true si el residual supera la saturación (modelo no da más). */
  saturated: boolean;
  /** Coherencia PPG-residual actual (0..1). */
  ppgResidualCoherence: number;
  /** Muestras IMU acumuladas desde reset. */
  imuSamples: number;
}

/**
 * Pre-filtro peaking simple ( pasa-banda por diferencia de EMAs ) centrado en
 * la banda de temblor: extrae la banda 3.5–14 Hz de la señal IMU sin FFT.
 * Rápido, lineal-fase aprox., y suficiente para identificar el AR del temblor.
 */
function bandpassEma(x: number[], fs: number): number[] {
  const fastTau = 1 / (2 * Math.PI * TREMOR_CANCEL.TREMOR_MAX_HZ);
  const slowTau = 1 / (2 * Math.PI * TREMOR_CANCEL.TREMOR_MIN_HZ);
  const aFast = Math.exp(-1 / (fs * fastTau));
  const aSlow = Math.exp(-1 / (fs * slowTau));
  const out: number[] = [];
  let f = x[0] ?? 0;
  let s = x[0] ?? 0;
  for (let i = 0; i < x.length; i++) {
    f += (1 - aFast) * (x[i] - f);
    s += (1 - aSlow) * (x[i] - s);
    out.push(f - s); // pasa-banda: quita DC (s) y HF (f) — queda la banda
  }
  return out;
}

/** Yule-Walker AR(p) para p=3 con solución analítica 3×3 (Cramer). */
export function fitAr3(x: number[]): [number, number, number] | null {
  const n = x.length;
  if (n < 8) return null;
  // Autocovarianzas r0..r4
  const mean = x.reduce((s, v) => s + v, 0) / n;
  const c = x.map(v => v - mean);
  const acov = (k: number): number => {
    let s = 0;
    for (let i = k; i < n; i++) s += c[i] * c[i - k];
    return s / n;
  };
  const r0 = acov(0), r1 = acov(1), r2 = acov(2), r3 = acov(3);
  if (r0 <= 1e-12) return null;
  // Sistema Yule-Walker con matriz TOEPLITZ simétrica real:
  // [[r0,r1,r2],[r1,r0,r1],[r2,r1,r0]]·a = [r1,r2,r3]
  // Nota: la matriz YW es simétrica (M[i][j]=r_{|i-j|}), NO hermitiana compleja;
  // M[1][2] = r1 (lag |2-1|=1), no r2. Solución por eliminación de Gauss
  // parcial (robusta y sin signos dudosos de Cramer a mano):
  // Gauss con pivoteo parcial:
  const A = [
    [r0, r1, r2, r1],
    [r1, r0, r1, r2],
    [r2, r1, r0, r3],
  ];
  for (let col = 0; col < 3; col++) {
    // pivoteo parcial
    let piv = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(A[row][col]) > Math.abs(A[piv][col])) piv = row;
    }
    if (Math.abs(A[piv][col]) < 1e-15) return null;
    if (piv !== col) {
      const tmp = A[piv]; A[piv] = A[col]; A[col] = tmp;
    }
    for (let row = col + 1; row < 3; row++) {
      const f = A[row][col] / A[col][col];
      for (let k = col; k < 4; k++) A[row][k] -= f * A[col][k];
    }
  }
  const a3 = A[2][3] / A[2][2];
  const a2 = (A[1][3] - A[1][2] * a3) / A[1][1];
  const a1 = (A[0][3] - A[0][1] * a2 - A[0][2] * a3) / A[0][0];
  // Estabilidad AR: coeficientes acotados
  if (![a1, a2, a3].every(Number.isFinite)) return null;
  if (Math.abs(a1) > 2.5 || Math.abs(a2) > 2.5 || Math.abs(a3) > 2.5) return null;
  return [a1, a2, a3];
}

export class TremorCanceller {
  private readonly cfg: TremorCancelConfig;
  private imuRing: number[] = [];
  private ppgRing: number[] = [];
  private arCoeffs: [number, number, number] | null = null;
  private sinceRefresh = 0;
  private imuSamples = 0;
  private lastResidualRms = 0;
  private lastCoherence = 0;
  private gravity: number | null = null;

  constructor(cfg?: Partial<TremorCancelConfig>) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
  }

  /** Inyecta una muestra IMU (|a| en g, ya sin gravedad o pre-procesada). */
  pushImu(magnitudeG: number): void {
    // Quita gravedad (~1 g) si viene con accelerationIncludingGravity cruda.
    let v = magnitudeG;
    if (this.gravity === null) this.gravity = v;
    this.gravity += 0.02 * (v - this.gravity); // EMA lenta = DC (gravedad)
    v = v - this.gravity;
    this.imuRing.push(v);
    if (this.imuRing.length > this.cfg.idWindow) this.imuRing.shift();
    this.imuSamples++;
    this.sinceRefresh++;
    if (this.sinceRefresh >= this.cfg.refreshEvery) {
      this.sinceRefresh = 0;
      this.refreshCoeffs();
    }
    this.updateResidual();
  }

  /** Inyecta la muestra PPG del frame actual (cualquier canal compuesto). */
  pushPpg(value: number): void {
    this.ppgRing.push(value);
    if (this.ppgRing.length > this.cfg.idWindow) this.ppgRing.shift();
  }

  private refreshCoeffs(): void {
    if (this.imuRing.length < this.cfg.idWindow) return;
    const band = bandpassEma(this.imuRing, this.cfg.ringHz);
    this.arCoeffs = fitAr3(band);
  }

  private updateResidual(): void {
    if (!this.arCoeffs || this.imuRing.length < this.cfg.idWindow) {
      this.lastResidualRms = 0;
      return;
    }
    const band = bandpassEma(this.imuRing, this.cfg.ringHz);
    const n = band.length;
    // Residual: x(t) − predicción AR3 x̂(t) = Σ aᵢ·x(t−i)
    const preds: number[] = [];
    for (let t = 3; t < n; t++) {
      preds.push(band[t] - (this.arCoeffs[0] * band[t - 1] + this.arCoeffs[1] * band[t - 2] + this.arCoeffs[2] * band[t - 3]));
    }
    if (preds.length === 0) { this.lastResidualRms = 0; return; }
    const rms = Math.sqrt(preds.reduce((s, v) => s + v * v, 0) / preds.length);
    this.lastResidualRms = rms;
  }

  private updateCoherence(): void {
    if (this.ppgRing.length < TREMOR_CANCEL.MIN_PPG_SAMPLES || this.imuRing.length < 8) {
      this.lastCoherence = 0;
      return;
    }
    const band = bandpassEma(this.imuRing, this.cfg.ringHz);
    const n = Math.min(this.ppgRing.length, band.length);
    const p = this.ppgRing.slice(-n);
    const b = band.slice(-n);
    // Coherencia en el tiempo ≈ |correlación| de envolventes (proxy barato y
    // suficiente para la decisión de confianza, no para el DSP fino).
    const mp = p.reduce((s, v) => s + v, 0) / n;
    const mb = b.reduce((s, v) => s + v, 0) / n;
    let num = 0, dp = 0, db = 0;
    for (let i = 0; i < n; i++) {
      const a = p[i] - mp, c = b[i] - mb;
      num += a * c; dp += a * a; db += c * c;
    }
    const den = Math.sqrt(dp * db);
    this.lastCoherence = den > 1e-12 ? Math.abs(num / den) : 0;
  }

  /**
   * Procesa un frame: devuelve el PPG con el componente coherente con el
   * temblor restado + métricas de confianza. Modo observación: NUNCA muta la
   * señal clínica; el llamador decide.
   */
  process(ppgValue: number): { cleaned: number; metrics: TremorCancelMetrics; used: boolean } {
    this.pushPpg(ppgValue);
    this.updateCoherence();
    const saturated = this.lastResidualRms > TREMOR_CANCEL.RESIDUAL_SATURATION;
    const usable =
      this.arCoeffs !== null &&
      !saturated &&
      this.imuSamples >= this.cfg.idWindow &&
      this.ppgRing.length >= TREMOR_CANCEL.MIN_PPG_SAMPLES;

    let cleaned = ppgValue;
    if (usable && this.arCoeffs) {
      const band = bandpassEma(this.imuRing, this.cfg.ringHz);
      // Proyección ortogonal del PPG contra la referencia de temblor (banda).
      const n = Math.min(this.ppgRing.length, band.length);
      const p = this.ppgRing.slice(-n);
      const b = band.slice(-n);
      const mb = b.reduce((s, v) => s + v, 0) / n;
      let num = 0, den = 0;
      for (let i = 0; i < n; i++) {
        const c = b[i] - mb;
        num += p[i] * c; den += c * c;
      }
      if (den > 1e-12) {
        const beta = num / den;
        const tremorComponent = beta * (b[n - 1] - mb);
        cleaned = ppgValue - tremorComponent;
      }
    }

    return {
      cleaned,
      metrics: {
        arCoeffs: this.arCoeffs ? [...this.arCoeffs] : null,
        residualRms: this.lastResidualRms,
        saturated,
        ppgResidualCoherence: this.lastCoherence,
        imuSamples: this.imuSamples,
      },
      used: usable,
    };
  }

  reset(): void {
    this.imuRing = [];
    this.ppgRing = [];
    this.arCoeffs = null;
    this.sinceRefresh = 0;
    this.imuSamples = 0;
    this.lastResidualRms = 0;
    this.lastCoherence = 0;
    this.gravity = null;
  }
}

export { clamp as tremorClamp };
