import { describe, expect, it } from 'vitest';
import {
  drawGrid3D,
  drawWaveRibbon3D,
  makeProjector,
  type WaveCoord,
  type WaveGeom,
} from '../ppg3dProjection';
import type { PpgRenderState } from '../ppgCanvasRenderer';

/**
 * ONDA RECOSTADA SOBRE LA GRILLA — perspectiva 3D real, verificada con aritmética.
 *
 * La onda ya NO es una cortina a profundidad fija: su base (h=0) se apoya en la
 * fila frontal de la grilla y la profundidad crece con la altura, proyectándose
 * muestra por muestra con la MISMA pinhole 1/z que la grilla. Estos tests
 * demuestran el recostado sin depender de la vista: apoyo, encogimiento
 * monótono, acercamiento al punto de fuga y sombra coherente en el piso.
 */
function baseState(overrides: Partial<PpgRenderState> = {}): PpgRenderState {
  return {
    layout: {
      width: 360, height: 640,
      header: { x: 0, y: 0, w: 360, h: 32 },
      metrics: { x: 0, y: 32, w: 360, h: 100 },
      plot: { x: 12, y: 140, w: 336, h: 300, centerY: 290 },
      trend: { x: 12, y: 444, w: 336, h: 70 },
      footer: { x: 0, y: 520, w: 360, h: 44 },
    },
    props: {
      quality: 70,
      isFingerDetected: true,
      measurementMode: 'finger',
      isMonitoring: true,
      isPeak: false,
      preserveResults: false,
      bpm: 72,
      spo2: 0,
      rrIntervals: [],
      elapsedTime: 10,
      perfusionIndex: 0.5,
      arrhythmiaCount: 0,
    },
    now: 10_000,
    displayBpm: 72,
    displaySpo2: 0,
    displaySys: 0,
    displayDia: 0,
    hrv: { sdnn: 0, rmssd: 0, pnn50: 0, cv: 0 },
    bpmStats: { min: 0, max: 0, sum: 0, n: 0 },
    bpmTrend: [],
    beatHistory: [],
    amplitudeStats: { min: -50, max: 50, range: 100 },
    waveGain: 4.2,
    sweepPulse: 0,
    ibiDisplay: 0,
    buffer: null,
    lastArrhythmiaCount: 0,
    pendingTrendArr: false,
    lastPeakProcessedTime: 0,
    arrActiveUntil: 0,
    traceRevealed: true,
    signalStrength: 1,
    threeD: { enabled: true, intensity: 1 },
    ...overrides,
  };
}

interface CtxRec {
  beziers: number;
  lineTos: Array<[number, number]>;
  ellipses: number;
  fills: number;
  strokes: number;
}

/** Proxy-ctx que registra geometría sin canvas real (jsdom no tiene 2D). */
function recCtx(): { ctx: CanvasRenderingContext2D; rec: CtxRec } {
  const rec: CtxRec = { beziers: 0, lineTos: [], ellipses: 0, fills: 0, strokes: 0 };
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    bezierCurveTo: () => { rec.beziers++; },
    lineTo: (x: number, y: number) => { rec.lineTos.push([x, y]); },
    ellipse: () => { rec.ellipses++; },
    fill: () => { rec.fills++; },
    stroke: () => { rec.strokes++; },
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

/** Sinusoide de 2 ciclos con un tramo de arritmia, en coordenadas 2D del plot. */
function synthCoords(n = 120): { coords: WaveCoord[]; geom: WaveGeom } {
  const plot = baseState().layout.plot;
  const waveH = 180;
  const waveBaseY = plot.y + 260;
  const coords: WaveCoord[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const v = Math.sin(t * Math.PI * 4);
    coords.push({
      x: Math.round(plot.x + t * plot.w),
      y: Math.round(waveBaseY - (v * 0.5 + 0.5) * waveH),
      isArr: i >= 80 && i < 92,
      val: v * 30,
    });
  }
  return { coords, geom: { waveBaseY, waveH, midValue: 0 } };
}

describe('ppg3dProjection — plano inclinado (onda recostada sobre la grilla)', () => {
  it('1. la base de la onda se apoya EXACTAMENTE en la fila frontal de la grilla', () => {
    const proj = makeProjector(baseState());
    const gridFrontY = proj.horizonY + proj.floorSpanY; // floorPoint(*, Z_NEAR).y
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const p = proj.wavePlanePoint(u, 0);
      expect(Math.abs(p.y - gridFrontY)).toBeLessThan(1e-9);
      expect(Math.abs(p.scale - 1)).toBeLessThan(1e-9);
    }
  });

  it('2. la escala decrece monótonamente con la altura (encogimiento real 1/z)', () => {
    const proj = makeProjector(baseState());
    let prev = Infinity;
    for (const h of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const s = proj.wavePlanePoint(0.5, h).scale;
      expect(s).toBeLessThan(prev);
      prev = s;
    }
  });

  it('3. las crestas se acercan al punto de fuga (recostado, no cortina)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.2, 0.8]) {
      const baseDist = Math.abs(proj.wavePlanePoint(u, 0).x - proj.vpX);
      const crestDist = Math.abs(proj.wavePlanePoint(u, 1).x - proj.vpX);
      expect(crestDist).toBeLessThan(baseDist);
    }
  });

  it('4. la sombra nunca cae por delante de la base y se hunde con la altura', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.1, 0.5, 0.9]) {
      const baseY = proj.wavePlanePoint(u, 0).y;
      for (const h of [0.25, 0.5, 1]) {
        expect(proj.waveFloorShadow(u, h).y).toBeLessThanOrEqual(baseY + 1e-9);
      }
      expect(proj.waveFloorShadow(u, 1).y).toBeLessThan(proj.waveFloorShadow(u, 0).y);
    }
  });

  it('5. intensity escala la inclinación (0.6→0.096, 1.4→0.224, con clamp)', () => {
    const lo = makeProjector(baseState({ threeD: { enabled: true, intensity: 0.6 } }));
    const hi = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    const clamped = makeProjector(baseState({ threeD: { enabled: true, intensity: 99 } }));
    expect(lo.waveTiltZ).toBeCloseTo(0.16 * 0.6, 9);
    expect(hi.waveTiltZ).toBeCloseTo(0.16 * 1.4, 9);
    expect(clamped.waveTiltZ).toBeCloseTo(hi.waveTiltZ, 9);
    // Menos inclinación ⇒ la cresta se encoge menos.
    expect(lo.wavePlanePoint(0.5, 1).scale).toBeGreaterThan(hi.wavePlanePoint(0.5, 1).scale);
  });

  it('6. la cresta trasera (grosor de cinta) nunca escala más que la frontal', () => {
    const proj = makeProjector(baseState());
    for (const h of [0, 0.5, 1]) {
      expect(proj.wavePlanePoint(0.5, h, 0.15).scale)
        .toBeLessThanOrEqual(proj.wavePlanePoint(0.5, h).scale);
    }
  });

  it('7. drawWaveRibbon3D dibuja dentro del plot y no lanza (revelado y apagado)', () => {
    const { coords, geom } = synthCoords();
    const state = baseState();
    const { ctx, rec } = recCtx();
    expect(() => drawWaveRibbon3D(ctx, state, coords, geom, coords.length)).not.toThrow();
    expect(rec.beziers).toBeGreaterThan(0);
    const { plot } = state.layout;
    for (const [x, y] of rec.lineTos) {
      expect(x).toBeGreaterThanOrEqual(plot.x - 1);
      expect(x).toBeLessThanOrEqual(plot.x + plot.w + 1);
      expect(y).toBeGreaterThanOrEqual(plot.y - 1);
      expect(y).toBeLessThanOrEqual(plot.y + plot.h + 1);
    }

    const idle = recCtx();
    expect(() =>
      drawWaveRibbon3D(idle.ctx, { ...state, traceRevealed: false }, coords, geom, coords.length),
    ).not.toThrow();
  });

  it('8. el eje de amplitud queda pegado al plano inclinado de la onda', () => {
    const { ctx, rec } = recCtx();
    const state = baseState();
    drawGrid3D(ctx, state);
    const proj = makeProjector(state);
    const topY = proj.wavePlanePoint(0, 1).y;
    const botY = proj.wavePlanePoint(0, 0).y;
    // Los ticks del eje son segmentos de 6px en x = plot.x+2 → plot.x+8.
    const ticks = rec.lineTos.filter(([x]) => Math.abs(x - (state.layout.plot.x + 8)) < 0.01);
    expect(ticks.length).toBeGreaterThanOrEqual(5);
    for (const [, y] of ticks) {
      expect(y).toBeGreaterThanOrEqual(topY - 2);
      expect(y).toBeLessThanOrEqual(botY + 2);
    }
  });

  it('9. los proyectores son independientes (sin estado compartido)', () => {
    const a = makeProjector(baseState({ threeD: { enabled: true, intensity: 1 } }));
    const tiltA = a.waveTiltZ;
    const b = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    expect(b.waveTiltZ).toBeGreaterThan(tiltA);
    expect(a.waveTiltZ).toBe(tiltA); // b no mutó a
    const pa = a.wavePlanePoint(0.5, 0.5);
    const pb = b.wavePlanePoint(0.5, 0.5);
    expect(pb.y).not.toBe(pa.y);
  });
});


