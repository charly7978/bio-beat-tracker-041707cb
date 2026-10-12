/**
 * GEOMETRÍA DE COLOCACIÓN — DÓNDE está el dedo (no solo si hay dedo).
 *
 * PROBLEMA QUE CIERRA: el ROI del procesador SIGUE al dedo (`trackedCentroid`
 * → `computeRoiRect`), así que la cobertura medida sobre el ROI siempre "cae
 * bien" aunque el dedo cubra medio lente. Este módulo mide sobre una CAJA FIJA
 * (la caja del lente, centrada en el eje óptico, lado = min(w,h)×0.82 — el
 * mismo recorte central que ve el usuario), de modo que un dedo en el borde da
 * cobertura baja, offset direccional y fuga alta: honesto.
 *
 * Puro y testeable: cero canvas, cero estado. El llamador mantiene el campo
 * EMA previo (`updateFieldEMA`) para `stability`.
 *
 * Fuentes: cobertura/presión↔calidad (arXiv:1902.09044, Chandrasekhar IEEE
 * TBME 2020, PMC7570982); umbrales en `VITAL_THRESHOLDS.PLACEMENT_GEOMETRY`.
 */

export interface RoiRectPx {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface TipOffset {
  x: number;
  y: number;
}

export interface PlacementGeometry {
  /** Fracción [0..1] de la caja del lente con campo ≥ umbral. */
  lensCoverage: number;
  /** Centroide del campo en mitades de caja [−1..1]; 0 = eje óptico. */
  tipOffset: TipOffset;
  /** Fracción [0..1] del anillo fronterizo con campo < umbral (fuga de luz). */
  borderLeak: number;
  /** 1 − delta normalizado frame a frame [0..1]. */
  stability: number;
}

export const PLACEMENT_TILES = 5;
export const PLACEMENT_FIELD_SIZE = PLACEMENT_TILES * PLACEMENT_TILES;

function clamp01(v: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function finiteOr(v: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/**
 * Caja FIJA del lente en píxeles de frame: cuadrado centrado de lado
 * min(w,h)×lensFraction. No sigue al dedo — por eso es honesta.
 */
export function lensBoxPx(frameW: number, frameH: number, lensFraction: number): RoiRectPx {
  const frac = finiteOr(lensFraction, 0.82);
  const side = Math.max(1, Math.floor(Math.min(Math.max(1, frameW), Math.max(1, frameH)) * frac));
  const cx = finiteOr(frameW, 0) / 2;
  const cy = finiteOr(frameH, 0) / 2;
  return {
    startX: cx - side / 2,
    startY: cy - side / 2,
    endX: cx + side / 2,
    endY: cy + side / 2,
  };
}

/**
 * EMA del campo que mantiene el llamador (estabilidad sin jitter).
 * Sin allocs extra si se reutiliza `out`.
 */
export function updateFieldEMA(
  prev: Float32Array | null,
  curr: Float32Array,
  alpha: number,
  out: Float32Array,
): Float32Array {
  const n = Math.min(curr.length, out.length);
  if (!prev || prev.length !== curr.length) {
    for (let i = 0; i < n; i++) out[i] = finiteOr(curr[i], 0);
    return out;
  }
  const rawA = finiteOr(alpha, 0.25);
  const a = rawA < 0 ? 0 : rawA > 1 ? 1 : rawA;
  for (let i = 0; i < n; i++) {
    const p = finiteOr(prev[i], 0);
    const c = finiteOr(curr[i], 0);
    out[i] = p + (c - p) * a;
  }
  return out;
}

/**
 * Interpola bilinealmente el campo 5×5 (espacio ROI) en un punto de frame.
 * Fuera del ROI devuelve 0 (sin dato = sin dedo, nunca inventado).
 */
export function fieldAtFramePoint(
  field: Float32Array,
  fx: number,
  fy: number,
  roi: RoiRectPx,
): number {
  const roiW = roi.endX - roi.startX;
  const roiH = roi.endY - roi.startY;
  if (!(roiW > 0) || !(roiH > 0)) return 0;
  const u = (fx - roi.startX) / roiW;
  const v = (fy - roi.startY) / roiH;
  if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
  // Centros de tile en [0..1]: gx ∈ [−0.5 .. 4.5] para 5 tiles.
  const gx = u * PLACEMENT_TILES - 0.5;
  const gy = v * PLACEMENT_TILES - 0.5;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const tx = gx - x0;
  const ty = gy - y0;
  // Fuera de la malla de centros → 0 (honesto): no se hereda el borde. Esto
  // es lo que hace conservadora la cobertura a medio lente.
  const at = (ix: number, iy: number): number => {
    if (ix < 0 || ix > PLACEMENT_TILES - 1 || iy < 0 || iy > PLACEMENT_TILES - 1) return 0;
    return finiteOr(field[iy * PLACEMENT_TILES + ix], 0);
  };
  const v00 = at(x0, y0);
  const v10 = at(x0 + 1, y0);
  const v01 = at(x0, y0 + 1);
  const v11 = at(x0 + 1, y0 + 1);
  return v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty;
}

export interface PlacementGeometryOptions {
  lensFraction: number;
  samplesPerSide: number;
  fieldCoverThreshold: number;
  ringFraction: number;
  stabilityDeltaRef: number;
}

/**
 * Geometría completa sobre la caja fija del lente.
 * `prevField` = campo EMA del frame anterior (null = primer frame → stability 1).
 */
export function computePlacementGeometry(
  field: Float32Array,
  roi: RoiRectPx,
  frameW: number,
  frameH: number,
  prevField: Float32Array | null,
  opts: PlacementGeometryOptions,
): PlacementGeometry {
  const box = lensBoxPx(frameW, frameH, opts.lensFraction);
  const rawN = finiteOr(opts.samplesPerSide, 16);
  const n = Math.max(2, Math.min(64, Math.floor(rawN)));
  const sideX = box.endX - box.startX;
  const sideY = box.endY - box.startY;
  const ring = Math.min(sideX, sideY) * finiteOr(opts.ringFraction, 0.12);
  const thr = finiteOr(opts.fieldCoverThreshold, 0.33);

  let covered = 0;
  let total = 0;
  let ringTotal = 0;
  let ringLeak = 0;
  let wSum = 0;
  let wxSum = 0;
  let wySum = 0;

  for (let iy = 0; iy < n; iy++) {
    const fy = box.startY + ((iy + 0.5) / n) * sideY;
    for (let ix = 0; ix < n; ix++) {
      const fx = box.startX + ((ix + 0.5) / n) * sideX;
      const f = fieldAtFramePoint(field, fx, fy, roi);
      total++;
      if (f >= thr) {
        covered++;
        const w = f;
        wSum += w;
        wxSum += fx * w;
        wySum += fy * w;
      }
      // Anillo fronterizo: dentro de `ring` px de cualquier borde de la caja.
      const dEdge = Math.min(fx - box.startX, box.endX - fx, fy - box.startY, box.endY - fy);
      if (dEdge <= ring) {
        ringTotal++;
        if (f < thr) ringLeak++;
      }
    }
  }

  const lensCoverage = total > 0 ? covered / total : 0;
  const borderLeak = ringTotal > 0 ? ringLeak / ringTotal : 0;

  let tipOffset: TipOffset = { x: 0, y: 0 };
  if (wSum > 0) {
    const cx = wxSum / wSum;
    const cy = wySum / wSum;
    const boxCx = (box.startX + box.endX) / 2;
    const boxCy = (box.startY + box.endY) / 2;
    tipOffset = {
      x: clamp01(Math.abs((cx - boxCx) / (sideX / 2))) * Math.sign(cx - boxCx),
      y: clamp01(Math.abs((cy - boxCy) / (sideY / 2))) * Math.sign(cy - boxCy),
    };
  } else {
    // Sin campo (wSum==0): centroide indefinido. Se devuelve 0,0 pero la
    // cobertura 0 bloquea HOLD antes de que el offset se evalúe (el orden del
    // cue es cobertura → offset). 0 aquí significa "sin dato", no "centrado".
    tipOffset = { x: 0, y: 0 };
  }

  let stability = 1;
  if (prevField && prevField.length === field.length && field.length > 0) {
    let acc = 0;
    for (let i = 0; i < field.length; i++) {
      const d = finiteOr(field[i], 0) - finiteOr(prevField[i], 0);
      acc += d < 0 ? -d : d;
    }
    const meanDelta = acc / field.length;
    const ref = opts.stabilityDeltaRef > 0 ? opts.stabilityDeltaRef : 0.25;
    stability = clamp01(1 - meanDelta / ref);
  }

  return { lensCoverage: clamp01(lensCoverage), tipOffset, borderLeak: clamp01(borderLeak), stability: clamp01(stability) };
}
