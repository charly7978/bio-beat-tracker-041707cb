import { describe, expect, it } from 'vitest';
import {
  WELL_CROP_FRAC,
  WELL_VEIL,
  deriveWellGuide,
  registerPlacementGuide,
  fingerprintRidges,
  frameToCrop,
  projectWellUV,
  wellVeilAt,
  type WellGuideInput,
} from '../fingerPlacementOverlay';
import { computeFloorPreviewGeometry } from '../ppg3dProjection';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import type { PpgRenderState } from '../ppgCanvasRenderer';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { inferOpticalGuide } from '../opticalGuideModel';

const PLOT = { x: 12, y: 132, w: 366, h: 542, centerY: 403 };

function makeState(): PpgRenderState {
  return {
    layout: {
      width: 390,
      height: 844,
      header: { x: 0, y: 0, w: 390, h: 36 },
      metrics: { x: 0, y: 36, w: 390, h: 93 },
      plot: PLOT,
      trend: { x: 12, y: 677, w: 366, h: 80 },
      footer: { x: 0, y: 754, w: 390, h: 42 },
    },
    threeD: { intensity: 1 },
  } as unknown as PpgRenderState;
}

function evidence(
  overrides: Partial<FingerPlacementEvidence> = {},
): FingerPlacementEvidence {
  return {
    score: 0.8,
    pressure: 'IDEAL',
    pressureScore: 0.5,
    pressureAxis: 'NONE',
    blanching: 0,
    seal: 0.62,
    pulsatility: 0.9,
    perfusedFraction: 0.7,
    placement: 'CENTERED',
    centroid: { x: 0.5, y: 0.5 },
    offset: { x: 0, y: 0 },
    alignment: 1,
    readiness: 'READY',
    failing: [],
    guidance: {
      action: 'HOLD',
      headline: 'CONTACTO ÓPTIMO',
      detail: '',
      progress: 1,
      confidence: 0.9,
    },
    etiology: {
      cause: 'OPTIMAL',
      confidence: 0.9,
      alternatives: [],
      explanation: '',
      headline: 'CONTACTO ÓPTIMO',
      action: 'HOLD',
      evidence: [],
    },
    coverage: 0.62,
    centering: 1,
    stability: 1,
    motion: 0.05,
    ...overrides,
  } as unknown as FingerPlacementEvidence;
}

function view(overrides: Partial<WellGuideInput> = {}) {
  const base: WellGuideInput = {
    evidence: evidence(),
    hasVideo: true,
    nowMs: 1000,
    beatPulse: 0,
    reducedMotion: false,
    ...overrides,
  };
  return deriveWellGuide(base);
}

describe('deriveWellGuide — colocación asistida por la señal observada', () => {
  it('inicia con una única instrucción cuando hay cámara y todavía no llega evidencia', () => {
    const v = view({ evidence: undefined });
    expect(v.phase).toBe('SEARCH');
    expect(v.instruction).toBe('Apoyá el dedo');
    expect(v.ghostVisible).toBe(false);
  });

  it('sin vídeo, no declara captura aunque conserve un veredicto anterior', () => {
    const v = view({ hasVideo: false, opticalSignalVerified: true });
    expect(v.phase).toBe('INACTIVE');
    expect(v.readiness).toBe('INACTIVE');
    expect(v.ghostVisible).toBe(false);
  });

  it('un dedo centrado con readiness READY no confirma pulso por sí solo', () => {
    const v = view();
    expect(v.phase).toBe('SETTLING');
    expect(v.instruction).toBe('Buscando señal…');
    expect(v.detail).toBe('Dejá el dedo donde está.');
    expect(v.ghostVisible).toBe(false);
  });

  it('confirma contacto de punta y descentrado al verificar el pulso', () => {
    const v = view({
      opticalSignalVerified: true,
      placementCorrection: { u: -0.3, v: 0.2 },
      evidence: evidence({
        placement: 'EDGE',
        readiness: 'ALIGNING',
        seal: 0.18,
        alignment: 0.28,
        centroid: { x: 0.73, y: 0.42 },
      }),
    });
    expect(v.readiness).toBe('READY');
    expect(v.phase).toBe('LOCKED');
    expect(v.instruction).toBe('Capturando');
    expect(v.ghostVisible).toBe(false);
    expect(v.directionHint).toBeUndefined();
  });

  it('retira la confirmación cuando el router deja de verificar la señal', () => {
    const v = view({ opticalSignalVerified: false, beatPulse: 1 });
    expect(v.phase).toBe('SETTLING');
    expect(v.lock).toBe(0);
  });

  it.each(['CENTER', 'REPOSITION', 'PRESS_MORE', 'RELEASE', 'FIX_SATURATION'] as const)(
    'una etiqueta diagnóstica %s no interrumpe la búsqueda con una orden',
    action => {
      const v = view({
        evidence: evidence({
          placement: 'EDGE',
          readiness: 'ALIGNING',
          centroid: { x: 0.85, y: 0.5 },
          guidance: { ...evidence().guidance, action },
        }),
      });
      expect(v.phase).toBe('SETTLING');
      expect(v.ghostVisible).toBe(false);
      expect(v.directionHint).toBeUndefined();
      expect(v.correction).toEqual({ u: 0, v: 0 });
    },
  );

  it('la corrección calibrada puede apuntar en dirección contraria al centro', () => {
    const v = view({
      evidence: evidence({ placement: 'EDGE', centroid: { x: 0.75, y: 0.4 }, seal: 0.28 }),
      placementCorrection: { u: 0.15, v: -0.12 },
    });
    expect(v.phase).toBe('ALIGN');
    expect(v.ghostVisible).toBe(true);
    expect(v.ghost).toEqual({ u: 0.75, v: 0.4 });
    expect(v.correction).toEqual({ u: 0.15, v: -0.12 });
    expect(v.detail).toBe('Hacia arriba y a la derecha.');
  });

  it.each([{ u: Number.NaN, v: 0 }, { u: 1.1, v: 0.3 }, { u: 0.01, v: -0.01 }])(
    'suprime una corrección inválida o imperceptible',
    placementCorrection => expect(view({ placementCorrection }).phase).toBe('SETTLING'),
  );

  it('la mira permanece en el centro aunque la región óptica se adapte', () => {
    const opticalCenter = { u: 0.68, v: 0.22 };
    expect(view({ opticalCenter }).target).toEqual({ u: 0.5, v: 0.5 });
    expect(view({ opticalCenter, evidence: undefined }).target).toEqual({ u: 0.5, v: 0.5 });
  });

  it('la búsqueda puede mostrar el progreso medido sin añadir texto', () => {
    const v = view({ acquisitionProgress: 0.65 });
    expect(v.stabilizationProgress).toBe(0.65);
    expect(v.instruction).toBe('Buscando señal…');
  });

  it('con movimiento reducido el barrido se congela', () => {
    const a = view({ reducedMotion: true, nowMs: 0 });
    const b = view({ reducedMotion: true, nowMs: 900 });
    expect(a.scan).toBe(b.scan);
    expect(a.breath).toBe(1);
  });
});

describe('frameToCrop — la guía y el vídeo comparten recorte', () => {
  it('mapea el recorte central exacto del vídeo', () => {
    const inset = (1 - WELL_CROP_FRAC) / 2;
    expect(frameToCrop(inset)).toBeCloseTo(0, 6);
    expect(frameToCrop(0.5)).toBeCloseTo(0.5, 6);
    expect(frameToCrop(1 - inset)).toBeCloseTo(1, 6);
  });
});

describe('projectWellUV — inversa exacta del pintado por franjas', () => {
  it('recupera la fila de pantalla desde la v del recorte (ida y vuelta)', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    for (const y of [geo.farY + 2, (geo.farY + geo.nearY) / 2, geo.nearY - 2]) {
      const v = geo.sourceVAt(y);
      const p = projectWellUV(geo, 0.5, v);
      expect(p.y).toBeCloseTo(y, 6);
    }
  });

  it('extremidad: v=0 cae en el borde lejano y v=1 en el cercano', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    expect(projectWellUV(geo, 0.5, 0).y).toBeCloseTo(geo.farY, 6);
    expect(projectWellUV(geo, 0.5, 1).y).toBeCloseTo(geo.nearY, 6);
  });

  it('u=0 y u=1 caen en los bordes del trapecio a esa profundidad', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    const v = 0.4;
    const left = projectWellUV(geo, 0, v);
    const right = projectWellUV(geo, 1, v);
    const depth = geo.quad.zn + (1 - v) * (geo.quad.zf - geo.quad.zn);
    const expectedHalf = geo.quad.halfW * geo.proj.scaleAt(
      (depth - geo.proj.zNear) / (geo.proj.zFar - geo.proj.zNear),
    );
    expect(right.x - left.x).toBeCloseTo(expectedHalf * 2, 4);
    expect((left.x + right.x) / 2).toBeCloseTo(geo.proj.vpX, 6);
  });

  it('el centro del recorte coincide con el centro óptico de la lente', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    const c = projectWellUV(geo, 0.5, 0.5);
    expect(c.x).toBeCloseTo(geo.proj.vpX, 6);
    expect(c.y).toBeGreaterThan(geo.farY);
    expect(c.y).toBeLessThan(geo.nearY);
  });
});

describe('wellVeilAt — contrato de transparencia', () => {
  it('deja pasar ≥ 70% de la luz en la banda del dedo (centro de la ventana)', () => {
    expect(1 - wellVeilAt(0.55, 1)).toBeGreaterThanOrEqual(0.7);
    expect(1 - wellVeilAt(0.75, 1)).toBeGreaterThanOrEqual(0.7);
  });

  it('el borde lejano se funde con el horizonte, pero nunca tapa', () => {
    expect(wellVeilAt(0, 1)).toBeLessThanOrEqual(1 - 0.55);
  });

  it('ninguna capa de velo supera el 30%', () => {
    expect(WELL_VEIL.TINT_MIN + WELL_VEIL.TINT_MAX).toBeLessThanOrEqual(0.1);
    expect(WELL_VEIL.DEPTH_FAR).toBeLessThanOrEqual(0.3);
    expect(WELL_VEIL.DEPTH_MID).toBeLessThanOrEqual(0.3);
    expect(WELL_VEIL.GLASS_FAR).toBeLessThanOrEqual(0.1);
  });

  it('la transmitancia COMPUESTA deja ver la grilla y la sangre en centro y zócalo', () => {
    // No basta con medir el velo del vídeo: el render apila cuerpo anatómico,
    // transiluminación, vídeo, viñeta y zócalo. Todas las alphas salen de aquí.
    // Los multiplicadores reproducen los stops reales del render: el cuerpo
    // llega a BODY_MAX*1.15 en el borde cercano y la transiluminación a
    // SSS_MAX*1.1 en su stop externo (la banda del zócalo está dentro del clip).
    const bodyNear = WELL_VEIL.BODY_MAX * 1.15;
    const sssEdge = WELL_VEIL.SSS_MAX * 1.1;
    const centro = (1 - bodyNear) * (1 - WELL_VEIL.SSS_MAX) * (1 - WELL_VEIL.VIDEO_ALPHA);
    const zocalo = (1 - bodyNear) * (1 - sssEdge)
      * (1 - WELL_VEIL.SCRIM_MAX) * (1 - WELL_VEIL.VIGNETTE_MAX);
    expect(centro).toBeGreaterThan(0.25);
    expect(zocalo).toBeGreaterThan(0.25);
    expect(WELL_VEIL.BODY_MAX).toBeLessThanOrEqual(0.3);
    expect(WELL_VEIL.SSS_MAX).toBeLessThanOrEqual(0.3);
    expect(WELL_VEIL.VIGNETTE_MAX).toBeLessThanOrEqual(0.3);
    expect(WELL_VEIL.SCRIM_MAX).toBeLessThanOrEqual(0.5);
  });

  it('el velo disminuye del borde lejano al cercano (el dedo se ve mejor cerca)', () => {
    const far = wellVeilAt(0.05, 1);
    const mid = wellVeilAt(0.5, 1);
    const near = wellVeilAt(0.95, 1);
    expect(far).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(near);
  });

  it('subir el veredicto aclara (más apertura = menos tinte relativo)', () => {
    expect(wellVeilAt(0.6, 1)).toBeGreaterThanOrEqual(wellVeilAt(0.6, 0));
  });
});

describe('fingerprintRidges — forma determinista y registrable', () => {
  const RIDGES = VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGES;
  const outerRidge = (scale: number) => fingerprintRidges(0.5, 0.5, scale)[RIDGES - 1];

  it('devuelve el número de crestas configurado con muestras suficientes', () => {
    const ridges = fingerprintRidges(0.5, 0.5, 1);
    expect(ridges).toHaveLength(VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGES);
    for (const r of ridges) expect(r.length).toBeGreaterThan(20);
  });

  it('es determinista: dos llamadas dan la misma huella', () => {
    const a = JSON.stringify(fingerprintRidges(0.4, 0.6, 1.1));
    const b = JSON.stringify(fingerprintRidges(0.4, 0.6, 1.1));
    expect(a).toBe(b);
  });

  it('la huella crece con la escala y queda centrada en (cu,cv)', () => {
    const small = fingerprintRidges(0.5, 0.5, 0.6);
    const big = fingerprintRidges(0.5, 0.5, 1);
    const span = (r: { u: number; v: number }[][]) => {
      const pts = r.flat();
      const us = pts.map((p) => p.u);
      return Math.max(...us) - Math.min(...us);
    };
    expect(span(big)).toBeGreaterThan(span(small));

    const outer = outerRidge(1);
    const us = outer.map((p) => p.u);
    const vs = outer.map((p) => p.v);
    // El delta se abre arriba (no es un óvalo cerrado): el eje X sí va centrado y
    // todo cae dentro del semieje configurado.
    expect((Math.max(...us) + Math.min(...us)) / 2).toBeCloseTo(0.5, 3);
    const rv = VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGE_V;
    expect(Math.min(...vs)).toBeGreaterThan(0.5 - rv * 1.1);
    expect(Math.max(...vs)).toBeLessThan(0.5 + rv * 1.1);
  });

  it('la almohadilla es más larga que ancha (forma de huella, no de círculo)', () => {
    const outer = outerRidge(1);
    const w = Math.max(...outer.map((p) => p.u)) - Math.min(...outer.map((p) => p.u));
    const h = Math.max(...outer.map((p) => p.v)) - Math.min(...outer.map((p) => p.v));
    expect(h).toBeGreaterThan(w);
  });
});

describe('guía clínica unificada y modelo neuronal de acoplamiento', () => {
  it('detecta lente auxiliar oscura y orienta hacia el flash', () => {
    const v = view({ wrongLensDark: true, evidence: undefined });
    expect(v.phase).toBe('SEARCH');
    expect(v.instruction).toBe('Lente equivocada');
    expect(v.guideClass).toBe('WRONG_LENS');
    expect(v.couplingScore).toBe(0);
  });

  it('prioriza aliviar presión ante colapso transmural (HEAVY)', () => {
    const v = view({
      evidence: evidence({
        pressure: 'HEAVY',
        blanching: 0.85,
        pulsatility: 0.1,
        readiness: 'PRESSURE',
      }),
    });
    expect(v.instruction).toBe('Aflojá un poco');
    expect(v.isOverCompressed).toBe(true);
    expect(v.guideClass).toBe('RELEASE_PRESSURE');
  });

  it('pide quietud ante movimiento confirmado por el motor causal', () => {
    const v = view({
      evidence: evidence({
        motion: 0.1,
        etiology: {
          ...evidence().etiology,
          cause: 'MOTION',
        },
      }),
    });
    expect(v.instruction).toBe('Quedate quieto');
    expect(v.guideClass).toBe('HOLD_STILL');
  });

  it('reconoce vasoconstricción por frío sin pedir apretar más', () => {
    const v = view({
      evidence: evidence({
        pressure: 'LIGHT',
        pulsatility: 0.12,
        etiology: {
          ...evidence().etiology,
          cause: 'VASOCONSTRICTION',
        },
      }),
    });
    expect(v.instruction).toBe('Entibiando el dedo…');
  });

  it('calcula couplingScore continuo y mayor para contacto óptimo que para colapso', () => {
    const optimal = inferOpticalGuide({
      evidence: evidence({ seal: 0.85, alignment: 0.95, pulsatility: 0.85, motion: 0.95, blanching: 0 }),
    });
    const crushed = inferOpticalGuide({
      evidence: evidence({ seal: 0.85, alignment: 0.95, pulsatility: 0.08, motion: 0.95, blanching: 0.85, pressure: 'HEAVY' }),
    });
    expect(optimal.dominant).toBe('OPTIMAL');
    expect(crushed.dominant).toBe('RELEASE_PRESSURE');
    expect(optimal.couplingScore).toBeGreaterThan(crushed.couplingScore + 0.3);
  });
});


describe('guía con lente completamente sellada', () => {
  it('no pide mover por un centroide luminoso cuando el borde no es visible', () => {
    const v = view({ evidence: evidence({ seal: 0.99 }),
      placementCorrection: { u: 0.25, v: -0.25 }, opticalSignalVerified: false });
    expect(v.phase).not.toBe('ALIGN');
    expect(v.directionHint).toBeUndefined();
  });
});


describe('verificación no contradice la evidencia física', () => {
  it('no confirma con presión excesiva aunque llegue un READY previo', () => {
    const v = view({ opticalSignalVerified: true, evidence: evidence({ pressure: 'HEAVY' }) });
    expect(v.phase).toBe('SETTLING'); expect(v.instruction).toBe('Aflojá un poco'); expect(v.lock).toBe(0);
  });
  it('lente equivocada invalida una confirmación anterior', () => {
    const v = view({ opticalSignalVerified: true, wrongLensDark: true });
    expect(v.phase).toBe('SEARCH'); expect(v.instruction).toBe('Lente equivocada');
  });
  it('sin evidencia no presenta un éxito', () => {
    expect(view({ opticalSignalVerified: true, evidence: undefined }).phase).toBe('SEARCH');
  });
  it.each(['MOTION', 'SATURATED', 'UNDEREXPOSED', 'LOW_FPS'] as const)('no confirma si la causa actual es %s', cause => {
    const v = view({ opticalSignalVerified: true, evidence: evidence({ etiology: { ...evidence().etiology, cause } }) });
    expect(v.phase).not.toBe('LOCKED');
  });
});


describe('registro visual comprobable', () => {
  const center = { u: 0.75, v: 0.32 };
  const e = evidence({ centroid: { x: 0.75, y: 0.32 }, seal: 0.28 });
  const input = { evidence: e, observedCenter: center, frameCoverage: 0.45, captureTimestamp: 1000, evidenceTimestamp: 965 };
  it('el vector termina exactamente en la diana de la imagen registrada', () => {
    const r = registerPlacementGuide(input)!;
    expect(r.observedCenter.u + r.correction.u).toBeCloseTo(0.5, 12);
    expect(r.observedCenter.v + r.correction.v).toBeCloseTo(0.5, 12);
    const v = view({ evidence: e, ...r, placementCorrection: r.correction, frameCoverage: 0.45 });
    expect(v.phase).toBe('ALIGN'); expect(v.ghost).toEqual(center);
  });
  it.each([{ evidenceTimestamp: 899 }, { frameCoverage: 0.99 }, { observedCenter: null }, { observedCenter: { u: 0.3, v: 0.5 } }, { captureTimestamp: null }])('no da una orden con registro no acreditado: %j', patch => {
    expect(registerPlacementGuide({ ...input, ...patch })).toBeNull();
  });
});

describe('centrado cómodo durante el inicio', () => {
  it('no obliga a recolocar tejido bien sellado y pulsátil antes de confirmar RR', () => {
    const v = view({ evidence: evidence({ seal: 0.85, placement: 'EDGE', centroid: { x: 0.72, y: 0.5 } }),
      frameCoverage: 0.65, placementCorrection: { u: -0.22, v: 0 } });
    expect(v.phase).toBe('SETTLING');
    expect(v.ghostVisible).toBe(false);
    expect(v.lock).toBe(0);
  });
  it('ignora desviaciones pequeñas durante el contacto parcial', () => {
    const v = view({ evidence: evidence({ seal: 0.25 }), frameCoverage: 0.3,
      placementCorrection: { u: 0.06, v: 0.02 } });
    expect(v.phase).toBe('SETTLING');
  });
});
