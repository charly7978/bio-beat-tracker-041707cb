/**
 * FINGER SILHOUETTE TRACKER — morfología REAL del dedo que ve la cámara.
 *
 * La ventana previsualizadora no debe dibujar un dedo genérico: debe adoptar el
 * contorno real del tejido que cubre la lente. Este módulo deriva esa silueta del
 * propio cuadro de vídeo, sin enviar píxeles por red y sin tocar la cadena de
 * medición: es PRESENTACIÓN. La evidencia de colocación, el sellado y la presión
 * siguen saliendo del Worker por `fingerPlacementEvidence` (fuente única).
 *
 * Método (ligero, apto para móvil):
 *   1. Reduce el cuadro a un lado mayor ≤96 px y lee los píxeles una sola vez.
 *   2. Marca "tejido" con los MISMOS umbrales canónicos del ROI
 *      (`VITAL_THRESHOLDS.PIXEL_ROI`): rojo dominante y no subexpuesto. Así la
 *      silueta y la medición comparten definición física de "dedo".
 *   3. Limpia la máscara con apertura 3×3 (quita destellos aislados). El cierre
 *      no hace falta: el contorno se extrae por bordes por fila, así que los
 *      huecos internos no lo alteran.
 *   4. Conserva el mayor componente conexo (el dedo; descarta reflejos).
 *   5. Extrae el contorno por filas: borde izquierdo y derecho por fila.
 *   6. Suaviza en el tiempo (EMA limitada por salto máximo).
 *
 * Coste: ≤7 k píxeles por actualización a ~28 Hz. El render del pozo sigue a
 * 30–60 fps y sólo lee el perfil suavizado.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp, clamp01Finite, smoothstep } from '@/utils/math';
import { measureFingerRidgeTexture, renderRidgeContrast } from './fingerRidgeTexture';

const P = VITAL_THRESHOLDS.PIXEL_ROI;

/** Lado mayor del búfer de trabajo (px). 96×72 ≈ 7 k píxeles en 16:9. */
export const SILHOUETTE_MAX_SIDE = 96;
/** Intervalo mínimo entre cuadros compartidos: admite 30 fps sin saltar uno de cada dos. */
export const SILHOUETTE_MIN_INTERVAL_MS = 30;
/** Constante de tiempo del suavizado temporal (ms). */
export const SILHOUETTE_SMOOTH_TAU_MS = 70;
/** Si no hay silueta válida durante este tiempo, el siguiente frame válido arranca de cero. */
const SILHOUETTE_HOLD_MS = 520;
/** Memoria visual breve, nunca una nueva observación de borde. */
const SILHOUETTE_TRANSITION_MS = 180;

interface PreviewFrame {
  source: MediaProvider;
  timestamp: number;
  captureTimestamp: number;
  width: number;
  height: number;
  data: Uint8ClampedArray;
  canvas?: HTMLCanvasElement;
  textureCanvas?: HTMLCanvasElement;
  textureVisible?: boolean;
  textureImage?: ImageData;
}

// Un único cuadro reducido reciente por vídeo. Copiado antes de transferir
// los píxeles originales al Worker. No almacena imágenes de la sesión.
const previewFrames = new WeakMap<HTMLVideoElement, PreviewFrame>();

export function clearFingerPreviewFrame(video: HTMLVideoElement): void {
  previewFrames.delete(video);
}

export function getFingerPreviewCanvas(video: HTMLVideoElement, nowMs: number): HTMLCanvasElement | null {
  const frame = previewFrames.get(video);
  return frame && frame.source === video.srcObject && nowMs >= frame.timestamp &&
    nowMs - frame.timestamp <= SILHOUETTE_HOLD_MS ? frame.canvas ?? null : null;
}

/** Cuadro real con contraste local compuesto, efímero y sólo si hay textura observada. */
export function getFingerRidgeContrastCanvas(video: HTMLVideoElement, nowMs: number): HTMLCanvasElement | null {
  const frame = previewFrames.get(video);
  return frame?.textureVisible && frame.source === video.srcObject && nowMs >= frame.timestamp &&
    nowMs - frame.timestamp <= 100 ? frame.textureCanvas ?? null : null;
}

/** Identidad temporal de la imagen que ve el usuario, en el reloj del DSP. */
export function getFingerPreviewCaptureTime(video: HTMLVideoElement, nowMs: number): number | null {
  const frame = previewFrames.get(video);
  return frame && frame.source === video.srcObject && nowMs >= frame.timestamp &&
    nowMs - frame.timestamp <= SILHOUETTE_HOLD_MS ? frame.captureTimestamp : null;
}

export function publishFingerPreviewFrame(video: HTMLVideoElement, frame: ImageData, nowMs: number, canvas?: HTMLCanvasElement, captureTimestamp = nowMs): void {
  const source = video.srcObject;
  if (!source || !Number.isFinite(nowMs) || !Number.isFinite(captureTimestamp) || frame.width <= 0 || frame.height <= 0 ||
      (!canvas && (video.videoWidth <= 0 || video.videoHeight <= 0)) ||
      frame.data.length !== frame.width * frame.height * 4) return;
  const old = previewFrames.get(video);
  // La imagen del visor y la máscara deben pertenecer al mismo cuadro.
  // Si se comparte el canvas de captura, no saltar la actualización de máscara.
  if (!canvas && old && old.source === source && nowMs - old.timestamp < SILHOUETTE_MIN_INTERVAL_MS) return;
  // Camera2 entrega píxeles antes de que el reproductor tenga dimensiones.
  const w = canvas ? frame.width : video.videoWidth;
  const h = canvas ? frame.height : video.videoHeight;
  const scale = SILHOUETTE_MAX_SIDE / Math.max(w, h);
  const width = Math.max(16, Math.round(w * scale));
  const height = Math.max(16, Math.round(h * scale));
  const data = old && old.source === source && old.width === width && old.height === height
    ? old.data : new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(frame.height - 1, Math.floor((y + 0.5) * frame.height / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(frame.width - 1, Math.floor((x + 0.5) * frame.width / width));
      const from = 4 * (sy * frame.width + sx);
      const to = 4 * (y * width + x);
      data[to] = frame.data[from]; data[to + 1] = frame.data[from + 1];
      data[to + 2] = frame.data[from + 2]; data[to + 3] = frame.data[from + 3];
    }
  }
  // No se hace otra captura ni se almacena la huella. El análisis usa el
  // ImageData original antes de transferirlo; si no se distinguen crestas,
  // la capa queda apagada. Limitar el coste a la resolución PPG ya existente.
  let textureCanvas = old?.source === source ? old.textureCanvas : undefined;
  let textureImage = old?.source === source ? old.textureImage : undefined;
  let textureVisible = false;
  // Optional detail: a fixed sparse, spatially distributed budget. Never
  // increase camera resolution or iterate the full texture grid at 60 Hz.
  if (canvas && frame.width <= 320 && frame.height <= 240) {
    const texture = measureFingerRidgeTexture(frame, 18);
    if (texture) {
      try {
        textureCanvas ??= document.createElement('canvas');
        if (textureCanvas.width !== frame.width) textureCanvas.width = frame.width;
        if (textureCanvas.height !== frame.height) textureCanvas.height = frame.height;
        const textureCtx = textureCanvas.getContext('2d');
        if (textureCtx) {
          if (!textureImage || textureImage.width !== frame.width || textureImage.height !== frame.height) {
            textureImage = textureCtx.createImageData(frame.width, frame.height);
          }
          renderRidgeContrast(frame, texture, textureImage.data);
          textureCtx.putImageData(textureImage, 0, 0);
          textureCtx.save();
          textureCtx.globalCompositeOperation = 'destination-over';
          textureCtx.globalAlpha = 1;
          textureCtx.drawImage(canvas, 0, 0, frame.width, frame.height);
          textureCtx.restore();
          textureVisible = true;
        }
      } catch { textureVisible = false; }
    }
  }
  // No mantener información de textura cuando no es observable.
  if (!textureVisible) { textureCanvas = undefined; textureImage = undefined; }
  previewFrames.set(video, { source, timestamp: nowMs, captureTimestamp, width, height, data, canvas, textureCanvas, textureVisible, textureImage });
}
/** Anchura mínima (u) para considerar una fila parte del dedo al medir la extensión. */
const SILHOUETTE_MIN_ROW_WIDTH = 0.004;

/** Cobertura mínima del encuadre para considerar que hay un dedo (2 %). */
const MIN_COVERAGE = 0.02;
/** Cobertura máxima: si el tejido ocupa casi todo el cuadro no hay contorno útil. */
const MAX_COVERAGE = 0.94;
/** Solidez mínima del componente (área / caja envolvente). */
const MIN_SOLIDITY = 0.42;
/** Fracción vertical mínima del encuadre que debe ocupar el dedo. */
const MIN_VERTICAL_FRACTION = 0.12;
/** Píxeles mínimos del componente mayor. */
const MIN_COMPONENT_PIXELS = 24;

/**
 * Silueta medida de un cuadro. `left`/`right` son coordenadas `u` del encuadre
 * [0..1] por fila `v` [0..1] (0 = borde superior del vídeo, 1 = inferior).
 */
export interface FingerSilhouette {
  /** Borde izquierdo suavizado por fila. */
  readonly left: Float32Array;
  /** Borde derecho suavizado por fila. */
  readonly right: Float32Array;
  /** Número de filas de `left`/`right`. */
  readonly size: number;
  /** Extensión vertical del tejido [0..1]. */
  readonly vTop: number;
  readonly vBottom: number;
  /** Fracción del encuadre cubierta por tejido [0..1]. */
  readonly coverage: number;
  /** Confianza de la silueta medida [0..1]. */
  readonly confidence: number;
  /** `true` si el contorno procede de la cámara (no del perfil anatómico). */
  readonly exact: boolean;
  /** Último contorno visible de este contacto, conservado mientras la lente queda cubierta. */
  readonly retained?: boolean;
  /** Borde anterior visible sólo para evitar saltos de presentación; no sirve para corregir la posición. */
  readonly transitionHeld?: boolean;
  /** Límites horizontales del tejido [0..1]. */
  readonly uLeft: number;
  readonly uRight: number;
  /** Revisión incremental (diagnóstico y depuración). */
  readonly revision: number;
}

/** Análisis PURO de un frame: sin reloj, sin canvas, sin estado. */
export interface SilhouetteAnalysis {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly rows: number;
  readonly vTop: number;
  readonly vBottom: number;
  readonly coverage: number;
  readonly solidity: number;
  readonly exact: boolean;
  readonly confidence: number;
  readonly uLeft: number;
  readonly uRight: number;
}

/** Búferes reutilizables del análisis (evitan asignar por frame). */
export interface SilhouetteScratch {
  readonly labels: Uint16Array;
  readonly stack: Int32Array;
  readonly tmp: Uint8Array;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly counts: Uint16Array;
}

export function createSilhouetteScratch(width: number, height: number): SilhouetteScratch {
  const n = Math.max(1, width * height);
  return {
    labels: new Uint16Array(n),
    stack: new Int32Array(n),
    tmp: new Uint8Array(n),
    left: new Float32Array(height),
    right: new Float32Array(height),
    counts: new Uint16Array(height),
  };
}

/**
 * Marca la máscara binaria de tejido con los umbrales canónicos del ROI.
 * `mask[i] = 1` cuando el píxel es rojo dominante y no está subexpuesto.
 */
export function tissueMaskFromFrame(
  data: Uint8ClampedArray,
  mask: Uint8Array,
  pixels: number,
): void {
  for (let i = 0, j = 0; i < pixels; i++, j += 4) {
    const r = data[j];
    const g = data[j + 1];
    const b = data[j + 2];
    mask[i] =
      r >= P.TISSUE_RED_MIN &&
      g >= P.TISSUE_GREEN_MIN &&
      r - (g + b) * 0.5 >= P.TISSUE_DOMINANCE_MIN
        ? 1
        : 0;
  }
}

/** Una pasada 3×3 (bordes replicados) de erosión o dilatación. */
function morphPass(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  dilate: boolean,
): void {
  const lastX = width - 1;
  const lastY = height - 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const up = (y > 0 ? y - 1 : 0) * width;
    const down = (y < lastY ? y + 1 : lastY) * width;
    for (let x = 0; x < width; x++) {
      const xl = x > 0 ? x - 1 : 0;
      const xr = x < lastX ? x + 1 : lastX;
      let v: number;
      if (dilate) {
        v =
          src[up + xl] | src[up + x] | src[up + xr] |
          src[row + xl] | src[row + x] | src[row + xr] |
          src[down + xl] | src[down + x] | src[down + xr];
      } else {
        v =
          src[up + xl] & src[up + x] & src[up + xr] &
          src[row + xl] & src[row + x] & src[row + xr] &
          src[down + xl] & src[down + x] & src[down + xr];
      }
      dst[row + x] = v;
    }
  }
}

/**
 * Apertura 3×3 (erosión + dilatación): elimina píxeles y destellos aislados.
 * No se aplica cierre porque el contorno se lee por bordes por fila y los huecos
 * internos no lo modifican.
 */
export function cleanSilhouetteMask(
  mask: Uint8Array,
  tmp: Uint8Array,
  width: number,
  height: number,
): void {
  morphPass(mask, tmp, width, height, false);
  morphPass(tmp, mask, width, height, true);
}

/**
 * Analiza la máscara binaria y devuelve el contorno por filas del mayor
 * componente conexo. Función PURA (sólo escribe en `scratch`).
 */
export function analyzeSilhouetteMask(
  mask: Uint8Array,
  width: number,
  height: number,
  scratch: SilhouetteScratch,
): SilhouetteAnalysis {
  const n = Math.max(1, width * height);
  const { labels, stack, left, right, counts } = scratch;

  labels.fill(0);
  let label = 0;
  let bestLabel = 0;
  let bestSize = 0;

  for (let start = 0; start < n; start++) {
    if (mask[start] === 0 || labels[start] !== 0) continue;
    label++;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = label;
    let size = 0;
    while (sp > 0) {
      const p = stack[--sp];
      size++;
      const x = p % width;
      const y = (p - x) / width;
      if (x > 0) {
        const q = p - 1;
        if (mask[q] !== 0 && labels[q] === 0) { labels[q] = label; stack[sp++] = q; }
      }
      if (x < width - 1) {
        const q = p + 1;
        if (mask[q] !== 0 && labels[q] === 0) { labels[q] = label; stack[sp++] = q; }
      }
      if (y > 0) {
        const q = p - width;
        if (mask[q] !== 0 && labels[q] === 0) { labels[q] = label; stack[sp++] = q; }
      }
      if (y < height - 1) {
        const q = p + width;
        if (mask[q] !== 0 && labels[q] === 0) { labels[q] = label; stack[sp++] = q; }
      }
    }
    if (size > bestSize) { bestSize = size; bestLabel = label; }
  }

  const coverage = bestSize / n;
  const denom = Math.max(1, width - 1);
  const empty = (): SilhouetteAnalysis => {
    left.fill(0.5);
    right.fill(0.5);
    counts.fill(0);
    return {
      left, right, rows: height,
      vTop: 0, vBottom: 1,
      coverage, solidity: 0,
      exact: false, confidence: 0,
      uLeft: 0.5, uRight: 0.5,
    };
  };

  if (bestLabel === 0 || bestSize < MIN_COMPONENT_PIXELS) {
    return empty();
  }

  counts.fill(0);
  let vTopRow = -1;
  let vBottomRow = -1;
  let minX = width;
  let maxX = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    let rowMin = width;
    let rowMax = -1;
    for (let x = 0; x < width; x++) {
      if (labels[row + x] !== bestLabel) continue;
      if (x < rowMin) rowMin = x;
      if (x > rowMax) rowMax = x;
    }
    if (rowMax >= 0) {
      left[y] = rowMin / denom;
      right[y] = rowMax / denom;
      counts[y] = rowMax - rowMin + 1;
      if (vTopRow < 0) vTopRow = y;
      vBottomRow = y;
      if (rowMin < minX) minX = rowMin;
      if (rowMax > maxX) maxX = rowMax;
    } else {
      left[y] = 0.5;
      right[y] = 0.5;
    }
  }

  if (vTopRow < 0 || vBottomRow < 0) return empty();

  // Rellena huecos verticales por interpolación entre las filas con tejido.
  let y = vTopRow;
  while (y <= vBottomRow) {
    if (counts[y] === 0) {
      let a = y - 1;
      while (a >= vTopRow && counts[a] === 0) a--;
      let b = y + 1;
      while (b <= vBottomRow && counts[b] === 0) b++;
      const la = a >= vTopRow ? left[a] : 0.5;
      const ra = a >= vTopRow ? right[a] : 0.5;
      const lb = b <= vBottomRow ? left[b] : 0.5;
      const rb = b <= vBottomRow ? right[b] : 0.5;
      const span = Math.max(1, b - a);
      for (let k = a + 1; k < b; k++) {
        const t = (k - a) / span;
        left[k] = la + (lb - la) * t;
        right[k] = ra + (rb - ra) * t;
      }
      y = b;
    } else {
      y++;
    }
  }

  const boxW = Math.max(1, maxX - minX + 1);
  const boxH = Math.max(1, vBottomRow - vTopRow + 1);
  const solidity = bestSize / (boxW * boxH);
  const verticalFraction = boxH / height;
  const exact =
    coverage >= MIN_COVERAGE &&
    coverage <= MAX_COVERAGE &&
    solidity >= MIN_SOLIDITY &&
    verticalFraction >= MIN_VERTICAL_FRACTION;
  const confidence = clamp01Finite(
    smoothstep(coverage, MIN_COVERAGE, MIN_COVERAGE * 2.6) *
      (0.35 + 0.65 * smoothstep(solidity, MIN_SOLIDITY, 0.86)),
  );

  return {
    left, right, rows: height,
    vTop: vTopRow / Math.max(1, height - 1),
    vBottom: vBottomRow / Math.max(1, height - 1),
    coverage,
    solidity,
    exact,
    confidence,
    uLeft: minX / denom,
    uRight: maxX / denom,
  };
}

/** Objeto interno reutilizado (la interfaz pública lo expone como sólo lectura). */
interface MutableSilhouette {
  left: Float32Array;
  right: Float32Array;
  size: number;
  vTop: number;
  vBottom: number;
  coverage: number;
  confidence: number;
  exact: boolean;
  retained: boolean;
  transitionHeld: boolean;
  uLeft: number;
  uRight: number;
  revision: number;
}

export interface FingerSilhouetteTrackerOptions {
  /** Lado mayor del búfer de trabajo (px). */
  maxSide?: number;
  /** Intervalo mínimo entre lecturas (ms). */
  minIntervalMs?: number;
  /** Constante de tiempo del suavizado (ms). */
  smoothTauMs?: number;
}

/**
 * Deriva la silueta del dedo del cuadro de vídeo, suavizada en el tiempo.
 *
 * No mide constantes fisiológicas ni inventa forma: cuando la cámara no ofrece
 * un contorno fiable (`exact = false`) el render cae al perfil anatómico. La
 * silueta nunca se usa para calcular BPM, SpO₂ ni presión.
 */
export class FingerSilhouetteTracker {
  private width = 0;
  private height = 0;
  private mask = new Uint8Array(0);
  private scratch: SilhouetteScratch | null = null;
  private smoothLeft = new Float32Array(0);
  private smoothRight = new Float32Array(0);
  private observedTop = 0;
  private observedBottom = 1;
  private previousExact = false;
  private previousRetained = false;
  private previousTransitionHeld = false;
  private initialized = false;
  private lastUpdate = Number.NEGATIVE_INFINITY;
  private lastFrameAt = Number.NEGATIVE_INFINITY;
  private lastSource: MediaProvider | null = null;
  private lastExactAt = Number.NEGATIVE_INFINITY;
  private revision = 0;

  private readonly maxSide: number;
  private readonly minIntervalMs: number;
  private readonly smoothTauMs: number;

  private readonly silhouette: MutableSilhouette;

  constructor(options: FingerSilhouetteTrackerOptions = {}) {
    this.maxSide = Math.min(SILHOUETTE_MAX_SIDE, Math.max(32, Math.round(options.maxSide ?? SILHOUETTE_MAX_SIDE)));
    this.minIntervalMs = Math.max(16, options.minIntervalMs ?? SILHOUETTE_MIN_INTERVAL_MS);
    this.smoothTauMs = Math.max(30, options.smoothTauMs ?? SILHOUETTE_SMOOTH_TAU_MS);
    this.silhouette = {
      left: new Float32Array(0),
      right: new Float32Array(0),
      size: 0,
      vTop: 0,
      vBottom: 1,
      coverage: 0,
      confidence: 0,
      exact: false,
      retained: false,
      transitionHeld: false,
      uLeft: 0.5,
      uRight: 0.5,
      revision: 0,
    };
  }

  /** Olvida el suavizado (cambio de cámara, nueva medición o caída de captura). */
  reset(): void {
    this.initialized = false;
    this.lastUpdate = Number.NEGATIVE_INFINITY;
    this.lastFrameAt = Number.NEGATIVE_INFINITY;
    this.lastSource = null;
    this.lastExactAt = Number.NEGATIVE_INFINITY;
    this.silhouette.size = 0;
    this.previousExact = false;
    this.previousRetained = false;
    this.previousTransitionHeld = false;
    // Evita que una nueva cámara pueda reutilizar por accidente una Path2D de
    // la sesión anterior que tuviera la misma revisión numérica.
    this.revision++;
  }

  private ensureScratch(width: number, height: number): void {
    if (this.width !== width || this.height !== height) {
      this.width = width;
      this.height = height;
      const n = width * height;
      this.mask = new Uint8Array(n);
      this.scratch = createSilhouetteScratch(width, height);
      this.smoothLeft = new Float32Array(height);
      this.smoothRight = new Float32Array(height);
      this.initialized = false;
    }
  }

  /**
   * Actualiza la silueta con el cuadro compartido por la captura PPG.
   * Devuelve el objeto reutilizado (válido hasta la siguiente actualización) o
   * `null` si todavía no hay vídeo/canvas.
   */
  update(source: HTMLVideoElement | null, nowMs: number): FingerSilhouette | null {
    if (
      !source ||
      (!getFingerPreviewCanvas(source, nowMs) &&
        (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0))
    ) {
      if (this.initialized || this.silhouette.size > 0) this.reset();
      return null;
    }
    const sourceObject = source.srcObject ?? null;
    if (sourceObject !== this.lastSource) {
      this.lastSource = sourceObject;
      this.lastFrameAt = Number.NEGATIVE_INFINITY;
      this.lastUpdate = Number.NEGATIVE_INFINITY;
      this.initialized = false;
      this.lastExactAt = Number.NEGATIVE_INFINITY;
      this.silhouette.size = 0;
      this.previousExact = this.previousRetained = this.previousTransitionHeld = false;
      this.revision++;
    }
    const frame = previewFrames.get(source);
    if (!frame || frame.source !== sourceObject || nowMs - frame.timestamp > SILHOUETTE_HOLD_MS) {
      if (this.initialized || this.silhouette.size > 0) this.reset();
      return null;
    }
    const elapsed = frame.timestamp - this.lastUpdate;
    if (frame.timestamp === this.lastFrameAt || (!frame.canvas && elapsed < this.minIntervalMs)) {
      if (this.silhouette.transitionHeld && nowMs - this.lastExactAt > SILHOUETTE_TRANSITION_MS) {
        this.silhouette.transitionHeld = false;
        this.previousTransitionHeld = false;
        this.silhouette.revision = ++this.revision;
      }
      return this.silhouette.size > 0 ? this.silhouette : null;
    }
    this.lastUpdate = frame.timestamp;
    this.lastFrameAt = frame.timestamp;
    const scale = Math.min(1, this.maxSide / Math.max(frame.width, frame.height));
    const width = Math.max(16, Math.round(frame.width * scale));
    const height = Math.max(16, Math.round(frame.height * scale));
    this.ensureScratch(width, height);
    const scratch = this.scratch;
    if (!scratch) return null;
    if (width === frame.width && height === frame.height) {
      tissueMaskFromFrame(frame.data, this.mask, width * height);
    } else {
      const reduced = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const from = 4 * (Math.floor(y * frame.height / height) * frame.width + Math.floor(x * frame.width / width));
          reduced.set(frame.data.subarray(from, from + 4), 4 * (y * width + x));
        }
      }
      tissueMaskFromFrame(reduced, this.mask, width * height);
    }
    cleanSilhouetteMask(this.mask, scratch.tmp, width, height);
    const analysis = analyzeSilhouetteMask(this.mask, width, height, scratch);

    const dt = Number.isFinite(elapsed) ? clamp(elapsed, 1, 1000) : 16;
    // Respuesta adaptativa inspirada en 1€: un desplazamiento coherente de
    // varias filas reduce el retardo; ruido local de borde mantiene el filtro.
    let displacement = 0;
    let support = 0;
    if (this.initialized && analysis.exact) {
      for (let i = 0; i < height; i++) {
        if (analysis.right[i] - analysis.left[i] <= SILHOUETTE_MIN_ROW_WIDTH ||
            this.smoothRight[i] - this.smoothLeft[i] <= SILHOUETTE_MIN_ROW_WIDTH) continue;
        displacement += (analysis.left[i] + analysis.right[i] - this.smoothLeft[i] - this.smoothRight[i]) * 0.5;
        support++;
      }
    }
    const speed = support ? Math.abs(displacement / support) / Math.max(0.016, dt / 1000) : 0;
    const tau = this.smoothTauMs / (1 + 2 * Math.min(1, speed));
    const a = 1 - Math.exp(-dt / tau);

    const retained = this.initialized && analysis.coverage > MAX_COVERAGE;
    let geometryChanged = false;
    if (analysis.exact && analysis.confidence >= 0.3) {
      if (!this.initialized || nowMs - this.lastExactAt > SILHOUETTE_HOLD_MS) {
        this.smoothLeft.set(analysis.left);
        this.smoothRight.set(analysis.right);
        this.initialized = true;
        this.observedTop = analysis.vTop;
        this.observedBottom = analysis.vBottom;
        geometryChanged = true;
      } else {
        // Una celda de la máscara es incertidumbre de cuantización, no movimiento.
        // No permitir que cambios de luminosidad arrastren el contorno en reposo.
        const horizontalNoise = 1.25 / Math.max(1, width - 1);
        const verticalNoise = 1.25 / Math.max(1, height - 1);
        if (Math.abs(analysis.vTop - this.observedTop) > verticalNoise ||
            Math.abs(analysis.vBottom - this.observedBottom) > verticalNoise) {
          this.observedTop = analysis.vTop;
          this.observedBottom = analysis.vBottom;
          geometryChanged = true;
        }
        const first = Math.round(this.observedTop * (height - 1));
        const last = Math.round(this.observedBottom * (height - 1));
        for (let i = 0; i < height; i++) {
          if (i < first || i > last) {
            if (this.smoothLeft[i] !== 0.5 || this.smoothRight[i] !== 0.5) geometryChanged = true;
            this.smoothLeft[i] = this.smoothRight[i] = 0.5;
            continue;
          }
          // No arrastrar una fila recién desaparecida hacia el centro ficticio.
          if (analysis.right[i] - analysis.left[i] <= SILHOUETTE_MIN_ROW_WIDTH) continue;
          const dl = analysis.left[i] - this.smoothLeft[i];
          const dr = analysis.right[i] - this.smoothRight[i];
          if (Math.abs(dl) > horizontalNoise) { this.smoothLeft[i] += a * dl; geometryChanged = true; }
          if (Math.abs(dr) > horizontalNoise) { this.smoothRight[i] += a * dr; geometryChanged = true; }
        }
      }
      this.lastExactAt = frame.timestamp;
    } else if (retained) {
      // Un sello completo no acredita el borde anterior ni renueva su vigencia.
    } else if (this.initialized && nowMs - this.lastExactAt > SILHOUETTE_HOLD_MS) {
      // Sin contorno fiable durante un tiempo: el siguiente válido arranca limpio.
      this.initialized = false;
    }

    const exact = analysis.exact && analysis.confidence >= 0.3 && this.initialized;
    // Nunca retener una escena vacía. El perfil anterior sólo se conserva
    // brevemente si aún se observa tejido y falta precisión del borde.
    const transitionHeld = !exact && this.initialized && analysis.coverage >= MIN_COVERAGE &&
      frame.timestamp - this.lastExactAt <= SILHOUETTE_TRANSITION_MS;
    if (geometryChanged || exact !== this.previousExact || retained !== this.previousRetained ||
        transitionHeld !== this.previousTransitionHeld) this.revision++;
    this.previousExact = exact;
    this.previousRetained = retained;
    this.previousTransitionHeld = transitionHeld;
    const sil = this.silhouette;
    sil.left = this.smoothLeft;
    sil.right = this.smoothRight;
    sil.size = height;
    // La extensión vertical se deriva del contorno YA suavizado: sigue al dedo
    // con la misma constante temporal que los bordes. Guardarla aparte en la
    // última silueta exacta la congelaba durante microcortes y descuadraba la
    // guía respecto al dedo visible.
    if (this.initialized) {
      let vT = 0;
      while (vT < height && this.smoothRight[vT] - this.smoothLeft[vT] <= SILHOUETTE_MIN_ROW_WIDTH) vT++;
      let vB = height - 1;
      while (vB > vT && this.smoothRight[vB] - this.smoothLeft[vB] <= SILHOUETTE_MIN_ROW_WIDTH) vB--;
      sil.vTop = Math.max(this.observedTop, Math.min(vT, height - 1) / Math.max(1, height - 1));
      sil.vBottom = Math.max(sil.vTop, Math.min(this.observedBottom, vB / Math.max(1, height - 1)));
    } else {
      sil.vTop = 0;
      sil.vBottom = 1;
    }
    sil.coverage = analysis.coverage;
    sil.confidence = analysis.confidence;
    sil.exact = exact;
    sil.retained = retained;
    sil.transitionHeld = transitionHeld;
    if (!retained && !transitionHeld) {
      sil.uLeft = analysis.uLeft;
      sil.uRight = analysis.uRight;
    }
    sil.revision = this.revision;
    return sil;
  }
}
