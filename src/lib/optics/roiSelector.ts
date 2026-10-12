/**
 * SELECCIÓN DE ROI POR PULSATILIDAD REAL — El sistema busca solo la mejor zona.
 *
 * POR QUÉ EXISTE Y POR QUÉ NO BASTA CON PONDERAR. Hoy la app promedia 25
 * celdas (5×5) y las pondera por su media RGB instantánea. Eso no es ROI
 * óptima: es una aproximación. La literatura de cámara de móvil (Nam & Nam,
 * Sensors 2017) determina la ROI por la pulsatilidad de cada celda, y para
 * eso cada celda necesita SU PROPIA serie temporal, no su media.
 *
 * LA DIFERENCIA QUE IMPORTA. Promediar celdas diluye el pulso: una celda
 * con buen pulso junto a otra sin señal da una mezcla peor que la celda
 * buena sola. Ponderar por la media instantánea no arregla nada, porque en
 * un fotograma concreto "media alta" y "pulso presente" no son lo mismo. La
 * única forma de saberlo es mirar cómo VARIÓ esa celda en el tiempo.
 *
 * DEGRADACIÓN SEGURA. Sin historia suficiente, los pesos son planos (1): el
 * comportamiento es exactamente el promedio por presencia actual, no cero.
 * Un selector que devuelve ceros al arrancar apagaría la señal en los
 * primeros segundos, que es justo cuando el usuario está colocando el dedo.
 */

import { clamp } from '@/utils/math';
import type { VisionRoiSeed } from '@/lib/vision/visionTypes';

export interface TileReading {
  index: number;
  /** Media RGB de la celda en este fotograma. */
  red: number;
  green: number;
  blue: number;
  /** Píxeles muestreados en la celda. 0 = celda vacía. */
  count: number;
  /** AC/DC de ESTA celda, de su serie temporal. 0 si no hay historia. */
  pulsatility: number;
  /** Varianza temporal: distingue señal de ruido del fotograma. */
  temporalVariance: number;
  /** La celda es piel (firma de hemoglobina). */
  isFinger: boolean;
}

export interface RoiSelection {
  /** Peso por celda, normalizados a 1. Longitud = número de celdas. */
  weights: Float64Array;
  /** Índice de la celda con mejor relación señal/ruido. */
  anchorTile: number;
  /** SNR de la mejor celda, 0..1. */
  bestSnr: number;
  /** Cobertura ponderada 0..1 (solo celdas válidas). */
  coverage: number;
}

export function createRoiSelection(numTiles: number): RoiSelection {
  return {
    weights: new Float64Array(numTiles).fill(1 / Math.max(1, numTiles)),
    anchorTile: 0,
    bestSnr: 0,
    coverage: 0,
  };
}

/**
 * Señal a ruido de una celda. Combina AMBAS dimensiones de la evidencia:
 * la celda tiene que tener pulso Y ese pulso tiene que sostenerse en el
 * tiempo. Una celda con una varianza alta por ruido puro (una línea sucia,
 * el borde de la uña) no es buena señal: por eso el término de
 * varianza penaliza en vez de premiar.
 */
export function tileSnr(r: TileReading): number {
  if (r.count === 0 || !r.isFinger) return 0;
  const pulsatility = clamp(r.pulsatility, 0, 1);
  // La varianza temporal se normaliza contra la propia celda: una celda
  // cuya señal varía mucho respecto a su nivel es más ruidosa, no más buena.
  const dc = Math.max(1, (r.red + r.green + r.blue) / 3);
  const relativeVariance = clamp(r.temporalVariance / dc, 0, 1);
  return clamp(pulsatility * (1 - relativeVariance * 0.5), 0, 1);
}

/**
 * Calcula los pesos de fusión. Muta `out` y no aloca.
 *
 * POR QUÉ SUAVIZA LOS PESOS. Un cambio brusco de la contribución de una
 * celda entre fotogramas produce un escalón en la señal fusionada, que el
 * detector de picos lee como un latido espurio. `smooth` amortigua ese
 * cambio: la ROI se mueve despacio, como el dedo.
 *
 * Si se proporciona `seed` (VisionRoiSeed), inicializa los pesos con un
 * prior gaussiano sobre las celdas intersectadas por la ROI semilla.
 * Sin seed, el comportamiento es bit-idéntico al original.
 */
export function selectRoi(
  tiles: readonly TileReading[],
  out: RoiSelection,
  smooth = 0.35,
  seed?: VisionRoiSeed,
): RoiSelection {
  const n = tiles.length;
  if (n === 0) return out;

  let bestSnr = 0;
  let anchor = 0;
  for (let i = 0; i < n; i++) {
    const snr = tileSnr(tiles[i]!);
    if (snr > bestSnr) {
      bestSnr = snr;
      anchor = i;
    }
  }

  // Sin señal en ninguna celda: pesos planos. Es la degradación segura —
  // nunca ceros, que apagarían la señal.
  if (bestSnr <= 0) {
    const flat = 1 / n;
    for (let i = 0; i < n; i++) out.weights[i] = flat;
    out.anchorTile = 0;
    out.bestSnr = 0;
    out.coverage = 0;
    return out;
  }

  // Si hay seed (VisionRoiSeed), inicializar pesos con prior gaussiano
  // sobre las celdas intersectadas. Sin seed, bit-idéntico al original.
  if (seed && seed.confidence > 0) {
    const cols = 5; // TILE_COLUMNS
    const rows = 5; // TILE_ROWS
    for (let i = 0; i < n; i++) {
      const t = tiles[i]!;
      if (t.count === 0 || !t.isFinger) {
        out.weights[i] = 0;
        continue;
      }
      // Convertir índice de tile a coordenadas normalizadas del centro
      const col = i % cols;
      const row = Math.floor(i / cols);
      const tileCx = (col + 0.5) / cols;
      const tileCy = (row + 0.5) / rows;
      
      // Distancia normalizada al centro de la seed ROI
      const dx = (tileCx - (seed.nx + seed.nw / 2)) / (seed.nw / 2);
      const dy = (tileCy - (seed.ny + seed.nh / 2)) / (seed.nh / 2);
      const dist2 = dx * dx + dy * dy;
      
      // Prior gaussiano: exp(-0.5 * dist^2) * confidence
      const prior = Math.exp(-0.5 * dist2) * seed.confidence;
      
      // Mezclar prior con peso actual (que es 1/n inicial)
      out.weights[i] = out.weights[i] * (1 - smooth) + prior * smooth;
    }
  }

  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < n; i++) {
    const t = tiles[i]!;
    if (t.count === 0 || !t.isFinger) {
      out.weights[i] = 0;
      continue;
    }
    validCount++;
    // El peso es proporcional al SNR, con un suelo: una celda con algo de
    // señal sigue aportando, pero la buena domina. Un suelo EXIGENTE
    // (peso 0) tiraría información válida; uno de 0 también.
    const w = Math.max(0.15, tileSnr(t) / bestSnr);
    // Mezcla con el peso anterior para no dar escalones.
    out.weights[i] = out.weights[i] * (1 - smooth) + w * smooth;
    sum += out.weights[i];
  }

  if (sum <= 0) {
    // Red de seguridad: si el suavizado dejó todo a cero, se reparte plano
    // entre las celdas válidas en vez de devolver una ROI vacía.
    const flat = validCount > 0 ? 1 / validCount : 1 / n;
    for (let i = 0; i < n; i++) {
      const t = tiles[i]!;
      out.weights[i] = t.count > 0 && t.isFinger ? flat : 0;
    }
  } else {
    for (let i = 0; i < n; i++) out.weights[i] /= sum;
  }

  out.anchorTile = anchor;
  out.bestSnr = bestSnr;
  out.coverage = validCount / n;
  return out;
}

/**
 * Mezcla el RGB de las celdas con los pesos de la ROI.
 * Sustituye al promedio simple: aquí es donde la selección se nota.
 */
export function fuseWeightedRgb(
  tiles: readonly TileReading[],
  weights: Float64Array,
  fallback: { red: number; green: number; blue: number },
): { red: number; green: number; blue: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i]!;
    const wi = weights[i] ?? 0;
    if (t.count === 0 || wi <= 0) continue;
    r += t.red * wi;
    g += t.green * wi;
    b += t.blue * wi;
    w += wi;
  }
  if (w <= 0) return fallback;
  return { red: r / w, green: g / w, blue: b / w };
}
