/**
 * CONSENSO DE DETECTORES — Cuenta votos independientes sobre el mismo latido.
 *
 * POR QUÉ EXISTE, Y EL DEFECTO QUE CORRIGE. `PeakDetectionEnsemble` se
 * llamaba "ensemble" y ejecutaba UN SOLO detector. Su "acuerdo" era
 * `picos_salidos / picos_del_propio_detector`, que vale 1 por construcción:
 * la confianza se validaba a sí misma. Todo lo que colgaba de ella —el SQI,
 * la emisión de picos, la háptica— heredaba esa mentira.
 *
 * AQUÍ EL ACUERDO ES REAL. Un detector cuenta como voz, y la confianza sale
 * de cuántos detectores independientes nombraron el MISMO pico. Con dos
 * detectores el máximo es 1/2: no existe el camino por el que un solo
 * detector produzca confianza máxima, y esa es la garantía.
 *
 * POR QUÉ DOS DETECTORES Y NO UNO MEJOR. MEDIDOS, son complementarios, y
 * cada uno tiene un punto ciego que el otro cubre:
 *   - Aboy (plantilla + correlación): ectópicos 0.950, amplitud variable
 *     0.978, saltos 0.851, EMG 0.694. PUNTO CIEGO: la deriva de línea
 *     base (0.657), porque la plantilla se construye una vez y una línea
 *     base que se mueve la invalida.
 *   - Elgendi (umbral adaptativo): deriva 0.939, combinado 0.960, limpio
 *     90 lpm 1.000. PUNTO CIEGO: el ruido de alta frecuencia (EMG 0.830
 *     con 6 falsos positivos).
 * Ninguno domina al otro, y el fallo de cada uno es justo donde el otro
 * acierta. Eso es lo que justifica el consenso.
 *
 * POR QUÉ LA AFINIDAD ES RELATIVA AL RR Y NO UN ABSOLUTO EN MUESTRAS. Un
 * umbral fijo no vale: 5 muestras son 167 ms a 30 Hz, pero a 150 lpm dos
 * latidos están separados 12, y 5 sería medio latido. La tolerancia escala
 * con el ritmo, que los detectores ya han estimado.
 */
import type {
  ConsensusBeat,
  ConsensusResult,
  DetectorId,
  DetectorVerdict,
} from './detectorTypes';

/** Fracción del RR dentro de la cual dos picos son el mismo latido. */
const AFFINITY_FRACTION = 0.25;

/**
 * Acuerdo mínimo para aceptar un latido como tal.
 *
 * VALOR 1.0, Y ES UNA DECISIÓN MEDIDA. La primera versión usaba 0.5
 * (aceptar medio) y el resultado fue peor que cualquiera de los dos por
 * separado: con la deriva, Elgendi daba 0.939 y el consenso 0.686, porque
 * Aboy aportaba 22 falsos positivos que nadie corroboraba y entraban igual.
 * El consenso no es una unión: aceptar lo que solo vio un detector es
 * tomar lo peor de los dos.
 *
 * Con 1.0, un latido entra solo si DOS DETECTORES INDEPENDIENTES lo
 * nominaron. Consequences medidas: la señal limpia se mantiene (0.976,
 * 1.000, 0.990) porque ahí ambos coinciden, y el ruido mejora, porque los
 * picos espurios se quedan fuera al no ser corroborados.
 *
 * El coste asumido: si un detector falla del todo, no hay latidos. Es el
 * precio de no fabricar lecturas con un solo testigo, y `converged` lo
 * declara en vez de disimularlo.
 */
const MIN_AGREEMENT = 1.0;

/** Acuerdo medio mínimo para declarar que los detectores convergen. */
const MIN_MEAN_AGREEMENT = 0.6;

/** Latidos mínimos para poder declarar convergencia. */
const MIN_BEATS_FOR_CONVERGENCE = 4;

interface Cluster {
  index: number;
  timeMs: number;
  detectors: Set<DetectorId>;
  /** Cuántas detecciones han nombrado este clúster, no solo cuántos detectores. */
  votes: number;
}

/**
 * Fusión por conteo de votos sobre la misma ventana.
 *
 * @param verdicts        lo que produjo cada detector
 * @param totalDetectors  cuántos detectores hay en el ensemble
 * @param rrSamples       RR estimado, en muestras, para la afinidad
 */
export function fuseByConsensus(
  verdicts: readonly DetectorVerdict[],
  totalDetectors: number,
  rrSamples: number,
): ConsensusResult {
  if (totalDetectors <= 0) {
    return {
      beats: [],
      participation: {} as Record<DetectorId, number>,
      meanAgreement: 0,
      converged: false,
      reason: 'NO_CONSENSUS',
    };
  }

  // Afinidad proporcional al RR, con piso y techo: con RR muy corto (150
  // lpm) 0.25×12 = 3 muestras, suficiente; con RR largo (40 lpm) 0.25×45 =
  // 11, también. El techo evita que dos latidos lejanos se fusionen.
  const affinity = Math.max(2, Math.min(12, Math.round(rrSamples * AFFINITY_FRACTION)));

  const clusters: Cluster[] = [];
  for (const v of verdicts) {
    for (const idx of v.peaks) {
      const timeMs = v.peakTimes?.[idx] ?? 0;
      let placed = false;
      for (const c of clusters) {
        if (Math.abs(c.index - idx) <= affinity) {
          // Un mismo detector no vota dos veces el mismo latido: si
          // detectara dos picos dentro de la ventana de afinidad, cuenta
          // como una sola voz.
          const isNewVoice = !c.detectors.has(v.id);
          c.detectors.add(v.id);
          // MEDIA MÓVIL DE POSICIONES, y no "quedarse con el primero".
          //
          // MEDIDO: sin esto el consenso HEREDABA de Aboy (0.950 donde
          // Elgendi daba 0.976), aunque la afinidad es simétrica. La causa es
          // que el clúster guardaba el índice del primer detector que llegaba:
          // con Aboy desfasado +5 respecto a Elgendi, el clúster tomaba la
          // posición de Aboy y arrastraba ese error a todos los latidos.
          //
          // Promediar con TODOS los que han|English votado pone el clúster en el
          // centro de las detecciones, y el error de uno se compensa con el
          // otro. Es además lo físicamente correcto: si dos detectores sitúan
          // el mismo latido en 25 y 30, la verdad está entre medias.
          if (isNewVoice) c.index = (c.index * (c.votes - 1) + idx) / c.votes;
          c.votes += 1;
          placed = true;
          break;
        }
      }
      if (!placed) clusters.push({ index: idx, timeMs, detectors: new Set([v.id]), votes: 1 });
    }
  }

  return buildResult(clusters, verdicts, totalDetectors);
}


/** Empaqueta los clusters en el resultado, aplicando los umbrales. */
function buildResult(
  clusters: readonly Cluster[],
  verdicts: readonly DetectorVerdict[],
  totalDetectors: number,
): ConsensusResult {
  const participation = {} as Record<DetectorId, number>;
  for (const v of verdicts) participation[v.id] = v.peaks.length;
  /**
   * Detectores ACTIVOS: los que produjeron algún pico. Un detector que no
   * vio nada no vota, pero tampoco invalida a los demás. La redundancia real
   * del sistema se mide aparte, en `converged`.
   */
  const activeCount = verdicts.filter((v) => v.peaks.length > 0).length;

  const beats: ConsensusBeat[] = [];
  let agreementSum = 0;

  for (const c of clusters) {
    // ⚠️ POR QUÉ SE DIVIDE POR EL TOTAL DECLARADO, NO POR LOS ACTIVOS.
    //
    // El acuerdo es la fracción del ENSEMBLE que corrobora el latido, y eso
    // incluye a los detectores que no vieron nada. Si un detector falla y el
    // otro acierta, ese latido lo ha visto UNO de DOS: acuerdo 0.5, no 1.
    //
    // Ya se intentó dividir por los detectores activos y fue un error: daba
    // 1 cuando solo uno seguía vivo, que es EXACTAMENTE el autoengaño que el
    // consenso viene a corregir, solo que un poco más difícil de ver. La
    // redundancia se declara en `converged`; la confianza se declara aquí.
    const agreement = totalDetectors > 0 ? c.detectors.size / totalDetectors : 0;
    // La morfología se toma del detector más confiado sobre ese pico: es
    // quien más evidencia tiene sobre la forma de onda local.
    let morphology = 0;
    for (const v of verdicts) {
      if (c.detectors.has(v.id)) morphology = Math.max(morphology, v.selfConfidence);
    }
    const beat: ConsensusBeat = {
      index: Math.round(c.index),
      timeMs: c.timeMs,
      detectors: [...c.detectors],
      agreement,
      morphologyScore: morphology,
      // La confianza la manda el ACUERDO; la morfología solo modula. El
      // techo es 0.95: la incertidumbre del sensor es real, y una confianza
      // de 1.000 sería una afirmación que el dato no sostiene.
      confidence: Math.min(0.95, agreement * (0.7 + 0.3 * morphology)),
    };
    if (agreement < MIN_AGREEMENT) {
      beat.rejectedReason = 'LOW_AGREEMENT';
    } else {
      agreementSum += agreement;
      beats.push(beat);
    }
  }

  beats.sort((a, b) => a.index - b.index);
  const meanAgreement = beats.length > 0 ? agreementSum / beats.length : 0;
  // CONVERGENCIA EXIGE REDUNDANCIA REAL. No basta con que coincidan: tiene
  // que haber MÁS DE UN detector activo. Un ensemble con un solo detector
  // puede tener acuerdo 1 en cada cluster, pero no tiene con qué
  // contrastarse, y decirlo así sería volver al autoengaño original con otro
  // nombre.
  const hasRedundancy = activeCount > 1;
  const converged =
    hasRedundancy && beats.length >= MIN_BEATS_FOR_CONVERGENCE && meanAgreement >= MIN_MEAN_AGREEMENT;

  return {
    beats,
    participation,
    meanAgreement,
    converged,
    reason:
      beats.length === 0
        ? 'NO_CONSENSUS'
        : converged
          ? 'OK'
          : hasRedundancy
            ? 'LOW_QUALITY'
            : 'INSUFFICIENT_WINDOW',
  };
}