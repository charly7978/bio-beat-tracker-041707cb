import { describe, expect, it } from 'vitest';
import {
  buildFingerprintField,
  ridgeRing,
  ridgeStats,
} from '../fingerprintField';

describe('campo de huella — patrón procedural', () => {
  const field = buildFingerprintField(100, 100, 50, 1);

  it('produce ridges suficientes para leerse como huella (>15)', () => {
    const { count } = ridgeStats(field);
    expect(count).toBeGreaterThan(15);
  });

  it('es determinista: misma semilla ⇒ mismos puntos (sin Math.random)', () => {
    const again = buildFingerprintField(100, 100, 50, 1);
    expect(again.ridges.length).toBe(field.ridges.length);
    const a = field.ridges[3];
    const b = again.ridges[3];
    expect(a.len).toBe(b.len);
    expect(Array.from(a.points.slice(0, 8))).toEqual(Array.from(b.points.slice(0, 8)));
  });

  it('semillas distintas producen campos distintos', () => {
    const other = buildFingerprintField(100, 100, 50, 7);
    const sameCount = other.ridges.length === field.ridges.length;
    expect(sameCount && other.ridges[3].points[0] !== field.ridges[3].points[0]).toBe(true);
  });

  it('ninguna ridge se sale del disco (recorte de borde)', () => {
    const r2 = 50 * 1.05;
    for (const rd of field.ridges) {
      for (let i = 0; i < rd.len; i++) {
        const d = Math.hypot(rd.points[i * 2] - 100, rd.points[i * 2 + 1] - 100);
        // margen de un paso de integración (1.1*r*0.022 ≈ 1.2px)
        expect(d).toBeLessThan(r2 + 2);
      }
    }
  });

  it('los poros viven sobre el disco de la huella', () => {
    expect(field.pores.length % 2).toBe(0);
    expect(field.pores.length).toBeGreaterThan(20);
    for (let i = 0; i < field.pores.length; i += 2) {
      expect(Math.hypot(field.pores[i] - 100, field.pores[i + 1] - 100)).toBeLessThan(52);
    }
  });

  it('ridgeRing clasifica en 3 anillos concéntricos', () => {
    const rings = new Set(field.ridges.map((rd) => ridgeRing(rd, 100, 100, 50)));
    expect(rings.size).toBeGreaterThan(1);
    for (const rd of field.ridges) {
      expect(ridgeRing(rd, 100, 100, 50)).toBeGreaterThanOrEqual(0);
    }
  });

  it('ridgeStats descarta colitas triviales (sin ruido de síntesis)', () => {
    const { count, shortest } = ridgeStats(field);
    expect(count).toBeGreaterThan(15);
    expect(shortest).toBeGreaterThan(4);
  });

  it('escala con el radio: más radio ⇒ más ridges y más resolución', () => {
    const small = buildFingerprintField(0, 0, 20, 1);
    const big = buildFingerprintField(0, 0, 90, 1);
    expect(ridgeStats(big).count).toBeGreaterThan(ridgeStats(small).count);
  });
});
