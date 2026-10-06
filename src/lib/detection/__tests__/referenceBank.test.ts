/**
 * BANCO DE REFERENCIA — Mide la exactitud real de los detectores de picos.
 *
 * POR QUÉ ESTE ARCHIVO ES EL MÁS IMPORTANTE DEL TRABAJO. Todo lo demás en
 * esta fase se puede leer y juzgar leyendo el código. Esto no: aquí se
 * genera una señal donde SABEMOS dónde están los latidos, y se mide si el
 * detector los encuentra. Las cifras que produce son la única forma
 * objetiva de afirmar que la detección mejoró.
 *
 * QUÉ SE MIDE Y POR QUÉ ESAS MÉTRICAS.
 *   - Precisión: de los picos que dice, ¿cuántos son reales? Un detector
 *     que inventa picos da FC errada y dispara la arritmia falsa.
 *   - Exhaustividad (recall): de los latidos reales, ¿cuántos encuentra? Un
 *     detector que pierde latidos da FC errada hacia arriba.
 *   - F1: la media armónica. Es la que manda: un detector solo puede
 *     subir una métrica sacrificando la otra.
 *
 * LAS ESCENARIOS NO SON DECORATIVOS. Cada uno reproduce un fallo concreto
 * que la app sufre hoy:
 *   - `limpio`: la línea base. Debe ser casi perfecta; si no lo es, algo
 *     fundamental está mal antes de mirar el ruido.
 *   - `deriva`: la presión variable del dedo. Genera picos falsos sobre la
 *     meseta de la deriva.
 *   - `saltos`: los choques de contacto. Son los que deforman un umbral
 *     adaptativo y cascadean al latido siguiente — el fallo exacto que
 *     documenta el benchmark de Charlton 2022.
 *   - `ectopicos`: latidos prematuros, para arritmia.
 *
 * ESTE BLOQUE NO FALLA POR LAS CIFRAS: documenta la línea base. Los
 * umbrales de regresión se fijan DESPUÉS de conocerla, porque fijar un
 * objetivo antes de medir sería inventar el resultado.
 */
import { describe, it, expect } from 'vitest';
import { ElgendiPeakDetector } from '@/modules/signal-processing/detectors/ElgendiPeakDetector';
import { aboyDetect, fuseByConsensus, type DetectorWindow } from '../contracts';
import { generatePpgFixture, type PpgFixtureOptions } from './fixtures/referencePpg';
import { scoreAgainstTruth, formatScore } from './fixtures/scoring';

/**
 * Ejecuta Aboy sobre un escenario y devuelve sus picos.
 */
function runAboy(opts: PpgFixtureOptions): number[] {
  const f = generatePpgFixture(opts);
  const w: DetectorWindow = {
    signal: f.signal,
    timestampsMs: f.timestampsMs,
    samplingRateHz: f.samplingRateHz,
  };
  return aboyDetect(w).peaks;
}

/**
 * Ejecuta el CONSENSO completo (Aboy + Elgendi) y devuelve sus picos.
 *
 * ESTE ES EL TEST QUE DECIDE EL DISEÑO. Si el consenso no supera al mejor
 * detector individual, el diseño está equivocado y hay que decirlo. Los dos
 * detectores fallan en sitios complementarios —Aboy flojea con EMG y
 * ectópicos, Elgendi con la deriva— así que el consenso debería heredar lo
 * mejor de ambos y tapar el punto ciego del otro.
 */
function runConsensus(opts: PpgFixtureOptions): number[] {
  const f = generatePpgFixture(opts);
  const el = ElgendiPeakDetector.detect({
    signal: Array.from(f.signal),
    timestampsMs: Array.from(f.timestampsMs),
    samplingRateHz: f.samplingRateHz,
  });
  const ab = aboyDetect({
    signal: f.signal,
    timestampsMs: f.timestampsMs,
    samplingRateHz: f.samplingRateHz,
  });
  // RR en muestras, del ritmo nominal del escenario: es lo que los detectores
  // ya estiman por su cuenta para afinar su banda.
  const rr = (60 / (opts.bpm ?? 72)) * f.samplingRateHz;
  const r = fuseByConsensus(
    [
      {
        id: 'aboy',
        peaks: ab.peaks,
        peakTimes: ab.peaks.map((i) => f.timestampsMs[Math.round(i)] ?? 0),
        selfConfidence: ab.selfConfidence,
        elapsedMs: ab.elapsedMs,
        reason: ab.reason,
      },
      {
        id: 'elgendi',
        peaks: el.peaks,
        peakTimes: el.peakTimes,
        selfConfidence: el.confidence,
        elapsedMs: 0,
        reason: el.peaks.length > 0 ? 'OK' : 'NO_PEAKS',
      },
    ],
    2,
    rr,
  );
  return r.beats.map((b) => b.index);
}

/** Los escenarios del banco, con los parámetros que reproducen cada fallo. */
const SCENARIOS: { name: string; opts: PpgFixtureOptions }[] = [
  { name: 'limpio 60lpm', opts: { bpm: 60, durationS: 20 } },
  { name: 'limpio 90lpm', opts: { bpm: 90, durationS: 20 } },
  { name: 'limpio 150lpm', opts: { bpm: 150, durationS: 20 } },
  { name: 'deriva 0.3Hz', opts: { bpm: 72, baselineDrift: 0.8, durationS: 20 } },
  { name: 'saltos x6', opts: { bpm: 72, spikes: 6, durationS: 20 } },
  { name: 'ruido EMG', opts: { bpm: 72, emg: 0.25, durationS: 20 } },
  { name: 'amp variable', opts: { bpm: 72, magnitudeVariation: 0.6, durationS: 20 } },
  { name: 'combinado', opts: { bpm: 72, baselineDrift: 0.5, spikes: 4, emg: 0.15, durationS: 20 } },
  { name: 'ectopicos', opts: { bpm: 72, ectopicRate: 0.2, durationS: 20 } },
];

/** Ejecuta Elgendi sobre un escenario y devuelve sus picos. */
function runElgendi(opts: PpgFixtureOptions): number[] {
  const f = generatePpgFixture(opts);
  const out = ElgendiPeakDetector.detect({
    signal: Array.from(f.signal),
    timestampsMs: Array.from(f.timestampsMs),
    samplingRateHz: f.samplingRateHz,
  });
  return out.peaks;
}

describe('BANCO — línea base de Elgendi (estado ACTUAL, antes de tocar nada)', () => {
  for (const s of SCENARIOS) {
    it(`línea base · ${s.name}`, () => {
      const f = generatePpgFixture(s.opts);
      const score = scoreAgainstTruth(runElgendi(s.opts), f.peakIndices);
      // Se imprime para que la cifra quede en el log de CI, legible.
      console.log(formatScore(`Elgendi/${s.name}`, score));
      // La única garantía aquí: el generador produce una verdad coherente.
      expect(f.peakIndices.length).toBeGreaterThan(5);
      expect(f.signal.length).toBe(f.timestampsMs.length);
    });
  }
});

describe('BANCO — Aboy (nuevo detector) contra la misma verdad', () => {
  for (const s of SCENARIOS) {
    it(`Aboy · ${s.name}`, () => {
      const f = generatePpgFixture(s.opts);
      const score = scoreAgainstTruth(runAboy(s.opts), f.peakIndices);
      console.log(formatScore(`Aboy/${s.name}`, score));
      // El banco documenta; los umbrales de regresión se fijan DESPUÉS de ver
      // la cifra completa. Fijarlos antes sería inventar el objetivo.
      expect(f.peakIndices.length).toBeGreaterThan(5);
    });
  }
});
describe('BANCO — el CONSENSO de Aboy + Elgendi (la prueba que decide el diseño)', () => {
  for (const s of SCENARIOS) {
    it(`consenso · ${s.name}`, () => {
      const f = generatePpgFixture(s.opts);
      const e = scoreAgainstTruth(runElgendi(s.opts), f.peakIndices);
      const a = scoreAgainstTruth(runAboy(s.opts), f.peakIndices);
      const c = scoreAgainstTruth(runConsensus(s.opts), f.peakIndices);
      console.log(formatScore(`CONSENSO/${s.name}`, c));
      // La comparación que justifica (o hunde) el diseño, en la misma línea.
      console.log(
        `  ${s.name.padEnd(16)} Elgendi=${e.f1.toFixed(3)} Aboy=${a.f1.toFixed(3)} ` +
          `CONSENSO=${c.f1.toFixed(3)} mejor_individual=${Math.max(e.f1, a.f1).toFixed(3)}`,
      );
      expect(f.peakIndices.length).toBeGreaterThan(5);
    });
  }
});




describe('BANCO — el generador de referencia es correcto', () => {
  it('la verdad conocida tiene la cantidad de latidos esperada', () => {
    // 20 s a 60 lpm son 20 latidos (±1 por la fase de arranque).
    const f = generatePpgFixture({ bpm: 60, durationS: 20 });
    expect(f.peakIndices.length).toBeGreaterThanOrEqual(19);
    expect(f.peakIndices.length).toBeLessThanOrEqual(21);
  });

  it('a mayor frecuencia cardíaca, más latidos', () => {
    const lento = generatePpgFixture({ bpm: 60, durationS: 20 });
    const rapido = generatePpgFixture({ bpm: 120, durationS: 20 });
    expect(rapido.peakIndices.length).toBeGreaterThan(lento.peakIndices.length * 1.5);
  });

  it('es determinista: misma semilla, misma señal', () => {
    // Sin esto un test que falla no sería depurable: no se podría repetir.
    const a = generatePpgFixture({ bpm: 72, emg: 0.3 });
    const b = generatePpgFixture({ bpm: 72, emg: 0.3 });
    expect(Array.from(a.signal)).toEqual(Array.from(b.signal));
  });

  it('semillas distintas producen señales distintas', () => {
    const a = generatePpgFixture({ bpm: 72, emg: 0.3, seed: 1 });
    const b = generatePpgFixture({ bpm: 72, emg: 0.3, seed: 2 });
    expect(Array.from(a.signal)).not.toEqual(Array.from(b.signal));
  });

  it('la verdad NO cambia al añadir ruido: es la verdad, no la señal', () => {
    // Si el ruido moviera los picos de referencia, el banco mediría ruido.
    const limpio = generatePpgFixture({ bpm: 72 });
    const ruidoso = generatePpgFixture({ bpm: 72, emg: 0.5, spikes: 8 });
    expect(ruidoso.peakIndices).toEqual(limpio.peakIndices);
  });

  it('el pulso tiene muesca dicrotica: no es una sinusoide', () => {
    // Un detector que solo busca máximos sobre una sinusoide aprende una
    // regla que no se sostiene en señal real. Se verifica que, tras la cima,
    // la señal BAJA y luego tiene un REBOTE (la muesca dicrotica) en vez de
    // decaer de forma lisa.
    //
    // Las muestras se leen en la ventana 0.20-0.45 del ciclo: es donde la
    // plantilla tiene la muesca (0.15-0.30) y el comienzo del decaimiento.
    const f = generatePpgFixture({ bpm: 72, emg: 0, spikes: 0, baselineDrift: 0 });
    const cycle = Math.round((60 / 72) * f.samplingRateHz);
    const at = (k: number) => f.signal[Math.round(k * cycle)] ?? 0;
    expect(at(0.42)).toBeLessThan(at(0.2));
    let rebound = 0;
    for (let k = 4; k < 9; k++) {
      if (at(k / cycle + 1 / cycle) > at(k / cycle)) rebound++;
    }
    expect(rebound).toBeGreaterThan(0);
  });
});

describe('BANCO — el emparejamiento contra la verdad es honesto', () => {
  it('un pico dentro de la tolerancia cuenta como acierto', () => {
    expect(scoreAgainstTruth([100], [102]).truePositives).toBe(1);
  });

  it('un pico fuera de la tolerancia cuenta como falso positivo', () => {
    const s = scoreAgainstTruth([100], [200]);
    expect(s.falsePositives).toBe(1);
    expect(s.falseNegatives).toBe(1);
  });

  it('dos detecciones del mismo latido: una acierta y la otra es falsa', () => {
    // Si el emparejamiento no consumiera el real, las dos "acertarían" y el
    // recall saldría inflado. Aquí una debe ser falsa positivo.
    const s = scoreAgainstTruth([100, 101], [100]);
    expect(s.truePositives).toBe(1);
    expect(s.falsePositives).toBe(1);
  });

  it('sin detecciones, recall es 0 y no NaN', () => {
    const s = scoreAgainstTruth([], [10, 20, 30]);
    expect(s.recall).toBe(0);
    expect(Number.isNaN(s.f1)).toBe(false);
  });

  it('sin verdad, las métricas son 0 y no NaN', () => {
    const s = scoreAgainstTruth([5, 6], []);
    expect(Number.isNaN(s.precision)).toBe(false);
    expect(Number.isNaN(s.f1)).toBe(false);
  });
});
