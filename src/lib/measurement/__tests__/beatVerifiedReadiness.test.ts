import { describe, expect, it } from 'vitest';
import { BeatVerifiedReadiness, type VerifiedState } from '../beatVerifiedReadiness';
import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const R = VITAL_THRESHOLDS.READINESS;
const START = 10_000;

interface Script {
  fps: number;
  durationMs: number;
  /** Instantes reales de cada latido. */
  peaks: number[];
  /** Retardo con que el detector informa cada pico. */
  latencyMs?: number;
  contact?: (t: number) => boolean;
  optics?: (t: number) => boolean;
  epoch?: (t: number) => number;
  quality?: (t: number) => boolean;
  /** Tramos sin cuadros (pausa de cámara): [desde, hasta). */
  pauses?: Array<[number, number]>;
}

interface Frame { t: number; state: VerifiedState; verified: boolean; evidence: number; usefulMs: number; period: number }

/** Reproduce una sesión: el detector informa cada pico en el primer cuadro posterior a pico + retardo. */
function run(script: Script, readiness = new BeatVerifiedReadiness()): Frame[] {
  const frames: Frame[] = [];
  const step = 1000 / script.fps;
  const latency = script.latencyMs ?? 0;
  let lastPeakMs = 0;
  let next = 0;
  for (let i = 0; ; i++) {
    const t = START + i * step;
    if (t > START + script.durationMs) break;
    if (script.pauses?.some(([from, to]) => t >= START + from && t < START + to)) continue;
    while (next < script.peaks.length && START + script.peaks[next] + latency <= t) {
      lastPeakMs = START + script.peaks[next++];
    }
    const r = readiness.observe({
      timestampMs: t,
      hasContact: script.contact?.(t - START) ?? true,
      opticsValid: script.optics?.(t - START) ?? true,
      epoch: script.epoch?.(t - START) ?? 1,
      lastPeakMs,
      pulseQuality: script.quality?.(t - START) ?? true,
    });
    frames.push({ t: t - START, state: r.state, verified: r.verified, evidence: r.evidence, usefulMs: r.usefulMs, period: r.expectedPeriodMs });
  }
  return frames;
}

const regular = (periodMs: number, count: number, first = 500) => Array.from({ length: count }, (_, i) => first + i * periodMs);
const firstVerified = (frames: Frame[]) => frames.find(f => f.verified)?.t ?? -1;
const last = (frames: Frame[]) => frames[frames.length - 1];

describe('BeatVerifiedReadiness: señal lista verificada por latido', () => {
  it('no hay señal verificada antes de dos intervalos limpios, aunque pasen muchos cuadros', () => {
    // Un solo latido y luego dos (un intervalo): nunca alcanza.
    expect(run({ fps: 60, durationMs: 3000, peaks: [500] }).some(f => f.verified)).toBe(false);
    expect(run({ fps: 60, durationMs: 1600, peaks: [500, 1300] }).some(f => f.verified)).toBe(false);
    // El tercer latido cierra el segundo intervalo: recién ahí se verifica.
    const frames = run({ fps: 60, durationMs: 4000, peaks: regular(800, 4) });
    const at = firstVerified(frames);
    expect(at).toBeGreaterThanOrEqual(2100);
    expect(at).toBeLessThan(2100 + 2 * 1000 / 60);
    expect(frames.filter(f => f.t < 2100).every(f => f.state === 'GATHERING')).toBe(true);
  });

  it('si los latidos se detienen, deja de estar verificada dentro de (1 + margen) períodos', () => {
    const period = 800;
    const peaks = regular(period, 8);
    const lastBeat = peaks[peaks.length - 1];
    const frames = run({ fps: 30, durationMs: lastBeat + 12_000, peaks });
    const bound = lastBeat + (1 + R.MISS_GRACE) * period;
    const frameMs = 1000 / 30;
    // Vigente hasta la cota y nunca después.
    expect(frames.filter(f => f.t > lastBeat && f.t < bound - frameMs).every(f => f.verified)).toBe(true);
    expect(frames.filter(f => f.t >= bound).some(f => f.verified)).toBe(false);
    // Retención acotada: la evidencia se agota latido ausente por latido ausente.
    const held = frames.filter(f => f.t >= bound && f.state === 'HOLD');
    expect(held.length).toBeGreaterThan(0);
    const exhausted = lastBeat + (R.EVIDENCE_MAX + R.MISS_GRACE) * period;
    expect(frames.filter(f => f.t >= exhausted + frameMs).every(f => f.state === 'GATHERING' && f.evidence === 0)).toBe(true);
  });

  it('da el mismo resultado a 15, 30, 60 y 120 cuadros por segundo', () => {
    const peaks = regular(760, 24);
    const durationMs = peaks[peaks.length - 1] + 400;
    const results = [15, 30, 60, 120].map(fps => ({ fps, frames: run({ fps, durationMs, peaks, latencyMs: 90 }) }));
    const expectedEntry = peaks[2] + 90;
    for (const { fps, frames } of results) {
      const frameMs = 1000 / fps;
      const entry = firstVerified(frames);
      expect(entry).toBeGreaterThanOrEqual(expectedEntry);
      expect(entry).toBeLessThan(expectedEntry + frameMs + 1e-6);
      expect(last(frames).evidence).toBe(R.EVIDENCE_MAX);
      expect(last(frames).period).toBe(760);
      // Tiempo útil = tiempo verificado, con la cuantización de un cuadro en cada extremo.
      const span = durationMs - expectedEntry;
      expect(last(frames).usefulMs).toBeGreaterThan(span - 2 * frameMs - 1e-6);
      expect(last(frames).usefulMs).toBeLessThanOrEqual(span + 1e-6);
    }
  });

  it('el tiempo útil nunca supera el tiempo verificado ni cruza cortes, pausas o cuadros inválidos', () => {
    const peaks = regular(800, 30);
    const frames = run({
      fps: 30, durationMs: 24_000, peaks,
      optics: t => !(t >= 6000 && t < 6400),
      epoch: t => (t >= 12_000 ? 2 : 1),
      pauses: [[17_000, 17_000 + CAPTURE_TIMING_DEFAULTS.maxFrameGapMs + 200]],
    });
    let verifiedMs = 0;
    for (let i = 1; i < frames.length; i++) {
      const dt = frames[i].t - frames[i - 1].t;
      const gained = frames[i].usefulMs - frames[i - 1].usefulMs;
      expect(gained).toBeGreaterThanOrEqual(0);
      if (gained > 0) {
        expect(frames[i].verified && frames[i - 1].verified).toBe(true);
        expect(dt).toBeLessThanOrEqual(CAPTURE_TIMING_DEFAULTS.maxFrameGapMs);
        expect(gained).toBeCloseTo(dt, 6);
      }
      if (frames[i].verified) verifiedMs += dt;
    }
    expect(last(frames).usefulMs).toBeLessThanOrEqual(verifiedMs + 1e-6);
    // Los tres cortes dejaron de sumar en su cuadro.
    expect(frames.find(f => f.t >= 6000)!.verified).toBe(false);
    expect(frames.find(f => f.t >= 12_000)!.verified).toBe(false);
    expect(frames.find(f => f.t >= 17_000)!.verified).toBe(false);
  });

  it('un ritmo irregular pero real no se bloquea: solo necesita más intervalos', () => {
    // Intervalos 600/900 alternados (50 % de diferencia), todos fisiológicos y limpios.
    const peaks: number[] = [500];
    for (let i = 0; i < 30; i++) peaks.push(peaks[peaks.length - 1] + (i % 2 === 0 ? 600 : 900));
    const frames = run({ fps: 30, durationMs: peaks[peaks.length - 1] + 300, peaks });
    const entry = firstVerified(frames);
    // No entra con dos intervalos; entra con ENTER_INTERVALS_IRREGULAR.
    expect(entry).toBeGreaterThanOrEqual(peaks[R.ENTER_INTERVALS_IRREGULAR]);
    expect(entry).toBeLessThan(peaks[R.ENTER_INTERVALS_IRREGULAR] + 40);
    // Una vez verificada, las pausas propias del ritmo no la derriban.
    expect(frames.filter(f => f.t > entry).every(f => f.verified)).toBe(true);
  });

  it('un intervalo con un cuadro inválido dentro nunca se acredita, ni siquiera si cae entre el pico y su aviso', () => {
    const peaks = regular(800, 3);
    // Cuadro inválido justo después del primer pico y antes de que el detector lo informe.
    const frames = run({
      fps: 30, durationMs: 2400, peaks, latencyMs: 200,
      optics: t => !(t >= 560 && t < 600),
    });
    // Intervalo 1 (500→1300) contiene el cuadro inválido: sin crédito. Intervalo 2 sí.
    expect(last(frames).evidence).toBe(1);
    expect(frames.some(f => f.verified)).toBe(false);
  });

  it('un latido confirmado sin calidad de pulso no acredita intervalos y suspende la verificación', () => {
    const peaks = regular(800, 14);
    // Picos regulares todo el tiempo; la calidad cae entre 5 s y 8 s (ruido con forma de ritmo).
    const frames = run({ fps: 30, durationMs: 11_200, peaks, quality: t => !(t >= 5000 && t < 8000) });
    const lowBeats = peaks.filter(p => p >= 5000 && p < 8000);
    const frameMs = 1000 / 30;
    // Desde el primer latido sin calidad deja de estar verificada y no suma tiempo útil.
    const from = lowBeats[0] + frameMs;
    const until = peaks.find(p => p >= 8000)! ;
    const during = frames.filter(f => f.t >= from && f.t < until);
    expect(during.every(f => !f.verified)).toBe(true);
    expect(during[during.length - 1].usefulMs).toBe(during[0].usefulMs);
    // Cada intervalo con un extremo sin calidad resta: la evidencia se agota.
    expect(during[during.length - 1].evidence).toBe(Math.max(0, R.EVIDENCE_MAX - lowBeats.length));
    // Con calidad otra vez, vuelve a verificarse por evidencia nueva.
    expect(last(frames).verified).toBe(true);
    // Sin calidad desde el inicio, nunca se verifica aunque haya picos regulares.
    expect(run({ fps: 30, durationMs: 9000, peaks: regular(800, 10), quality: () => false }).some(f => f.verified)).toBe(false);
  });

  it('un intervalo no fisiológico resta evidencia en vez de sumarla', () => {
    const frames = run({ fps: 60, durationMs: 3400, peaks: [500, 1300, 2100, 2250, 3050] });
    const after = (t: number) => frames.find(f => f.t >= t)!;
    expect(after(2100).evidence).toBe(2);
    // 150 ms entre picos es ruido de detección, no un latido.
    expect(after(2250).evidence).toBe(1);
    expect(after(3050).evidence).toBe(2);
  });

  it('un microcorte de contacto retiene sin sumar; una retirada sostenida borra el ritmo y conserva el tiempo útil', () => {
    const resetMs = VITAL_THRESHOLDS.CONTACT.SESSION_RESET_MS;
    const peaks = [...regular(800, 6), ...regular(800, 6, 5700)];
    const brief = run({ fps: 30, durationMs: 9500, peaks, contact: t => !(t >= 4600 && t < 5000) });
    const during = brief.filter(f => f.t >= 4600 && f.t < 5000);
    expect(during.every(f => f.state === 'HOLD' && !f.verified)).toBe(true);
    expect(during[during.length - 1].usefulMs).toBe(during[0].usefulMs);
    expect(last(brief).verified).toBe(true);

    const long = run({ fps: 30, durationMs: 4600 + resetMs + 400, peaks: regular(800, 6), contact: t => t < 4600 });
    const gone = last(long);
    expect(gone.state).toBe('SEARCHING');
    expect(gone.evidence).toBe(0);
    expect(gone.period).toBe(0);
    expect(gone.usefulMs).toBeGreaterThan(0);
  });

  it('ignora cuadros sin reloj válido o que retroceden y picos posteriores al cuadro', () => {
    const readiness = new BeatVerifiedReadiness();
    const frames = run({ fps: 30, durationMs: 3000, peaks: regular(800, 4) }, readiness);
    const before = { ...last(frames) };
    const base = { hasContact: true, opticsValid: true, epoch: 1, pulseQuality: true };
    readiness.observe({ ...base, timestampMs: Number.NaN, lastPeakMs: 0 });
    readiness.observe({ ...base, timestampMs: START + 100, lastPeakMs: 0 });
    const future = readiness.observe({ ...base, timestampMs: START + 3010, lastPeakMs: START + 9000 });
    expect(future.evidence).toBe(before.evidence);
    expect(future.expectedPeriodMs).toBe(before.period);
  });

  it('reset inicia una sesión nueva sin tiempo útil ni ritmo heredado', () => {
    const readiness = new BeatVerifiedReadiness();
    expect(last(run({ fps: 30, durationMs: 5000, peaks: regular(800, 6) }, readiness)).usefulMs).toBeGreaterThan(0);
    readiness.reset();
    const fresh = run({ fps: 30, durationMs: 1200, peaks: [500] }, readiness);
    expect(last(fresh).usefulMs).toBe(0);
    expect(last(fresh).evidence).toBe(0);
    expect(last(fresh).state).toBe('GATHERING');
  });
});
