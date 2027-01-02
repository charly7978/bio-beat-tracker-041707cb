import { describe, expect, it } from 'vitest';
import { FingerLockPolicy, type FingerLockObservation } from '../fingerLockPolicy';
import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C } from '@/config/signalProcessing';

const BASE: FingerLockObservation = {
  timestampMs: 0, contactState: 'UNSTABLE_CONTACT', motionArtifact: false, cameraSettling: false,
  sealRatio: 0.9, clippedRatio: 0.2, red: 230, green: 40,
};

/** Alimenta cuadros cada `stepMs` y devuelve el instante de la primera acción distinta de "none". */
function run(policy: FingerLockPolicy, from: number, to: number, stepMs: number, frame: (t: number) => Partial<FingerLockObservation> = () => ({})) {
  for (let t = from; t <= to; t += stepMs) {
    const action = policy.observe({ ...BASE, ...frame(t), timestampMs: t });
    if (action !== 'none') return { action, at: t };
  }
  return null;
}

describe('cuándo se fija la cámara para el dedo', () => {
  it('fija antes de que haya pulso: dedo cubriendo y escena quieta durante la espera completa', () => {
    const policy = new FingerLockPolicy();
    expect(run(policy, 1000, 1000 + C.lockDwellMs - 33, 33)).toBeNull();
    expect(policy.observe({ ...BASE, timestampMs: 1000 + C.lockDwellMs })).toBe('lock');
    expect(policy.isLocked).toBe(true);
  });

  it.each([15, 30, 60, 120])('tarda lo mismo a %i cuadros por segundo', fps => {
    const policy = new FingerLockPolicy();
    const step = 1000 / fps;
    const result = run(policy, 1000, 6000, step);
    expect(result?.action).toBe('lock');
    expect(result!.at - 1000).toBeGreaterThanOrEqual(C.lockDwellMs);
    expect(result!.at - 1000).toBeLessThan(C.lockDwellMs + step + 1e-6);
  });

  it('el latido no reinicia la espera: 6 % de vaivén en el verde queda dentro del mismo régimen', () => {
    const policy = new FingerLockPolicy();
    const result = run(policy, 1000, 6000, 33, t => ({ green: 40 * (1 + 0.03 * Math.sin((2 * Math.PI * t) / 800)) }));
    expect(result?.action).toBe('lock');
    expect(result!.at - 1000).toBeLessThan(C.lockDwellMs + 34);
  });

  it('un reajuste automático de la cámara reinicia la espera desde ese cuadro', () => {
    const policy = new FingerLockPolicy();
    // A los 1000 ms de quietud la cámara baja la exposición 20 %.
    const result = run(policy, 1000, 8000, 50, t => (t >= 2000 ? { green: 32, red: 215 } : {}));
    expect(result?.action).toBe('lock');
    expect(result!.at).toBeGreaterThanOrEqual(2000 + C.lockDwellMs);
  });

  it.each([
    ['movimiento', { motionArtifact: true }],
    ['ajuste de cámara en curso', { cameraSettling: true }],
    ['lente sin cubrir', { sealRatio: 0.2 }],
    ['imagen quemada', { clippedRatio: 0.6 }],
    ['fotometría sin dato', { green: NaN }],
    ['canal en cero', { green: 0 }],
  ] as const)('no fija con %s, aunque pase el tiempo', (_name, bad) => {
    const policy = new FingerLockPolicy();
    expect(run(policy, 1000, 10_000, 33, () => bad)).toBeNull();
    expect(policy.isLocked).toBe(false);
  });

  it('un cuadro inválido en medio obliga a contar la espera entera otra vez', () => {
    const policy = new FingerLockPolicy();
    const result = run(policy, 1000, 8000, 50, t => (t === 2000 ? { motionArtifact: true } : {}));
    expect(result!.at).toBeGreaterThanOrEqual(2050 + C.lockDwellMs);
  });

  it('una pausa de cuadros no cuenta como quietud', () => {
    const policy = new FingerLockPolicy();
    expect(run(policy, 1000, 2000, 50)).toBeNull();
    // Pausa mayor que la tolerada: el cuadro siguiente reinicia la espera.
    const resumeAt = 2000 + C.observationGapMs + 100;
    expect(policy.observe({ ...BASE, timestampMs: resumeAt })).toBe('none');
    const result = run(policy, resumeAt + 50, resumeAt + 5000, 50);
    expect(result!.at).toBeGreaterThanOrEqual(resumeAt + C.lockDwellMs);
  });

  it('el mismo cuadro repetido no adelanta la fijación', () => {
    const policy = new FingerLockPolicy();
    policy.observe({ ...BASE, timestampMs: 1000 });
    for (let i = 0; i < 500; i++) expect(policy.observe({ ...BASE, timestampMs: 1000 })).toBe('none');
  });

  it('con contacto estable y sin fijar, fija en ese mismo cuadro (nunca más tarde que antes)', () => {
    const policy = new FingerLockPolicy();
    expect(policy.observe({ ...BASE, timestampMs: 1000, motionArtifact: true, contactState: 'STABLE_CONTACT' })).toBe('lock');
  });

  it('fija una sola vez por colocación y suelta al retirarse el dedo', () => {
    const policy = new FingerLockPolicy();
    expect(run(policy, 1000, 6000, 33)?.action).toBe('lock');
    expect(run(policy, 6033, 12_000, 33, () => ({ contactState: 'STABLE_CONTACT' }))).toBeNull();
    expect(policy.observe({ ...BASE, timestampMs: 12_033, contactState: 'NO_CONTACT' })).toBe('release');
    expect(policy.observe({ ...BASE, timestampMs: 12_066, contactState: 'NO_CONTACT' })).toBe('none');
    // Nueva colocación: vuelve a exigir la espera completa.
    const again = run(policy, 12_100, 20_000, 33);
    expect(again?.action).toBe('lock');
    expect(again!.at - 12_100).toBeGreaterThanOrEqual(C.lockDwellMs);
  });

  it('sin señal no pide soltar lo que nunca fijó', () => {
    const policy = new FingerLockPolicy();
    expect(policy.observe({ ...BASE, timestampMs: NaN, contactState: undefined })).toBe('none');
    expect(policy.observe({ ...BASE, timestampMs: 10, contactState: null })).toBe('none');
  });
});
