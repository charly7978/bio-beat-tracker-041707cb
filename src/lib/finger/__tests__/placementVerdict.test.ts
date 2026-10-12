import { describe, expect, it } from 'vitest';
import {
  PLACEMENT_VERDICT_TOLERANCES as T,
  computeCoreCentroid,
  computeOcclusionScore,
  resolvePlacementVerdict,
  type PlacementMeasurements,
} from '../placementVerdict';
import { computeFingerEnsemble } from '../fingerContactSignature';

/** Dedo bien colocado: todos los ejes en tolerancia. */
const good: PlacementMeasurements = {
  occlusionScore: 0.82,
  centroidDx: 0.02,
  centroidDy: -0.03,
  saturationRatio: 0.01,
  underexposureRatio: 0.05,
  perfusionIndex: 0.0012,
  periodicidad: 0.45,
  roiRedCv: 0.048,
  redDominance: 62,
  rg: 1.16,
  rb: 1.34,
  motionVariance: 0.008,
};

/**
 * EL CASO DE REGRESIÓN DEL FALSO POSITIVO.
 * Móvil apoyado en una mesa, sin dedo: escena estática, brillante y uniforme.
 * Hoy el ensemble puntúa ~0.91 y la UI dice "PERFECTO".
 */
const staticBrightScene: PlacementMeasurements = {
  occlusionScore: 0.05,
  centroidDx: 0,
  centroidDy: 0,
  saturationRatio: 0,
  underexposureRatio: 0,
  perfusionIndex: 0,
  periodicidad: 0,
  roiRedCv: 0,
  redDominance: 0,
  rg: 1,
  rb: 1,
  motionVariance: 0,
};

describe('placementVerdict', () => {
  it('declara OPTIMAL solo con todos los ejes en tolerancia', () => {
    const v = resolvePlacementVerdict(good);
    expect(v.verdict).toBe('OPTIMAL');
    expect(v.blocking).toBeNull();
    expect(v.confidence).toBe(1);
  });

  it('NUNCA declara OPTIMAL en escena estática y brillante sin dedo', () => {
    const v = resolvePlacementVerdict(staticBrightScene);
    expect(v.verdict).toBe('ABSENT');
    expect(v.verdict).not.toBe('OPTIMAL');
  });

  it('el ensemble sí puntúa alto en esa misma escena — el bug documentado', () => {
    // Superficie plana y clara: bright 1.0, cover 0.7, hist 1.0, temp 1.0.
    const ensemble = computeFingerEnsemble(
      { red: 200, green: 190, blue: 185, coverage: 0.6, fingerScore: 0.5 },
      new Uint8ClampedArray(400).fill(180),
      0,
    );
    expect(ensemble.ensembleScore).toBeGreaterThan(0.5);
    // Y sin embargo el veredicto de colocación lo rechaza: no hay pulso.
    const v = resolvePlacementVerdict({ ...staticBrightScene, occlusionScore: 0.6 });
    expect(v.verdict).toBe('ALIGNING');
  });

  it('pulsatility es condición necesaria: sin PI no hay OPTIMAL', () => {
    const v = resolvePlacementVerdict({ ...good, perfusionIndex: 0 });
    expect(v.verdict).not.toBe('OPTIMAL');
    expect(v.axes.find((a) => a.id === 'pulsatility')?.ok).toBe(false);
  });

  it('pulsatility es condición necesaria: sin periodicidad no hay OPTIMAL', () => {
    const v = resolvePlacementVerdict({ ...good, periodicidad: 0 });
    expect(v.verdict).not.toBe('OPTIMAL');
  });

  it('ningún eje compensa a otro: pulso perfecto con dedo descentrado no es OPTIMAL', () => {
    const v = resolvePlacementVerdict({ ...good, centroidDx: 0.8, centroidDy: 0.7 });
    expect(v.verdict).toBe('ALIGNING');
    expect(v.blocking?.id).toBe('centering');
  });

  it('dedo descentrado da instrucción direccional accionable', () => {
    const v = resolvePlacementVerdict({ ...good, centroidDx: 0.6, centroidDy: 0.6 });
    expect(v.headline).toMatch(/derecha/);
    expect(v.headline).toMatch(/abajo/);
  });

  it('fuga de luz en el anillo bloquea la cobertura', () => {
    const v = resolvePlacementVerdict({ ...good, occlusionScore: 0.3 });
    expect(v.axes.find((a) => a.id === 'occlusion')?.ok).toBe(false);
    expect(v.verdict).toBe('ALIGNING');
  });

  it('saturación indica presión excesiva, no posición perfecta', () => {
    const v = resolvePlacementVerdict({ ...good, saturationRatio: 0.2 });
    expect(v.axes.find((a) => a.id === 'pressure')?.instruction).toMatch(/Afloja/);
    expect(v.verdict).not.toBe('OPTIMAL');
  });

  it('perfusión baja indica presión insuficiente', () => {
    const v = resolvePlacementVerdict({ ...good, perfusionIndex: 0.0001 });
    expect(v.axes.find((a) => a.id === 'pressure')?.instruction).toMatch(/Aprieta/);
  });

  it('movimiento bloquea el veredicto óptimo', () => {
    const v = resolvePlacementVerdict({ ...good, motionVariance: 0.09 });
    expect(v.axes.find((a) => a.id === 'stability')?.ok).toBe(false);
    expect(v.verdict).not.toBe('OPTIMAL');
  });

  it('croma inválido bloquea aunque haya pulso', () => {
    const v = resolvePlacementVerdict({ ...good, rb: 1.0, redDominance: 0 });
    expect(v.axes.find((a) => a.id === 'chroma')?.ok).toBe(false);
    expect(v.verdict).not.toBe('OPTIMAL');
  });

  it('expone los seis ejes para la UI', () => {
    const v = resolvePlacementVerdict(good);
    expect(v.axes).toHaveLength(6);
    expect(v.axes.map((a) => a.id)).toEqual([
      'occlusion',
      'centering',
      'pressure',
      'pulsatility',
      'chroma',
      'stability',
    ]);
  });

  it('es determinista: misma entrada, mismo veredicto', () => {
    expect(resolvePlacementVerdict(good)).toEqual(resolvePlacementVerdict(good));
  });

describe('computeOcclusionScore', () => {
  it('anillo oscuro = oclusión total', () => {
    expect(computeOcclusionScore(new Array(40).fill(20))).toBe(1);
  });

  it('anillo brillante = sin oclusión', () => {
    expect(computeOcclusionScore(new Array(40).fill(240))).toBe(0);
  });

  it('media luna de fuga da oclusión parcial', () => {
    const ring = new Array(40).fill(20);
    for (let i = 0; i < 20; i++) ring[i] = 240;
    expect(computeOcclusionScore(ring)).toBeCloseTo(0.5, 5);
  });

  it('anillo vacío no inventa oclusión', () => {
    expect(computeOcclusionScore([])).toBe(0);
  });

  it('respeta el umbral de oscuridad configurable', () => {
    expect(computeOcclusionScore([50, 50], 40)).toBe(0);
    expect(computeOcclusionScore([50, 50], 60)).toBe(1);
  });
});

describe('computeCoreCentroid', () => {
  it('núcleo centrado da desplazamiento nulo', () => {
    const lum = new Array(100).fill(0);
    lum[44] = 200;
    lum[45] = 200;
    lum[54] = 200;
    lum[55] = 200;
    const c = computeCoreCentroid(lum, 10, 10);
    expect(Math.abs(c.dx)).toBeLessThan(0.2);
    expect(Math.abs(c.dy)).toBeLessThan(0.2);
  });

  it('núcleo a la derecha da dx positivo', () => {
    const lum = new Array(100).fill(0);
    lum[18] = 200;
    expect(computeCoreCentroid(lum, 10, 10).dx).toBeGreaterThan(0);
  });

  it('núcleo a la izquierda da dx negativo', () => {
    const lum = new Array(100).fill(0);
    lum[70] = 200;
    expect(computeCoreCentroid(lum, 10, 10).dx).toBeLessThan(0);
  });

  it('rejilla vacía no inventa centrado', () => {
    const c = computeCoreCentroid(new Array(100).fill(0), 10, 10);
    expect(c.dx).toBe(0);
    expect(c.dy).toBe(0);
  });

  it('dimensiones inválidas degradan sin lanzar', () => {
    expect(computeCoreCentroid([1, 2], 0, 10)).toEqual({ dx: 0, dy: 0 });
    expect(computeCoreCentroid([1, 2], 10, 10)).toEqual({ dx: 0, dy: 0 });
  });

  it('el desplazamiento está acotado a [-1, 1]', () => {
    const lum = new Array(100).fill(0);
    lum[99] = 255;
    const c = computeCoreCentroid(lum, 10, 10);
    expect(c.dx).toBeLessThanOrEqual(1);
    expect(c.dy).toBeLessThanOrEqual(1);
    expect(c.dx).toBeGreaterThanOrEqual(-1);
    expect(c.dy).toBeGreaterThanOrEqual(-1);
  });
});

  it('prioriza el eje que el usuario puede arreglar con la mano', () => {
    // Pulso bueno pero anillo con fuga: debe guiar por cobertura, no por pulso.
    const v = resolvePlacementVerdict({ ...good, occlusionScore: 0.2 });
    expect(v.blocking?.id).toBe('occlusion');
  });

  it('todas las tolerancias son números finitos (guarda anti-NaN)', () => {
    for (const [key, value] of Object.entries(T)) {
      expect(typeof value).toBe('number');
      expect(Number.isFinite(value)).toBe(true);
    }
  });

  it('ningún eje produce NaN con medidas al límite', () => {
    for (const m of [good, staticBrightScene]) {
      for (const a of resolvePlacementVerdict(m).axes) {
        expect(Number.isFinite(a.value)).toBe(true);
      }
    }
  });

  it('las tolerancias canónicas son coherentes', () => {
    expect(T.OCCLUSION_ABSENT).toBeLessThan(T.OCCLUSION_MIN);
    expect(T.SATURATION_MAX).toBeLessThan(0.2);
    expect(T.MOTION_MAX).toBeLessThan(0.1);
  });
});
