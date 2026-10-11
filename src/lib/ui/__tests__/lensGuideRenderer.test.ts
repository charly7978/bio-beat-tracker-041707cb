import { describe, expect, it } from 'vitest';
import {
  BEAT_WAVES_MAX,
  drawFingerGuide,
  drawLensChrome,
  lensGuideFrame,
  lensViewAlpha,
  lensViewScale,
  resetBeatWaves,
  type LensFrameParams,
} from '../lensGuideRenderer';

interface CtxRec {
  strokes: number;
  fills: number;
  ellipses: number;
  arcs: number;
  moveTos: Array<[number, number]>;
  lineTos: Array<[number, number]>;
  scales: Array<[number, number]>;
  fillTexts: string[];
  ellipseCalls: Array<{ cx: number; cy: number; rx: number; ry: number }>;
}

/** Proxy-ctx que registra geometría sin canvas real (jsdom no tiene 2D). */
function recCtx(): { ctx: CanvasRenderingContext2D; rec: CtxRec } {
  const rec: CtxRec = {
    strokes: 0,
    fills: 0,
    ellipses: 0,
    arcs: 0,
    moveTos: [],
    lineTos: [],
    scales: [],
    fillTexts: [],
    ellipseCalls: [],
  };
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    stroke: () => { rec.strokes++; },
    fill: () => { rec.fills++; },
    ellipse: (cx: number, cy: number, rx: number, ry: number) => {
      rec.ellipses++;
      rec.ellipseCalls.push({ cx, cy, rx, ry });
    },
    arc: () => { rec.arcs++; },
    moveTo: (x: number, y: number) => { rec.moveTos.push([x, y]); },
    lineTo: (x: number, y: number) => { rec.lineTos.push([x, y]); },
    scale: (x: number, y: number) => { rec.scales.push([x, y]); },
    fillText: (t: string) => { rec.fillTexts.push(t); },
  };
  const ctx = new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'string' && prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, rec };
}

function frame(overrides: Partial<LensFrameParams> = {}): LensFrameParams {
  return {
    cx: 100,
    cy: 100,
    radius: 60,
    phase: 'CALIBRATION',
    readout: { detected: true },
    frameW: 640,
    frameH: 480,
    now: 1_000,
    reducedMotion: false,
    appear: 1,
    lock: 1,
    ...overrides,
  };
}

describe('lensGuideFrame', () => {
  it('defaults to a circular lens without pulse so 2D and 3D share one shape', () => {
    const f = lensGuideFrame(frame());
    expect(f.tilt).toBe(1);
    expect(f.pulse).toBe(0);
    const tilted = lensGuideFrame(frame({ tilt: 0.3, pulse: 0.5 }));
    expect(tilted.tilt).toBe(0.3);
    expect(tilted.pulse).toBe(0.5);
  });
});

describe('intro helpers', () => {
  it('resolves opacity and scale from the same appear value', () => {
    expect(lensViewAlpha(0)).toBe(0);
    expect(lensViewAlpha(1)).toBe(1);
    expect(lensViewScale(1)).toBeCloseTo(1, 5);
    expect(lensViewScale(0)).toBeLessThan(1);
  });
});

describe('drawFingerGuide', () => {
  it('draws nothing for a tiny lens or before the intro starts', () => {
    const tiny = recCtx();
    drawFingerGuide(tiny.ctx, lensGuideFrame(frame({ radius: 2 })));
    expect(tiny.rec.strokes).toBe(0);
    expect(tiny.rec.fills).toBe(0);

    const hidden = recCtx();
    drawFingerGuide(hidden.ctx, lensGuideFrame(frame({ appear: 0 })));
    expect(hidden.rec.strokes).toBe(0);
    expect(hidden.rec.fills).toBe(0);
  });

  it('prints fewer ridges in LIVE_MONITORING than in CALIBRATION', () => {
    const live = recCtx();
    drawFingerGuide(live.ctx, lensGuideFrame(frame({ phase: 'LIVE_MONITORING' })));
    // 3 crestas + 1 trazo para la retícula de 4 marcas (sin centroide → sin vector).
    expect(live.rec.strokes).toBe(3 + 1);

    const cal = recCtx();
    drawFingerGuide(cal.ctx, lensGuideFrame(frame()));
    expect(cal.rec.strokes).toBeGreaterThan(live.rec.strokes);
  });

  it('omits the centroid marker when the pipeline reports no fingerCenter', () => {
    const { ctx, rec } = recCtx();
    drawFingerGuide(ctx, lensGuideFrame(frame({ readout: { detected: true } })));
    // Sin centroide: sólo la retícula usa moveTo/lineTo (4 marcas = 4 segmentos).
    expect(rec.lineTos).toHaveLength(4);
    // El núcleo de la huella sí se pinta (es el objetivo fijo, no un dato).
    expect(rec.arcs).toBeGreaterThan(0);
  });

  it('marks a mapped centroid and adds the correction vector only when off-center', () => {
    const centered = recCtx();
    drawFingerGuide(centered.ctx, lensGuideFrame(frame({
      readout: { detected: true, fingerCenter: { x: 0.5, y: 0.5 } },
    })));
    // En el centro óptico: marcador (elipse) sí, vector no.
    expect(centered.rec.ellipses).toBeGreaterThan(0);
    expect(centered.rec.lineTos).toHaveLength(4);

    const offCenter = recCtx();
    drawFingerGuide(offCenter.ctx, lensGuideFrame(frame({
      readout: { detected: true, fingerCenter: { x: 0.7, y: 0.5 } },
    })));
    // Fuera de centro: +1 segmento de vector + 2 de la punta de la flecha.
    expect(offCenter.rec.lineTos).toHaveLength(7);
  });

  it('drops the marker instead of inventing a position outside the visible crop', () => {
    // Crop cuadrado de 480px centrado en un frame de 640×480 → x<80px queda fuera.
    const { ctx, rec } = recCtx();
    drawFingerGuide(ctx, lensGuideFrame(frame({
      readout: { detected: true, fingerCenter: { x: 0.05, y: 0.5 } },
    })));
    expect(rec.lineTos).toHaveLength(4);
  });

  it('flattens every circle with the 3D tilt instead of leaving round marks', () => {
    const { ctx, rec } = recCtx();
    drawFingerGuide(ctx, lensGuideFrame(frame({ tilt: 0.3 })));
    expect(rec.scales).toContainEqual([1, 0.3]);
  });
});

describe('drawLensChrome', () => {
  it('shows the acquisition progress arc only while calibrating', () => {
    const cal = recCtx();
    drawLensChrome(cal.ctx, lensGuideFrame(frame({
      readout: { detected: true, progress: 0.5 },
    })));
    const calIdle = recCtx();
    drawLensChrome(calIdle.ctx, lensGuideFrame(frame({
      readout: { detected: true, progress: 0 },
    })));
    expect(cal.rec.strokes).toBeGreaterThan(calIdle.rec.strokes);
    expect(cal.rec.fillTexts).toContain('50%');

    const live = recCtx();
    drawLensChrome(live.ctx, lensGuideFrame(frame({
      phase: 'LIVE_MONITORING',
      readout: { detected: true, progress: 0.5 },
    })));
    // En PIP la onda manda: sin arco de progreso ni porcentaje grande.
    expect(live.rec.fillTexts).not.toContain('50%');
  });

  it('keeps the final static state when reduced motion is on', () => {
    const { ctx, rec } = recCtx();
    drawLensChrome(ctx, lensGuideFrame(frame({
      reducedMotion: true,
      readout: { detected: true, progress: 0.5 },
    })));
    // Aro + arco de progreso + etiqueta siguen: la información no se niega.
    expect(rec.strokes).toBeGreaterThan(0);
    expect(rec.fillTexts).toContain('50%');
    // La frase la dice el héroe DOM de la etapa; dentro del cristal va la
    // palabra de estado medida (sin cobertura medida → AJUSTA).
    expect(rec.fillTexts).toContain('AJUSTA');

    // Con cobertura suficiente la palabra pasa a CONTACTO: el cristal dice el
    // estado, no la fase.
    const locked = recCtx();
    drawLensChrome(locked.ctx, lensGuideFrame(frame({
      reducedMotion: true,
      readout: { detected: true, progress: 1, coverage: 0.9 },
    })));
    expect(locked.rec.fillTexts).toContain('CONTACTO');
  });

  it('expande una onda por cada latido REAL y ninguna con el pulso quieto', () => {
    resetBeatWaves();
    // Corona colapsada (crown=0): todo el cromo se pega al aro, así que
    // cualquier elipse entre 62.5 y el alcance es, sin ambigüedad, la onda.
    const opts = { crown: 0, reach: 110 };
    const waves = (rec: CtxRec): number =>
      rec.ellipseCalls.filter((e) => e.cx === 100 && e.cy === 100 && e.rx > 62.5 && e.rx <= 80.5).length;

    // Línea base: sin pulso no hay destello ni onda.
    const quiet = recCtx();
    drawLensChrome(quiet.ctx, lensGuideFrame(frame({ pulse: 0, now: 1_000, ...opts })));

    // Pico NUEVO (flanco de subida del pulso medido): destello + una onda.
    const beat = recCtx();
    drawLensChrome(beat.ctx, lensGuideFrame(frame({ pulse: 0.9, now: 1_200, ...opts })));
    expect(beat.rec.strokes).toBe(quiet.rec.strokes + 2);

    // La onda se expande con el reloj; el pulso sostenido no añade ondas.
    const later = recCtx();
    drawLensChrome(later.ctx, lensGuideFrame(frame({ pulse: 0.9, now: 1_260, ...opts })));
    expect(waves(later.rec)).toBe(1);
    expect(later.rec.strokes).toBe(beat.rec.strokes);

    // Y caduca a los 620 ms: sólo queda el destello del latido.
    const expired = recCtx();
    drawLensChrome(expired.ctx, lensGuideFrame(frame({ pulse: 0.9, now: 3_000, ...opts })));
    expect(expired.rec.strokes).toBe(quiet.rec.strokes + 1);
    resetBeatWaves();
  });

  it('nunca dibuja ondas de latido con reduced motion', () => {
    resetBeatWaves();
    const { ctx, rec } = recCtx();
    drawLensChrome(ctx, lensGuideFrame(frame({
      reducedMotion: true,
      pulse: 1,
      now: 1_400,
    })));
    const baseline = recCtx();
    drawLensChrome(baseline.ctx, lensGuideFrame(frame({ reducedMotion: true, pulse: 0 })));
    expect(rec.strokes).toBe(baseline.rec.strokes);
    resetBeatWaves();
  });

  it('comprime la corona dentro del alcance de la sala en vez de recortarla', () => {
    // Sin sala apretada el arco conserva su sitio nominal (1.12·R).
    const wide = recCtx();
    drawLensChrome(wide.ctx, lensGuideFrame(frame({
      readout: { detected: true, progress: 0.75 },
      crown: 1,
      reach: 60 * 1.6,
    })));
    const wideArc = wide.rec.ellipseCalls.find((e) => e.rx > 60 * 1.1 && e.rx < 60 * 1.2);
    expect(wideArc).toBeDefined();

    // Sala sin sitio: el arco se pega al cristal y nunca pasa del alcance.
    const tight = recCtx();
    drawLensChrome(tight.ctx, lensGuideFrame(frame({
      readout: { detected: true, progress: 0.75 },
      crown: 0.1,
      reach: 60 + 3,
    })));
    for (const e of tight.rec.ellipseCalls) {
      if (e.cx === 100 && e.cy === 100) expect(e.rx).toBeLessThanOrEqual(60 + 3);
    }
  });
});
