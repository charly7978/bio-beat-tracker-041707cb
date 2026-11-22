import { describe, expect, it } from 'vitest';
import {
  WELL_CROP_FRAC,
  WELL_VEIL,
  deriveWellGuide,
  fingerprintRidges,
  normalizePpgOpticalRoi,
  frameToCrop,
  projectWellUV,
  wellVeilAt,
  type WellGuideInput,
} from '../fingerPlacementOverlay';
import { computeFloorPreviewGeometry } from '../ppg3dProjection';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import type { PpgRenderState } from '../ppgCanvasRenderer';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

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
    threeD: { enabled: true, intensity: 1 },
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
    acquisitionStage: 'READY',
    hasVideo: true,
    nowMs: 1000,
    beatPulse: 0,
    reducedMotion: false,
    ...overrides,
  };
  return deriveWellGuide(base);
}

describe('deriveWellGuide — la ventana sólo dice OK si es verdad', () => {
  it('sin evidencia no afirma nada y no dibuja fantasma', () => {
    const v = view({ evidence: undefined });
    expect(v.readiness).toBe('INACTIVE');
    expect(v.phase).toBe('INACTIVE');
    expect(v.ghostVisible).toBe(false);
    expect(v.instruction).toBe('SIN SEÑAL');
  });

  it('dedo bien colocado + adquisición READY → READY, sin fantasma', () => {
    const v = view();
    expect(v.readiness).toBe('READY');
    expect(v.phase).toBe('LOCKED');
    expect(v.ghostVisible).toBe(false);
    expect(v.instruction).toMatch(/ESTABLE/);
    expect(v.alignment).toBe(1);
  });

  it('colocación perfecta pero adquisición aún buscando → NO dice READY', () => {
    const v = view({ acquisitionStage: 'SEARCHING' });
    expect(v.readiness).not.toBe('READY');
    expect(v.phase).not.toBe('LOCKED');
    expect(v.phase).toBe('SETTLING');
    expect(v.instruction).toMatch(/CÓMODO/);
    expect(v.ghostVisible).toBe(false);
  });

  it('pérdida temporal por movimiento pide apoyar la mano, no perseguir la diana', () => {
    const v = view({
      evidence: evidence({
        readiness: 'ALIGNING', placement: 'OFF_CENTER', centroid: { x: 0.8, y: 0.5 },
        etiology: { ...evidence().etiology, cause: 'MOTION', action: 'WAIT' },
      }),
      acquisitionStage: 'STABILIZING',
    });
    expect(v.phase).toBe('SETTLING');
    expect(v.instruction).toBe('APOYA LA MANO');
    expect(v.detail).toBe('RECUPERANDO SEÑAL');
    expect(v.ghostVisible).toBe(false);
  });

  it('la presión excesiva se corrige antes de pedir un ajuste geométrico', () => {
    const v = view({ evidence: evidence({
      readiness: 'PRESSURE', pressure: 'HEAVY', placement: 'EDGE', centroid: { x: 0.9, y: 0.5 },
    }) });
    expect(v.phase).toBe('PRESSURE');
    expect(v.instruction).toBe('SUELTA UN POCO');
    expect(v.ghostVisible).toBe(false);
  });

  it('una captura saturada no pide apretar o recentrar para compensarla', () => {
    const v = view({ evidence: evidence({
      readiness: 'ALIGNING', pressure: 'LIGHT', placement: 'EDGE',
      guidance: { ...evidence().guidance, action: 'FIX_SATURATION' },
      etiology: { ...evidence().etiology, cause: 'SATURATED' },
    }) });
    expect(v.phase).toBe('SETTLING');
    expect(v.instruction).toBe('MUCHO BRILLO');
    expect(v.ghostVisible).toBe(false);
  });

  it('READY canónico no exige además coincidir con una diana visual estrecha', () => {
    const v = view({
      evidence: evidence({
        readiness: 'READY',
        placement: 'CENTERED',
        centroid: { x: 0.68, y: 0.5 },
        offset: { x: -0.18, y: 0 },
        alignment: 0.95,
      }),
    });
    expect(v.offset).toBeGreaterThan(VITAL_THRESHOLDS.PLACEMENT.OVERLAY.DEADBAND);
    expect(v.phase).toBe('LOCKED');
    expect(v.readiness).toBe('READY');
    expect(v.ghostVisible).toBe(false);
  });

  it('sin tejido sobre la lente → SEARCH: dice dónde está la lente', () => {
    const v = view({
      evidence: evidence({
        placement: 'NO_FINGER',
        readiness: 'NO_CONTACT',
        seal: 0.02,
        alignment: 0,
        centroid: { x: 0.5, y: 0.5 },
      }),
    });
    expect(v.readiness).toBe('NO_CONTACT');
    expect(v.phase).toBe('SEARCH');
    expect(v.ghostVisible).toBe(false);
    expect(v.instruction).toMatch(/APOYA/);
    expect(v.detail).toMatch(/CÁMARA TRASERA/);
  });

  it('contacto insuficiente pide cubrir la yema sin exigir precisión geométrica', () => {
    const v = view({
      evidence: evidence({
        placement: 'EDGE',
        readiness: 'PRESSURE',
        pressure: 'LIGHT',
        alignment: 0.1,
        centroid: { x: 0.8, y: 0.5 },
        seal: 0.3,
      }),
    });
    expect(v.phase).toBe('PRESSURE');
    expect(v.instruction).toMatch(/SIN APRETAR/);
  });

  it('centrado y con presión no óptima → PRESSURE con instrucción de presión', () => {
    const v = view({
      evidence: evidence({ pressure: 'LIGHT', readiness: 'PRESSURE', pressureScore: 0.2 }),
    });
    expect(v.phase).toBe('PRESSURE');
    expect(v.instruction).toMatch(/SIN APRETAR/);
    expect(v.ghostVisible).toBe(false);
  });

  it('muestra un índice de acoplamiento óptico y no finge medir área de lente', () => {
    const v = view({
      evidence: evidence({
        placement: 'EDGE',
        readiness: 'ALIGNING',
        alignment: 0.2,
        centroid: { x: 0.8, y: 0.5 },
        seal: 0.28,
        guidance: { ...evidence().guidance, action: 'CENTER' },
      }),
    });
    expect(v.detail).toMatch(/ACOPLAMIENTO ÓPTICO \d+%/);
    expect(v.detail).not.toContain('LENTE CUBIERTA');
    expect(v.coverage).toBeGreaterThan(0.4);
    expect(v.coverage).toBeLessThan(0.7);
  });

  it('dedo descentrado → ALIGN con fantasma y corrección hacia el centro', () => {
    const v = view({
      evidence: evidence({
        placement: 'EDGE',
        readiness: 'ALIGNING',
        alignment: 0,
        centroid: { x: 0.78, y: 0.5 },
        offset: { x: -0.28, y: 0 },
        seal: 0.4,
        guidance: { ...evidence().guidance, action: 'CENTER' },
      }),
    });

    expect(v.readiness).toBe('ALIGNING');
    expect(v.phase).toBe('ALIGN');
    expect(v.ghostVisible).toBe(true);
    // El fantasma se dibuja donde el tejido está de verdad (derecha del centro).
    expect(v.ghost.u).toBeGreaterThan(0.7);
    expect(v.ghost.v).toBeCloseTo(0.5, 5);
    // La corrección apunta al centro: u negativa, v nula.
    expect(v.correction.u).toBeLessThan(0);
    expect(v.correction.v).toBeCloseTo(0, 5);
    expect(v.offset).toBeGreaterThan(0);
    expect(v.severity).toBeGreaterThan(0);
  });

  it('la corrección es simétrica en los cuatro cuadrantes', () => {
    const cases: Array<[number, number, number, number]> = [
      [0.8, 0.5, -1, 0],
      [0.2, 0.5, 1, 0],
      [0.5, 0.8, 0, -1],
      [0.5, 0.2, 0, 1],
    ];
    for (const [cx, cy, signU, signV] of cases) {
      const v = view({
        evidence: evidence({
          placement: 'EDGE',
          readiness: 'ALIGNING',
          alignment: 0.2,
          centroid: { x: cx, y: cy },
          seal: 0.35,
          guidance: { ...evidence().guidance, action: 'CENTER' },
        }),
      });
      if (signU !== 0) {
        expect(Math.sign(v.correction.u)).toBe(signU);
        expect(v.correction.v).toBeCloseTo(0, 5);
      } else {
        expect(Math.sign(v.correction.v)).toBe(signV);
        expect(v.correction.u).toBeCloseTo(0, 5);
      }
    }
  });

  it('un descentrado mínimo queda en la zona muerta: no se pide corrección', () => {
    const dead = VITAL_THRESHOLDS.PLACEMENT.OVERLAY.DEADBAND;
    const v = view({
      evidence: evidence({
        placement: 'CENTERED',
        readiness: 'ALIGNING',
        alignment: 0.95,
        centroid: { x: 0.5 + dead * WELL_CROP_FRAC * 0.5, y: 0.5 },
        seal: 0.6,
      }),
    });
    expect(v.offset).toBeLessThanOrEqual(dead);
    expect(v.severity).toBeLessThan(0.2);
  });

  it('un apoyo inclinado de punta con READY sigue su tejido, sin ordenar recentrarlo', () => {
    const v = view({ evidence: evidence({
      placement: 'EDGE', readiness: 'READY', seal: 0.18,
      alignment: 0.25, centroid: { x: 0.78, y: 0.42 },
      guidance: { ...evidence().guidance, action: 'HOLD' },
    }) });
    expect(v.phase).toBe('LOCKED');
    expect(v.ghostVisible).toBe(false);
    expect(v.target).toEqual(v.ghost);
    expect(v.instruction).toContain('ESTABLE');
  });

  it('al tener pulso utilizable la huella señala el ROI realmente medido', () => {
    const v = view({
      roiCenter: { u: 0.38, v: 0.46 },
      evidence: evidence({
        placement: 'EDGE', readiness: 'READY',
        centroid: { x: 0.69, y: 0.54 },
        guidance: { ...evidence().guidance, action: 'HOLD' },
      }),
    });
    expect(v.phase).toBe('LOCKED');
    expect(v.target).toEqual({ u: 0.38, v: 0.46 });
    expect(v.ghost).toEqual({ u: 0.69, v: 0.54 });
    expect(v.ghostVisible).toBe(false);
  });

  it('el ROI no anula una orden legítima del sistema de recentrar', () => {
    const v = view({
      roiCenter: { u: 0.38, v: 0.46 },
      acquisitionStage: 'STABILIZING',
      evidence: evidence({
        placement: 'EDGE', readiness: 'ALIGNING',
        centroid: { x: 0.70, y: 0.55 },
        guidance: { ...evidence().guidance, action: 'CENTER' },
      }),
    });
    expect(v.phase).toBe('ALIGN');
    expect(v.target).toEqual({ u: 0.5, v: 0.5 });
    expect(v.ghostVisible).toBe(true);
  });

  it('en presión alta indica ajustar apoyo sin perseguir el dibujo', () => {
    const v = view({
      roiCenter: { u: 0.44, v: 0.42 },
      evidence: evidence({ readiness: 'PRESSURE', pressure: 'HEAVY' }),
    });
    expect(v.instruction).toBe('SUELTA UN POCO');
    expect(v.detail).toMatch(/SIN MOVER EL DEDO/);
    expect(v.target).toEqual({ u: 0.44, v: 0.42 });
  });

  it('con contacto parcial sin fallo de centrado no solicita cubrir más lente', () => {
    const v = view({
      acquisitionStage: 'STABILIZING',
      evidence: evidence({
        placement: 'EDGE', readiness: 'ALIGNING',
        seal: 0.14, pulsatility: 0.82,
        guidance: { ...evidence().guidance, action: 'HOLD' },
      }),
    });
    expect(v.phase).toBe('SETTLING');
    expect(v.ghostVisible).toBe(false);
    expect(v.instruction).not.toMatch(/CUBRE|CENTRA/);
  });

  it('con recomendación canónica CENTER conserva el vector y el fantasma de ajuste', () => {
    const v = view({
      acquisitionStage: 'STABILIZING',
      evidence: evidence({
        placement: 'EDGE', readiness: 'ALIGNING', seal: 0.14,
        centroid: { x: 0.8, y: 0.5 },
        guidance: { ...evidence().guidance, action: 'CENTER' },
      }),
    });
    expect(v.phase).toBe('ALIGN');
    expect(v.ghostVisible).toBe(true);
    expect(v.correction.u).toBeLessThan(0);
  });

  it('presión no óptima se declara PRESSURE, no READY', () => {
    const v = view({
      evidence: evidence({ pressure: 'LIGHT', readiness: 'PRESSURE' }),
    });
    expect(v.readiness).toBe('PRESSURE');
  });

  it('el sellado codifica el tamaño del fantasma y el pulso su opacidad', () => {
    const low = view({
      evidence: evidence({ seal: 0.12, pulsatility: 0.1, readiness: 'ALIGNING' }),
    });
    const high = view({
      evidence: evidence({ seal: 0.9, pulsatility: 0.95, readiness: 'ALIGNING' }),
    });
    expect(high.ghostScale).toBeGreaterThan(low.ghostScale);
    expect(high.ghostAlpha).toBeGreaterThan(low.ghostAlpha);
  });

  it('con movimiento reducido el barrido se congela', () => {
    const a = view({ reducedMotion: true, nowMs: 0 });
    const b = view({ reducedMotion: true, nowMs: 900 });
    expect(a.scan).toBe(b.scan);
    expect(a.breath).toBe(1);
  });
});

describe('transformación óptica: worker 320×240 y vídeo vertical 480×640', () => {
  it('conserva los ejes normalizados aunque la cámara se escale sin uniformidad', () => {
    // useFrameLoop usa drawImage(video, 0, 0, 320, 240), sin rotación.
    // El punto (80,60) del DSP sigue siendo (0.25,0.25) del vídeo.
    const r = normalizePpgOpticalRoi(
      { x: 80, y: 60, width: 80, height: 60 },
      { width: 320, height: 240 },
    );
    expect(r).toEqual({ left: 0.25, top: 0.25, right: 0.5, bottom: 0.5 });
    expect((r!.left * 480)).toBe(120);
    expect((r!.top * 640)).toBe(160);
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
    // Crestas completas, centradas en X y dentro del semieje configurado.
    expect((Math.max(...us) + Math.min(...us)) / 2).toBeCloseTo(0.5, 3);
    const rv = VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGE_V;
    expect(Math.min(...vs)).toBeGreaterThan(0.5 - rv * 1.1);
    expect(Math.max(...vs)).toBeLessThan(0.5 + rv * 1.1);
  });

  it('no dibuja una mordida artificial en las tres crestas exteriores', () => {
    const ridges = fingerprintRidges(0.5, 0.5, 1);
    for (const ridge of ridges.slice(-3)) {
      const first = ridge[0];
      const last = ridge[ridge.length - 1];
      expect(Math.hypot(first.u - last.u, first.v - last.v)).toBeLessThan(1e-6);
    }
  });

  it('la almohadilla es más larga que ancha (forma de huella, no de círculo)', () => {
    const outer = outerRidge(1);
    const w = Math.max(...outer.map((p) => p.u)) - Math.min(...outer.map((p) => p.u));
    const h = Math.max(...outer.map((p) => p.v)) - Math.min(...outer.map((p) => p.v));
    expect(h).toBeGreaterThan(w);
  });
});

