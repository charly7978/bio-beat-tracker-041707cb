import { describe, expect, it } from 'vitest';
import {
  calibrationLensRadius,
  CALIBRATION_MAX_RADIUS,
  CALIBRATION_MIN_RADIUS,
  COVERAGE_MIN_FOR_GUIDE,
  createLensIntroClock,
  CROWN_ARC_OFFSET,
  CROWN_NOMINAL_MAX,
  crownOffset,
  advanceLensIntro,
  fingerOffsetFromCenter,
  mapFrameToLens,
  placementLensWindow,
  PLACEMENT_GROWTH_MAX,
  PLACEMENT_ROOM_INSET,
  resolveGuideTone,
} from '../lensGuide';

describe('lens guide geometry', () => {
  it('maps the center of landscape and portrait frames to the lens center', () => {
    expect(mapFrameToLens(0.5, 0.5, 1920, 1080)).toEqual({ u: 0.5, v: 0.5 });
    expect(mapFrameToLens(0.5, 0.5, 1080, 1920)).toEqual({ u: 0.5, v: 0.5 });
  });

  it('maps the square-crop edge and rejects centroids outside the visible crop', () => {
    const cropEdge = mapFrameToLens(420 / 1920, 0.5, 1920, 1080);
    expect(cropEdge?.u).toBeCloseTo(0);
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.1, y: 0.5 } }, 1920, 1080)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.5, y: 0.1 } }, 1080, 1920)).toBeNull();
  });

  it('does not map invalid frame sizes or non-finite/out-of-frame coordinates', () => {
    expect(mapFrameToLens(0.5, 0.5, 0, 480)).toBeNull();
    expect(mapFrameToLens(Number.NaN, 0.5, 640, 480)).toBeNull();
    expect(mapFrameToLens(1.1, 0.5, 640, 480)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true, fingerCenter: { x: 0.5, y: 0.5 } }, 0, 480)).toBeNull();
  });

  it('only draws a mapped marker for a detected finger', () => {
    const readout = { detected: true, fingerCenter: { x: 0.5, y: 0.5 } };
    expect(fingerOffsetFromCenter(readout, 640, 480)).toEqual({ u: 0.5, v: 0.5, distance: 0 });
    expect(fingerOffsetFromCenter({ ...readout, detected: false }, 640, 480)).toBeNull();
    expect(fingerOffsetFromCenter({ detected: true }, 640, 480)).toBeNull();
  });

  it('keeps the calibration guide within the available plot bounds', () => {
    // Llena el plot menos un margen de aire proporcional al alto.
    expect(calibrationLensRadius(296, 150)).toBe(72);
    // Plot grande: el tope de cordura manda.
    expect(calibrationLensRadius(700, 500)).toBe(CALIBRATION_MAX_RADIUS);
    // Plot diminuto: nunca baja del suelo útil.
    expect(calibrationLensRadius(100, 100)).toBe(72);
    expect(calibrationLensRadius(100, 100)).toBeLessThanOrEqual(100);
  });

  it('fills the plot instead of leaving wasted air on tall/wide screens', () => {
    // Antes (fracciones 0.50/0.42) un plot 360x400 daba 151; ahora llena.
    const tall = calibrationLensRadius(360, 400);
    expect(tall).toBeGreaterThan(151);
    expect(tall).toBeLessThanOrEqual(200 - 6); // semialto menos margen
    // El ancho manda cuando el plot es más estrecho que alto.
    expect(calibrationLensRadius(200, 400)).toBeLessThanOrEqual(100 - 6);
  });

  it('falls back to the minimum radius on invalid plot sizes', () => {
    expect(calibrationLensRadius(0, 480)).toBe(72);
    expect(calibrationLensRadius(Number.NaN, 480)).toBe(72);
    expect(calibrationLensRadius(-10, -10)).toBe(72);
  });
});

// ─── Sala de la ventana de referencia ───────────────────────────────────────

/**
 * Layout realista: el plot arranca bajo la banda de métricas (y=190) y el pie
 * HRV vive SIEMPRE por debajo de la tira de tendencia (plot + lowerH), nunca
 * dentro del plot.
 */
function roomInput(width: number, plotH: number, lowerH = 100) {
  const plot = { x: 12, y: 190, w: width - 24, h: plotH, centerY: 190 + plotH / 2 };
  return { width, plot, footerY: plot.y + plot.h + lowerH };
}

describe('placement room geometry', () => {
  it('crece dentro de la sala y NUNCA más del crecimiento sutil', () => {
    const input = roomInput(390, 391);
    const win = placementLensWindow(input);
    const classic = calibrationLensRadius(input.plot.w, input.plot.h);
    expect(win.radius).toBeGreaterThan(classic);
    expect(win.radius).toBeLessThanOrEqual(classic * PLACEMENT_GROWTH_MAX);
  });

  it('conserva el borde superior del cristal (despeje del héroe DOM)', () => {
    // Escritorio corto 1280x720: plot 1256x286, pie 50px bajo la tendencia.
    const input = roomInput(1280, 286);
    const win = placementLensWindow(input);
    const classic = calibrationLensRadius(input.plot.w, input.plot.h);
    const classicTop = input.plot.centerY - classic;
    expect(win.cy - win.radius).toBeCloseTo(classicTop, 6);
    // Y crece hacia abajo, no hacia arriba.
    expect(win.cy + win.radius).toBeGreaterThan(classicTop + 2 * classic);
  });

  it('mantiene el cristal y la corona DENTRO de la sala (nada recortado)', () => {
    for (const width of [320, 390, 430, 768, 1280, 1920]) {
      const input = roomInput(width, 400);
      const win = placementLensWindow(input);
      const arcR = crownOffset(CROWN_ARC_OFFSET, win.radius, win.crown, win.reach);
      // El arco (elemento más externo del cromo) cabe en la sala.
      expect(win.cy - arcR).toBeGreaterThanOrEqual(win.room.top - 0.5);
      expect(win.cy + arcR).toBeLessThanOrEqual(win.room.bottom + 0.5);
      expect(win.cx + arcR).toBeLessThanOrEqual(win.room.right + 0.5);
      expect(win.cx - arcR).toBeGreaterThanOrEqual(win.room.left - 0.5);
    }
  });

  it('comprime la corona cuando la sala aprieta y la deja nominal cuando sobra sitio', () => {
    // Pantalla alta (plot 1176x900): sobra sitio por encima del cristal.
    const tall = placementLensWindow(roomInput(1200, 900));
    expect(tall.crown).toBe(1);
    // Teléfono estrecho con plot bajo: la corona se pega al aro.
    const phone = placementLensWindow(roomInput(360, 280));
    expect(phone.crown).toBeLessThan(1);
    expect(phone.crown).toBeGreaterThan(0);
  });

  it('devuelve geometría clásica con layout inválido (sin inventar ventanas)', () => {
    const bad = placementLensWindow({ width: 0, plot: { x: 0, y: 0, w: 0, h: 0, centerY: 0 }, footerY: 0 });
    expect(bad.radius).toBe(CALIBRATION_MIN_RADIUS);
    const nan = placementLensWindow({
      width: Number.NaN,
      plot: { x: 0, y: 0, w: Number.NaN, h: 100, centerY: 50 },
      footerY: 200,
    });
    expect(nan.radius).toBe(CALIBRATION_MIN_RADIUS);
    const inverted = placementLensWindow(roomInput(390, 391, -500));
    expect(inverted.radius).toBeGreaterThanOrEqual(CALIBRATION_MIN_RADIUS);
  });

  it('nunca baja del radio mínimo aunque la sala sea diminuta', () => {
    const tiny = placementLensWindow(roomInput(200, 150));
    expect(tiny.radius).toBeGreaterThanOrEqual(72);
  });

  it('la sala respeta el aire mínimo con los bordes', () => {
    const win = placementLensWindow(roomInput(390, 391));
    expect(win.room.left).toBe(PLACEMENT_ROOM_INSET);
    expect(win.room.right).toBe(390 - PLACEMENT_ROOM_INSET);
    expect(win.room.top).toBe(190 - PLACEMENT_ROOM_INSET);
  });
});

describe('crownOffset', () => {
  it('aplica el desplazamiento nominal con corona completa', () => {
    const r = crownOffset(CROWN_ARC_OFFSET, 100, 1, 1000);
    expect(r).toBeCloseTo(112, 6);
  });

  it('comprime con la corona y nunca pasa del alcance de la sala', () => {
    expect(crownOffset(CROWN_ARC_OFFSET, 100, 0.5, 1000)).toBeCloseTo(106, 6);
    expect(crownOffset(CROWN_NOMINAL_MAX, 100, 1, 105)).toBeCloseTo(103.5, 6);
    // Con sala sin sitio, el elemento se pega al cristal: jamás se recorta.
    expect(crownOffset(CROWN_NOMINAL_MAX, 100, 1, 100.4)).toBeCloseTo(100.5, 6);
  });

  it('sanea entradas inválidas', () => {
    expect(crownOffset(Number.NaN, 100, 1, 200)).toBeCloseTo(100, 6);
    expect(crownOffset(0.1, 100, Number.NaN, 200)).toBeCloseTo(100, 6);
    expect(crownOffset(0.1, 100, 1, Number.NaN)).toBeCloseTo(100.5, 6);
  });
});

describe('lens guide states and intro clock', () => {
  it('does not claim good placement when coverage is absent or invalid', () => {
    expect(resolveGuideTone({ detected: true }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: Number.NaN }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: 1.1 }).locked).toBe(false);
    expect(resolveGuideTone({ detected: true, coverage: COVERAGE_MIN_FOR_GUIDE / 2 }).micro).toBe('CUBRE');
    expect(resolveGuideTone({ detected: true, coverage: COVERAGE_MIN_FOR_GUIDE }).micro).toBe('CONTACTO');
  });

  it('prioritizes excessive pressure and missing detection', () => {
    expect(resolveGuideTone({ detected: false, pressure: 'HEAVY' }).micro).toBe('SUELTA');
    expect(resolveGuideTone({ detected: false }).micro).toBe('COLOCA');
  });

  it('animates first contact even when the clock starts at zero and resets on phase change', () => {
    const clock = createLensIntroClock();
    const first = advanceLensIntro(clock, 'CALIBRATION', true, 0, false);
    expect(first.appear).toBe(0);
    expect(first.lock).toBe(0);
    expect(advanceLensIntro(clock, 'CALIBRATION', true, 260, false).lock).toBe(0.5);

    const nextPhase = advanceLensIntro(clock, 'LIVE_MONITORING', true, 1000, false);
    expect(nextPhase.appear).toBe(0);
    expect(nextPhase.lock).toBe(0);
  });

  it('resolves immediately without decorative motion when reduced motion is enabled', () => {
    const intro = advanceLensIntro(createLensIntroClock(), 'CALIBRATION', false, 10, true);
    expect(intro.appear).toBe(1);
    expect(intro.lock).toBe(1);
  });
});
