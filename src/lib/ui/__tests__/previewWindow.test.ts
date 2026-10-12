import { describe, expect, it } from 'vitest';
import {
  FACE_ROI,
  IDEAL_FACE_TARGET,
  RETICLE_TOLERANCE,
  boxCenterNorm,
  faceAlignVector,
  frameToCropNorm,
  normBoxToWindow,
  normToWindow,
  pressureZoneLabel,
  pressureZoneRgb,
  pressureZoneSpoken,
  resolveFacePlacementCue,
  resolveFingerPlacementCue,
  toneRgb,
  type WindowGeom,
} from '../previewWindow';
import { COLOR } from '@/design/tokens';

/** Geometría de ventana representativa (lo que produce `elevatedLensGeom`). */
const GEOM: WindowGeom = {
  cx: 195,
  cy: 310,
  rx: 71,
  ry: 44,
  innerRx: 61,
  innerRy: 38,
};

describe('previewWindow — guía de dedo (presión REAL, campana fisiológica)', () => {
  it('sin detección → PLACE (nunca inventa contacto)', () => {
    const cue = resolveFingerPlacementCue({
      detected: false,
      pressureZone: 'UNKNOWN',
      hasLandmarks: false,
      tipOffset: null,
    });
    expect(cue.kind).toBe('PLACE');
    expect(cue.action).toMatch(/CUBRE EL LENTE/);
  });

  it('presión excesiva manda sobre el centrado (remedio opuesto)', () => {
    // Apretar de más destruye la señal aunque la yema esté centrada: la
    // presión tiene prioridad sobre la geometría.
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'HEAVY',
      hasLandmarks: true,
      tipOffset: { x: 0, y: 0 },
    });
    expect(cue.kind).toBe('RELEASE');
    expect(cue.tone).toBe('danger');
  });

  it('presión floja → COVER_MORE (apoyar la yema completa)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'LIGHT',
      hasLandmarks: false,
      tipOffset: null,
    });
    expect(cue.kind).toBe('COVER_MORE');
    expect(cue.tone).toBe('warn');
  });

  it('yema descentrada fuera de tolerancia → CENTER (solo con dato REAL)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: true,
      tipOffset: { x: RETICLE_TOLERANCE.x + 0.05, y: 0 },
    });
    expect(cue.kind).toBe('CENTER');
  });

  it('yema centrada + presión ideal → HOLD', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: true,
      tipOffset: { x: 0.01, y: -0.02 },
    });
    expect(cue.kind).toBe('HOLD');
    expect(cue.tone).toBe('ok');
  });

  it('sin landmark la guía no acusa descentrado (honestidad)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'UNKNOWN',
      hasLandmarks: false,
      tipOffset: null,
      acquisitionStage: 'STABILIZING',
    });
    expect(cue.kind).toBe('STABILIZE');
  });
});

describe('previewWindow — guía facial (ROI de frente + pómulos)', () => {
  it('sin rostro → PLACE con distancia y luz', () => {
    const cue = resolveFacePlacementCue({ facePresent: false, faceBoxNorm: null, sqi: 0 });
    expect(cue.kind).toBe('PLACE');
    expect(cue.detail).toMatch(/30–60 cm/);
  });

  it('rostro pequeño → ACÉRCATE (menos píxeles de ROI = más ruido)', () => {
    const cue = resolveFacePlacementCue({
      facePresent: true,
      faceBoxNorm: { x: 0.3, y: 0.3, w: IDEAL_FACE_TARGET.w * 0.5, h: IDEAL_FACE_TARGET.h * 0.5 },
      sqi: 80,
    });
    expect(cue.kind).toBe('CLOSER');
  });

  it('rostro enorme → ALÉJATE', () => {
    const cue = resolveFacePlacementCue({
      facePresent: true,
      faceBoxNorm: { x: -0.2, y: -0.2, w: IDEAL_FACE_TARGET.w * 1.6, h: IDEAL_FACE_TARGET.h * 1.6 },
      sqi: 80,
    });
    expect(cue.kind).toBe('FARTHER');
  });

  it('rostro descentrado → ALIGN', () => {
    const ideal = { ...IDEAL_FACE_TARGET };
    const cue = resolveFacePlacementCue({
      facePresent: true,
      faceBoxNorm: { x: ideal.x + 0.25, y: ideal.y, w: ideal.w, h: ideal.h },
      sqi: 80,
    });
    expect(cue.kind).toBe('ALIGN');
  });

  it('geometría correcta + SQI bajo → luz frontal', () => {
    const cue = resolveFacePlacementCue({
      facePresent: true,
      faceBoxNorm: { ...IDEAL_FACE_TARGET },
      sqi: 12,
    });
    expect(cue.kind).toBe('FRONTLIGHT');
  });

  it('encuadre ideal → HOLD', () => {
    const cue = resolveFacePlacementCue({
      facePresent: true,
      faceBoxNorm: { ...IDEAL_FACE_TARGET },
      sqi: 75,
      geometryOverall: 0.9,
    });
    expect(cue.kind).toBe('HOLD');
    expect(cue.tone).toBe('ok');
  });
});

describe('previewWindow — mapeo vídeo → ventana', () => {
  it('el centro del vídeo cae en el centro de la ventana', () => {
    const p = normToWindow({ x: 0.5, y: 0.5 }, GEOM);
    expect(p.x).toBeCloseTo(GEOM.cx, 6);
    expect(p.y).toBeCloseTo(GEOM.cy, 6);
  });

  it('los bordes del vídeo tocan los bordes internos de la ventana', () => {
    const tl = normToWindow({ x: 0, y: 0 }, GEOM);
    const br = normToWindow({ x: 1, y: 1 }, GEOM);
    expect(tl.x).toBeCloseTo(GEOM.cx - GEOM.innerRx, 6);
    expect(tl.y).toBeCloseTo(GEOM.cy - GEOM.innerRy, 6);
    expect(br.x).toBeCloseTo(GEOM.cx + GEOM.innerRx, 6);
    expect(br.y).toBeCloseTo(GEOM.cy + GEOM.innerRy, 6);
  });

  it('el espejo selfie invierte X y conserva Y', () => {
    const p = normToWindow({ x: 0.25, y: 0.25 }, GEOM, true);
    const q = normToWindow({ x: 0.75, y: 0.25 }, GEOM, true);
    expect(p.x).toBeCloseTo(GEOM.cx + GEOM.innerRx * 0.5, 6);
    expect(q.x).toBeCloseTo(GEOM.cx - GEOM.innerRx * 0.5, 6);
    expect(p.y).toBeCloseTo(q.y, 6);
  });

  it('normBoxToWindow convierte ancho y alto en radios', () => {
    // Caja de ancho 0.5 → radio = 0.5 × innerRx (la caja ocupa la mitad).
    const half = normBoxToWindow({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, GEOM);
    expect(half.cx).toBeCloseTo(GEOM.cx, 6);
    expect(half.cy).toBeCloseTo(GEOM.cy, 6);
    expect(half.rx).toBeCloseTo(GEOM.innerRx * 0.5, 6);
    expect(half.ry).toBeCloseTo(GEOM.innerRy * 0.5, 6);
    // Caja de ancho 1 → radio = innerRx exacto.
    const full = normBoxToWindow({ x: 0, y: 0, w: 1, h: 1 }, GEOM);
    expect(full.rx).toBeCloseTo(GEOM.innerRx, 6);
    expect(full.ry).toBeCloseTo(GEOM.innerRy, 6);
  });

  it('frameToCropNorm mapea el recorte central cuadrado (vídeo apaisado)', () => {
    // 640×480: cuadrado de 480 centrado → x visible [0.125, 0.875] del frame.
    const box = frameToCropNorm({ x: 0.125, y: 0, w: 0.75, h: 1 }, 640, 480);
    expect(box).not.toBeNull();
    expect(box!.x).toBeCloseTo(0, 6);
    expect(box!.w).toBeCloseTo(1, 6);
    expect(box!.y).toBeCloseTo(0, 6);
    expect(box!.h).toBeCloseTo(1, 6);
  });

  it('frameToCropNorm sin dimensiones → null (honesto)', () => {
    expect(frameToCropNorm({ x: 0, y: 0, w: 1, h: 1 }, 0, 0)).toBeNull();
  });

  it('boxCenterNorm y faceAlignVector apuntan hacia el objetivo', () => {
    const c = boxCenterNorm(IDEAL_FACE_TARGET);
    expect(c.x).toBeCloseTo(0.5, 6);
    expect(c.y).toBeCloseTo(0.46, 6);
    // Rostro a la izquierda del objetivo → vector hacia la derecha (+x).
    const v = faceAlignVector({ x: 0.0, y: 0.1, w: IDEAL_FACE_TARGET.w, h: IDEAL_FACE_TARGET.h });
    expect(v.x).toBeGreaterThan(0);
    const centered = faceAlignVector({ ...IDEAL_FACE_TARGET });
    expect(Math.hypot(centered.x, centered.y)).toBeCloseTo(0, 6);
  });
});

describe('previewWindow — etiquetas y colores (texto único canvas/accesibilidad)', () => {
  it('cada zona tiene etiqueta corta y locutada', () => {
    expect(pressureZoneLabel('LIGHT')).toBe('FLOJA');
    expect(pressureZoneLabel('IDEAL')).toBe('IDEAL');
    expect(pressureZoneLabel('HEAVY')).toBe('FUERTE');
    expect(pressureZoneLabel('UNKNOWN')).toBe('—');
    expect(pressureZoneSpoken('HEAVY')).toBe('presión excesiva');
  });

  it('colores por zona distintos entre sí (no solo verde vs rojo)', () => {
    const light = pressureZoneRgb('LIGHT');
    const ideal = pressureZoneRgb('IDEAL');
    const heavy = pressureZoneRgb('HEAVY');
    expect(new Set([light, ideal, heavy]).size).toBe(3);
    expect(pressureZoneRgb('UNKNOWN')).toBe(COLOR.textDim.rgb.join(', '));
  });

  it('los colores de zona derivan de los tokens, no de literales propios', () => {
    expect(pressureZoneRgb('LIGHT')).toBe(COLOR.warning.rgb.join(', '));
    expect(pressureZoneRgb('IDEAL')).toBe(COLOR.success.rgb.join(', '));
    expect(pressureZoneRgb('HEAVY')).toBe(COLOR.danger.rgb.join(', '));
  });

  it('toneRgb cubre los cuatro tonos con los mismos tokens', () => {
    expect(toneRgb('ok')).toBe(COLOR.success.rgb.join(', '));
    expect(toneRgb('info')).toBe(COLOR.info.rgb.join(', '));
    expect(toneRgb('warn')).toBe(COLOR.warning.rgb.join(', '));
    expect(toneRgb('danger')).toBe(COLOR.danger.rgb.join(', '));
  });

  it('las ROIs fisiológicas cubren frente y pómulos, no ojos ni boca', () => {
    const kinds = FACE_ROI.map((r) => r.kind);
    expect(kinds).toEqual(['forehead', 'cheek-l', 'cheek-r']);
    // La frente vive en el tercio superior; los pómulos bajo los ojos.
    expect(FACE_ROI[0].box.y).toBeLessThan(0.1);
    expect(FACE_ROI[1].box.y).toBeGreaterThan(0.3);
    expect(FACE_ROI[2].box.y).toBeGreaterThan(0.3);
  });

  it('el objetivo facial deja sitio a la barbilla (centro sobre la línea media)', () => {
    expect(IDEAL_FACE_TARGET.w).toBeCloseTo(0.62, 6);
    expect(IDEAL_FACE_TARGET.h).toBeCloseTo(0.74, 6);
    expect(IDEAL_FACE_TARGET.x + IDEAL_FACE_TARGET.w / 2).toBeCloseTo(0.5, 6);
    expect(IDEAL_FACE_TARGET.y + IDEAL_FACE_TARGET.h / 2).toBeCloseTo(0.46, 6);
  });
});
