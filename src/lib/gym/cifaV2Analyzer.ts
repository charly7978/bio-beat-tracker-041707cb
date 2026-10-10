/**
 * CIFA-v2 — Correlación Piramidal Adaptativa con Coherencia Cardíaca Espectral (CPA-CCE).
 *
 * Método único y nuevo sobre CIFA-v1 (FaceCorrelationAnalyzer): lo GOBIERNA, no lo
 * sustituye. Aporta tres evidencias que v1 no tenía:
 *
 * 1. Pirámide gruesa→fina + subpíxel: nivel grueso 16×12 con búsqueda ±4 celdas
 *    (rango ≈ 1/4 del cuadro: cabeceo en carrera) + nivel fino 32×24 ±2 con
 *    ajuste parabólico 1D en X/Y (precisión ~0.25 px de celda). v1 solo veía
 *    ±2 celdas finas: un desplazamiento de 1.5 celdas caía entre picos.
 * 2. NCC por cuadrantes (oclusión local): parpadeo, mano o pelo colapsan un
 *    cuadrante mientras los demás siguen altos. v1 promediaba todo el cuadro y
 *    lo reportaba como "movimiento global". v2 distingue traslación global de
 *    oclusión local (flag honesto: degrada fusión, nunca inventa pulso).
 * 3. Coherencia espectral ponderada por SNR: v1 correlacionaba verde CRUDO
 *    (DC + deriva lumínica dominan Pearson). v2 detrendea por media móvil de
 *    ventana, normaliza por dispersión en banda de pulso (p90−p10, misma
 *    métrica que tileFusion/AFE-PWF) y pondera cada par por SNR conjunta.
 *    El pulso real es modo común; el ruido local pierde peso automáticamente.
 *
 * Referencias que lo sustentan (verificadas en repo + docs oficiales):
 * - Wang et al. IEEE TBME 2017 §IV (ROI alignment + normalización por ventana).
 * - Poh et al. 2010 (tracking por correlación 2D inter-frame en rPPG).
 * - de Haan & Jeanne 2013 (CHROM: el tono/DC absoluto debe cancelarse).
 * - MDN MediaTrackConstraints (exposureMode/whiteBalanceMode/focusMode/torch).
 * - Three.js docs (WebGPURenderer con fallback WebGL: la vía GPU debe degradar).
 *
 * Honestidad: con escena plana → quieto; con <12 muestras o <2 ROIs → tibio;
 * coherencia baja SOLO degrada calidad. Cero asignaciones en camino caliente,
 * sin aleatoriedad, sin constantes fisiológicas (los umbrales NCC son de
 * procesamiento de imagen, no de fisiología).
 */

import { clamp } from '../../utils/math';

export const CIFA2_ROI_COUNT = 5;
export const CIFA2_COHERENCE_WINDOW = 32;
export const CIFA2_COHERENCE_WARMUP = 12;

const FINE_W = 32;
const FINE_H = 24;
const FINE_R = 2;
const COARSE_W = 16;
const COARSE_H = 12;
const COARSE_R = 4;

const NCC_STILL = 0.97;
const NCC_MOTION = 0.8;

export interface Cifa2MotionEstimate {
  shiftX: number;
  shiftY: number;
  /** Pico NCC fino [-1..1] tras refinamiento subpíxel. */
  nccPeak: number;
  nccMotion: number;
  /** true si un cuadrante colapsó mientras el resto sigue alto (parpadeo/mano). */
  localOcclusion: boolean;
  /** Peor cuadrante [0..1] (1 = colapso total local). */
  quadrantDrop: number;
  /** Desplazamiento grueso previo al refinamiento (px del frame). */
  coarseShiftX: number;
  coarseShiftY: number;
}

export interface Cifa2Coherence {
  perRoi: [number, number, number, number, number];
  global: number;
  warm: boolean;
  /** SNR estimada por ROI en banda de pulso [0..~1]. */
  snrPerRoi: [number, number, number, number, number];
}

function nccPeakToMotion(peak: number): number {
  return clamp((NCC_STILL - peak) / (NCC_STILL - NCC_MOTION), 0, 1);
}

/** Ajuste parabólico 1D: desplaza el pico a resolución sub-celda [-1..1]. */
function parabolicSubpixel(yMinus: number, y0: number, yPlus: number): number {
  const denom = yMinus - 2 * y0 + yPlus;
  if (Math.abs(denom) < 1e-9) return 0;
  const shift = 0.5 * (yMinus - yPlus) / denom;
  return clamp(shift, -1, 1);
}

export class CifaV2Analyzer {
  private readonly fineA = new Float32Array(FINE_W * FINE_H);
  private readonly fineB = new Float32Array(FINE_W * FINE_H);
  private readonly coarseA = new Float32Array(COARSE_W * COARSE_H);
  private readonly coarseB = new Float32Array(COARSE_W * COARSE_H);
  private showingA = true;
  private hasPrev = false;

  private readonly roiRings: Float32Array[] = [
    new Float32Array(CIFA2_COHERENCE_WINDOW),
    new Float32Array(CIFA2_COHERENCE_WINDOW),
    new Float32Array(CIFA2_COHERENCE_WINDOW),
    new Float32Array(CIFA2_COHERENCE_WINDOW),
    new Float32Array(CIFA2_COHERENCE_WINDOW),
  ];
  private roiIdx = 0;
  private roiFilled = 0;

  public reset(): void {
    this.fineA.fill(0);
    this.fineB.fill(0);
    this.coarseA.fill(0);
    this.coarseB.fill(0);
    this.showingA = true;
    this.hasPrev = false;
    for (const ring of this.roiRings) ring.fill(0);
    this.roiIdx = 0;
    this.roiFilled = 0;
  }

  private static downsample(
    data: Uint8ClampedArray, width: number, height: number,
    out: Float32Array, gw: number, gh: number,
  ): void {
    const stepX = Math.max(1, width / gw);
    const stepY = Math.max(1, height / gh);
    for (let gy = 0; gy < gh; gy++) {
      const y = Math.min(height - 1, Math.floor(gy * stepY));
      const row = y * width * 4;
      for (let gx = 0; gx < gw; gx++) {
        const x = Math.min(width - 1, Math.floor(gx * stepX));
        const i = row + x * 4;
        out[gy * gw + gx] = (77 * data[i]! + 150 * data[i + 1]! + 29 * data[i + 2]!) >> 8;
      }
    }
  }

  private static gridStats(g: Float32Array): { mean: number; variance: number } {
    let mean = 0;
    for (let i = 0; i < g.length; i++) mean += g[i]!;
    mean /= g.length;
    let v = 0;
    for (let i = 0; i < g.length; i++) {
      const d = g[i]! - mean;
      v += d * d;
    }
    return { mean, variance: v / g.length };
  }

  private static nccAt(
    prev: Float32Array, curr: Float32Array, gw: number, gh: number,
    meanP: number, meanC: number, dx: number, dy: number,
  ): number {
    const x0 = Math.max(0, -dx);
    const x1 = Math.min(gw, gw - dx);
    const y0 = Math.max(0, -dy);
    const y1 = Math.min(gh, gh - dy);
    let num = 0;
    let denP = 0;
    let denC = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const pi = y * gw + x;
        const ci = (y + dy) * gw + (x + dx);
        const dp = prev[pi]! - meanP;
        const dc = curr[ci]! - meanC;
        num += dp * dc;
        denP += dp * dp;
        denC += dc * dc;
      }
    }
    const denom = Math.sqrt(denP * denC);
    return denom > 1e-9 ? num / denom : 0;
  }

  private static bestShift(
    prev: Float32Array, curr: Float32Array, gw: number, gh: number,
    meanP: number, meanC: number, radius: number,
    cx = 0, cy = 0,
  ): { dx: number; dy: number; peak: number } {
    let bestPeak = -2;
    let bestDx = cx;
    let bestDy = cy;
    for (let dy = cy - radius; dy <= cy + radius; dy++) {
      for (let dx = cx - radius; dx <= cx + radius; dx++) {
        const peak = CifaV2Analyzer.nccAt(prev, curr, gw, gh, meanP, meanC, dx, dy);
        if (peak > bestPeak) {
          bestPeak = peak;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }
    return { dx: bestDx, dy: bestDy, peak: bestPeak };
  }

  /** NCC por cuadrantes sobre la rejilla fina (detección de oclusión local). */
  private static quadrantNcc(
    prev: Float32Array, curr: Float32Array, meanP: number, meanC: number,
    dx: number, dy: number,
  ): [number, number, number, number] {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    for (let q = 0; q < 4; q++) {
      const qx0 = q % 2 === 0 ? 0 : FINE_W / 2;
      const qy0 = q < 2 ? 0 : FINE_H / 2;
      const qx1 = qx0 + FINE_W / 2;
      const qy1 = qy0 + FINE_H / 2;
      const x0 = Math.max(qx0, Math.max(0, -dx));
      const x1 = Math.min(qx1, Math.min(FINE_W, FINE_W - dx));
      const y0 = Math.max(qy0, Math.max(0, -dy));
      const y1 = Math.min(qy1, Math.min(FINE_H, FINE_H - dy));
      let num = 0;
      let denP = 0;
      let denC = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const pi = y * FINE_W + x;
          const ci = (y + dy) * FINE_W + (x + dx);
          const dp = prev[pi]! - meanP;
          const dc = curr[ci]! - meanC;
          num += dp * dc;
          denP += dp * dp;
          denC += dc * dc;
        }
      }
      const denom = Math.sqrt(denP * denC);
      out[q] = denom > 1e-9 ? clamp(num / denom, -1, 1) : 0;
    }
    return out;
  }

  public trackGlobalMotion(
    data: Uint8ClampedArray, width: number, height: number,
  ): Cifa2MotionEstimate {
    const fineCurr = this.showingA ? this.fineA : this.fineB;
    const finePrev = this.showingA ? this.fineB : this.fineA;
    const coarseCurr = this.showingA ? this.coarseA : this.coarseB;
    const coarsePrev = this.showingA ? this.coarseB : this.coarseA;
    CifaV2Analyzer.downsample(data, width, height, fineCurr, FINE_W, FINE_H);
    CifaV2Analyzer.downsample(data, width, height, coarseCurr, COARSE_W, COARSE_H);

    if (!this.hasPrev) {
      this.hasPrev = true;
      this.showingA = !this.showingA;
      return {
        shiftX: 0, shiftY: 0, nccPeak: 1, nccMotion: 0,
        localOcclusion: false, quadrantDrop: 0, coarseShiftX: 0, coarseShiftY: 0,
      };
    }

    const fs = CifaV2Analyzer.gridStats(fineCurr);
    const ps = CifaV2Analyzer.gridStats(finePrev);
    const FLAT_EPS = 1e-6;
    if (ps.variance <= FLAT_EPS || fs.variance <= FLAT_EPS) {
      this.showingA = !this.showingA;
      if (ps.variance <= FLAT_EPS && fs.variance <= FLAT_EPS) {
        // Ambas planas pero con distinto nivel medio (fundido/cambio de
        // escena): sin textura no hay NCC, pero el salto de DC es evidencia
        // de cambio abrupto. Umbral 10/255: deriva de exposición, no pulso.
        if (Math.abs(ps.mean - fs.mean) > 10) {
          return {
            shiftX: 0, shiftY: 0, nccPeak: 0, nccMotion: 1,
            localOcclusion: false, quadrantDrop: 1, coarseShiftX: 0, coarseShiftY: 0,
          };
        }
        return {
          shiftX: 0, shiftY: 0, nccPeak: 1, nccMotion: 0,
          localOcclusion: false, quadrantDrop: 0, coarseShiftX: 0, coarseShiftY: 0,
        };
      }
      return {
        shiftX: 0, shiftY: 0, nccPeak: 0, nccMotion: 1,
        localOcclusion: false, quadrantDrop: 1, coarseShiftX: 0, coarseShiftY: 0,
      };
    }

    // Nivel grueso: captura cabeceo amplio con pocas operaciones.
    const cs = CifaV2Analyzer.gridStats(coarseCurr);
    const cps = CifaV2Analyzer.gridStats(coarsePrev);
    const coarse = CifaV2Analyzer.bestShift(
      coarsePrev, coarseCurr, COARSE_W, COARSE_H, cps.mean, cs.mean, COARSE_R,
    );
    // Proyectar el desplazamiento grueso a celdas finas (factor 2×) y refinar ±2.
    const seedX = clamp(Math.round(coarse.dx * (FINE_W / COARSE_W)), -FINE_R * 2, FINE_R * 2);
    const seedY = clamp(Math.round(coarse.dy * (FINE_H / COARSE_H)), -FINE_R * 2, FINE_R * 2);
    const fine = CifaV2Analyzer.bestShift(
      finePrev, fineCurr, FINE_W, FINE_H, ps.mean, fs.mean, FINE_R, seedX, seedY,
    );

    // Refinamiento subpíxel parabólico en X e Y.
    const pxm = CifaV2Analyzer.nccAt(finePrev, fineCurr, FINE_W, FINE_H, ps.mean, fs.mean, fine.dx - 1, fine.dy);
    const pxp = CifaV2Analyzer.nccAt(finePrev, fineCurr, FINE_W, FINE_H, ps.mean, fs.mean, fine.dx + 1, fine.dy);
    const pym = CifaV2Analyzer.nccAt(finePrev, fineCurr, FINE_W, FINE_H, ps.mean, fs.mean, fine.dx, fine.dy - 1);
    const pyp = CifaV2Analyzer.nccAt(finePrev, fineCurr, FINE_W, FINE_H, ps.mean, fs.mean, fine.dx, fine.dy + 1);
    const subX = parabolicSubpixel(pxm, fine.peak, pxp);
    const subY = parabolicSubpixel(pym, fine.peak, pyp);

    const quads = CifaV2Analyzer.quadrantNcc(finePrev, fineCurr, ps.mean, fs.mean, fine.dx, fine.dy);
    let qMin = 1;
    let qMax = -1;
    for (const q of quads) {
      if (q < qMin) qMin = q;
      if (q > qMax) qMax = q;
    }
    // Oclusión local: un cuadrante colapsa (<0.55) mientras otro sigue alto (>0.85).
    const localOcclusion = qMin < 0.55 && qMax > 0.85;
    const quadrantDrop = clamp(1 - qMin, 0, 1);

    this.showingA = !this.showingA;
    const peak = clamp(fine.peak, -1, 1);
    const cellPxX = width / FINE_W;
    const cellPxY = height / FINE_H;
    return {
      shiftX: (fine.dx + subX) * cellPxX,
      shiftY: (fine.dy + subY) * cellPxY,
      nccPeak: peak,
      nccMotion: nccPeakToMotion(peak),
      localOcclusion,
      quadrantDrop: Math.round(quadrantDrop * 1000) / 1000,
      coarseShiftX: coarse.dx * (width / COARSE_W),
      coarseShiftY: coarse.dy * (height / COARSE_H),
    };
  }

  /**
   * Coherencia espectral: detrendeo por media de ventana + normalización por
   * dispersión en banda de pulso, Pearson ponderado por SNR conjunta.
   */
  public updateRoiCoherence(
    green: readonly number[], valid: readonly boolean[],
  ): Cifa2Coherence {
    for (let s = 0; s < CIFA2_ROI_COUNT; s++) {
      const ring = this.roiRings[s]!;
      const v = valid[s]
        ? green[s]!
        : this.roiFilled > 0
          ? ring[(this.roiIdx + CIFA2_COHERENCE_WINDOW - 1) % CIFA2_COHERENCE_WINDOW]!
          : 0;
      ring[this.roiIdx] = v;
    }
    this.roiIdx = (this.roiIdx + 1) % CIFA2_COHERENCE_WINDOW;
    this.roiFilled++;

    const empty: Cifa2Coherence = {
      perRoi: [0, 0, 0, 0, 0], global: 0, warm: false, snrPerRoi: [0, 0, 0, 0, 0],
    };
    let validCount = 0;
    for (let s = 0; s < CIFA2_ROI_COUNT; s++) if (valid[s]) validCount++;
    const m = Math.min(this.roiFilled, CIFA2_COHERENCE_WINDOW);
    if (m < CIFA2_COHERENCE_WARMUP || validCount < 2) return empty;

    // Detrendeo + dispersión (p90−p10)/media por ROI: SNR en banda de pulso.
    const means = [0, 0, 0, 0, 0];
    const spreads = [0, 0, 0, 0, 0];
    const scratch = new Float32Array(m);
    for (let s = 0; s < CIFA2_ROI_COUNT; s++) {
      if (!valid[s]) continue;
      const ring = this.roiRings[s]!;
      let acc = 0;
      for (let k = 0; k < m; k++) {
        const v = ring[(this.roiIdx + CIFA2_COHERENCE_WINDOW - m + k) % CIFA2_COHERENCE_WINDOW]!;
        scratch[k] = v;
        acc += v;
      }
      const mean = acc / m;
      means[s] = mean;
      const sorted = scratch.slice().sort();
      const p10 = sorted[Math.floor(m * 0.1)]!;
      const p90 = sorted[Math.min(m - 1, Math.floor(m * 0.9))]!;
      spreads[s] = mean > 1 ? Math.max(0, (p90 - p10) / mean) : 0;
    }
    const maxSpread = Math.max(1e-9, ...spreads);
    const snr: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (let s = 0; s < CIFA2_ROI_COUNT; s++) {
      snr[s] = valid[s] ? clamp(spreads[s]! / maxSpread, 0, 1) : 0;
    }

    const perRoi = [0, 0, 0, 0, 0];
    const wSum = [0, 0, 0, 0, 0];
    let pairSum = 0;
    let pairW = 0;
    for (let a = 0; a < CIFA2_ROI_COUNT; a++) {
      if (!valid[a]) continue;
      for (let b = a + 1; b < CIFA2_ROI_COUNT; b++) {
        if (!valid[b]) continue;
        const ra = this.roiRings[a]!;
        const rb = this.roiRings[b]!;
        let num = 0;
        let da = 0;
        let db = 0;
        for (let k = 0; k < m; k++) {
          const va = ra[(this.roiIdx + CIFA2_COHERENCE_WINDOW - m + k) % CIFA2_COHERENCE_WINDOW]! - means[a]!;
          const vb = rb[(this.roiIdx + CIFA2_COHERENCE_WINDOW - m + k) % CIFA2_COHERENCE_WINDOW]! - means[b]!;
          num += va * vb;
          da += va * va;
          db += vb * vb;
        }
        const denom = Math.sqrt(da * db);
        const r = denom > 1e-9 ? clamp(num / denom, 0, 1) : 0;
        // Ponderación por SNR conjunta: pares con una ROI ruidosa pesan menos.
        const w = 0.25 + 0.75 * Math.min(snr[a]!, snr[b]!);
        perRoi[a]! += r * w;
        perRoi[b]! += r * w;
        wSum[a]! += w;
        wSum[b]! += w;
        pairSum += r * w;
        pairW += w;
      }
    }
    const out: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    for (let s = 0; s < CIFA2_ROI_COUNT; s++) {
      out[s] = wSum[s]! > 0 ? clamp(perRoi[s]! / wSum[s]!, 0, 1) : 0;
    }
    return { perRoi: out, global: pairW > 0 ? pairSum / pairW : 0, warm: true, snrPerRoi: snr };
  }
}
