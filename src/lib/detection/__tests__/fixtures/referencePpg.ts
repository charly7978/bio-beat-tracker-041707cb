/* eslint-disable @typescript-eslint/no-unused-vars */
/**
 * GENERADOR DE PPG CON VERDAD CONOCIDA — Solo para tests.
 *
 * POR QUÉ EXISTE. Una app de medición dice "te da 72 lpm" sin poder
 * demostrarlo. Aquí generamos una señal donde SABEMOS DÓNDE ESTÁN LOS
 * LATIDOS, y por tanto podemos medir si el detector los encuentra:
 * precisión, recall y F1 contra la verdad. Sin esto, "el detector parece
 * funcionar" es una opinión; con esto, es un número.
 *
 * DÓNDE VIVE Y POR QUÉ IMPORTA. Bajo `__tests__/`, que el guardarraíl
 * `check-no-simulation` excluye explícitamente (SKIP_DIR). Este archivo NO
 * se importa desde el pipeline: solo desde tests. El pipeline real nunca ve
 * señal generada, y eso es lo que mantiene con sentido la prohibición de
 * simular datos de producción.
 *
 * QUÉ MODELA. Onda de pulso periférico real, no una sinusoide. Cada latido
 * tiene la morfología descrita en la literatura de PPG:
 *   - Subida sistólica rápida: el pico llega en el primer tercio del ciclo.
 *   - Muesca dicrotica: la muesca en la bajada marca el cierre valvular
 *     aórtico, y es lo que distingue un pulso real de un pico de ruido.
 *   - Decaimiento diastólico lento hasta la siguiente sistole.
 * Un detector que solo busca máximos sobre una sinusoide aprende una regla
 * que no se sostiene en señal real; este fixture lo expone.
 *
 * RUIDO QUE SE PUEDE AÑADIR, Y POR QUÉ CADA UNO:
 *   - `baselineDrift`: deriva lenta por presión variable. Es el ruido real
 *     del dedo sobre el lente, el que provoca los falsos picos.
 *   - `spikes`: los saltos bruscos de contacto. Son los que rompen a los
 *     detectores de umbral adaptativo, porque deforman el umbral.
 *   - `emg`: ruido de alta frecuencia del músculo.
 *   - `magnitudeVariation`: amplitud desigual entre latidos.
 *   - `ectopicRate`: latido prematuro con pausa compensatoria.
 *
 * La semilla es FIJA y explícita: dos llamadas con la misma semilla producen
 * la misma señal, así un test que falla, falla siempre igual y es depurable.
 */
import type { DetectionFixture } from '../../contracts';

export interface PpgFixtureOptions {
  /** Semilla. Fija ⇒ salida determinista. */
  seed?: number;
  /** Frecuencia de muestreo en Hz. 30 reproduce un móvil real. */
  samplingRateHz?: number;
  /** Duración en segundos. */
  durationS?: number;
  /** Latidos por minuto objetivo. */
  bpm?: number;
  /** Amplitud del pulso en unidades arbitrarias. */
  amplitude?: number;
  /** Deriva lenta de línea base, en unidades de amplitud. 0 = sin deriva. */
  baselineDrift?: number;
  /** Frecuencia de la deriva en Hz (típico: 0.2-0.4, como la respiración). */
  baselineHz?: number;
  /** Número de saltos bruscos de contacto en toda la señal. */
  spikes?: number;
  /** Amplitud del ruido de alta frecuencia. */
  emg?: number;
  /** Variación relativa de amplitud entre latidos (0.3 = ±30 %). */
  magnitudeVariation?: number;
  /** Latidos prematuros: RR cortos con pausa compensatoria. 0.2 = 1 de cada 5. */
  ectopicRate?: number;
  /** Desfase temporal inicial en ms, para probar robustez temporal. */
  startOffsetMs?: number;
}

/**
 * PRNG determinista (mulberry32). Sin `Math.random()` a propósito: el
 * guardarraíl de anti-simulación lo prohíbe en producción, y en un test
 * querríamos impredecibilidad solo cuando la pedimos con semilla.
 */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ruido gaussiano por suma de uniformes. Determinista dada la semilla. */
function gauss(rng: () => number): number {
  return (rng() + rng() + rng() + rng() - 2) * 1.1;
}

/**
 * UN latido en fase 0..1 del ciclo.
 *
 * Las tres fases son las fisiológicas:
 *   - 0.00-0.35: subida sistólica, con la pendiente máxima al final, como
 *     en un pulso real (arranca rápido y se frena cerca del pico).
 *   - 0.35-0.50: muesca dicrotica. Ese rebote en la bajada es la firma
 *     morfológica que distingue un pulso de un pico de ruido, y es lo que
 *     aprovecha `morphology.ts`.
 *   - 0.50-1.00: decaimiento diastólico exponencial, más lento que la subida.
 */
/**
 * UN latido en fase 0..1 del ciclo.
 *
 * CRÍTICO: LA FASE 0 ES EL MÁXIMO SISTÓLICO.
 *
 * La plantilla se dibuja hacia ATRÁS desde el pico: la fase 0 es la cima y
 * las fases siguientes son la bajada, la muesca y el decaimiento. Así el
 * índice que el generador registra como verdad ES el índice donde está el
 * máximo de la señal.
 *
 * Por qué importa tanto: en la primera versión de este archivo la fase 0
 * era el INICIO de la subida, de modo que el máximo real quedaba 8 muestras
 * (≈267 ms) después de la posición declarada. El banco medía F1 = 0.000 en
 * señal perfectamente limpia, y la culpa era del banco, no del detector.
 * Un instrumento de medición mal alineado hace parecer roto lo que está
 * sano, así que la fase 0 se ancla en el pico.
 *
 * Las tres fases son las fisiológicas:
 *   - 0.00-0.35: subida sistólica, con la pendiente máxima al final, como
 *     en un pulso real (arranca rápido y se frena cerca del pico).
 *   - 0.35-0.50: muesca dicrotica. Ese rebote en la bajada es la firma
 *     morfológica que distingue un pulso de un pico de ruido, y es lo que
 *     aprovecha `morphology.ts`.
 *   - 0.50-1.00: decaimiento diastólico exponencial, más lento que la subida.
 */
/**
 * LA FORMA DEL LATIDO, CON EL MÁXIMO EN FASE 0.
 *
 * Es una versión de `pulseShape` re-parametrizada para que la cima caiga
 * exactamente en la fase 0. La forma fisiológica es la misma —subida rápida,
 * muesca dicrotica, decaimiento diastólico— pero el recorrido empieza en el
 * pico, que es lo que hace que el índice de verdad y el máximo de la señal
 * coincidan.
 *
 * POR QUÉ NO SE PUEDE REUTILIZAR `pulseShape` DIRECTAMENTE. En `pulseShape`
 * la fase 0 es el pie del pulso y el máximo está en fase 0.35. Usarla sin
 * más dejaba el máximo 8 muestras (267 ms) después de la posición declarada
 * como verdad, y el banco medía F1 = 0.000 sobre señal perfectamente limpia.
 * El defecto estaba en el instrumento, no en el detector: por eso se corrige
 * aquí y no se ajusta la tolerancia para disimularlo.
 */
function pulseShapeFromPeak(phase: number): number {
  const p = phase - Math.floor(phase);
  // 0.00-0.15: bajada immediate tras la cima, alta pendiente.
  if (p < 0.15) {
    const x = p / 0.15;
    return Math.cos((x * Math.PI) / 2);
  }
  // 0.15-0.30: muesca dicrotica. Rebote local antes de seguir bajando.
  if (p < 0.3) {
    const x = (p - 0.15) / 0.15;
    return 0.72 + 0.06 * Math.sin(x * Math.PI) - 0.1 * x;
  }
  // 0.30-1.00: decaimiento diastólico exponencial hacia el pie del pulso.
  const x = (p - 0.3) / 0.7;
  return 0.66 * (1 - x) ** 2.2;
}

function pulseShape(phase: number): number {
  if (phase < 0.35) {
    const x = phase / 0.35;
    return Math.sin((x * Math.PI) / 2);
  }
  if (phase < 0.5) {
    const x = (phase - 0.35) / 0.15;
    return 0.78 + 0.1 * Math.sin(x * Math.PI) - 0.22 * x;
  }
  const x = (phase - 0.5) / 0.5;
  return 0.56 * (1 - x) ** 2.1;
}


/**
 * Genera la señal con la verdad conocida.
 *
 * `peakIndices` es la REFERENCIA: los índices donde realmente hay un latido,
 * calculados del modelo y NO de la señal final (que lleva ruido añadido).
 * Por eso puede haber un latido casi invisible entre el ruido: recuperar
 * esos casos es precisamente lo que mide `recall`.
 */
export function generatePpgFixture(opts: PpgFixtureOptions = {}): DetectionFixture {
  const {
    seed = 12345,
    samplingRateHz = 30,
    durationS = 20,
    bpm = 72,
    amplitude = 1,
    baselineDrift = 0,
    baselineHz = 0.25,
    spikes = 0,
    emg = 0,
    magnitudeVariation = 0,
    ectopicRate = 0,
    startOffsetMs = 0,
  } = opts;

  const fs = samplingRateHz;
  const n = Math.round(durationS * fs);
  const signal = new Float32Array(n);
  const timestampsMs = new Float64Array(n);
  const rng = makeRng(seed);

  // --- Posiciones de latido: la verdad ---
  const meanRrMs = 60000 / bpm;
  const peakIndices: number[] = [];
  let tMs = startOffsetMs;
  let beat = 0;
  while (tMs < durationS * 1000) {
    const i = Math.round((tMs / 1000) * fs);
    if (i >= 0 && i < n) peakIndices.push(i);
    beat++;
    // Variación respiratoria: ±5 % del RR a ~0.25 Hz. Sin esto la señal
    // sería un metrónomo y cualquier detector acertaría siempre.
    const resp = 1 + 0.05 * Math.sin((2 * Math.PI * baselineHz * tMs) / 1000);
    let rr = meanRrMs * resp;
    if (ectopicRate > 0 && beat % Math.max(2, Math.round(1 / ectopicRate)) === 0) {
      // Latido prematuro: RR acortado, luego pausa compensatoria.
      tMs += rr * 0.55;
      rr = 2 * meanRrMs - rr * 0.55;
    }
    tMs += rr * (magnitudeVariation > 0 ? 1 + (rng() - 0.5) * magnitudeVariation * 0.5 : 1);
  }

  // --- Señal: suma de pulsos ---
  //
  // CADA PULSO SE DIBUJA HACIA ATRÁS DESDE SU PICO. `pi` es la posición del
  // máximo sistólico, que es lo que se declara como verdad, así que la
  // fase 0 de la plantilla va en `pi` y el resto del latido se extiende
  // hacia el siguiente. Es lo contrario de "empujar el latido hacia delante
  // desde su inicio": ahí el máximo caía 8 muestras después de la verdad y
  // el banco medía F1 = 0.000 en señal limpia.
  const cycleSamples = Math.max(2, Math.round((meanRrMs / 1000) * fs));
  for (const pi of peakIndices) {
    if (pi < 0 || pi >= n) continue;
    const gain = magnitudeVariation > 0 ? 1 + (rng() - 0.5) * magnitudeVariation : 1;
    // Fase 0 en `pi`, y el resto del ciclo hacia adelante hasta el siguiente
    // latido: se recorre el ciclo completo empezando en la cima.
    for (let k = 0; k < cycleSamples; k++) {
      const idx = pi + k;
      if (idx >= n) break;
      // La fase se toma DESDE el máximo hacia el resto del ciclo.
      const phase = k / cycleSamples;
      signal[idx]! += amplitude * gain * pulseShapeFromPeak(phase);
    }
    // La cola diastólica se dibuja hacia atrás desde el latido anterior, para
    // que el intervalo entre cimas tenga la forma completa.
    const tail = Math.max(0, cycleSamples - Math.round(cycleSamples * 0.65));
    for (let k = 1; k <= tail; k++) {
      const idx = pi - k;
      if (idx < 0) break;
      const phase = 1 - k / cycleSamples;
      signal[idx]! += amplitude * gain * pulseShapeFromPeak(phase);
    }
  }

  // --- Deriva de línea base: la del contacto variable ---
  if (baselineDrift > 0) {
    const w = (2 * Math.PI * baselineHz) / fs;
    for (let i = 0; i < n; i++) {
      signal[i]! += baselineDrift * amplitude * Math.sin(w * i) * (0.7 + 0.3 * gauss(rng));
    }
  }

  // --- EMG: ruido de alta frecuencia ---
  if (emg > 0) {
    for (let i = 0; i < n; i++) signal[i]! += emg * amplitude * gauss(rng);
  }

  // --- Saltos de contacto: los que rompen umbrales adaptativos ---
  for (let sIdx = 0; sIdx < spikes; sIdx++) {
    const at = Math.floor(rng() * Math.max(1, n - 6));
    const magnitude = amplitude * (1.2 + rng() * 2);
    const width = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < width; k++) {
      const idx = at + k;
      if (idx < n) signal[idx]! += magnitude * (1 - k / width);
    }
  }

  for (let i = 0; i < n; i++) timestampsMs[i] = (i * 1000) / fs;

  return { signal, timestampsMs, samplingRateHz: fs, peakIndices };
}
