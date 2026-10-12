import { describe, expect, it, beforeEach } from 'vitest';
import {
  drawGrid3D,
  drawWaveRibbon3D,
  makeProjector,
  type FiducialMarks3D,
  type WaveCoord,
  type WaveGeom,
} from '../ppg3dProjection';
import {
  CARDIAC_WAVE_CONFIG,
  drawMetricsBar,
  type PpgRenderState,
} from '../ppgCanvasRenderer';
import { clearGradientCache } from '../gradientCache';

/** ctx stub que CUENTA creaciones de gradientes (el coste que la caché elimina). */
function countingCtx(counter: { n: number }): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {
    measureText: () => ({ width: 40 }),
    createLinearGradient: () => {
      counter.n++;
      return { addColorStop: () => undefined };
    },
    createRadialGradient: () => {
      counter.n++;
      return { addColorStop: () => undefined };
    },
  };
  return new Proxy(target, {
    get(t, prop) {
      if (typeof prop === 'string' && prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

/**
 * MURO VOLUMÉTRICO DE PIE SOBRE LA GRILLA — perspectiva 3D real, verificada
 * con aritmética.
 *
 * La onda NO es una cortina plana ni una lámina aplanada en el suelo: es un
 * muro DE PIE cuyo pie recorre la grilla en perspectiva (yaw temporal con la
 * MISMA `floorPoint` 1/z que filas y columnas, acotado al trapecio del piso)
 * y cuya amplitud sube PERPENDICULAR al piso con la 1/z de la profundidad de
 * cada muestra. Fósforo y fiduciales son la MISMA clínica del modo 2D.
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
  moveTos: Array<[number, number]>;
  ellipses: number;
  fills: number;
  strokes: number;
}

/** Proxy-ctx que registra geometría sin canvas real (jsdom no tiene 2D). */
function recCtx(): { ctx: CanvasRenderingContext2D; rec: CtxRec } {
  const rec: CtxRec = { beziers: 0, lineTos: [], moveTos: [], ellipses: 0, fills: 0, strokes: 0 };
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    bezierCurveTo: () => { rec.beziers++; },
    moveTo: (x: number, y: number) => { rec.moveTos.push([x, y]); },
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

/** Ancho medio del trapecio de la grilla (misma fórmula que drawGrid3D). */
function gridHalfX(plotW: number): number {
  return Math.ceil(19 / 2) * ((plotW * 1.45) / 19);
}

describe('ppg3dProjection — muro volumétrico de pie sobre la grilla', () => {
  it('1. el pie del muro cae EXACTAMENTE sobre la grilla (floorPoint idéntica)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const foot = proj.waveFootPoint(u);
      const z = proj.waveFootZ(u);
      expect(Math.abs(foot.y - (proj.horizonY + proj.floorSpanY / z))).toBeLessThan(1e-9);
      expect(Math.abs(foot.scale - 1 / z)).toBeLessThan(1e-9);
      expect(foot.y).toBeLessThanOrEqual(proj.nearY + 1e-9);
      // El pie es un punto del piso proyectado: x = vpX + xWorld/z con
      // xWorld = (u−0.5)·plotW·zX y zX = min(z, cota del trapecio).
      const halfX = gridHalfX(proj.plotW);
      const zX = Math.min(z, (2 * halfX) / proj.plotW);
      expect(Math.abs(foot.x - (proj.vpX + (u - 0.5) * proj.plotW * (zX / z)))).toBeLessThan(1e-9);
      // Invariante conductora: el pie NUNCA sobresale del trapecio de la grilla.
      expect(Math.abs(foot.x - proj.vpX)).toBeLessThanOrEqual(halfX / z + 1e-9);
    }
  });

  it('2. la cresta y su pie comparten la MISMA x de pantalla (muro vertical por muestra)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0, 0.2, 0.5, 0.8, 1]) {
      const foot = proj.waveFootPoint(u);
      for (const h of [0, 0.33, 0.66, 1]) {
        const crest = proj.waveCrestPoint(u, h);
        expect(Math.abs(crest.x - foot.x)).toBeLessThan(1e-9);
        // La cresta nunca baja del pie (altura perpendicular ≥ 0)…
        expect(crest.y).toBeLessThanOrEqual(foot.y);
      }
      // …y con amplitud real (h>0) siempre queda ENCIMA del pie.
      expect(proj.waveCrestPoint(u, 0.33).y).toBeLessThan(foot.y);
      // Fuera de la zona acotada (u=1, z=Z_NEAR), la extensión es la lineal.
      if (u === 1) {
        expect(Math.abs(foot.x - (proj.vpX + (u - 0.5) * proj.plotW))).toBeLessThan(1e-9);
      }
    }
  });

  it('3. la altura es PERPENDICULAR pura: la escala no depende de h y la caída es lineal en h', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.1, 0.5, 0.9]) {
      const foot = proj.waveFootPoint(u);
      const s = foot.scale;
      const c1 = proj.waveCrestPoint(u, 1);
      const c05 = proj.waveCrestPoint(u, 0.5);
      const c0 = proj.waveCrestPoint(u, 0);
      // Misma 1/z de su profundidad para cualquier amplitud (clave: el muro se
      // lee como un monitor real; la amplitud NO se aplanan en el piso).
      expect(c1.scale).toBe(s);
      expect(c05.scale).toBe(s);
      expect(c0.scale).toBe(s);
      // h=0 ⇒ cresta exactamente en el pie; caída lineal con h.
      expect(Math.abs(c0.y - foot.y)).toBeLessThan(1e-9);
      expect(Math.abs(foot.y - c05.y - 0.5 * (foot.y - c1.y))).toBeLessThan(1e-9);
      expect(c1.y).toBeLessThan(c05.y);
    }
  });

  it('4. el yaw temporal es monótono: u=1 en Z_NEAR y el extremo antiguo más hondo en la grilla', () => {
    const proj = makeProjector(baseState());
    expect(proj.waveFootZ(1)).toBe(proj.zNear);
    // De u=0 (extremo antiguo, más hondo) a u=1 (cabeza, fila frontal): z decrece.
    let prev = Infinity;
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const z = proj.waveFootZ(u);
      expect(z).toBeLessThan(prev);
      prev = z;
      expect(z).toBeGreaterThanOrEqual(proj.zNear);
      expect(z).toBeLessThan(proj.zFar);
    }
    // El pie se acerca al horizonte cuanto más profundo (más antiguo) es.
    expect(proj.waveFootPoint(0).y).toBeLessThan(proj.waveFootPoint(1).y);
    // La profundidad de la cresta (s(u)) decrece hacia el extremo antiguo.
    expect(proj.waveCrestPoint(0, 1).scale).toBeLessThan(proj.waveCrestPoint(1, 1).scale);
  });

  it('5. la extrusión Z forma una cinta volumétrica visible (cara superior trasera)', () => {
    const proj = makeProjector(baseState());
    for (const u of [0.1, 0.5, 0.9]) {
      for (const h of [0, 0.5, 1]) {
        const front = proj.waveCrestPoint(u, h);
        const back = proj.waveBackPoint(u, h);
        // Más atrás ⇒ más pequeño (perspectiva) y más arriba en pantalla.
        expect(back.scale).toBeLessThan(front.scale);
        expect(back.y).toBeLessThan(front.y);
        // La tapa se estrecha hacia el eje del muro (o coincide en su centro).
        expect(Math.abs(back.x - proj.vpX)).toBeLessThanOrEqual(
          Math.abs(front.x - proj.vpX) + 1e-9,
        );
      }
    }
    // El extrusión es finita y positiva (RIBBON_Z = 0.10).
    expect(proj.waveBackPoint(1, 0).scale).toBeLessThan(proj.waveFootPoint(1).scale);
    expect(proj.waveFootPoint(1).scale - proj.waveBackPoint(1, 0).scale).toBeGreaterThan(0);
  });

  it('6. intensity escala el yaw y la altura del muro (0.6 / 1.4 / clamp)', () => {
    const lo = makeProjector(baseState({ threeD: { enabled: true, intensity: 0.6 } }));
    const hi = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    const clamped = makeProjector(baseState({ threeD: { enabled: true, intensity: 99 } }));
    expect(lo.waveYawZ).toBeCloseTo(0.62 * 0.6, 9);
    expect(hi.waveYawZ).toBeCloseTo(0.62 * 1.4, 9);
    expect(clamped.waveYawZ).toBeCloseTo(hi.waveYawZ, 9);
    // Más intensidad ⇒ el pie antiguo se hunde más en la grilla…
    expect(lo.waveFootZ(0)).toBeLessThan(hi.waveFootZ(0));
    // …y la altura máxima del muro crece (más lift en todas las muestras).
    const loLift = lo.waveFootPoint(0.5).y - lo.waveCrestPoint(0.5, 1).y;
    const hiLift = hi.waveFootPoint(0.5).y - hi.waveCrestPoint(0.5, 1).y;
    expect(hiLift).toBeGreaterThan(loLift);
    // Incluso al máximo, el pie jamás sobresale del trapecio de la grilla.
    for (const p of [lo, hi, clamped]) {
      const halfX = gridHalfX(p.plotW);
      for (const u of [0, 0.1, 0.3, 0.5, 0.8, 1]) {
        const foot = p.waveFootPoint(u);
        expect(Math.abs(foot.x - p.vpX)).toBeLessThanOrEqual(halfX / p.waveFootZ(u) + 1e-9);
      }
    }
  });

  it('7. drawWaveRibbon3D: dentro del plot, reflejo clampeado, cabeza = última muestra real', () => {
    const { coords, geom } = synthCoords(600); // n impar → needLast (stride 2)
    const state = baseState();
    const { ctx, rec } = recCtx();
    expect(() => drawWaveRibbon3D(ctx, state, coords, geom, coords.length)).not.toThrow();
    expect(rec.beziers).toBeGreaterThan(0);
    expect(rec.fills).toBeGreaterThan(0);
    const { plot } = state.layout;
    const plotBottom = plot.y + plot.h;
    for (const [x, y] of rec.lineTos) {
      expect(x).toBeGreaterThanOrEqual(plot.x - 1);
      expect(x).toBeLessThanOrEqual(plot.x + plot.w + 1);
      expect(y).toBeGreaterThanOrEqual(plot.y - 1);
      // El reflejo exacto se clampea al borde inferior del plot (nunca se sale).
      expect(y).toBeLessThanOrEqual(plotBottom + 1);
    }
    // El primer trazo es la línea de contacto: arranca en el pie de la PRIMERA
    // muestra y termina en el pie de la ÚLTIMA muestra real (needLast preserva
    // la cabeza aunque stride no divida exacto).
    const proj = makeProjector(state);
    const u0 = clamp01((coords[0].x - plot.x) / plot.w);
    const uLast = clamp01((coords[coords.length - 1].x - plot.x) / plot.w);
    const foot0 = proj.waveFootPoint(u0);
    const footLast = proj.waveFootPoint(uLast);
    expect(Math.abs(rec.moveTos[0][0] - foot0.x)).toBeLessThan(1e-3);
    expect(Math.abs(rec.moveTos[0][1] - foot0.y)).toBeLessThan(1e-3);
    // La línea de contacto tiene pathN−1 lineTos (pathN = ceil(n/stride)).
    const pathN = Math.ceil(coords.length / 2);
    const contactEnd = rec.lineTos[pathN - 2];
    // La cabeza del contacto es el pie de la última muestra (x/y exactos).
    expect(contactEnd[0]).toBeCloseTo(footLast.x, 2);
    expect(contactEnd[1]).toBeCloseTo(footLast.y, 2);

    // Modo apagado (pre-revelado): fantasma gris, tampoco lanza.
    const idle = recCtx();
    expect(() =>
      drawWaveRibbon3D(idle.ctx, { ...state, traceRevealed: false }, coords, geom, coords.length),
    ).not.toThrow();
    expect(idle.rec.beziers).toBeGreaterThan(0);
  });

  it('8. el eje de amplitud vive sobre la cara del muro (u=0, alturas perpendiculares)', () => {
    const { ctx, rec } = recCtx();
    const state = baseState();
    drawGrid3D(ctx, state);
    const proj = makeProjector(state);
    const exp = CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT;
    const topY = proj.waveCrestPoint(0, Math.pow(1, exp)).y; // pct=1
    const botY = proj.waveCrestPoint(0, Math.pow(0, exp)).y; // pct=0
    // Los ticks del eje son segmentos de 6px en x = plot.x+2 → plot.x+8.
    const ticks = rec.lineTos.filter(([x]) => Math.abs(x - (state.layout.plot.x + 8)) < 0.01);
    expect(ticks.length).toBeGreaterThanOrEqual(5);
    for (const [, y] of ticks) {
      expect(y).toBeGreaterThanOrEqual(topY - 2);
      expect(y).toBeLessThanOrEqual(botY + 2);
    }
    // Cada tick respeta el mapeo exacto del render: h = pct^exp.
    for (let i = 0; i <= 4; i++) {
      const expected = proj.waveCrestPoint(0, Math.pow(i / 4, exp)).y;
      const tick = ticks.find(([, y]) => Math.abs(y - expected) < 1e-6);
      expect(tick).toBeDefined();
    }
  });

  it('9. los proyectores son puros y memoizados (misma key ⇒ mismo objeto)', () => {
    const a = makeProjector(baseState({ threeD: { enabled: true, intensity: 1 } }));
    const a2 = makeProjector(baseState({ threeD: { enabled: true, intensity: 1 } }));
    expect(a2).toBe(a); // memoización: cero allocations en régimen estable
    const b = makeProjector(baseState({ threeD: { enabled: true, intensity: 1.4 } }));
    expect(b).not.toBe(a);
    expect(b.waveYawZ).toBeGreaterThan(a.waveYawZ);
    const pa = a.waveCrestPoint(0.5, 0.5);
    const pb = b.waveCrestPoint(0.5, 0.5);
    expect(pb.y).not.toBe(pa.y);
  });

  it('10. guardrails de fluidez: n>512 decima sin lanzar y n<2/waveH≤0 son no-ops', () => {
    const big = synthCoords(2000);
    const state = baseState();
    const { ctx, rec } = recCtx();
    expect(() => drawWaveRibbon3D(ctx, state, big.coords, big.geom, big.coords.length)).not.toThrow();
    expect(rec.beziers).toBeGreaterThan(0);
    const plot = state.layout.plot;
    for (const [x, y] of rec.lineTos) {
      expect(x).toBeGreaterThanOrEqual(plot.x - 1);
      expect(x).toBeLessThanOrEqual(plot.x + plot.w + 1);
      expect(y).toBeGreaterThanOrEqual(plot.y - 1);
      expect(y).toBeLessThanOrEqual(plot.y + plot.h + 1);
    }

    const tiny = synthCoords(2);
    const empty = recCtx();
    expect(() => drawWaveRibbon3D(empty.ctx, state, tiny.coords.slice(0, 1), tiny.geom, 1)).not.toThrow();
    expect(empty.rec.beziers).toBe(0);
    expect(() =>
      drawWaveRibbon3D(empty.ctx, state, tiny.coords, { ...tiny.geom, waveH: 0 }, tiny.coords.length),
    ).not.toThrow();
    expect(empty.rec.beziers).toBe(0);
  });

  describe('caché de gradientes — el hot path no asigna estado en caliente', () => {
    beforeEach(() => {
      clearGradientCache();
    });

    it('12. drawGrid3D: la 2ª llamada con el mismo estado crea CERO gradientes', () => {
      const state = baseState();
      const cold = { n: 0 };
      drawGrid3D(countingCtx(cold), state);
      // Fondo + halo + ~19 columnas + lente + guía: el coste frío existe…
      expect(cold.n).toBeGreaterThan(10);
      const warm = { n: 0 };
      drawGrid3D(countingCtx(warm), state);
      // …pero en régimen estable todo sale de la caché.
      expect(warm.n).toBe(0);
    });

    it('13. drawMetricsBar: las 3 celdas reutilizan su degradado en caliente', () => {
      const state = baseState();
      const cold = { n: 0 };
      drawMetricsBar(countingCtx(cold), state);
      expect(cold.n).toBeGreaterThanOrEqual(3);
      const warm = { n: 0 };
      drawMetricsBar(countingCtx(warm), state);
      expect(warm.n).toBe(0);
    });

    it('14. drawWaveRibbon3D: cara del muro + reflejo salen de caché en caliente', () => {
      const { coords, geom } = synthCoords(600);
      const state = baseState();
      const cold = { n: 0 };
      drawWaveRibbon3D(countingCtx(cold), state, coords, geom, coords.length);
      expect(cold.n).toBeGreaterThan(0);
      const warm = { n: 0 };
      drawWaveRibbon3D(countingCtx(warm), state, coords, geom, coords.length);
      expect(warm.n).toBe(0);
    });
  });

  it('11. los fiduciales 3D usan la detección canónica pasada por el renderer', () => {
    const { coords, geom } = synthCoords();
    const state = baseState();
    const plot = state.layout.plot;
    const marks: FiducialMarks3D = {
      systolicPeaks: [
        { x: plot.x + plot.w * 0.5, y: plot.y + 160, val: 42.5, isArr: false },
      ],
      dicroticNotches: [],
      tidalWaves: [],
      diastolicTroughs: [],
    };
    const { ctx, rec } = recCtx();
    expect(() =>
      drawWaveRibbon3D(ctx, state, coords, geom, coords.length, marks),
    ).not.toThrow();
    // Calibre + anillo de impacto del pico canónico.
    expect(rec.ellipses).toBeGreaterThanOrEqual(1);
    expect(rec.strokes).toBeGreaterThan(0);
    expect(rec.fills).toBeGreaterThan(0);
  });
});

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
