import { describe, expect, it } from 'vitest';
import { MotionArtifactCanceller } from '../MotionArtifactCanceller';
import session from './fixtures/deviceSessionMotion.json';

/**
 * Regresión con una medición real de teléfono: 45 s de pulso (~99 lpm) antes del
 * cancelador, con las referencias de movimiento medidas en cada cuadro. En reposo
 * el acelerómetro de este teléfono ya marca ~0,04 m/s² (el propio latido mueve el
 * equipo) y el centroide salta por cuantización; con los niveles de reposo de
 * laboratorio el cancelador aprendía el latido como "movimiento" y le quitaba
 * ~7 % de potencia cardíaca.
 */
function cardiacBand(x: ArrayLike<number>, t: number[], f0: number) {
  let cardiac = 0, total = 0;
  for (let f = 0.6; f <= 4.5; f += 0.04) {
    let re = 0, im = 0;
    for (let i = 0; i < t.length; i++) {
      const ph = 2 * Math.PI * f * t[i] / 1000;
      re += x[i] * Math.cos(ph); im += x[i] * Math.sin(ph);
    }
    const p = re * re + im * im;
    total += p;
    if (Math.abs(f - f0) <= 0.14 || Math.abs(f - 2 * f0) <= 0.14) cardiac += p;
  }
  return { cardiac, snrDb: 10 * Math.log10(cardiac / (total - cardiac)) };
}

describe('cancelador de movimiento con una medición real de teléfono', () => {
  it('no le quita potencia al latido ni empeora la relación señal/ruido', () => {
    const canceller = new MotionArtifactCanceller(18);
    const n = session.t_ms.length;
    const out = new Float64Array(n);
    let fps = 0;
    for (let i = 0; i < n; i++) {
      if (session.cut[i] === 2) { canceller.reset(); out[i] = session.pulse[i]; continue; }
      if (session.cut[i] === 1) canceller.breakSegment();
      if (session.fps[i] > 5 && Math.abs(session.fps[i] - fps) / session.fps[i] > 0.05) {
        fps = session.fps[i];
        canceller.setSampleRate(fps);
      }
      const refs = canceller.references;
      refs[0] = session.centroid_x[i]; refs[1] = session.centroid_y[i]; refs[2] = session.coverage[i];
      refs[3] = session.accel_x[i]; refs[4] = session.accel_y[i]; refs[5] = session.accel_z[i];
      out[i] = canceller.process(session.pulse[i], session.t_ms[i]);
    }
    const f0 = session.heartRateBpm / 60;
    const before = cardiacBand(session.pulse, session.t_ms, f0);
    const after = cardiacBand(out, session.t_ms, f0);
    expect(after.cardiac / before.cardiac).toBeGreaterThanOrEqual(0.98);
    expect(after.snrDb - before.snrDb).toBeGreaterThanOrEqual(-0.1);
  });
});
