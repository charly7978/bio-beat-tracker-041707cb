import { describe, expect, it } from 'vitest';
import { FingerLockPolicy, type FingerLockObservation } from '../fingerLockPolicy';
import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C } from '@/config/signalProcessing';
import darkSession from '@/modules/signal-processing/__tests__/fixtures/darkGreenDeviceSession.json';
import stepSession from '@/modules/signal-processing/__tests__/fixtures/stepBridgeDeviceSession.json';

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

/** Regla fotométrica anterior, congelada para comparar las mismas trazas medidas. */
function previousPhotometricLock(session: typeof darkSession): number | null {
  let start: number | null = null;
  let rMin = 0, rMax = 0, gMin = 0, gMax = 0;
  for (let i = 0; i < session.t_ms.length; i++) {
    const t = session.t_ms[i], r = session.red[i], g = session.green[i];
    if (r <= 0 || g <= 0) { start = null; continue; }
    if (start === null || (i > 0 && t - session.t_ms[i - 1] > C.observationGapMs)) {
      start = t; rMin = rMax = r; gMin = gMax = g; continue;
    }
    rMin = Math.min(rMin, r); rMax = Math.max(rMax, r);
    gMin = Math.min(gMin, g); gMax = Math.max(gMax, g);
    if (Math.log(rMax / rMin) > 0.08 || Math.log(gMax / gMin) > 0.08) {
      start = t; rMin = rMax = r; gMin = gMax = g; continue;
    }
    if (t - start >= C.lockDwellMs) return t;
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

  it.each([15, 30, 60])('no confunde una oscilación verde acotada con deriva a %i fps', fps => {
    const result = run(new FingerLockPolicy(), 0, 6000, 1000 / fps, t => ({
      red: 180, green: 40 * (1 + 0.06 * Math.sin(2 * Math.PI * t / 750)),
    }));
    expect(result?.action).toBe('lock');
    expect(result!.at).toBeGreaterThanOrEqual(C.lockDwellMs);
    expect(result!.at).toBeLessThan(C.lockDwellMs + 1000 / fps + 1e-6);
  });

  it.each([C.darkTissueRed - 1, C.clippedTissueRedMin, 250])('mantiene el veto verde con rojo no útil (%i)', red => {
    expect(run(new FingerLockPolicy(), 0, 6000, 50, t => ({
      red, green: 40 * (1 + 0.06 * Math.sin(2 * Math.PI * t / 750)),
    }))).toBeNull();
  });

  it('un salto verde sin cambio rojo reinicia, aunque el rojo tenga nivel útil', () => {
    const result = run(new FingerLockPolicy(), 0, 6000, 50, t => ({ red: 180, green: t >= 1000 ? 44 : 40 }));
    expect(result!.at).toBe(1000 + C.lockDwellMs);
  });

  it('no fija durante deriva verde sostenida sin retorno al nivel inicial', () => {
    expect(run(new FingerLockPolicy(), 0, 3000, 50, t => ({ red: 180, green: 40 * Math.exp(t * 0.00007) }))).toBeNull();
  });

  it('una deriva que termina asentándose no fija más tarde que la regla original', () => {
    const trace = { source: 'deriva acotada de prueba', t_ms: [] as number[], red: [] as number[], green: [] as number[], blue: [] as number[] };
    for (let t = 0; t <= 6000; t += 50) {
      trace.t_ms.push(t); trace.red.push(180);
      trace.green.push(40 * Math.exp(Math.min(t, 1000) * 0.0001)); trace.blue.push(10);
    }
    const result = run(new FingerLockPolicy(), 0, 6000, 50, t => ({ red: 180, green: trace.green[t / 50] }));
    expect(result!.at).toBe(previousPhotometricLock(trace));
    expect(result!.at).toBe(2300);
  });

  it('una oscilación fuera del límite sigue bloqueando el fijado', () => {
    expect(run(new FingerLockPolicy(), 0, 6000, 50, t => ({
      red: 180, green: 40 * (1 + 0.1 * Math.sin(2 * Math.PI * t / 750)),
    }))).toBeNull();
  });

  it.each([
    { motionArtifact: true }, { cameraSettling: true }, { sealRatio: 0.2 },
    { clippedRatio: C.clippedFraction }, { contactState: 'NO_CONTACT' },
  ])('la vía de oscilación no evita los gates de captura: %j', bad => {
    expect(run(new FingerLockPolicy(), 0, 6000, 50, t => ({
      red: 180, green: 40 * (1 + 0.06 * Math.sin(2 * Math.PI * t / 750)), ...bad,
    }))).toBeNull();
  });

  it.each([
    ['verde oscuro', darkSession, 12089.5, 3139.3],
    ['saltos frecuentes', stepSession, 17982.2, 17814.7],
  ] as const)('acorta la espera fotométrica sobre la grabación real: %s', (_name, session, oldMs, newMs) => {
    // Aísla la decisión de fotometría: cobertura y movimiento constantes.
    // No reproduce hardware, ni declara contacto estable o pulso real.
    expect(previousPhotometricLock(session)).toBeCloseTo(oldMs, 1);
    const policy = new FingerLockPolicy();
    let at: number | null = null;
    for (let i = 0; i < session.t_ms.length; i++) {
      if (policy.observe({ ...BASE, timestampMs: session.t_ms[i], red: session.red[i], green: session.green[i] }) === 'lock') {
        at = session.t_ms[i];
        break;
      }
    }
    expect(at).toBeCloseTo(newMs, 1);
    expect(at).toBeLessThan(oldMs);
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
