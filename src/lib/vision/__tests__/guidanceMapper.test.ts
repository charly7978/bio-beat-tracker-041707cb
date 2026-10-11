import { describe, it, expect } from 'vitest';
import { mapFingerGuidance, mapFaceGuidance, visionHintForProcessor } from '../guidanceMapper';
import type { FingerGeometryScore, FaceGeometryScore } from '../visionTypes';

describe('guidanceMapper — mapeador de instrucciones de coaching', () => {
  it('advierte sobre presión excesiva cuando el veredicto es TOO_FIRM', () => {
    const geo: FingerGeometryScore = {
      coverage: 0.9,
      centering: 0.9,
      spread: 0.8,
      stability: 0.9,
      pulpFacing: 0.9,
      overall: 0.9,
    };
    const res = mapFingerGuidance(geo, 'TOO_FIRM');
    expect(res.tone).toBe('warn');
    expect(res.action).toContain('Afloja');
  });

  it('indica centrado cuando la geometría del dedo está desviada', () => {
    const geo: FingerGeometryScore = {
      coverage: 0.8,
      centering: 0.2, // Descentrada
      spread: 0.8,
      stability: 0.9,
      pulpFacing: 0.9,
      overall: 0.5,
    };
    const res = mapFingerGuidance(geo, 'OPTIMAL');
    expect(res.action).toContain('Centra');
  });

  it('no aprueba con geometría perfecta sin evidencia de señal', () => {
    const geo: FingerGeometryScore = {
      coverage: 0.9,
      centering: 0.9,
      spread: 0.8,
      stability: 0.9,
      pulpFacing: 0.9,
      overall: 0.9,
    };
    const res = mapFingerGuidance(geo, 'UNKNOWN');
    expect(res.action).toContain('Midiendo');
    expect(res.tone).toBe('info');
  });

  it('confirma ajuste óptimo cuando la señal y la geometría están consolidadas', () => {
    const geo: FingerGeometryScore = {
      coverage: 0.9,
      centering: 0.9,
      spread: 0.8,
      stability: 0.9,
      pulpFacing: 0.9,
      overall: 0.9,
    };
    const res = mapFingerGuidance(geo, 'OPTIMAL');
    expect(res.tone).toBe('ok');
    expect(res.action).toContain('Óptimo');
  });

  it('guía para encuadre cuando no se detecta rostro', () => {
    const geo: FaceGeometryScore = {
      boxFill: 0,
      frontality: 0,
      stability: 0,
      eyeOpenness: 0,
      overall: 0,
    };
    const res = mapFaceGuidance(geo, false);
    expect(res.tone).toBe('info');
    expect(res.action).toContain('rostro');
  });

  it('construye una pista de contacto válida para el procesador', () => {
    const hint = visionHintForProcessor(0.85, 'READY', 1000);
    expect(hint.geometryOverall).toBe(0.85);
    expect(hint.status).toBe('READY');
    expect(hint.timestampMs).toBe(1000);
  });
});
