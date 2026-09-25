/**
 * POS POR VENTANAS CON OVERLAP-ADD EN STREAMING (modo frontal / rPPG).
 *
 * Implementa el algoritmo canónico de Wang et al., IEEE TBME 2017
 * ("Algorithmic Principles of Remote PPG", Algoritmo 1):
 *   1. Normalización temporal por MEDIA DE VENTANA: Cn = C(m:n)/mean(C(m:n)).
 *   2. Proyección al plano ortogonal a piel: S1 = G−B, S2 = G+B−2R.
 *   3. Tuning por ventana: h = S1 + (σ(S1)/σ(S2))·S2, con h de media cero.
 *   4. Overlap-add de los segmentos con solape L−1 (la ventana desliza 1 frame).
 *
 * Adaptación causal para tiempo real (documentada, sin atajos ocultos):
 * el OLA offline emite cada muestra tras L contribuciones (retardo L−1, que
 * rompería el borde vivo de detección). Aquí la salida en vivo `instant` es
 * la muestra más nueva del segmento actual (cero-mean, α por ventana: latencia
 * cero añadida) y el acumulador OLA canónico corre en paralelo: su valor
 * totalmente convergido (`ola`) alimenta el chequeo de coherencia y el
 * diagnóstico, y los tests demuestran su equivalencia exacta con el offline.
 *
 * Estandarización de color/tono de piel (sin ramas por tono, sin constantes
 * Fitzpatrick): la normalización por ventana elimina el nivel DC absoluto,
 * de modo que el tono absoluto desaparece de la ecuación — el plano POS es
 * ortogonal a la dirección de tono normalizada (Wang §IV). El clamp es
 * relativo (±CLAMP_SIGMA·σ de ventana, no un 0.06 fijo que asfixia pulsos de
 * baja amplitud en pieles oscuras) y la confianza usa pulsatilidad RELATIVA
 * (σ/DC, independiente del tono): DC bajo ⇒ confianza baja, nunca valores
 * inventados. Literatura: Dasari et al. 2021 (MAE 5.2→14.1 bpm en V-VI para
 * crominancia), Bondarenko et al. 2025, FDA 2024, JMIR 2024.
 *
 * Complejidad: O(L) por frame (L ≤ 64), memoria O(L). Cero allocs en hot-path
 * (scratch reutilizado).
 */

import { clamp } from '../../utils/math';

export interface WindowedPosConfig {
  /** Segundos por ventana (canónico: 1.6 s cubre [40,240] bpm). */
  readonly windowSeconds?: number;
  /** Límites de la ventana en muestras. */
  readonly minWindow?: number;
  readonly maxWindow?: number;
  /** Clamp relativo en sigmas de ventana (protección anti-outliers). */
  readonly clampSigma?: number;
}

export interface WindowedPosSample {
  /** Muestra en vivo (cero-mean, α por ventana). Latencia cero añadida. */
  readonly instant: number;
  /**
   * Valor OLA canónico totalmente convergido para t0 = n−L+1: SUMA de las L
   * contribuciones (Alg. 1: `H(m:n) += h−μ(h)`), escala ~L×instant. Retardo
   * L−1: referencia de diagnóstico/coherencia, no camino en vivo.
   */
  readonly ola: number;
  /** Tuning α = σ(S1)/σ(S2) de la ventana actual. */
  readonly alpha: number;
  /** Confianza [0..1] (pulsatilidad relativa + estabilidad de α). */
  readonly confidence: number;
  /** Nivel DC medio de la ventana (diagnóstico, tono/iluminación). */
  readonly dcLevel: number;
  /** true cuando la ventana está llena (antes: sin salida, sin fabricar). */
  readonly warm: boolean;
}

const DEFAULTS = {
  windowSeconds: 1.6,
  minWindow: 24,
  maxWindow: 64,
  clampSigma: 4,
} as const;

/** Piso de σ(S2) antes de congelar α (evita división por cero en plano). */
const ALPHA_EPS = 1e-12;
/** Rango de rampa de confianza sobre pulsatilidad relativa (inclusivo). */
const PULSATILITY_LO = 0.0002;
const PULSATILITY_REF = 0.002;
/**
 * Piso de DC absoluto (unidades crudas 0–255) bajo el cual el sensor está
 * hambriento de luz sea cual sea el tono: la división Cn = C/media amplifica
 * ruido sin límite. Piel oscura en buena luz (DC≫30) no se ve afectada:
 * el factor solo degrada en penumbra real, nunca por tono.
 */
const DC_FLOOR = 6;
const DC_REF = 30;

export class WindowedPosOla {
  private readonly windowSeconds: number;
  private readonly minWindow: number;
  private readonly maxWindow: number;
  private readonly clampSigma: number;

  private sampleRate = 30;
  private windowLen = 48;

  private readonly rRing: Float64Array;
  private readonly gRing: Float64Array;
  private readonly bRing: Float64Array;
  /** Acumulador OLA canónico (SUMA, no media: `H += h`). */
  private readonly olaAcc: Float64Array;
  private readonly s1: Float64Array;
  private readonly s2: Float64Array;
  private readonly hseg: Float64Array;
  private head = 0;
  private count = 0;
  private frameIndex = 0;

  private lastAlpha = 1;
  private alphaEmaDelta = 0;
  /**
   * Escala de clamp rezagada (EMA de σ_h de ventanas PASADAS): un spike de la
   * ventana actual no puede inflar su propio umbral (protección circular).
   * 0 = sin historial (bootstrap con la σ actual, exposición de 1 ventana).
   */
  private scaleEma = 0;

  constructor(config: WindowedPosConfig = {}) {
    this.windowSeconds = config.windowSeconds ?? DEFAULTS.windowSeconds;
    this.minWindow = config.minWindow ?? DEFAULTS.minWindow;
    this.maxWindow = config.maxWindow ?? DEFAULTS.maxWindow;
    this.clampSigma = config.clampSigma ?? DEFAULTS.clampSigma;
    const cap = this.maxWindow;
    this.rRing = new Float64Array(cap);
    this.gRing = new Float64Array(cap);
    this.bRing = new Float64Array(cap);
    this.olaAcc = new Float64Array(cap);
    this.s1 = new Float64Array(cap);
    this.s2 = new Float64Array(cap);
    this.hseg = new Float64Array(cap);
    this.retuneWindow();
  }

  /** Longitud de ventana activa (muestras). */
  get windowLength(): number {
    return this.windowLen;
  }

  /** Último α aplicado (diagnóstico). */
  get alpha(): number {
    return this.lastAlpha;
  }

  setSampleRate(fps: number): void {
    const fs = Number.isFinite(fps) && fps > 0 ? fps : 30;
    if (Math.abs(fs - this.sampleRate) < 1e-9) return;
    this.sampleRate = fs;
    this.retuneWindow();
  }

  reset(): void {
    this.rRing.fill(0);
    this.gRing.fill(0);
    this.bRing.fill(0);
    this.olaAcc.fill(0);
    this.head = 0;
    this.count = 0;
    this.frameIndex = 0;
    this.lastAlpha = 1;
    this.alphaEmaDelta = 0;
    this.scaleEma = 0;
  }

  private retuneWindow(): void {
    const L = clamp(
      Math.round(this.windowSeconds * this.sampleRate),
      this.minWindow,
      this.maxWindow,
    );
    // Histéresis (|ΔL| ≥ 4): el fps estimado fluctúa ±1–2 y cada re-sintonía
    // descarta 1.6 s de ventana (re-warmups perpetuos). ±3 muestras sobre
    // 1.6 s no comprometen el ciclo cardíaco mínimo cubierto.
    const fresh = this.count === 0 && this.frameIndex === 0;
    if (L !== this.windowLen && (fresh || Math.abs(L - this.windowLen) >= 4)) {
      this.windowLen = L;
      // Reinicio de ventana: los índices circulares dependen de L y mezclar
      // bases temporales distintas corrompería el orden cronológico. Se
      // descarta la ventana parcial en curso (transitorio documentado, igual
      // que los resets de filtros ante cambio de fps); el OLA también.
      this.head = 0;
      this.count = 0;
      this.olaAcc.fill(0);
    }
  }

  /**
   * Ingiere una muestra RGB espacialmente promediada (frames reales).
   * Devuelve null hasta completar la primera ventana: sin salida parcial
   * fabricada. O(L) con L ≤ 64.
   */
  pushSample(r: number, g: number, b: number): WindowedPosSample | null {
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      return null;
    }
    const L = this.windowLen;
    this.rRing[this.head] = r;
    this.gRing[this.head] = g;
    this.bRing[this.head] = b;
    this.head = (this.head + 1) % L;
    if (this.count < L) this.count += 1;
    const n = this.frameIndex;
    this.frameIndex += 1;
    if (this.count < L) return null;

    // 1. Medias de ventana (normalización temporal canónica).
    let mr = 0;
    let mg = 0;
    let mb = 0;
    for (let i = 0; i < L; i++) {
      mr += this.rRing[i]!;
      mg += this.gRing[i]!;
      mb += this.bRing[i]!;
    }
    mr /= L;
    mg /= L;
    mb /= L;
    const dcLevel = (mr + mg + mb) / 3;
    if (!(mr > 0) || !(mg > 0) || !(mb > 0)) return null;

    // 2. Proyección S1 = Gn−Bn, S2 = Gn+Bn−2Rn (orden cronológico).
    const tail = (this.head - L + L) % L;
    for (let i = 0; i < L; i++) {
      const idx = (tail + i) % L;
      const cn0 = this.rRing[idx]! / mr;
      const cn1 = this.gRing[idx]! / mg;
      const cn2 = this.bRing[idx]! / mb;
      this.s1[i] = cn1 - cn2;
      this.s2[i] = cn1 + cn2 - 2 * cn0;
    }

    // 3. Tuning α = σ(S1)/σ(S2) por ventana (con guarda anti-degeneración).
    let m1 = 0;
    let m2 = 0;
    for (let i = 0; i < L; i++) {
      m1 += this.s1[i]!;
      m2 += this.s2[i]!;
    }
    m1 /= L;
    m2 /= L;
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < L; i++) {
      const d1 = this.s1[i]! - m1;
      const d2 = this.s2[i]! - m2;
      v1 += d1 * d1;
      v2 += d2 * d2;
    }
    const sd1 = Math.sqrt(v1 / L);
    const sd2 = Math.sqrt(v2 / L);
    let alpha = this.lastAlpha;
    let alphaHeld = true;
    if (sd2 > ALPHA_EPS) {
      alpha = sd1 / sd2;
      alphaHeld = false;
    }
    if (!Number.isFinite(alpha) || alpha <= 0) {
      alpha = this.lastAlpha;
      alphaHeld = true;
    }
    const alphaDelta = Math.abs(alpha - this.lastAlpha) / (this.lastAlpha + 1e-9);
    this.alphaEmaDelta += (alphaDelta - this.alphaEmaDelta) * 0.2;
    this.lastAlpha = alpha;

    // 4. Segmento h de media cero + clamp relativo (anti-outliers de movimiento).
    let mh = 0;
    for (let i = 0; i < L; i++) {
      this.hseg[i] = this.s1[i]! + alpha * this.s2[i]!;
      mh += this.hseg[i]!;
    }
    mh /= L;
    let vh = 0;
    for (let i = 0; i < L; i++) {
      const d = this.hseg[i]! - mh;
      vh += d * d;
    }
    const sdH = Math.sqrt(vh / L);
    // Clamp con escala REZAGADA (ventanas pasadas): el outlier actual no
    // infla su propio umbral. Inicialización directa con la primera σ (un EMA
    // que arrancara en 0 recortaría señal real durante ~30 ventanas).
    if (!(this.scaleEma > 0)) this.scaleEma = sdH;
    const clampBase = this.scaleEma;
    this.scaleEma += (sdH - this.scaleEma) * 0.1;
    const clampMax = Math.max(this.clampSigma * clampBase, 1e-9);
    for (let i = 0; i < L; i++) {
      this.hseg[i] = clamp(this.hseg[i]! - mh, -clampMax, clampMax);
    }

    // 5. Overlap-add canónico: H(t) += h_i para la ventana [n−L+1, n].
    // SUMA (no media), idéntica al offline: la ranura de t0 queda completa
    // con L contribuciones justo al procesar la ventana que termina en
    // t0+L−1; se emite y se libera para su reutilización futura.
    const t0 = n - L + 1;
    for (let i = 0; i < L; i++) {
      const slot = (((t0 + i) % L) + L) % L;
      this.olaAcc[slot]! += this.hseg[i]!;
    }
    const olaSlot = (((t0 % L) + L) % L);
    const ola = this.olaAcc[olaSlot]!;
    this.olaAcc[olaSlot] = 0;

    const instant = this.hseg[L - 1]!;

    // 6. Confianza: pulsatilidad RELATIVA con rampa inclusiva × estabilidad
    // de α (×0.5 si α congelada) × factor DC absoluto (penumbra real).
    const relPuls = sdH;
    const pulsConf = clamp((relPuls - PULSATILITY_LO) / (PULSATILITY_REF - PULSATILITY_LO), 0, 1);
    const alphaStability = clamp(1 - this.alphaEmaDelta * 2, 0, 1);
    const dcConf = clamp((dcLevel - DC_FLOOR) / (DC_REF - DC_FLOOR), 0, 1);
    const confidence = clamp(pulsConf * (0.5 + 0.5 * alphaStability) * (alphaHeld ? 0.5 : 1) * dcConf, 0, 1);

    return { instant, ola, alpha, confidence, dcLevel, warm: true };
  }
}
