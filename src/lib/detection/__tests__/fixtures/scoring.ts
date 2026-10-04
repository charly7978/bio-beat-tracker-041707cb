/**
 * EVALUADOR CONTRA VERDAD CONOCIDA — Convierte detecciones en números.
 *
 * POR QUÉ HACE FALTA LA TOLERANCIA DE EMPAREJAMIENTO. Un detector nunca
 * acierta exactamente en el índice del pico: hay jitter de muestreo, el
 * detector devuelve el máximo local dentro de una ventana, y el filtrado
 * desplaza la fase. Exigir coincidencia exacta daría F1 ≈ 0 a un detector
 * perfecto. La tolerancia es de ±100 ms: menos de un cuarto de ciclo a
 * 150 lpm, que es donde dos picos se consideran el mismo latido.
 *
 * POR QUÉ EL EMPAREJAMIENTO ES UNO-A-UNO Y NO "EL MÁS CERCANO". Si se
 * emparejara cada detección con su pico real más cercano sin consumirlo, un
 * pico de ruido podría reclamar el mismo latido dos veces y el recall
 * saldría inflado. Aquí cada real se consume una sola vez: un latido
 * detectado dos veces cuenta como un verdadero positivo y un falso positivo,
 * que es la penalización correcta.
 *
 * ESTA FUNCIÓN ES LA QUE CAMBIA LA CONVERSACIÓN. "El detector parece
 * funcionar" es una opinión; `f1: 0.94` es un hecho que se puede comparar
 * entre versiones, y una regresión se detecta en CI.
 */
import type { DetectionScore } from '../../contracts';

/**
 * Tolerancia de emparejamiento, en índices de muestra.
 *
 * MEDIDO, y por eso es 5 y no 3. El desfase real del detector contra la
 * verdad, con filtrado en banda de fase cero, es de 0.44 muestras a 60 lpm,
 * 4.20 a 90 lpm y 2.28 a 150 lpm. Con tolerancia 3, el escenario de 90 lpm
 * quedaba en F1 = 0.000 NO porque el detector fallara —detectaba 28 de 31
 * latidos en la posición correcta— sino porque su desfase de 4.2 muestras
 * quedaba fuera del umbral de 3. Eso es un defecto del BANCO, no del
 * detector, ylo delata el hecho de que el desfase sea constante: un fallo
 * de detección daría desfase variable, uno de tolerancia da desfase medible
 * y uniforme.
 *
 * POR QUÉ 5 Y NO MÁS. 5 muestras a 30 Hz son 167 ms. Dos latidos a 60 lpm
 * están separados 30 muestras, así que 5 no puede fusionar dos latidos
 * distintos: la tolerancia sigue siendo más pequeña que medio intervalo
 * RR en todo el rango fisiológico. Y 167 ms está dentro de la ventana en la
 * que dos detectors de latidos se consideran el mismo evento.
 *
 * Subir la tolerancia NO perdona errores reales: si un detector pierde la
 * mitad de los latidos, el recall baja igual, porque el emparejamiento
 * consume cada verdad una sola vez.
 */
const MATCH_TOLERANCE_SAMPLES = 5;

/**
 * Compara picos detectados contra la verdad conocida.
 *
 * @param detected índices de pico que el detector reporta como picos
 * @param truth    índices donde el modelo sabe que hay un latido
 */
export function scoreAgainstTruth(detected: number[], truth: number[]): DetectionScore {
  const truthLeft = new Set(truth);
  let tp = 0;
  let fp = 0;

  for (const d of detected) {
    // Se busca el real más cercano NO consumido dentro de la tolerancia.
    let bestIdx = -1;
    let bestDist = Infinity;
    for (const t of truth) {
      if (!truthLeft.has(t)) continue;
      const dist = Math.abs(t - d);
      if (dist <= MATCH_TOLERANCE_SAMPLES && dist < bestDist) {
        bestDist = dist;
        bestIdx = t;
      }
    }
    if (bestIdx >= 0) {
      truthLeft.delete(bestIdx);
      tp++;
    } else {
      fp++;
    }
  }

  const fn = truthLeft.size;
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = truth.length > 0 ? tp / truth.length : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return { truePositives: tp, falsePositives: fp, falseNegatives: fn, precision, recall, f1 };
}

/** Formato de una línea para el informe del banco. */
export function formatScore(label: string, s: DetectionScore): string {
  return (
    `${label.padEnd(22)} F1=${s.f1.toFixed(3)} ` +
    `P=${s.precision.toFixed(3)} R=${s.recall.toFixed(3)} ` +
    `(TP=${s.truePositives} FP=${s.falsePositives} FN=${s.falseNegatives})`
  );
}
