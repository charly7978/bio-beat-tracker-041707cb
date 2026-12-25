import { describe, it, expect } from 'vitest';
import {
  analyzeSilhouetteMask,
  cleanSilhouetteMask,
  createSilhouetteScratch,
  tissueMaskFromFrame,
  SILHOUETTE_MAX_SIDE,
  FingerSilhouetteTracker,
  publishFingerPreviewFrame,
  clearFingerPreviewFrame,
  getFingerPreviewCanvas,
  getFingerPreviewCaptureTime,
} from '../fingerSilhouetteTracker';

function ellipseMask(
  width: number,
  height: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) mask[y * width + x] = 1;
    }
  }
  return mask;
}

function rectMask(
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) mask[y * width + x] = 1;
  }
  return mask;
}

const W = 96;
const H = 54;

function analyze(mask: Uint8Array, width = W, height = H) {
  const scratch = createSilhouetteScratch(width, height);
  return analyzeSilhouetteMask(mask, width, height, scratch);
}

describe('tissueMaskFromFrame — misma definición física que el ROI', () => {
  it('marca rojo dominante y descarta gris, subexpuesto y verde bajo', () => {
    const data = new Uint8ClampedArray([
      200, 50, 20, 255, // tejido: rojo dominante
      128, 128, 128, 255, // gris: sin dominio
      10, 5, 5, 255, // subexpuesto
      100, 5, 5, 255, // verde bajo el mínimo
    ]);
    const mask = new Uint8Array(4);
    tissueMaskFromFrame(data, mask, 4);
    expect(Array.from(mask)).toEqual([1, 0, 0, 0]);
  });
});

describe('analyzeSilhouetteMask — contorno por filas', () => {
  it('detecta una elipse y expone su extensión y bordes reales', () => {
    const mask = ellipseMask(W, H, W / 2, H / 2, 20, 14);
    const a = analyze(mask);

    expect(a.exact).toBe(true);
    expect(a.coverage).toBeGreaterThan(0.12);
    expect(a.coverage).toBeLessThan(0.22);
    // La elipse vive entre las filas 13 y 41 (centro 27, radio 14).
    expect(a.vTop).toBeGreaterThan(0.18);
    expect(a.vTop).toBeLessThan(0.30);
    expect(a.vBottom).toBeGreaterThan(0.70);
    expect(a.vBottom).toBeLessThan(0.82);
    // En la fila central el borde izquierdo ≈ 28/95 y el derecho ≈ 68/95.
    const mid = Math.floor((a.vTop + a.vBottom) * 0.5 * (H - 1));
    expect(a.left[mid]).toBeGreaterThan(0.25);
    expect(a.left[mid]).toBeLessThan(0.35);
    expect(a.right[mid]).toBeGreaterThan(0.65);
    expect(a.right[mid]).toBeLessThan(0.75);
    expect(a.left[mid]).toBeLessThan(a.right[mid]);
    // Solidez alta: la elipse casi llena su caja.
    expect(a.solidity).toBeGreaterThan(0.7);
    expect(a.confidence).toBeGreaterThan(0.5);
    expect(a.uLeft).toBeGreaterThan(0.2);
    expect(a.uRight).toBeLessThan(0.8);
  });

  it('sin tejido no afirma silueta', () => {
    const a = analyze(new Uint8Array(W * H));
    expect(a.exact).toBe(false);
    expect(a.coverage).toBe(0);
    expect(a.vTop).toBe(0);
    expect(a.vBottom).toBe(1);
    for (let i = 0; i < a.rows; i++) {
      expect(a.left[i]).toBe(0.5);
      expect(a.right[i]).toBe(0.5);
    }
  });

  it('si el tejido cubre todo el cuadro no hay contorno útil (cae al perfil anatómico)', () => {
    const a = analyze(new Uint8Array(W * H).fill(1));
    expect(a.coverage).toBe(1);
    expect(a.exact).toBe(false);
  });

  it('un tejido de una sola fila no tiene extensión vertical suficiente', () => {
    const mask = rectMask(W, H, 10, 20, 80, 20);
    const a = analyze(mask);
    expect(a.exact).toBe(false);
  });

  it('conserva el mayor componente conexo y descarta reflejos sueltos', () => {
    const mask = ellipseMask(W, H, 40, 27, 18, 13);
    // Dos destellos aislados lejos del dedo.
    mask[3 * W + 3] = 1;
    mask[3 * W + 4] = 1;
    mask[(H - 4) * W + (W - 4)] = 1;
    const a = analyze(mask);
    expect(a.exact).toBe(true);
    // El centroide del contorno sigue anclado al elipse, no a los destellos.
    expect(a.uLeft).toBeGreaterThan(0.15);
    expect(a.uRight).toBeLessThan(0.65);
    expect(a.vTop).toBeGreaterThan(0.15);
    expect(a.vBottom).toBeLessThan(0.85);
  });
});

describe('cleanSilhouetteMask — apertura y cierre 3×3', () => {
  it('elimina un píxel aislado', () => {
    const mask = new Uint8Array(W * H);
    mask[10 * W + 10] = 1;
    const tmp = new Uint8Array(W * H);
    cleanSilhouetteMask(mask, tmp, W, H);
    expect(mask.reduce((acc, v) => acc + v, 0)).toBe(0);
  });

  it('conserva un bloque macizo', () => {
    const mask = rectMask(W, H, 20, 15, 60, 40);
    const before = mask.reduce((acc, v) => acc + v, 0);
    const tmp = new Uint8Array(W * H);
    cleanSilhouetteMask(mask, tmp, W, H);
    const after = mask.reduce((acc, v) => acc + v, 0);
    expect(after).toBeGreaterThan(before * 0.9);
    expect(after).toBeLessThan(before * 1.1);
  });
});

describe('SILHOUETTE_MAX_SIDE — contrato público', () => {
  it('expone el lado mayor de trabajo', () => {
    expect(SILHOUETTE_MAX_SIDE).toBeGreaterThanOrEqual(64);
    expect(SILHOUETTE_MAX_SIDE).toBeLessThanOrEqual(128);
  });
});

describe('captura compartida para la previsualización', () => {
  it('no necesita otro canvas y rechaza cuadros caducados o de otra cámara', () => {
    const video = document.createElement('video');
    Object.defineProperties(video, {
      srcObject: { value: {}, writable: true },
      readyState: { value: 2 },
      videoWidth: { value: W },
      videoHeight: { value: H },
    });
    const data = new Uint8ClampedArray(W * H * 4);
    const mask = ellipseMask(W, H, W / 2, H / 2, 20, 14);
    for (let i = 0; i < mask.length; i++) {
      data.set(mask[i] ? [200, 50, 20, 255] : [128, 128, 128, 255], i * 4);
    }
    const frame = { data, width: W, height: H } as ImageData;
    const tracker = new FingerSilhouetteTracker();
    expect(tracker.update(video, 1000)).toBeNull();
    publishFingerPreviewFrame(video, frame, 1000);
    data.fill(0); // El buffer del DSP puede transferirse o reutilizarse.
    const silhouette = tracker.update(video, 1001);
    expect(silhouette?.exact).toBe(true);
    const revision = silhouette?.revision;
    expect(tracker.update(video, 1010)?.revision).toBe(revision);
    publishFingerPreviewFrame(video, frame, 1033.4);
    expect(tracker.update(video, 1034)?.revision).toBeGreaterThan(revision ?? 0);
    expect(tracker.update(video, 1600)).toBeNull();
    publishFingerPreviewFrame(video, frame, 1700);
    Object.defineProperty(video, 'srcObject', { value: {} });
    expect(tracker.update(video, 1701)).toBeNull();
    clearFingerPreviewFrame(video);
    expect(tracker.update(video, 1702)).toBeNull();
  });
});


describe('contorno anclado a la evidencia', () => {
  it('no desplaza el borde por cuantización de una celda; responde a un desplazamiento real', () => {
    const video = document.createElement('video');
    Object.defineProperties(video, { srcObject: { value: {} }, readyState: { value: 2 }, videoWidth: { value: W }, videoHeight: { value: H } });
    const tracker = new FingerSilhouetteTracker({ minIntervalMs: 16 });
    const canvas = document.createElement('canvas');
    function observe(x: number, at: number) {
      const mask = ellipseMask(W, H, x, H / 2, 20, 14);
      const data = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < mask.length; i++) data.set(mask[i] ? [200, 50, 20, 255] : [128, 128, 128, 255], i * 4);
      publishFingerPreviewFrame(video, { data, width: W, height: H } as ImageData, at, canvas);
      return tracker.update(video, at);
    }
    const first = observe(40, 1000)!;
    expect(getFingerPreviewCanvas(video, 1001)).toBe(canvas);
    expect(getFingerPreviewCaptureTime(video, 1001)).toBe(1000);
    expect(getFingerPreviewCaptureTime(video, 1600)).toBeNull();
    expect(getFingerPreviewCanvas(video, 1600)).toBeNull();
    expect(first.exact).toBe(true);
    const before = first.left.slice();
    const rev = first.revision;
    expect(observe(41, 1034)?.revision).toBe(rev);
    expect(observe(40, 1068)?.left).toEqual(before);
    expect(observe(47, 1102)?.revision).toBeGreaterThan(rev);
    expect(observe(47, 1136)?.left[Math.floor(H / 2)]).toBeGreaterThan(before[Math.floor(H / 2)]);
  });
});


describe('transición visual con evidencia', () => {
  it('mantiene brevemente el borde si la lente queda cubierta, sin declararlo exacto', () => {
    const video = document.createElement('video');
    Object.defineProperties(video, { srcObject: { value: {} }, readyState: { value: 2 }, videoWidth: { value: W }, videoHeight: { value: H } });
    const tracker = new FingerSilhouetteTracker();
    const canvas = document.createElement('canvas');
    function observe(mask: Uint8Array, at: number) {
      const data = new Uint8ClampedArray(W * H * 4);
      for (let i = 0; i < mask.length; i++) data.set(mask[i] ? [200, 50, 20, 255] : [128, 128, 128, 255], i * 4);
      publishFingerPreviewFrame(video, { data, width: W, height: H } as ImageData, at, canvas);
      return tracker.update(video, at)!;
    }
    expect(observe(ellipseMask(W, H, W/2, H/2, 20, 14), 1000).exact).toBe(true);
    const full = new Uint8Array(W * H).fill(1);
    const held = observe(full, 1034);
    expect(held.exact).toBe(false);
    expect(held.transitionHeld).toBe(true);
    expect(observe(full, 1200).transitionHeld).toBe(false);
    expect(observe(ellipseMask(W, H, W/2, H/2, 20, 14), 1234).exact).toBe(true);
    const empty = observe(new Uint8Array(W * H), 1268);
    expect(empty.exact).toBe(false);
    expect(empty.transitionHeld).toBe(false);
  });
});

it('Camera2 conserva el cuadro real cuando WebView pierde dimensiones y lo retira al cambiar de fuente', () => {
  const video = document.createElement('video');
  video.srcObject = {} as MediaStream;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const data = new Uint8ClampedArray(64 * 48 * 4);
  const mask = ellipseMask(64, 48, 32, 24, 18, 14);
  mask.forEach((v, i) => data.set(v ? [200,50,20,255] : [128,128,128,255], i * 4));
  const tracker = new FingerSilhouetteTracker();
  publishFingerPreviewFrame(video, { data, width:64, height:48 } as ImageData, 1000, canvas, 993);
  expect(getFingerPreviewCanvas(video, 1010)).toBe(canvas);
  expect(getFingerPreviewCaptureTime(video, 1010)).toBe(993);
  expect(tracker.update(video, 1010)?.exact).toBe(true);
  expect(getFingerPreviewCanvas(video, 1600)).toBeNull();
  video.srcObject = {} as MediaStream;
  expect(getFingerPreviewCanvas(video, 1011)).toBeNull();
  expect(tracker.update(video, 1011)).toBeNull();
});
