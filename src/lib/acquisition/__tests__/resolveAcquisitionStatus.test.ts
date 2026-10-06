import { describe, it, expect } from 'vitest';
import { resolveAcquisitionStatus } from '../resolveAcquisitionStatus';

const base = {
  contactState: 'STABLE_CONTACT' as const,
  fingerDetected: true,
  coverageRatio: 0.18,
  perfusionIndex: 0.002,
  motionScore: 0.1,
  saturationRatio: 0,
  underexposureRatio: 0.05,
  fpsEffective: 28,
  frameDropRatio: 0.04,
  timestampJitterMs: 25,
  torchSupported: true,
  torchActive: true,
};

describe('resolveAcquisitionStatus', () => {
  it('sin dedo → NO_FINGER', () => {
    expect(resolveAcquisitionStatus({ ...base, fingerDetected: false, contactState: 'NO_CONTACT' })).toBe(
      'NO_FINGER',
    );
  });

  it('apretar de más → CONTACT_TOO_FIRM, NO "señal mala"', () => {
    // El cambio de comportamiento que motiva el bloque entero. Con el
    // mismo resto de métricas, apretar de más tiene su propio estado: si
    // cayera en LOW_SIGNAL_QUALITY, la app diría "señal baja" a alguien a
    // quien el problema se le resuelve SOLTANDO el dedo.
    expect(resolveAcquisitionStatus({ ...base, contactVerdict: 'TOO_FIRM' })).toBe(
      'CONTACT_TOO_FIRM',
    );
  });

  it('apoyar de menos → CONTACT_TOO_LIGHT', () => {
    expect(resolveAcquisitionStatus({ ...base, contactVerdict: 'TOO_LIGHT' })).toBe(
      'CONTACT_TOO_LIGHT',
    );
  });

  it('las dos causas de contacto son estados DISTINTOS', () => {
    // Si ambos dieran el mismo estado, el modelo no estaría separando dos
    // causas y el consejo al usuario sería contradictorio.
    const firm = resolveAcquisitionStatus({ ...base, contactVerdict: 'TOO_FIRM' });
    const light = resolveAcquisitionStatus({ ...base, contactVerdict: 'TOO_LIGHT' });
    expect(firm).not.toBe(light);
  });

  it('sin veredicto, el comportamiento es el de siempre', () => {
    // El campo es opcional: sin él no cambia nada. Blinda a los consumidores
    // que no lo pasan (modo GYM, caminos anteriores).
    expect(resolveAcquisitionStatus({ ...base })).toBe('VALID');
  });

  it('UNKNOWN y OPTIMAL NO degradan el estado', () => {
    // El motor no debe poder empeorar la medición por su cuenta: solo
    // afirma algo cuando tiene evidencia de un problema concreto.
    expect(resolveAcquisitionStatus({ ...base, contactVerdict: 'UNKNOWN' })).toBe('VALID');
    expect(resolveAcquisitionStatus({ ...base, contactVerdict: 'OPTIMAL' })).toBe('VALID');
  });

  it('en modo GYM el veredicto de contacto se ignora', () => {
    // Un rostro no tiene "presión de dedo": aplicar el veredicto en GYM
    // sería un error de categoría.
    const gym = { ...base, mode: 'gym' as const, faceDetected: true, fingerDetected: false };
    expect(resolveAcquisitionStatus({ ...gym, contactVerdict: 'TOO_FIRM' })).not.toBe(
      'CONTACT_TOO_FIRM',
    );
  });

  it('la saturación quemada también da TOO_FIRM (el motor la ve)', () => {
    // Coherencia entre motor y estado: si el modelo ya sabe que hay
    // quemado, el estado debe decirlo con su propio nombre.
    expect(
      resolveAcquisitionStatus({ ...base, contactVerdict: 'TOO_FIRM', saturationRatio: 0.9 }),
    ).toBe('CONTACT_TOO_FIRM');
  });

  it('saturación → SATURATED', () => {
    expect(resolveAcquisitionStatus({ ...base, saturationRatio: 0.9 })).toBe('SATURATED');
  });

  it('contacto estable con señal ok → VALID', () => {
    expect(resolveAcquisitionStatus(base)).toBe('VALID');
  });

  it('modo GYM: válido con rostro detectado sin antorcha', () => {
    const gymInput = {
      ...base,
      mode: 'gym' as const,
      torchSupported: false,
      torchActive: false,
      fingerDetected: false,
      faceDetected: true,
      coverageRatio: 0.22,
    };
    expect(resolveAcquisitionStatus(gymInput)).toBe('VALID');
  });

  it('modo GYM: sin rostro → NO_FACE (nunca dedo en frontal)', () => {
    const gymInput = {
      ...base,
      mode: 'gym' as const,
      torchSupported: false,
      fingerDetected: false,
      faceDetected: false,
      contactState: 'NO_CONTACT' as const,
    };
    expect(resolveAcquisitionStatus(gymInput)).toBe('NO_FACE');
  });

  it('LOW_FPS bajo el mínimo declarado (15), no 20', () => {
    expect(resolveAcquisitionStatus({ ...base, fpsEffective: 14 })).toBe('LOW_FPS');
    expect(resolveAcquisitionStatus({ ...base, fpsEffective: 18 })).not.toBe('LOW_FPS');
  });
});
