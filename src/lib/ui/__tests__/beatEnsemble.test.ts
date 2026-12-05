import { describe, expect, it } from 'vitest';
import { BEAT_ENSEMBLE, collectBeatEnsemble, createEnsembleScratch, type EnsemblePoint } from '../beatEnsemble';

/** Pulso de 800 ms muestreado a 25 Hz: pie en 0, cresta al 25 % del ciclo. */
function pulseTrain(beats: number, periodMs = 800, stepMs = 40): EnsemblePoint[] {
  const points: EnsemblePoint[] = [];
  for (let t = 0; t <= beats * periodMs; t += stepMs) {
    const phase = (t % periodMs) / periodMs;
    const value = phase < 0.25 ? phase / 0.25 : 1 - (phase - 0.25) / 0.75;
    points.push({ time: 10_000 + t, value });
  }
  return points;
}
const RR = [800, 800, 800, 800];

describe('latidos superpuestos', () => {
  it('recorta cada latido de pie a pie y lo alinea en su pie', () => {
    const { beats, meanMs, spreadMs } = collectBeatEnsemble(pulseTrain(6), RR);
    expect(beats.length).toBeGreaterThanOrEqual(4);
    for (const beat of beats) {
      expect(beat.t[0]).toBe(0);
      expect(beat.v[0]).toBe(0);
      expect(beat.durationMs).toBe(800);
      expect(Math.max(...beat.v)).toBeCloseTo(1, 5);
    }
    expect(meanMs).toBe(800);
    expect(spreadMs).toBe(0);
  });

  it('no dibuja nada sin intervalos confirmados por el detector', () => {
    expect(collectBeatEnsemble(pulseTrain(6), []).beats).toHaveLength(0);
    expect(collectBeatEnsemble(pulseTrain(6), [800]).beats).toHaveLength(0);
  });

  it('descarta el latido que cruza un corte de captura', () => {
    const whole = collectBeatEnsemble(pulseTrain(6), RR).beats.length;
    const points = pulseTrain(6);
    points[Math.round(points.length / 2)].breakBefore = true;
    const cut = collectBeatEnsemble(points, RR).beats;
    expect(cut.length).toBeLessThan(whole);
    for (const beat of cut) expect(beat.durationMs).toBe(800);
  });

  it('descarta ciclos cuya duración no es coherente con el intervalo esperado', () => {
    // La señal late cada 800 ms pero el detector confirma 1600 ms: ningún ciclo
    // de 800 ms entra en la ventana aceptada alrededor de 1600 ms.
    expect(collectBeatEnsemble(pulseTrain(8), RR).beats.length).toBeGreaterThan(0);
    expect(collectBeatEnsemble(pulseTrain(8), [1600, 1600, 1600]).beats).toHaveLength(0);
  });

  it('limita la superposición a los latidos más recientes', () => {
    const { beats } = collectBeatEnsemble(pulseTrain(30), RR);
    expect(beats).toHaveLength(BEAT_ENSEMBLE.MAX_BEATS);
  });

  it('usa el canal óptico lineal cuando existe, no el de pantalla', () => {
    const points = pulseTrain(6).map(p => ({ ...p, sourceValue: p.value * 0.01, value: 999 }));
    const { max } = collectBeatEnsemble(points, RR);
    expect(max).toBeCloseTo(0.01, 6);
  });

  it('el scratch reutilizado por frame da el mismo resultado y no se degrada al repetir', () => {
    const points = pulseTrain(10);
    const reference = collectBeatEnsemble(points, RR);
    const expectSame = (result: ReturnType<typeof collectBeatEnsemble>) => {
      expect(result.beats).toHaveLength(reference.beats.length);
      expect(result.meanMs).toBeCloseTo(reference.meanMs, 6);
      expect(result.spreadMs).toBeCloseTo(reference.spreadMs, 6);
      expect(result.min).toBeCloseTo(reference.min, 6);
      expect(result.max).toBeCloseTo(reference.max, 6);
      result.beats.forEach((beat, i) => {
        expect(beat.durationMs).toBe(reference.beats[i].durationMs);
        expect(Array.from(beat.t)).toEqual(Array.from(reference.beats[i].t));
        expect(Array.from(beat.v)).toEqual(Array.from(reference.beats[i].v));
      });
    };
    const scratch = createEnsembleScratch();
    // Validar ANTES del siguiente uso: los arrays del scratch se reutilizan.
    expectSame(collectBeatEnsemble(points, RR, scratch));
    expectSame(collectBeatEnsemble(points, RR, scratch));
  });
});
