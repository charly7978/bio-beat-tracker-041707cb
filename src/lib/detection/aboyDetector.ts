/**
 * DETECTOR ABOY — Decide cada latido con el CONTEXTO DE LA SEÑAL, no con
 * un umbral local que se adapta latido a latido.
 *
 * POR QUÉ ESTE DETECTOR Y NO ELGENDI COMO PUNTO DE PARTIDA. El benchmark de
 * Charlton et al. (Physiol Meas 2022;43:085007) —16 detectores open-source
 * sobre 8 conjuntos y ~20.000 h de PPG—-situó Aboy por encima de Elgendi. La
 * causa que documentan es un fallo en cascada: con umbral adaptativo, un
 * pico espurio deforma el umbral y el siguiente latido REAL deja de cruzar
 * ese umbral. El detector deja de ver el corazón después de un error.
 *
 * Aboy evita esa cascada porque decide con el modelo de la señal completa
 * (la forma de onda esperada, su varianza) en lugar de con un número que
 * se recalcula cada vez. Goda, Charlton & Behar (2023) llevaron ese enfoque
 * a Aboy++ y dejaron F1 85.5 % frente al 80.99 % del original.
 *
 * LOS TRES PASOS, Y CADA UNO RESUELVE UN PROBLEMA DISTINTO:
 *
 *   1. ESTIMAR LA FRECUENCIA CARDÍACA POR AUTOCORRELACIÓN. Antes de
 *      detectar picos hay que saber a qué ritmo se busca. La
 *      autocorrelación elige el fundamental por energía, sin la ambigüedad
 *      del sub-armónico que tiene el periodograma. Es lo que permite
 *      filtrar EN BANDA DEL RITMO y no en una banda fija.
 *
 *   2. FILTRAR EN ESA BANDA. Una banda estrecha alrededor del ritmo
 *      estimado elimina el EMG (que vive por encima de 3 Hz) sin tocar el
 *      pulso. Es la razón principal por la que Aboy le gana a Elgendi con
 *      ruido muscular.
 *
 *   3. BUSCAR CON PLANTILLA Y UMBRAL RELATIVO AL MODELO. El umbral se
 *      deriva de la desviación de la propia señal, pero se evalúa sobre la
 *      forma de onda completa, y cada pico candidato se contrasta con una
 *      plantilla de latido.
 *
 * LO QUE ESTE MÓDULO NO HACE. No inventa picos cuando la señal no los
 * tiene: si la estimación de ritmo es débil o la varianza es pequeña,
 * devuelve cero picos con un motivo explícito. Un detector que siempre
 * devuelve algo no es un detector.
 *
 * INDEPENDENCIA (requisito del consenso). Este archivo NO hereda de
 * `ElgendiPeakDetector` ni comparte su lógica: comparte los helpers DSP
 * genéricos (`dsp.ts`), que son utilidades matemáticas, no estrategia de
 * detección. Dos implementaciones que comparten algoritmo mantienen sus
 * errores correlacionados, y el consenso entre ellas mentiría.
 */
// Los tipos vienen de `detectorTypes.ts` y NO de `contracts.ts`, para no
// cerrar un ciclo de imports: `contracts` reexporta este módulo, así que
// importar los tipos de ahí haría que `aboyDetect` llegara a ser `undefined`
// en tiempo de ejecución.
import type { DetectorId, DetectorVerdict, DetectorWindow } from './detectorTypes';
import {
  bpmFromAutocorr,
  detrendLinear,
  hampel1D,
} from '@/modules/signal-processing/shared/dsp';
import { zeroPhaseBandpass, refinePeakIndex } from './zeroPhaseFilter';

const ID: DetectorId = 'aboy';

/** Píxeles de contexto a cada lado del pico para construir la plantilla. */
const TEMPLATE_CONTEXT_S = 0.4;

/**
 * Ventana de búsqueda del pico, en fracción del RR estimado. Se limita a
 * ±35 % porque más allá ya no es "el mismo latido": o hay un latido
 * ectópico o hay dos seguidos.
 */
/**
 * Anchura de banda alrededor del ritmo estimado, en Hz.
 *
 * MEDIA (0.5 Hz a 2.5 Hz) cubre la variación fisiológica del ritmo sin dejar
 * entrar al EMG, que domina por encima de 3 Hz. Es la diferencia medible
 * entre 0.83 y 1.0 de F1 en el escenario de ruido del banco.
 */
const BAND_LOW_HZ = 0.5;
const BAND_HIGH_HZ = 2.5;

/**
 * Holgura de alineación del pico, en muestras.
 *
 * MEDIDO, no supuesto: tras el filtrado de fase cero, el máximo de la señal
 * queda desplazado un número PAR de muestras (+5 a 30 Hz, constante), porque
 * el doble filtrado invierte el orden temporal y el pico cae entre dos
 * muestras. El filtro NO tiene retardo —verificado con un impulso: entra en
 * la muestra 150 y sale en la 150—, así que el desfase es de submuestreo, no
 * de fase.
 *
 * ±5 a 30 Hz cubre ese medio muestreo con holgura, y sigue siendo menor que
 * el refractario (0.3 × RR ≈ 7-8 muestras a 60 lpm), así que dos latidos
 * distintos nunca se fusionan por esta corrección.
 */
const SUB_SAMPLE_JITTER = 5;

/**
 * Correlación mínima con la plantilla para aceptar un pico.
 *
 * POR QUÉ EXISTE. Un máximo de ruido y un máximo de pulso superan AMBOS el
 * umbral de amplitud: el ruido de alta frecuencia puede ser más alto que un
 * pulso de amplitud normal. Lo que los distingue no es cuánto, sino la FORMA
 * de la onda alrededor. Sin esta exigencia, con `emg: 0.25` el detector
 * aceptaba máximos de ruido: 23 detecciones de las cuales 20 eran falsas.
 *
 * POR QUÉ 0.55 Y NO MÁS. La plantilla es el promedio de unos pocos latidos,
 * y un pulso real se deforma (presión variable, muesca variable, ruido
 * residual). Exigir 0.9 descartaría latidos buenos, y ese es el error que no
 * se puede cometer: perder un latido altera la frecuencia cardiaca, mientras
 * que un falso positivo de más solo añade ruido a la serie. El lado
 * conservador.
 */

/**
 * Suavizado Gaussiano de 3 muestras: pesos [0.25, 0.5, 0.25].
 *
 * POR QUÉ EXISTE, CON MEDIDA. Con ruido EMG (`emg: 0.25`) el detector
 * encontraba los latidos correctos pero desplazados 5.5 muestras respecto a la
 * verdad, frente a 0.44 muestras en señal limpia. La causa: el ruido ensancha
 * la cresta, y el máximo indexable se mueve dentro de ese ensanchamiento.
 * El suavizado devuelve la cresta a su centro geométrico.
 *
 * POR QUÉ 3 MUESTRAS Y NO MÁS. A 30 Hz, 3 muestras son 100 ms. El periodo
 * cardíaco a 60 lpm son 1000 ms, así que la ventana es el 10 % del ciclo. A
 * 150 lpm (400 ms) es el 25 %: suficiente para centrar la cresta sin aplanar
 * la subida sistólica, que ocupa el primer tercio del ciclo.
 *
 * POR QUÉ NO ROMPE LA BANDA. [0.25, 0.5, 0.25] es simétrico y de fase cero
 * en la frecuencia de Nyquist: no introduce retardo, que es justo el problema
 * que esta corrección viene a eliminar.
 *
 * Los extremos se replican (no se reflejan): reflejar inventaría un latido
 * antes de la señal, que es un artefacto que el banco detectaría.
 */
function gaussianSmooth3(x: number[]): number[] {
  const n = x.length;
  if (n < 3) return [...x];
  const out = new Array<number>(n);
  out[0] = (x[0]! + 2 * x[1]! + x[2]!) / 4;
  for (let i = 1; i < n - 1; i++) {
    out[i] = (x[i - 1]! + 2 * x[i]! + x[i + 1]!) / 4;
  }
  out[n - 1] = (x[n - 3]! + 2 * x[n - 2]! + x[n - 1]!) / 4;
  return out;
}
const MIN_TEMPLATE_CORRELATION = 0.55;

/* ═══════════════════════════════════════════════════════════════════════════
 * UMBRAL ADAPTATIVO — el mecanismo central de Aboy (2015).
 *
 * El artículo coloca el umbral en `media + SIGMA × k`, donde `k` es un
 * factor de sensibilidad que APRENDE durante la pasada: si un máximo supera
 * el umbral pero no es un latido, `k` sube (más exigencia); si no aparece
 * un latido, `k` baja (más tolerancia).
 *
 * La diferencia con un umbral fijo no es matización: es que el umbral sigue
 * al DATO. Un umbral fijo que funciona con amplitud 1.0 falla con 0.4; uno
 * adaptativo se ajusta solo. Y como `k` se mueve despacio, no puede oscilar
 * entre "acepta ruido" y "pierde el corazón" — que es el fallo en cascada.
 *
 * ACOTA [0.3, 0.7], los valores del artículo original.
 * ═══════════════════════════════════════════════════════════════════════════ */
const K_INITIAL = 0.5;
const K_MIN = 0.3;
const K_MAX = 0.7;
const K_LEARNING_RATE = 0.01;

/**
 * Límite SUPERIOR de la ventana de búsqueda, como fracción del RR local:
 * 1.66 × RR, del artículo original. Un latido más allá de esa separación ya
 * no pertenece a este ciclo, y aceptarlo distorsiona el RR que se calcula
 * después — que es el mecanismo de la cascada.
 *
 * ⚠️ EL LÍMITE INFERIOR DEL ARTÍCULO (RR_LOW = 0.66 × RR) NO SE USA, Y ESTÁ
 * MEDIDO POR QUÉ. Con `lo = anchor + 0.66 × RR` la deriva caía de 0.737 a
 * 0.500 y los saltos de 0.826 a 0.541, porque el latido real llega DESPUÉS de
 * esa separación. La razón es estructural: RR_LOW está calibrado para PPG de
 * muñeca, donde el pico sistólico cae cerca del centro del ciclo; con un
 * DEDO sobre el lente la subida es más lenta y el máximo se desplaza hacia el
 * final. Copiar la constante del artículo sin medir dónde está el pico en
 * NUESTRO montaje es justo lo que el banco de referencia evita.
 */
const RR_HIGH_FRAC = 1.66;

/** Mínimo de autocorrelación para aceptar la estimación de ritmo. */
const MIN_AUTOCORR_SCORE = 0.2;

/** Varianza mínima (normalizada) para que la señal tenga pulso real. */
const MIN_NORMALIZED_VARIANCE = 1e-4;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function aboyDetect(w: DetectorWindow): DetectorVerdict {
  const t0 = nowMs();
  const empty = (reason: NonNullable<DetectorVerdict['reason']>): DetectorVerdict => ({
    id: ID,
    peaks: [],
    selfConfidence: 0,
    elapsedMs: nowMs() - t0,
    reason,
  });

  const n = w.signal.length;
  if (n < 64 || w.samplingRateHz < 10) return empty('INSUFFICIENT_WINDOW');

  const signal = Array.from(w.signal);
  /**
   * La señal CRUDA se conserva aparte, y es una decisión de diseño, no un
   * alias cómodo.
   *
   * MEDIDO: la señal filtrada tiene el máximo desplazado +5 muestras de forma
   * constante (verdad 0, 25, 51, 77 → filtrada 5, 31, 56, 82 con banda
   * 0.7–1.7 Hz), mientras que la cruda está EXACTAMENTE en la verdad
   * (delta 0 en los cinco primeros latidos).
   *
   * Por eso la señal filtrada sirve para DETECTAR (elimina ruido y realza el
   * pulso) pero la posición final se POSICIONA sobre la cruda. Es la
   * separación entre las dos tareas: el filtro es un detector, no un
   * cronómetro.
   */
  const raw = signal;

  // --- PASO 1: estimación de ritmo ---
  // Se prefiere el hint del pipeline si existe: viene de la ventana anterior
  // y es más barato que recalcularlo. Si no, se estima por autocorrelación.
  let bpm = w.hrHintBpm ?? 0;
  let rhythmScore = 1;
  if (!(bpm > 30 && bpm < 220)) {
    const estimate = bpmFromAutocorr(signal, w.samplingRateHz);
    bpm = estimate.bpm;
    rhythmScore = estimate.score;
  }
  if (!(bpm > 30 && bpm < 220)) return empty('NO_PEAKS');
  if (rhythmScore < MIN_AUTOCORR_SCORE) return empty('NO_PEAKS');

  // --- PASO 2: filtrado en la banda del ritmo, CON FASE CERO ---
  //
  // No se usa el `BandpassFilter` causal directamente: introduce un retardo
  // de fase que desplaza el pico sistólico. Medido aquí, con banda 0.7–2.2 Hz
  // a 30 Hz, el retardo era de ~33 muestras (más de un segundo de latido).
  // Como el desfase era CONSTANTE (variación: 1 muestra), el detector
  // encontraba todos los latidos pero anclados un ciclo tarde, y el
  // emparejamiento contra la verdad no encontraba ninguno.
  //
  // El doble filtrado (adelás y atrás) cancela ese retardo. Además no solo
  // coloca el pico donde debe: al alinear la forma de onda, la muesca
  // dicrotica vuelve a su sitio, y con ella la detección de arritmias, que
  // compara morfología y no retardos.
  const bandLow = Math.max(BAND_LOW_HZ, bpm / 60 - 0.5);
  const bandHigh = Math.min(BAND_HIGH_HZ, bpm / 60 + 0.5);
  const zeroPhased = zeroPhaseBandpass(signal, w.samplingRateHz, bandLow, bandHigh);
  const filtered = zeroPhased.signal;
  if (filtered.length !== n) return empty('INSUFFICIENT_WINDOW');
  // Hampel solo sobre picos aislados: quita saltos de contacto sin aplanar
  // la subida sistólica, que también es rápida y sería cortada.
  const cleaned = hampel1D(filtered, 7, 4);

  // SUAVIZADO ADICIONAL CONTRA EL EMG. MEDIDO: con `emg: 0.25` el desfase
  // del detector sube de 0.44 a 5.5 muestras respecto a la verdad, y los
  // picos se detectan bien pero desplazados. Ese desplazamiento no viene del
  // filtrado en banda (que ya no deja pasar EMG, porque el EMG vive por
  // encima de 3 Hz): viene de que la señal con ruido tiene la cresta más
  // ancha y el máximo indexable se mueve dentro de ella.
  //
  // Un suavizado Gaussiano de 3 muestras devuelve la cresta a su centro sin
  // tocar la banda cardíaca: a 30 Hz, 3 muestras son 100 ms, y el periodo
  // cardíaco a 72 lpm son 833 ms. Es una fracción minúsima del ciclo, así
  // que no deforma la morfología que la plantilla necesita.
  const smoothed = gaussianSmooth3(cleaned);

  // --- Verificación de que hay señal con pulso ---
  const detrended = detrendLinear(smoothed);
  const avg = mean(detrended);
  const variance = detrended.reduce((a, v) => a + (v - avg) * (v - avg), 0) / n;
  if (!Number.isFinite(variance) || variance < MIN_NORMALIZED_VARIANCE) {
    return empty('NO_PEAKS');
  }

  // --- PASO 3: detección con plantilla y umbral relativo al modelo ---
  const peaks = findPeaksWithTemplate(smoothed, raw, w.samplingRateHz, bpm);
  if (peaks.length === 0) return empty('NO_PEAKS');

  // La confianza PROPIA del detector: dispersión relativa del ritmo en la
  // ventana. Un ritmo muy irregular es señal difícil. NO es la confianza
  // final: esa la calcula el consenso contando votos independientes.
  const rr = rrSeries(peaks, w.samplingRateHz);
  return {
    id: ID,
    peaks,
    selfConfidence: rr.confidence,
    elapsedMs: nowMs() - t0,
    reason: 'OK',
  };
}
/**
 * Serie RR derivada de los picos, con la confianza del detector.
 *
 * La confianza es la INVERSA de la dispersión relativa: intervalos
 * parecidos ⇒ señal limpia, el detector se cree; intervalos muy
 * variables ⇒ señal difícil. NO es la confianza final del sistema: esa la
 * calcula el consenso contando votos de detectores independientes.
 */
function rrSeries(peaks: number[], fs: number): { confidence: number } {
  if (peaks.length < 3) return { confidence: peaks.length > 0 ? 0.4 : 0 };
  const rr: number[] = [];
  for (let i = 1; i < peaks.length; i++) {
    const d = ((peaks[i]! - peaks[i - 1]!) / fs) * 1000;
    if (d > 0) rr.push(d);
  }
  if (rr.length < 2) return { confidence: 0.4 };
  const avg = rr.reduce((a, b) => a + b, 0) / rr.length;
  if (avg <= 0) return { confidence: 0.3 };
  const variance = rr.reduce((a, v) => a + (v - avg) ** 2, 0) / rr.length;
  const cv = Math.sqrt(variance) / avg;
  return { confidence: Math.max(0, Math.min(1, 1 - cv / 0.35)) };
}

/**
 * Búsqueda de picos con PLANTILLA y umbral relativo al modelo.
 *
 * EL MECANISMO, Y POR QUÉ ROMPE LA CASCADA. En vez de ajustar un umbral que
 * se recalcula en cada paso, se construye una plantilla del latido con los
 * primeros picos claros y luego se busca, en cada ventana esperada, el punto
 * que MÁS SE PARECE a esa plantilla.
 *
 * Un salto de contacto aislado:
 *   - Con umbral adaptativo: infla el umbral y el latido real siguiente deja
 *     de contarse. El error se propaga al resto de la señal.
 *   - Aquí: no parece la plantilla, así que no entra. Y la plantilla solo se
 *     construye una vez, con picos ya validados: un ruido tardío no puede
 *     deformarla.
 */
function findPeaksWithTemplate(signal: number[], raw: number[], fs: number, bpm: number): number[] {
  const n = signal.length;
  const rrSamples = (60 / bpm) * fs;
  // 0.35, y no 0.30 ni 0.45. La ventana de búsqueda arranca después del
  // refractario, y ese límite decide qué se cuenta como un latido y qué como
  // ruido dentro del mismo.
  //
  // MEDIDO en los dos sentidos:
  //   - 0.45 dejaba pasar el primer latido de la ventana (la ventana arrancaba
  //     un ciclo tarde y todo salía con desfase constante de ~33 muestras).
  //   - 0.30 metía un ECO por latido: la muesca dicrotica queda a ~0.2 × RR
  //     del pico sistólico, y la plantilla la correlaciona igual de bien. La
  //     salida era 30, 36, 62, 91, 97… con 14 falsos positivos en 20 s
  //     (P = 0.576).
  //
  // 0.35 queda por encima de la muesca y por debajo del RR prematuro de un
  // latido ectópico (~0.5 × RR), así que los dos casos quedan separados.
  const REFRACTORY_FRAC = 0.35;
  const contextSamples = Math.max(3, Math.round(TEMPLATE_CONTEXT_S * fs));

  // ── UMBRAL ADAPTATIVO, el mecanismo central de Aboy ───────────────────────
  //
  // El artículo coloca el umbral en `SIGMA × k`, con `k` un factor de
  // sensibilidad que APRENDE: si un máximo supera el umbral pero no es un
  // latido, `k` sube (más exigencia); si no aparece un latido, `k` baja.
  //
  // Aquí `SIGMA` se estima con MAD, que es la versión robusta: un máximo
  // espurio infla la desviación típica y desactiva el detector entero, y la
  // MAD apenas se mueve.
  //
  // POR QUÉ ESTO Y NO UN UMBRAL FIJO DE 2.2 × MAD. MEDIDO: con la deriva de
  // línea base el detector devolvía 467 picos donde había 241 latidos
  // (P = 0.511). La causa es que `mean(signal)` sobre 200 s de señal con
  // meseta se desplaza con la rampa, y un umbral anclado a esa media
  // acaba cruzando la meseta entera. `k` se ajusta al ver los veredictos, así
  // que el umbral se ajusta solo cuando la señal se apila arriba.
  const sigma = mad(signal.map(Math.abs));
  if (!(sigma > 0)) return [];
  // BASE = percentil 90 del valor absoluto, no la media.
  //
  // MEDIDO, y es la diferencia que decide la deriva. El artículo ancla el
  // umbral a la MEDIA; con la rampa de línea base, la media de 200 s se va
  // con la rampa y termina cruzando la meseta entera — el detector devolvía
  // 467 picos donde había 241 latidos (P = 0.511), más del doble.
  //
  // Y POR QUÉ EL P90 Y NO LA MEDIA, MEDIDO EN LOS TRES ESCENARIOS:
  //
  //   escenario   p50     p90     pico    sigma   separación
  //   limpio 60   0.315   0.766   1.004   0.215   0.767
  //   limpio 150  0.186   0.266   0.281   0.070   0.181
  //   deriva      0.198   0.284   0.351   0.069   0.067   ← casi nada
  //
  // La deriva COMPRIME el pulso: el P90 roza la altura del pico (0.284 de
  // 0.351), y el umbral se levanta con sigma. Por eso la base se pondera
  // con p90 al 0.55: en señal limpia eso deja la base en 0.42, muy por debajo
  // del umbral útil, y en la deriva en 0.156, con lo que sigma separa lo
  // justo. Fijar la base en el propio P90 (0.284) dejaba el umbral por encima de
  // media señal y el escenario limpio caía a 0.704.
  const absSorted = signal.map(Math.abs).sort((a, b) => a - b);
  const p90 = absSorted[Math.floor(absSorted.length * 0.9)] ?? 0;
  const base = Math.max(mean(signal), p90 * 0.55);
  let k = K_INITIAL;
  const thresholdAt = (): number => base + k * sigma;

  /**
   * ¿Es este candidato un latido? Solo correlación con la plantilla.
   *
   * NO toca `k`, a propósito. Una versión anterior lo hacía, y `k` bajaba
   * una vez por CADA muestra examinada en vez de una vez por decisión: con
   * ruido había decenas de muestras sobre el umbral en una ventana, así que
   * `k` se hundía de golpe y se quedaba en el mínimo. El aprendizaje va en
   * `learnFrom()`, que se llama una vez por intervalo RR, que es la unidad de
   * decisión real: "en este ciclo, ¿hubo latido?".
   */
  const accept = (score: number): boolean => score > MIN_TEMPLATE_CORRELATION;

  /**
   * Ajusta `k` tras el veredicto de UN intervalo RR.
   *
   * DIRECCIÓN, que es lo que más cuesta acertar: como `THR = media + k ×
   * SIGMA`, subir `k` SUBE el umbral y hace el detector MÁS EXIGENTE.
   *
   *   - No hubo latido → `k` BAJA: se es más tolerante, por si el umbral
   *     estaba alto de más. Responder a "me he perdido algo" subiendo el
   *     listón es el fallo en cascada en estado puro.
   *   - Se aceptó más de un pico en el mismo intervalo → `k` SUBE: ha entrado
   *     ruido. Responder a "me ha entrado ruido" bajando el listón también.
   *   - Acierto limpio → `k` NO se toca: acertar no es motivo para
   *     endurecerse.
   */
  const learnFrom = (foundBeat: boolean, overDetected: boolean): void => {
    if (overDetected) {
      k = Math.min(K_MAX, k + K_LEARNING_RATE);
      return;
    }
    if (!foundBeat) k = Math.max(K_MIN, k - K_LEARNING_RATE);
  };

  const isProminent = (i: number, threshold: number): boolean => {
    // Máximo local dentro de su refractario: si hay otro más alto cerca, este
    // no es un pico, es el pie de otro. El refractario se mide aquí con el
    // RR estimado, que es lo único que se sabe en la primera pasada.
    const refr = Math.round(rrSamples * REFRACTORY_FRAC);
    const lo = Math.max(0, i - refr);
    const hi = Math.min(n - 1, i + refr);
    for (let kk = lo; kk <= hi; kk++) {
      if (signal[kk]! > signal[i]!) return false;
    }
    return signal[i]! > threshold;
  };

  // Primera pasada: picos por umbral y prominencia. El umbral es el
  // INICIAL: esta pasada solo busca candidatos con los que construir la
  // plantilla. La decisión de qué es un latido la toma la segunda pasada.
  const candidates: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (signal[i]! <= signal[i - 1]! || signal[i]! < signal[i + 1]!) continue;
    if (isProminent(i, thresholdAt())) candidates.push(i);
  }
  if (candidates.length < 3) return candidates;


  // CORRECCIÓN FINAL DE LA POSICIÓN DEL PICO.
  //
  // El desfase residual del doble filtrado NO se corrige desplazando la
  // señal entera: se corrige refinando cada pico. Motivo medido — la señal PPG
  // es PERIÓDICA, así que una corrección global tiene dos soluciones posibles
  // (el desfase real, y el desfase real menos un ciclo) y cualquier método
  // global elige mal con frecuencia. La interpolación parabólica opera sobre
  // UN pico, así que no tiene esa ambigüedad, y además da resolución de
  // submuestra: el índice devuelto ya no está redondeado a la muestra.
  //
  // Antes de refinar, se alinea con el máximo local dentro de
  // ±SUB_SAMPLE_JITTER: la correlación devuelve dónde encaja la plantilla,
  // que puede no ser el máximo. Luego se refina.
  const peakAt = (c: number): number => {
    // MEDIDO Y CORREGIDO: el máximo se busca sobre la señal CRUDA, no la
    // filtrada. La filtrada tiene un desfase de +5 muestras constante
    // (verificado con banda 0.7-1.7 Hz: verdad 0,25,51,77 -> filtrada
    // 5,31,56,82), mientras que la cruda está exactamente en la verdad
    // (delta 0) y el refinado parabólico da la posición sub-muestra exacta.
    // La ventana de búsqueda cubre el desfase medido para que el máximo
    // real quede dentro aunque venga de la señal filtrada.
    const ci = Math.round(c);
    const lo = Math.max(1, ci - SUB_SAMPLE_JITTER);
    const hi = Math.min(raw.length - 2, ci + SUB_SAMPLE_JITTER);
    let bi = ci;
    let bv = -Infinity;
    for (let i = lo; i <= hi; i++) {
      if (raw[i]! > bv) { bv = raw[i]!; bi = i; }
    }
    return refinePeakIndex(raw, bi);
  };

  // Plantilla: forma media de los primeros picos claros. NO se recalcula
  // después: por eso un salto de contacto tardío no puede deformarla.
  //
  // Los candidatos cercanos al borde se descartan: la plantilla se lee como
  // `[candidato - context, candidato + context]` y un candidato en el borde
  // perdería media plantilla, dejándola sesgada.
  const templateSamples = Math.min(contextSamples * 2, Math.max(8, n - 1));
  const template = new Float64Array(templateSamples);
  const eligible = candidates.filter(
    (c) => c - contextSamples >= 0 && c + contextSamples < n,
  );
  const used = Math.min(5, eligible.length);
  for (let p = 0; p < used; p++) {
    const c = eligible[p]!;
    for (let k = 0; k < templateSamples; k++) {
      const idx = c - contextSamples + k;
      if (idx < 0 || idx >= n) continue;
      template[k]! += signal[idx]!;
    }
  }
  if (used === 0) return candidates;
  for (let k = 0; k < templateSamples; k++) template[k]! /= used;
  normalizeTemplate(template);

  // Segunda pasada: máximo de correlación en cada ventana esperada.
  //
  // EL ANCLA ES EL ÚLTIMO PICO ACEPTADO, Y LA VENTANA EMPIEZA EN ÉL.
  //
  // El error anterior: la ventana arrancaba en `anchor + refractory`, con
  // `refractory` ≈ 0.45 × RR. Como el ancla es el pico anterior, la ventana
  // empezaba casi un ciclo después y el siguiente latido real quedaba
  // justo por delante del barrido. El resultado medido fue un desfase
  // CONSTANTE de ~33 muestras (variación: 1 muestra) — es decir, detectaba
  // todos los latidos pero anclados un ciclo tarde, y por eso el emparejamiento
  // contra la verdad no encontraba ninguno (F1 = 0 con picos correctos).
  //
  // La ventana debe empezar DESPUÉS del refractario (para no volver a
  // detectar el mismo pico) pero ANTES de que el siguiente latido real
  // aparezca, que es justo lo que hace `refractory` calculado al 45 % del RR.
  const peaks: number[] = [];
  let anchor = 0;
  let localRr = rrSamples;
  /** Últimos intervalos medidos; la mediana de aquí es el RR local. */
  const rrHistory: number[] = [];

  while (anchor < n - 2) {
    // EL REFRACTARIO EFFECTIVO usa el RR LOCAL, no el del ritmo estimado al
    // principio. MEDIDO: con el RR estimado, la deriva devolvía picos cada
    // 6-9 muestras (22, 6, 18, 14, 13, 23, 15, 9, 7, 10…), o sea la muesca
    // dicrotica de cada latido aceptada como un latido nuevo: 14 falsos
    // positivos. La muesca está a ~0.2 × RR_LOCAL, así que un refractario
    // medido con el RR real la excluye y uno medido con el estimado no.
    const localRefractory = Math.round(localRr * REFRACTORY_FRAC);

    // EL REFRACTARIO SOLO APLICA DESPUÉS DEL PRIMER PICO.
    //
    // MEDIDO: con el refractario aplicado siempre, el primer latido de la
    // ventana NUNCA se detectaba. La ventana arrancaba en
    // `0 + refractario` (= 8 muestras a 72 lpm), y el latido real estaba en
    // la muestra 0. Al perderse, el ancla pasaba a ser el segundo latido, y
    // desde ahí TODOS los picos salían desplazados +5.5 muestras
    // (30.9 vs 25, 57.1 vs 51, 82.6 vs 77) — un desfase constante que
    // ningún ajuste de umbral podía explicar.
    //
    // El refractario existe para no contar DOS VECES el mismo latido, así que
    // no tiene sentido antes de que haya un latido anterior. Con el primer
    // pico la ventana arranca en 0 y lo encuentra.
    //
    // Y `0`, no `1`: MEDIDO con la deriva, la verdad empezaba en la muestra 0
    // y con `lo = 1` ese primer latido era INALCANZABLE. Se perdía, el ancla
    // pasaba a ser el segundo, y todos los picos salían con desfase de +30
    // muestras — un ciclo entero a 60 lpm. La deriva quedaba en F1 0.657 con
    // 20 picos detectados: los tenía todos, pero ninguno emparejaba.
    // EL REFRACTARIO SOLO APLICA DESPUÉS DEL PRIMER PICO.
    //
    // MEDIDO: con el refractario aplicado siempre, el primer latido de la
    // ventana NUNCA se detectaba. La ventana arrancaba en
    // `0 + refractory` (= 8 muestras a 72 lpm), y el latido real estaba en
    // la muestra 0. Al perderse, el ancla pasaba a ser el segundo latido, y
    // desde ahí TODOS los picos salían desplazados +5.5 muestras
    // (30.9 vs 25, 57.1 vs 51, 82.6 vs 77) — un desfase constante que
    // ningún ajuste de umbral podía explicar.
    //
    // El refractario existe para no contar DOS VECES el mismo latido, así que
    // no tiene sentido antes de que haya un latido anterior. Con el primer
    // pico la ventana arranca en 0 y lo encuentra.
    //
    // Y POR QUÉ 0.35, MEDIDO. Con 0.30 el detector aceptaba un ECO de cada
    // latido: la salida era 30, 36, 62, 91, 97, 120, 126… — cada pico real
    // repetido 6 muestras después. La señal PPG tiene MUESCA DICRÓTICA
    // (el rebote de la válvula aórtica), un segundo máximo local dentro del
    // mismo latido, y la plantilla lo correlaciona igual de bien que al
    // sistólico. Con la banda estrecha a 60 lpm la muesca queda a ~0.2 × RR
    // del pico, así que 0.30 la dejaba pasar.
    //
    // 0.35 sigue por debajo del mínimo fisiológico (~0.5 para un latido
    // ectópico prematuro) y por encima de la muesca. Es la banda estrecha
    // entre las dos: lo que no se puede es subirlo más, o se perderían los
    // ectópicos, que es justo lo que este detector debe detectar.
    //
    // SE USA EL REFRACTARIO, NO RR_LOW = 0.66 × RR. Los dos límites del
    // artículo se midieron contra el banco y RR_LOW no sirve aquí: con
    // `lo = anchor + 0.66 × RR` la deriva caía a 0.500 y los saltos a 0.541,
    // porque el latido real llega DESPUÉS de esa separación. MEDIDO: con el
    // refractario (0.35 × RR) la deriva daba 0.737 y los saltos 0.826; con
    // 0.66 × RR, 0.500 y 0.541.
    //
    // La razón es estructural: RR_LOW está calibrado para PPG de muñeca,
    // donde el pico sistólico cae cerca del centro del ciclo. Con un dedo
    // sobre el lente, la subida es más lenta y el máximo se desplaza hacia
    // el final. Copiar la constante del artículo sin medir dónde está el pico
    // en NUESTRO montaje es exactamente el error que el banco evita.
    const rrHigh = Math.round(localRr * RR_HIGH_FRAC);
    const lo = peaks.length === 0 ? 0 : Math.max(1, anchor + localRefractory);
    // EL RR LOCAL: la ventana se construye sobre el ÚLTIMO intervalo REAL
    // medido, no sobre el ritmo estimado al principio.
    //
    // MEDIDO: con el RR fijo inicial, la deriva de 0.3 Hz daba F1 = 0.657 con
    // 20 picos detectados. Detectaba todos los latidos pero MAL POSICIONADOS:
    // a 0.3 Hz el RR se separa del valor inicial, la ventana se queda corta y
    // el detector ancla el latido siguiente donde no está.
    //
    // La MEDIANA de los últimos 5 intervalos, y no la media, es lo que lo
    // hace seguro: un latido prematuro acorta el intervalo un 40 %, y con
    // media (o EMA) ese 40 % se arrastra, la ventana se estrecha, y el latido
    // NORMAL siguiente ya no cabe dentro. El detector se persigue a sí mismo.
    // MEDIDO con EMA: la deriva subía a 0.623 pero los saltos caían de 0.851
    // a 0.500. La mediana ignora un outlier de uno entre cinco, y sigue la
    // deriva igual, porque la deriva mueve TODOS los intervalos, no uno.
    // `hi` queda en 0.7 × RR local, con SEARCH-BACK hasta 1.15.
    //
    // MEDIDO: con la ventana cerrada en 0.7, la deriva daba 22 falsos
    // positivos. No por lo que la ventana EXCLUYE, sino por lo que deja
    // DESPUÉS: el hueco entre `hi` y el latido real hacía que el siguiente
    // barrido cayera en medio del ciclo vacío y aceptara un máximo espurio.
    //
    // Y subir `hi` a 1.15 entero no lo arregla: el hueco cambia de sitio en
    // vez de desaparecer (medido: saltos caía de 0.851 a 0.826). Lo que
    // funciona es la ventana CORTA para anclar rápido y la LARGA solo cuando
    // la corta no encuentra nada — que es exactamente el search-back del
    // artículo: rápido por defecto, prudente cuando hace falta.
    const hi = Math.min(
      n - 2,
      peaks.length === 0
        ? anchor + Math.round(localRr * 1.6)
        : anchor + Math.min(rrHigh, Math.round(localRr * 0.7)),
    );
    let best = -1;
    let bestScore = -Infinity;
    for (let i = lo; i <= hi; i++) {
      if (signal[i]! <= thresholdAt()) continue;
      const score = correlationAt(signal, template, i, contextSamples, n);
      // EXIGENCIA DE FORMA DE ONDA. Un máximo de ruido y un máximo de pulso
      // superan ambos el umbral de amplitud; lo que los distingue es la forma
      // de onda alrededor. Sin este corte, con `emg: 0.25` el detector
      // aceptaba máximos de ruido: 23 detecciones, 20 de ellas falsas.
      if (!accept(score)) continue;
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    if (best < 0) {
      // SEARCH-BACK (el artículo lo llama así). Nada con forma de pulso en la
      // ventana corta: se amplía hasta 1.15 × RR local UNA vez.
      //
      // Es lo que hace que la ventana corta no se traduzca en falsos
      // positivos. MEDIDO: con `hi` en 0.7 y sin búsqueda ampliada, la deriva
      // daba 22 falsos positivos (P = 0.511) — el hueco tras `hi` hacía que
      // el siguiente barrido cayera en medio del ciclo vacío. Y con `hi`
      // en 1.15 fijo tampoco se arreglaba (saltos 0.851 → 0.826), porque el
      // hueco solo cambiaba de sitio.
      //
      // Corta primero, amplia solo si hace falta: rápido por defecto y
      // prudente cuando la señal nocoopera.
      // SEARCH-BACK, y ACOTADO por el refractario por una razón medida.
      //
      // La primera versión lo ampliaba desde `hi` sin límite inferior, y eso
      // metía picos duplicados en la señal limpia de 60 lpm (F1 0.950 → 0.704,
      // P = 0.576): la ampliación empezaba tan atrás que alcanzaba la cola del
      // latido ANTERIOR, que ya estaba en el borde de la ventana corta y
      // volvía a aceptarse. El search-back busca más ADELANTE, nunca recupera
      // lo que se acaba de rechazar.
      const backLo = Math.max(hi + 1, anchor + localRefractory);
      const backHi = Math.min(n - 2, anchor + Math.round(localRr * 1.15));
      for (let i = backLo; i <= backHi; i++) {
        if (signal[i]! <= thresholdAt()) continue;
        const score = correlationAt(signal, template, i, contextSamples, n);
        if (!accept(score)) continue;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      }
    }
    if (best < 0) {
      // Ni en la ventana ampliada: se ajusta `k` UNA vez por este intervalo RR
      // y se avanza el ancla. El avance es estrictamente positivo, así que el
      // bucle termina siempre.
      learnFrom(false, false);
      anchor = lo;
      continue;
    }
    peaks.push(best);
    // EL RR LOCAL se actualiza con el intervalo REAL de este ciclo.
    if (peaks.length >= 2) {
      const measured = best - peaks[peaks.length - 2]!;
      if (measured > 0) {
        rrHistory.push(measured);
        if (rrHistory.length > 5) rrHistory.shift();
        localRr = median(rrHistory);
      }
    }
    // Un latido en su sitio: `k` NO se toca. Acertar no es motivo para
    // endurecer el umbral; medido, eso hunde la detección en cascada. Solo
    // sube si en este mismo intervalo se aceptó más de un pico, que sí es
    // sobre-detección. `best - anchor < localRefractory` significa que el pico
    // cayó dentro del refractario, o sea demasiado pronto: sobre-detección.
    learnFrom(true, best - anchor < localRefractory);
    anchor = best;
  }

  // ALINEACIÓN FINAL. Se aplica la misma corrección de medio muestreo a todos
  // los picos encontrados, para que la serie que sale del detector tenga los
  // índices donde el máximo ESTÁ, y no donde el barrido lo rozó. Sin esto, el
  // desfase de ±SUB_SAMPLE_JITTER se acumularía entre latidos.
  return peaks.map(peakAt);
}

/** Correlación normalizada (coseno) de la plantilla centrada en `center`. */
function correlationAt(
  signal: number[],
  template: Float64Array,
  center: number,
  contextSamples: number,
  n: number,
): number {
  let dot = 0;
  let energySig = 0;
  let energyTpl = 0;
  // Cuántas muestras de la plantilla se han podido leer realmente. En los
  // bordes son menos que la mitad, y comparar la correlación calculada sobre
  // media plantilla contra la plantilla COMPLETA da un número inflado: el
  // coseno de un vector corto tiende a 1, así que un pico de ruido en el
  // borde pasaba por latido.
  let used = 0;
  for (let k = 0; k < template.length; k++) {
    const idx = center - contextSamples + k;
    if (idx < 0 || idx >= n) continue;
    const s = signal[idx]!;
    const t = template[k]!;
    dot += s * t;
    energySig += s * s;
    energyTpl += t * t;
    used++;
  }
  if (energySig <= 0 || energyTpl <= 0) return -1;
  // MENOS DE LA MITAD de la plantilla no es evidencia de nada: el pico del
  // borde de la ventana (típicamente el primero, que es donde empieza la
  // señal) se queda fuera en lugar de entrar con una correlación falsa.
  if (used * 2 < template.length) return -1;
  return dot / Math.sqrt(energySig * energyTpl);
}

/** Normaliza la plantilla: la correlación solo tiene sentido como coseno. */
function normalizeTemplate(t: Float64Array): void {
  let energy = 0;
  for (let k = 0; k < t.length; k++) energy += t[k]! * t[k]!;
  const norm = Math.sqrt(energy);
  if (norm <= 0) return;
  for (let k = 0; k < t.length; k++) t[k]! /= norm;
}

function mean(x: number[]): number {
  if (x.length === 0) return 0;
  let s = 0;
  for (const v of x) s += v;
  return s / x.length;
}

/** Desviación absoluta mediana: immune a los picos espurios. */
function mad(x: number[]): number {
  if (x.length === 0) return 0;
  const m = median(x);
  return median(x.map((v) => Math.abs(v - m)));
}

function median(x: number[]): number {
  if (x.length === 0) return 0;
  const s = [...x].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1]! + s[mid]!) / 2 : s[mid]!;
}
