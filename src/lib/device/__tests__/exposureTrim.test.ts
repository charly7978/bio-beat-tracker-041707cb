import { describe, expect, it } from 'vitest';
import { FingerExposureRecovery, type FingerExposurePhotometry } from '../exposureRecovery';
import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C } from '@/config/signalProcessing';

const DARK: FingerExposurePhotometry = { sealRatio: 0.9, tissueRed: 128, clippedRatio: 0 };

interface CameraOptions {
  mode?: string; iso?: number | undefined; isoMax?: number; exposureTime?: number; exposureMax?: number;
  frameRate?: number; ignored?: boolean; rejects?: boolean; noIso?: boolean;
}

function camera(o: CameraOptions = {}) {
  const calls: Record<string, number>[] = [];
  const settings: Record<string, unknown> = {
    exposureMode: o.mode ?? 'manual', iso: o.noIso ? undefined : o.iso ?? 100,
    exposureTime: o.exposureTime ?? 100, frameRate: o.frameRate ?? 30,
  };
  const track = {
    readyState: 'live',
    getCapabilities: () => ({
      ...(o.noIso ? {} : { iso: { min: 100, max: o.isoMax ?? 1600, step: 1 } }),
      exposureTime: { min: 1, max: o.exposureMax ?? 4000, step: 0.1 },
    }),
    getSettings: () => ({ ...settings }),
    applyConstraints: async (constraints: MediaTrackConstraints) => {
      if (o.rejects) throw new Error('rejected');
      const set = constraints.advanced![0] as Record<string, number>;
      calls.push(set);
      if (!o.ignored) Object.assign(settings, set);
    },
  };
  return { track: track as unknown as MediaStreamTrack, calls, settings };
}

async function locked(track: MediaStreamTrack) {
  const control = new FingerExposureRecovery();
  await control.lockForFinger(track, async () => undefined);
  return control;
}

async function feed(control: FingerExposureRecovery, track: MediaStreamTrack, from: number, to: number, p = DARK, pulsatile = false) {
  for (let t = from; t <= to; t += 100) await control.trimLocked(track, p, t, pulsatile);
}

describe('ajuste de exposición después de fijar la cámara', () => {
  it('no actúa antes de que la cámara esté fijada', async () => {
    const c = camera();
    const control = new FingerExposureRecovery();
    await feed(control, c.track, 1000, 9000);
    expect(c.calls).toHaveLength(0);
  });

  it('espera oscuridad sostenida sin pulso y sube la sensibilidad sin poder quemar la imagen', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 1000 + C.trimDwellMs - 100);
    expect(c.calls).toHaveLength(0);
    await control.trimLocked(c.track, DARK, 1000 + C.trimDwellMs, false);
    expect(c.calls).toHaveLength(1);
    const factor = c.calls[0].iso / 100;
    // Aun con respuesta lineal (peor caso) el rojo previsto queda bajo el tope.
    expect(DARK.tissueRed * factor).toBeLessThanOrEqual(C.trimCeilingRed + 1);
    expect(factor).toBeGreaterThan(1);
    expect(factor).toBeLessThanOrEqual(C.maxTrimFactor);
    expect(control.getDiagnostics().reason).toBe('trim-awaiting-image-response');
    expect(control.getAcquisitionState().revision).toBe(1);
  });

  it.each([
    ['sale pulso', DARK, true],
    ['la imagen no está oscura', { ...DARK, tissueRed: 150 }, false],
    ['la lente no está cubierta', { ...DARK, sealRatio: 0.2 }, false],
    ['la fotometría no es utilizable', { ...DARK, tissueRed: NaN }, false],
  ] as const)('no toca la cámara cuando %s', async (_name, p, pulsatile) => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 12_000, p, pulsatile);
    expect(c.calls).toHaveLength(0);
  });

  it('un cuadro con pulso reinicia la espera completa', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 2000);
    await control.trimLocked(c.track, DARK, 2100, true);
    await feed(control, c.track, 2200, 2200 + C.trimDwellMs - 100);
    expect(c.calls).toHaveLength(0);
    await control.trimLocked(c.track, DARK, 2200 + C.trimDwellMs, false);
    expect(c.calls).toHaveLength(1);
  });

  it('una pausa de cuadros no cuenta como oscuridad sostenida', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 2000);
    const resume = 2000 + C.observationGapMs + 100;
    await feed(control, c.track, resume, resume + C.trimDwellMs - 100);
    expect(c.calls).toHaveLength(0);
  });

  it('el segundo paso exige otra espera completa y que la imagen haya subido', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 1000 + C.trimDwellMs);
    expect(c.calls).toHaveLength(1);
    const brighter = { ...DARK, tissueRed: 134 };
    await feed(control, c.track, 2600, 2600 + C.trimDwellMs - 100, brighter);
    expect(c.calls).toHaveLength(1);
    await control.trimLocked(c.track, brighter, 2600 + C.trimDwellMs, false);
    expect(c.calls).toHaveLength(2);
    // Tope por colocación: no hay tercer paso.
    await feed(control, c.track, 5000, 12_000, { ...DARK, tissueRed: 138 });
    expect(c.calls).toHaveLength(C.maxTrimSteps);
    expect(control.getDiagnostics().reason).toBe('trim-step-limit');
  });

  it('si la imagen no responde al primer paso, no insiste', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 1000 + C.trimDwellMs);
    await feed(control, c.track, 2600, 12_000);
    expect(c.calls).toHaveLength(1);
    expect(control.getDiagnostics().reason).toBe('trim-no-image-progress');
  });

  it('sin margen de sensibilidad usa el tiempo de exposición, sin pasar la duración de un cuadro', async () => {
    const c = camera({ iso: 1600, exposureTime: 300, frameRate: 30 });
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 1000 + C.trimDwellMs);
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0].exposureTime).toBeGreaterThan(300);
    expect(c.calls[0].exposureTime).toBeLessThanOrEqual(10_000 / 30 + 1e-6);
  });

  it('sin ningún margen no envía nada', async () => {
    const c = camera({ iso: 1600, exposureTime: 333.3, frameRate: 30 });
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 9000);
    expect(c.calls).toHaveLength(0);
    expect(control.getDiagnostics().reason).toBe('trim-upper-bound');
  });

  it('no actúa si la cámara no quedó en manual', async () => {
    const c = camera({ mode: 'continuous' });
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 9000);
    expect(c.calls).toHaveLength(0);
    expect(control.getDiagnostics().reason).toBe('trim-needs-manual-exposure');
  });

  it.each([
    ['la cámara ignora el cambio', { ignored: true }, 'trim-change-unverified'],
    ['la cámara rechaza el cambio', { rejects: true }, 'trim-request-rejected'],
  ] as const)('se detiene cuando %s', async (_name, options, reason) => {
    const c = camera(options);
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 12_000);
    expect(c.calls.length).toBeLessThanOrEqual(1);
    expect(control.getDiagnostics().reason).toBe(reason);
  });

  it('una colocación nueva recupera el presupuesto de pasos', async () => {
    const c = camera();
    const control = await locked(c.track);
    await feed(control, c.track, 1000, 1000 + C.trimDwellMs);
    expect(c.calls).toHaveLength(1);
    await control.resumeAcquisition(c.track, async () => undefined);
    await feed(control, c.track, 5000, 9000);
    expect(c.calls).toHaveLength(1); // sin fijar, no ajusta
    await control.lockForFinger(c.track, async () => undefined);
    await feed(control, c.track, 10_000, 10_000 + C.trimDwellMs);
    expect(c.calls).toHaveLength(2);
  });
});
