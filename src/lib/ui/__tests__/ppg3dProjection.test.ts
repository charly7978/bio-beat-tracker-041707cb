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
 * ONDA LITERALMENTE SOBRE LA GRILLA — perspectiva 3D real, verificada con aritmética.
 *
 * La onda NO es una cortina frente al piso ni un plano inclinado: el piso de la
 * grilla ES el plano de la onda. Cada muestra se proyecta con la MISMA
 * `floorPoint` 1/z que las filas y columnas de la grilla (tiempo → lateral del
 * piso, amplitud → profundidad del piso). Estos tests demuestran el recostado
 * sin depender de la vista: identidad exacta con la proyección de la grilla,
 * encogimiento monótono 1/z, convergencia al punto de fuga y base sobre la
 * fila frontal.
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

describe('ppg3dProjection — onda sobre el plano de la grilla (misma pinhole 1/z)', () => {
  it('1. la base de la onda (h=0) cae EXACTAMENTE sobre la fila frontal de la grilla', () => {
    const proj = makeProjector(baseState());
    const gridFrontY = proj.horizonY + proj.floorSpanY; // floorPoint(*, Z_NEAR).y
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const p = proj.waveFloorPoint(u, 0);
      expect(Math.abs(p.y - gridFrontY)).toBeLessThan(1e-9);
      expect(Math.abs(p.scale - 1)).toBeLessThan(1e-9);
      expect(Math.abs(p.x - (proj.vpX + (u - 0.5) * proj.plotW))).toBeLessThan(1e-9);
    }
  });

  it('2. cada punto de la onda es EXACTAMENTE un punto de la grilla (floorPoint idéntica)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.1, 0.35, 0.5, 0.72, 0.95]) {
      for (const h of [0, 0.25, 0.5, 0.75, 1]) {
        const wave = proj.waveFloorPoint(u, h);
        const grid = proj.floorPoint((u - 0.5) * proj.plotW, proj.waveZAt(h));
        expect(wave.x).toBe(grid.x);
        expect(wave.y).toBe(grid.y);
        expect(wave.scale).toBe(grid.scale);
      }
    }
  });

  it('3. la escala decrece monótonamente con la amplitud (encogimiento real 1/z)', () => {
    const proj = makeProjector(baseState());
    let prev = Infinity;
    for (const h of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      const s = proj.waveFloorPoint(0.5, h).scale;
      expect(s).toBeLessThan(prev);
      prev = s;
    }
  });

  it('4. las crestas se elevan hacia el horizonte y convergen al punto de fuga (recostadas, no cortina)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.2, 0.8]) {
      const base = proj.waveFloorPoint(u, 0);
      const crest = proj.waveFloorPoint(u, 1);
      // Se hunden en el piso: y sube hacia el horizonte.
      expect(crest.y).toBeLessThan(base.y);
      // La profundidad las acerca al punto de fuga (x se comprime hacia vpX).
      expect(Math.abs(crest.x - proj.vpX)).toBeLessThan(Math.abs(base.x - proj.vpX));
      // Y se encogen con la misma 1/z del piso.
      expect(crest.scale).toBeLessThan(base.scale);
    }
  });

  it('5. la onda vive SIEMPRE sobre la grilla visible: waveZAt(0)=Z_NEAR y waveZAt(1)<Z_FAR', () => {
    const proj = makeProjector(baseState());
    expect(proj.waveZAt(0)).toBe(proj.zNear);
    for (const intensity of [0.6, 1, 1.4]) {
      const p = makeProjector(baseState({ threeD: { enabled: true, intensity } }));
      expect(p.waveZAt(1)).toBeGreaterThan(p.zNear);
      expect(p.waveZAt(1)).toBeLessThan(p.zFar);
    }
  });

  it('6. intensity escala la profundidad en el piso (0.6→1.02, 1.4→2.38, con clamp)', () => {
    const lo = makeProjector(baseState({ threeD: { enabled: true, intensity: 0.6 } }));
    const hi = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    const clamped = makeProjector(baseState({ threeD: { enabled: true, intensity: 99 } }));
    expect(lo.waveDepthSpan).toBeCloseTo(1.7 * 0.6, 9);
    expect(hi.waveDepthSpan).toBeCloseTo(1.7 * 1.4, 9);
    expect(clamped.waveDepthSpan).toBeCloseTo(hi.waveDepthSpan, 9);
    // Más profundidad ⇒ la cresta se encoge más (se hunde más en el piso).
    expect(lo.waveFloorPoint(0.5, 1).scale).toBeGreaterThan(hi.waveFloorPoint(0.5, 1).scale);
  });

  it('7. las columnas fiduciales suben PERPENDICULARES al piso (altura real escalada 1/z)', () => {
    const proj = makeProjector(baseState());
    for (const h of [0, 0.5, 1]) {
      const floor = proj.waveFloorPoint(0.5, h);
      const top = proj.waveRisePoint(0.5, h, 0.16);
      expect(top.x).toBe(floor.x); // vertical en pantalla: solo cambia y
      expect(top.y).toBeLessThan(floor.y); // sube hacia el horizonte
      expect(top.scale).toBe(floor.scale); // misma 1/z que su base
    }
  });

  it('8. drawWaveRibbon3D dibuja dentro del plot y no lanza (revelado y apagado)', () => {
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

  it('9. el eje de amplitud se coloca en las profundidades del piso de la onda', () => {
    const { ctx, rec } = recCtx();
    const state = baseState();
    drawGrid3D(ctx, state);
    const proj = makeProjector(state);
    const topY = proj.floorPoint(0, proj.waveZAt(1)).y; // amplitud máxima, más profunda
    const botY = proj.floorPoint(0, proj.waveZAt(0)).y; // fila frontal
    // Los ticks del eje son segmentos de 6px en x = plot.x+2 → plot.x+8.
    const ticks = rec.lineTos.filter(([x]) => Math.abs(x - (state.layout.plot.x + 8)) < 0.01);
    expect(ticks.length).toBeGreaterThanOrEqual(5);
    for (const [, y] of ticks) {
      expect(y).toBeGreaterThanOrEqual(topY - 2);
      expect(y).toBeLessThanOrEqual(botY + 2);
    }
  });

  it('10. los proyectores son independientes (sin estado compartido)', () => {
    const a = makeProjector(baseState({ threeD: { enabled: true, intensity: 1 } }));
    const spanA = a.waveDepthSpan;
    const b = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    expect(b.waveDepthSpan).toBeGreaterThan(spanA);
    expect(a.waveDepthSpan).toBe(spanA); // b no mutó a
    const pa = a.waveFloorPoint(0.5, 0.5);
    const pb = b.waveFloorPoint(0.5, 0.5);
    expect(pb.y).not.toBe(pa.y);
  });
});
