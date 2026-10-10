import { describe, it, expect, beforeEach } from 'vitest';
import { GymFaceTracker } from '../gymFaceTracker';

describe('GymFaceTracker', () => {
  let tracker: GymFaceTracker;

  beforeEach(() => {
    tracker = new GymFaceTracker();
  });

  it('no detecta rostro en cuadro negro o vacio', () => {
    const width = 64;
    const height = 64;
    const rgba = new Uint8ClampedArray(width * height * 4); // Todo 0 (negro)

    const result = tracker.processFrame({ data: rgba, width, height }, 1000);
    expect(result.faceDetected).toBe(false);
    expect(result.skinPixelCount).toBe(0);
    expect(result.rawRed).toBe(0);
    expect(result.rawGreen).toBe(0);
  });

  it('detecta parche de tono piel y localiza sub-ROIs de frente y pomulos', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Pintar region central con color piel tipico (R=180, G=130, B=100)
    // R > 95, G > 40, B > 20, R > G > B, (R - G) = 50 >= 15
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 180;
        rgba[idx + 1] = 130;
        rgba[idx + 2] = 100;
        rgba[idx + 3] = 255;
      }
    }

    // Procesar varios cuadros sucesivos para activar el umbral de deteccion consecutiva (>= 3)
    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const finalResult = tracker.processFrame({ data: rgba, width, height }, 1066);

    expect(finalResult.faceDetected).toBe(true);
    expect(finalResult.skinPixelCount).toBeGreaterThan(120);
    expect(finalResult.rawRed).toBeGreaterThan(150);
    expect(finalResult.rawGreen).toBeGreaterThan(100);
    expect(finalResult.confidence).toBeGreaterThan(0);

    // Verificar que las cajas de frente y pomulos estan acotadas dentro del cuadro
    expect(finalResult.foreheadBox.width).toBeGreaterThan(0);
    expect(finalResult.foreheadBox.height).toBeGreaterThan(0);
    expect(finalResult.foreheadBox.x + finalResult.foreheadBox.width).toBeLessThanOrEqual(width);
    expect(finalResult.cheeksBox.x + finalResult.cheeksBox.width).toBeLessThanOrEqual(width);
  });

  it('calcula velocidad optica y puntaje de movimiento con desplazamiento', () => {
    const width = 80;
    const height = 80;

    const createFrame = (offsetY: number): Uint8ClampedArray => {
      const buffer = new Uint8ClampedArray(width * height * 4);
      for (let y = 20 + offsetY; y < 55 + offsetY; y++) {
        for (let x = 25; x < 55; x++) {
          if (y >= 0 && y < height) {
            const idx = (y * width + x) * 4;
            buffer[idx] = 190;
            buffer[idx + 1] = 135;
            buffer[idx + 2] = 105;
            buffer[idx + 3] = 255;
          }
        }
      }
      return buffer;
    };

    // Frame 1 estacionario
    tracker.processFrame({ data: createFrame(0), width, height }, 1000);
    tracker.processFrame({ data: createFrame(0), width, height }, 1033);

    // Frame 3 con desplazamiento brusco vertical (cabeceo de trote)
    const movingResult = tracker.processFrame({ data: createFrame(10), width, height }, 1066);

    expect(movingResult.headVelocity).toBeGreaterThanOrEqual(0);
    expect(movingResult.motionScore).toBeGreaterThanOrEqual(0);
  });

  it('el metodo reset limpia la memoria de rastreo', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 180;
        rgba[idx + 1] = 130;
        rgba[idx + 2] = 100;
        rgba[idx + 3] = 255;
      }
    }

    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    tracker.processFrame({ data: rgba, width, height }, 1066);
    expect(tracker.processFrame({ data: rgba, width, height }, 1100).faceDetected).toBe(true);

    tracker.reset();

    // Inmediatamente despues del reset no debe estar detectado
    const afterReset = tracker.processFrame({ data: rgba, width, height }, 1200);
    expect(afterReset.faceDetected).toBe(false);
  });

  it('se autocalibra y detecta rostro en condiciones de luz tenue (LOW_LIGHT)', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Pintar parche de piel en penumbra (R=60, G=42, B=32) -> Y ~ 45
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 60;
        rgba[idx + 1] = 42;
        rgba[idx + 2] = 32;
        rgba[idx + 3] = 255;
      }
    }

    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const res = tracker.processFrame({ data: rgba, width, height }, 1066);

    expect(res.faceDetected).toBe(true);
    expect(res.skinPixelCount).toBeGreaterThan(60);
    expect(res.illuminationStatus).toBeDefined();
    expect(res.ambientLuminance).toBeGreaterThan(20);
  });

  it('AFE-PWF: congela la caja con frames identicos (bit-exacta, sin jitter)', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 180;
        rgba[idx + 1] = 130;
        rgba[idx + 2] = 100;
        rgba[idx + 3] = 255;
      }
    }
    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const third = tracker.processFrame({ data: rgba, width, height }, 1066);
    const fourth = tracker.processFrame({ data: rgba, width, height }, 1100);
    // Sin movimiento real la medición no tiembla: caja idéntica y flag frozen.
    expect(third.faceDetected).toBe(true);
    expect(fourth.frozen).toBe(true);
    expect(fourth.faceBox).toEqual(third.faceBox);
  });

  it('AFE-PWF: cinco sub-ROIs con pesos que suman 1 y glabela acotada', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 180;
        rgba[idx + 1] = 130;
        rgba[idx + 2] = 100;
        rgba[idx + 3] = 255;
      }
    }
    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const res = tracker.processFrame({ data: rgba, width, height }, 1066);
    expect(res.faceDetected).toBe(true);
    expect(res.subRoi).toHaveLength(5);
    const ids = (res.subRoi ?? []).map((s) => s.id);
    expect(ids).toEqual(['foreheadLeft', 'foreheadRight', 'glabella', 'cheekLeft', 'cheekRight']);
    const wSum = (res.subRoi ?? []).reduce((a, s) => a + s.weight, 0);
    expect(wSum).toBeCloseTo(1, 6);
    expect(res.fusionDegraded).toBe(false);
    expect(res.glabellaBox).toBeDefined();
    const gl = res.glabellaBox!;
    expect(gl.x + gl.width).toBeLessThanOrEqual(width);
    expect(gl.y + gl.height).toBeLessThanOrEqual(height);
    // Parche uniforme: todas válidas con piel real promediada.
    for (const s of res.subRoi ?? []) {
      expect(s.valid).toBe(true);
      expect(s.skinPixels).toBeGreaterThanOrEqual(12);
    }
  });

  it('AFE-PWF: la mascara excluye oclusiones y degrada con gracia (sin inventar)', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 180;
        rgba[idx + 1] = 130;
        rgba[idx + 2] = 100;
        rgba[idx + 3] = 255;
      }
    }
    // Oclusión sintética (pelo/gafas): bloque negro desde la fila 20 — cubre
    // la banda de pómulos que el detector computa, dejando piel arriba para
    // que la detección global se sostenga.
    for (let y = 20; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 5;
        rgba[idx + 1] = 5;
        rgba[idx + 2] = 5;
        rgba[idx + 3] = 255;
      }
    }
    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const res = tracker.processFrame({ data: rgba, width, height }, 1066);
    expect(res.faceDetected).toBe(true);
    // La fusión sigue con las regiones visibles y lo declara.
    expect(res.fusionDegraded).toBe(true);
    const valid = (res.subRoi ?? []).filter((s) => s.valid);
    expect(valid.length).toBeGreaterThanOrEqual(2);
    expect(valid.length).toBeLessThan(5);
    const wSum = (res.subRoi ?? []).reduce((a, s) => a + s.weight, 0);
    expect(wSum).toBeCloseTo(1, 6);
    for (const s of res.subRoi ?? []) {
      if (!s.valid) expect(s.weight).toBe(0);
    }
    // La señal sigue siendo piel real (frente/glabela), no el bloque negro.
    expect(res.rawRed).toBeGreaterThan(100);
    expect(Number.isFinite(res.rawRed)).toBe(true);
    expect(Number.isFinite(res.rawGreen)).toBe(true);
    expect(Number.isFinite(res.rawBlue)).toBe(true);
  });

  it('AFE-PWF: con oclusion masiva usa el respaldo global de piel (honesto, finito)', () => {
    // Dos blobs de piel en esquinas opuestas (p. ej. mano + brazo) con hueco
    // central: la caja los abarca pero las 5 sub-ROIs caen en fondo.
    const width = 120;
    const height = 120;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const blob = (x0: number, y0: number): void => {
      for (let y = y0; y < y0 + 15; y++) {
        for (let x = x0; x < x0 + 15; x++) {
          const idx = (y * width + x) * 4;
          rgba[idx] = 180;
          rgba[idx + 1] = 130;
          rgba[idx + 2] = 100;
          rgba[idx + 3] = 255;
        }
      }
    };
    blob(10, 80);
    blob(95, 10);
    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    const res = tracker.processFrame({ data: rgba, width, height }, 1066);
    expect(res.faceDetected).toBe(true);
    expect(res.fusionDegraded).toBe(true);
    const valid = (res.subRoi ?? []).filter((s) => s.valid);
    expect(valid.length).toBeLessThan(2);
    // Respaldo = piel segmentada real: finito y con tono de piel, sin ceros.
    expect(res.rawRed).toBeGreaterThan(100);
    expect(res.rawGreen).toBeGreaterThan(50);
    expect(Number.isFinite(res.rawRed)).toBe(true);
    expect(Number.isFinite(res.rawGreen)).toBe(true);
    expect(Number.isFinite(res.rawBlue)).toBe(true);
  });

  it('se autocalibra y adapta ante iluminacion fria / fluorescente (COOL_LIGHT)', () => {
    const width = 80;
    const height = 80;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Parche bajo luz fluorescente/LED fría con azul elevado (R=145, G=135, B=125)
    for (let y = 15; y < 65; y++) {
      for (let x = 15; x < 65; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 145;
        rgba[idx + 1] = 135;
        rgba[idx + 2] = 125;
        rgba[idx + 3] = 255;
      }
    }

    tracker.processFrame({ data: rgba, width, height }, 1000);
    tracker.processFrame({ data: rgba, width, height }, 1033);
    tracker.processFrame({ data: rgba, width, height }, 1066);
    const res = tracker.processFrame({ data: rgba, width, height }, 1100);

    expect(res.faceDetected).toBe(true);
    expect(res.isCalibrated).toBe(true);
    expect(res.rawRed).toBeGreaterThan(120);
  });
});

