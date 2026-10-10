/**
 * CIFA — Correlated Intelligent Facial Analysis (v1).
 *
 * Método de correlación de imágenes + análisis inteligente para rPPG frontal.
 * Trabaja SOBRE el pipeline existente (segmentación de piel + POS por ventanas
 * de Wang et al. IEEE TBME 2017): no lo sustituye, lo gobierna con dos
 * evidencias independientes de movimiento/calidad:
 *
 * 1. Correlación global inter-frame (NCC sobre rejilla de luminancia
 *    32×24, búsqueda ±2 celdas): estima el desplazamiento rígido de la escena
 *    y un pico de correlación normalizada. Compensación de movimiento por
 *    correlación 2D entre frames consecutivos es práctica estándar en rPPG
 *    (Poh et al. 2010; principio de "ROI alignment" de Wang 2017 §IV; PRISM
 *    2025: el tracking dinámico del ROI es crítico en movimiento).
 * 2. Coherencia cardíaca inter-ROI (Pearson por pares sobre el verde
 *    detrended de las 5 sub-regiones, ventana causal de 32 frames): el pulso
 *    real es modo común en todo el rostro; el movimiento contamina de forma
 *    local. Promediar parches ponderados por coherencia espacial es la
 *    variante causal del "coherence-exploiting patch average" (PatchPCA,
 *    2026) y de la fusión causal por evidencias (Duan 2023, citada en el
 *    tracker: 65% anatomía + 35% pulsátilidad). CIFA añade el tercer término:
 *    55% anatomía + 25% pulsátilidad + 20% coherencia.
 *
 * Honestidad: con <12 muestras o <2 ROIs válidas la coherencia se declara
 * tibia (`warm=false`, global 0) y la fusión conserva el reparto heredado
 * 65/35. La coherencia baja SOLO degrada calidad/confianza: nunca inventa
 * pulso. Cero asignaciones en el camino caliente (rejillas y anillos
 * reutilizados). Sin aleatoriedad, sin constantes fisiológicas.
 */

import { clamp } from '../../utils/math';

/** Cinco sub-regiones del tracker (orden canónico del GymFaceTracker). */
export const CIFA_ROI_COUNT = 5;
/** Muestras causales para Pearson (32 ≈ 1 s a 30 fps). */
export const CIFA_COHERENCE_WINDOW = 32;
/** Mínimo de muestras para declarar la coherencia válida. */
export const CIFA_COHERENCE_WARMUP = 12;

const GRID_W = 32;
const GRID_H = 24;
const SEARCH_R = 2;
/**
 * Pico NCC de escena quieta a 30 fps con el móvil sostenido: ≥0.97 en la
 * práctica (frames consecutivos casi idénticos). El mapeo lineal
 * (0.97→0, 0.80→1) convierte la caída de correlación en intensidad de
 * movimiento 0..1. Son umbrales de procesamiento de imagen, no datos
 * fisiológicos: solo modulan puertas de movimiento y calidad.
 */
const NCC_STILL = 0.97;
const NCC_MOTION = 0.80;

export interface CifaMotionEstimate {
  /** Desplazamiento horizontal estimado (px del frame completo). */
  shiftX: number;
  /** Desplazamiento vertical estimado (px del frame completo). */
  shiftY: number;
  /** Pico de correlación cruzada normalizada [-1..1]. */
  nccPeak: number;
  /** Intensidad de movimiento derivada de NCC [0..1]. */
  nccMotion: number;
}

export interface CifaCoherence {
  /** Coherencia por sub-región [0..1] (media de Pearson con las demás). */
  perRoi: [number, number, number, number, number];
  /** Coherencia global [0..1] (media de los 10 pares). */
  global: number;
  /** true cuando hay muestras y ROIs suficientes para fiarse del valor. */
  warm: boolean;
}

export class FaceCorrelationAnalyzer {
  private readonly gridA = new Float32Array(GRID_W * GRID_H);
  private readonly gridB = new Float32Array(GRID_W * GRID_H);
  private showingA = true;
  private hasPrev = false;

  private readonly roiRings: Float32Array[] = [
    new Float32Array(CIFA_COHERENCE_WINDOW),
    new Float32Array(CIFA_COHERENCE_WINDOW),
    new Float32Array(CIFA_COHERENCE_WINDOW),
    new Float32Array(CIFA_COHERENCE_WINDOW),
    new Float32Array(CIFA_COHERENCE_WINDOW),
  ];
  private roiIdx = 0;
  private roiFilled = 0;

  public reset(): void {
    this.gridA.fill(0);
    this.gridB.fill(0);
    this.showingA = true;
    this.hasPrev = false;
    for (const ring of this.roiRings) ring.fill(0);
    this.roiIdx = 0;
    this.roiFilled = 0;
  }

  /**
   * Correlación global entre el frame actual y el anterior (luminancia).
   * O(25 × 768) con búsqueda ±2: ~19k multiplicaciones, despreciable a 30 fps.
   */
  public trackGlobalMotion(
    data: Uint8ClampedArray,
    width: number,
    height: number,
  ): CifaMotionEstimate {
    const curr = this.showingA ? this.gridA : this.gridB;
    const prev = this.showingA ? this.gridB : this.gridA;
    const stepX = Math.max(1, width / GRID_W);
    const stepY = Math.max(1, height / GRID_H);
    for (let gy = 0; gy < GRID_H; gy++) {
      const y = Math.min(height - 1, Math.floor(gy * stepY));
      const row = y * width * 4;
      for (let gx = 0; gx < GRID_W; gx++) {
        const x = Math.min(width - 1, Math.floor(gx * stepX));
        const i = row + x * 4;
        curr[gy * GRID_W + gx] = (77 * data[i]! + 150 * data[i + 1]! + 29 * data[i + 2]!) >> 8;
      }
    }

    if (!this.hasPrev) {
      this.hasPrev = true;
      this.showingA = !this.showingA;
      return { shiftX: 0, shiftY: 0, nccPeak: 1, nccMotion: 0 };
    }

    const n = GRID_W * GRID_H;
    let meanP = 0;
    let meanC = 0;
    for (let i = 0; i < n; i++) {
      meanP += prev[i]!;
      meanC += curr[i]!;
    }
    meanP /= n;
    meanC /= n;

    // Escena plana (lente tapado, negro, desenfoque total): la NCC es 0/0
    // (indefinida) y cualquier "pico" sería arbitrario. Sin información
    // espacial no hay evidencia de movimiento: ambas planas ⇒ quieto
    // (1, sin penalizar); una plana y otra no ⇒ cambio abrupto de escena
    // (0, movimiento total). Nunca un desplazamiento inventado.
    let varP = 0;
    let varC = 0;
    for (let i = 0; i < n; i++) {
      const dp = prev[i]! - meanP;
      const dc = curr[i]! - meanC;
      varP += dp * dp;
      varC += dc * dc;
    }
    varP /= n;
    varC /= n;
    const FLAT_EPS = 1e-6;
    const prevFlat = varP <= FLAT_EPS;
    const currFlat = varC <= FLAT_EPS;
    if (prevFlat || currFlat) {
      this.showingA = !this.showingA;
      if (prevFlat && currFlat) return { shiftX: 0, shiftY: 0, nccPeak: 1, nccMotion: 0 };
      return { shiftX: 0, shiftY: 0, nccPeak: 0, nccMotion: 1 };
    }

    let bestPeak = -2;
    let bestDx = 0;
    let bestDy = 0;
    for (let dy = -SEARCH_R; dy <= SEARCH_R; dy++) {
      for (let dx = -SEARCH_R; dx <= SEARCH_R; dx++) {
        const x0 = Math.max(0, -dx);
        const x1 = Math.min(GRID_W, GRID_W - dx);
        const y0 = Math.max(0, -dy);
        const y1 = Math.min(GRID_H, GRID_H - dy);
        let num = 0;
        let denP = 0;
        let denC = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const pi = y * GRID_W + x;
            const ci = (y + dy) * GRID_W + (x + dx);
            const dp = prev[pi]! - meanP;
            const dc = curr[ci]! - meanC;
            num += dp * dc;
            denP += dp * dp;
            denC += dc * dc;
          }
        }
        const denom = Math.sqrt(denP * denC);
        const peak = denom > 1e-9 ? num / denom : 0;
        if (peak > bestPeak) {
          bestPeak = peak;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    this.showingA = !this.showingA;
    const peak = Number.isFinite(bestPeak) ? clamp(bestPeak, -1, 1) : 0;
    const nccMotion = clamp((NCC_STILL - peak) / (NCC_STILL - NCC_MOTION), 0, 1);
    return {
      shiftX: bestDx * (width / GRID_W),
      shiftY: bestDy * (height / GRID_H),
      nccPeak: peak,
      nccMotion,
    };
  }

  /**
   * Coherencia inter-ROI del verde por sub-región. La sub-región inválida
   * repite su último valor (tramo plano ⇒ se descorrelaciona y pierde peso:
   * castigo natural, mismo criterio que los anillos de pulsátilidad).
   */
  public updateRoiCoherence(
    green: readonly [number, number, number, number, number] | readonly number[],
    valid: readonly boolean[],
  ): CifaCoherence {
    for (let s = 0; s < CIFA_ROI_COUNT; s++) {
      const ring = this.roiRings[s]!;
      const v = valid[s]
        ? green[s]!
        : this.roiFilled > 0
          ? ring[(this.roiIdx + CIFA_COHERENCE_WINDOW - 1) % CIFA_COHERENCE_WINDOW]!
          : 0;
      ring[this.roiIdx] = v;
    }
    this.roiIdx = (this.roiIdx + 1) % CIFA_COHERENCE_WINDOW;
    this.roiFilled++;

    const empty: CifaCoherence = { perRoi: [0, 0, 0, 0, 0], global: 0, warm: false };
    let validCount = 0;
    for (let s = 0; s < CIFA_ROI_COUNT; s++) if (valid[s]) validCount++;
    const m = Math.min(this.roiFilled, CIFA_COHERENCE_WINDOW);
    if (m < CIFA_COHERENCE_WARMUP || validCount < 2) return empty;

    // Medias por ROI sobre la ventana válida.
    const means = [0, 0, 0, 0, 0];
    for (let s = 0; s < CIFA_ROI_COUNT; s++) {
      if (!valid[s]) continue;
      const ring = this.roiRings[s]!;
      let acc = 0;
      for (let k = 0; k < m; k++) {
        acc += ring[(this.roiIdx + CIFA_COHERENCE_WINDOW - m + k) % CIFA_COHERENCE_WINDOW]!;
      }
      means[s] = acc / m;
    }

    // Pearson por pares (solo ROIs válidas; r<0 se recorta a 0: el pulso
    // común correlaciona en positivo; la antifase es artefacto).
    const perRoi = [0, 0, 0, 0, 0];
    const pairCount = [0, 0, 0, 0, 0];
    let pairSum = 0;
    let pairN = 0;
    for (let a = 0; a < CIFA_ROI_COUNT; a++) {
      if (!valid[a]) continue;
      for (let b = a + 1; b < CIFA_ROI_COUNT; b++) {
        if (!valid[b]) continue;
        const ra = this.roiRings[a]!;
        const rb = this.roiRings[b]!;
        let num = 0;
        let da = 0;
        let db = 0;
        for (let k = 0; k < m; k++) {
          const va =
            ra[(this.roiIdx + CIFA_COHERENCE_WINDOW - m + k) % CIFA_COHERENCE_WINDOW]! - means[a]!;
          const vb =
            rb[(this.roiIdx + CIFA_COHERENCE_WINDOW - m + k) % CIFA_COHERENCE_WINDOW]! - means[b]!;
          num += va * vb;
          da += va * va;
          db += vb * vb;
        }
        const denom = Math.sqrt(da * db);
        const r = denom > 1e-9 ? clamp(num / denom, 0, 1) : 0;
        perRoi[a]! += r;
        perRoi[b]! += r;
        pairCount[a]! += 1;
        pairCount[b]! += 1;
        pairSum += r;
        pairN += 1;
      }
    }
    const out: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (let s = 0; s < CIFA_ROI_COUNT; s++) {
      out[s] = pairCount[s]! > 0 ? perRoi[s]! / pairCount[s]! : 0;
    }
    return { perRoi: out, global: pairN > 0 ? pairSum / pairN : 0, warm: true };
  }
}
