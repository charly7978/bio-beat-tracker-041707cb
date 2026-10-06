import { describe, expect, it } from 'vitest';
import {
  BREATH_PERIOD_DEFAULT_S,
  BREATH_PERIOD_MAX_S,
  BREATH_PERIOD_MIN_S,
  breathEnvelope,
  breathPeriodFor,
  initialBreathCue,
  nextBreathCue,
} from '../breathCue';

describe('breathPeriodFor — el periodo sigue a la frecuencia cardíaca', () => {
  it('a 60 lpm da el ciclo canónico de 10 s (resonancia de 0.1 Hz)', () => {
    // 0.1 Hz = 6 respiraciones/min = 10 s por ciclo. Es el ritmo de
    // referencia que ofrece la app.
    expect(breathPeriodFor(60)).toBe(10);
  });

  it('a mayor frecuencia cardíaca, ciclo más corto', () => {
    expect(breathPeriodFor(100)).toBeLessThan(breathPeriodFor(60));
  });

  it('nunca sale del rango respirable, ni por的心 muy rápido ni por el lento', () => {
    for (const hr of [20, 30, 45, 60, 90, 120, 200, 400, 3000]) {
      const p = breathPeriodFor(hr);
      expect(p, `hr=${hr} dio ${p} s`).toBeGreaterThanOrEqual(BREATH_PERIOD_MIN_S);
      expect(p, `hr=${hr} dio ${p} s`).toBeLessThanOrEqual(BREATH_PERIOD_MAX_S);
    }
  });

  it('fuera de rango usa el periodo por defecto, no extrapola', () => {
    // Un usuario a 150 lpm no necesita un ciclo de 4 s: no es respirable.
    for (const hr of [0, 10, 44, 121, 500, -20]) {
      expect(breathPeriodFor(hr), `hr=${hr}`).toBe(BREATH_PERIOD_DEFAULT_S);
    }
  });

  it('tolera entradas no numéricas sin romperse', () => {
    for (const hr of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(breathPeriodFor(hr), String(hr)).toBe(BREATH_PERIOD_DEFAULT_S);
    }
  });

  it('es monótono decreciente dentro del rango válido', () => {
    let prev = Number.POSITIVE_INFINITY;
    for (let hr = 45; hr <= 120; hr += 5) {
      const p = breathPeriodFor(hr);
      expect(p, `hr=${hr}`).toBeLessThanOrEqual(prev);
      prev = p;
    }
  });
});

describe('breathEnvelope — la curva que se ve y se siente', () => {
  it('va de 0 a 1 y vuelve a 0, sin salirse nunca', () => {
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const e = breathEnvelope(p);
      expect(e, `fase ${p}`).toBeGreaterThanOrEqual(0);
      expect(e, `fase ${p}`).toBeLessThanOrEqual(1);
    }
  });

  it('empieza y termina en 0: el ciclo se cierra sin salto', () => {
    expect(breathEnvelope(0)).toBe(0);
    expect(breathEnvelope(1)).toBeCloseTo(0, 5);
  });

  it('alcanza la cima en algún punto (el usuario tiene que inspirar)', () => {
    let max = 0;
    for (let p = 0; p <= 1; p += 0.01) max = Math.max(max, breathEnvelope(p));
    expect(max).toBeCloseTo(1, 2);
  });

  it('la inspiración es más corta que la espiración', () => {
    // Fase de inhalación = 40 % del ciclo. Coincide con la fisiología
    // respiratoria humana y hace que el ritmo sea cómodamente seguible.
    expect(breathEnvelope(0.2)).toBeGreaterThan(0.4);
  });
});

describe('nextBreathCue — el ciclo avanza con el tiempo', () => {
  // CONTRATO: `nowMs` es un DELTA desde la última llamada, no un reloj
  // absoluto. Así el módulo es puro (testeable sin reloj) y el ritmo no
  // "salta" cuando el periodo de referencia cambia a mitad de medición.

  it('un ciclo completo de 10 s (a 60 lpm) avanza exactamente un ciclo', () => {
    const cue = nextBreathCue(initialBreathCue(60), 10_000, 60);
    expect(cue.cycles).toBe(1);
    expect(cue.phase01).toBeCloseTo(0, 2);
  });

  it('medio ciclo deja la fase en 0.5', () => {
    const cue = nextBreathCue(initialBreathCue(60), 5_000, 60);
    expect(cue.phase01).toBeCloseTo(0.5, 2);
  });

  it('es monótono: el ciclo nunca retrocede', () => {
    // `delta` es el tiempo AVANZADO desde la llamada anterior (250 ms por
    // frame a 60 fps), no el tiempo absoluto. Usarlos como absolutos haría
    // avanzar el doble de rápido y el test mentiría sobre el código.
    let cue = initialBreathCue(70);
    let prevCycles = cue.cycles;
    for (let frame = 1; frame <= 120; frame++) {
      cue = nextBreathCue(cue, 250, 70);
      expect(cue.cycles, `frame=${frame}`).toBeGreaterThanOrEqual(prevCycles);
      expect(cue.phase01, `frame=${frame}`).toBeGreaterThanOrEqual(0);
      expect(cue.phase01, `frame=${frame}`).toBeLessThan(1);
      prevCycles = cue.cycles;
    }
    // 120 frames × 250 ms = 30 s, con un ciclo de ~9.3 s a 70 lpm: 3 ciclos.
    expect(cue.cycles).toBeGreaterThanOrEqual(3);
  });

  it('es determinista: mismo estado y mismo delta → mismo resultado', () => {
    const a = initialBreathCue(60);
    const b = initialBreathCue(60);
    expect(nextBreathCue(a, 5_000, 60)).toEqual(nextBreathCue(b, 5_000, 60));
  });

  it('un delta grande avanza varios ciclos sin desbordarse', () => {
    const cue = nextBreathCue(initialBreathCue(60), 60_000, 60);
    expect(cue.cycles).toBe(6);
    expect(cue.phase01).toBeCloseTo(0, 2);
  });

  it('si el periodo de referencia cambia, NO reinicia la fase', () => {
    // El usuario aceleró. Reiniciar el ciclo haría que la respiración se
    // "soltara" a mitad de medición, desincronizándola del latido real.
    const before = nextBreathCue(initialBreathCue(60), 4_000, 60);
    expect(before.phase01).toBeGreaterThan(0.3);
    const after = nextBreathCue(before, 100, 110);
    expect(after.phase01).toBeGreaterThan(0.3);
  });

  it('recupera un estado corrupto en vez de propagar NaN', () => {
    const bad = { periodS: Number.NaN, cycles: Number.NaN, phase01: Number.NaN, envelope: Number.NaN };
    const cue = nextBreathCue(bad, 1000, 60);
    expect(Number.isFinite(cue.cycles)).toBe(true);
    expect(Number.isFinite(cue.phase01)).toBe(true);
    expect(Number.isFinite(cue.envelope)).toBe(true);
  });

  it('no avanza con delta negativo, cero o no numérico', () => {
    const base = nextBreathCue(initialBreathCue(60), 3_000, 60);
    for (const bad of [0, -5_000, Number.NaN]) {
      const cue = nextBreathCue(base, bad, 60);
      expect(Number.isFinite(cue.phase01), `delta=${bad}`).toBe(true);
      expect(cue.phase01, `delta=${bad}`).toBeGreaterThanOrEqual(0);
      expect(cue.phase01, `delta=${bad}`).toBeLessThan(1);
    }
  });
});
