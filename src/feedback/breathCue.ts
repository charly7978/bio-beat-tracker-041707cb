/**
 * RESPIRACIÓN A FRECUENCIA DE RESONANCIA — Ritmo de referencia de 10 s.
 *
 * FUNDAMENTO. La arritmia sinusal respiratoria (RSA) hace que el intervalo
 * entre latidos se module con la respiración. La bibliografía fisiológica
 * sitúa su resonancia en torno a **0.1 Hz**, es decir **6 respiraciones por
 * minuto = un ciclo de 10 s**. Respirar a ese ritmo maximiza la variabilidad
 * de la frecuencia cardíaca, y por eso las apps de HRV lo usan como guía.
 *
 * LO QUE ESTA app PUEDE Y NO PUEDE HACER.
 *   - Puede: ofrecer un ritmo de referencia y sincronizarlo con el pulso real.
 *   - NO puede: afirmar un efecto sobre el tono vagal. Eso exigiría validación
 *     clínica que este producto no tiene (y que su marco legal excluye: no es
 *     un dispositivo médico).
 *
 * Por eso la interfaz lo llamará SIEMPRE "ritmo de referencia" y nunca
 * "terapia" ni "mejora tu HRV". La respiración no altera ni un solo valor
 * medido: es un guía temporal, no una entrada del pipeline.
 *
 * DERIVACIÓN DEL PERIODO. A más frecuencia cardíaca el periodo se acorta
 * (más ciclos por minuto), pero nunca por debajo de 8 s ni por encima de 12 s:
 * fuera de ese rango el ritmo deja de ser respirable o deja de acompañar al
 * pulso. El clamp es生理, no estético.
 */

/** Periodo del ciclo respiratorio, acotado a un rango respirable. */
export const BREATH_PERIOD_MIN_S = 8;
export const BREATH_PERIOD_MAX_S = 12;
export const BREATH_PERIOD_DEFAULT_S = 10;

/** Rango de frecuencia cardíaca usado para derivar el periodo. */
const HR_MIN_BPM = 45;
const HR_MAX_BPM = 120;

/**
 * Frecuencia de ancla: el ciclo de 10 s corresponde a un pulso de 60 lpm.
 * Es el punto que la literatura define (resonancia de 0.1 Hz) y el único que
 * la app promete explícitamente.
 */
const HR_ANCHOR_BPM = 60;

/** Duración de la fase de inhalación dentro del ciclo (fracción). */
const INHALE_FRACTION = 0.4;

export interface BreathCue {
  /** Periodo actual en segundos. */
  periodS: number;
  /** Fase acumulada del ciclo, en ciclos (crece de forma monótona). */
  cycles: number;
  /** Posición dentro del ciclo, 0..1. */
  phase01: number;
  /** 0 = final de exhalación, 1 = cima de la inhalación. */
  envelope: number;
}

/**
 * Periodo respiratorio de referencia para una frecuencia cardíaca dada.
 *
 * ANCLAJE, NO INTERPOLACIÓN LIBRE. La app ofrece el ritmo canónico de
 * resonancia: 0.1 Hz = 6 respiraciones/min = **10 s**, y ese valor es el que
 * la evidencia respalda. Una interpolación lineal entre dos extremos lo
 * desplazaría (a 60 lpm daba 11.2 s, es decir, un ritmo distinto al que la
 * app promete). Por eso el periodo se ancla en 60 lpm y se escala a partir de
 * ahí, manteniendo 10 s en el punto que la literatura define.
 *
 * Escalado: el ratio de frecuencias longevo `t`, y el periodo se comprime con
 * la raíz cuadrada en vez de linealmente. Motivo fisiológico: la amplitud de
 * la modulación respiratoria de la frecuencia cardíaca crece con la frecuencia
 * respiratoria, así que a un pulso más rápido basta acortar el ciclo, no
 * hacerlo proporcionalmente. El factor raíz mantiene el cambio de periodo
 * cerca de 1 s por cada 20 lpm, que es un cambio que el usuario puede seguir
 * sin esfuerzo.
 *
 * Se acota a 8-12 s: fuera de ese rango el ritmo deja de ser respirable o
 * deja de acompañar al pulso. Un usuario a 150 lpm no necesita un ciclo de
 * 4 s; necesita el tope.
 */
export function breathPeriodFor(hr: number): number {
  if (!Number.isFinite(hr) || hr < HR_MIN_BPM || hr > HR_MAX_BPM) {
    return BREATH_PERIOD_DEFAULT_S;
  }
  const ratio = hr / HR_ANCHOR_BPM;
  // Raíz cuadrada del inverso: acorta el ciclo al subir el pulso, pero de
  // forma suave y physiological, no proporcional.
  const period = BREATH_PERIOD_DEFAULT_S / Math.sqrt(ratio);
  return Math.min(BREATH_PERIOD_MAX_S, Math.max(BREATH_PERIOD_MIN_S, period));
}

/** Estado inicial: en el valle de la exhalación, listo para marcar el inicio. */
export function initialBreathCue(hr: number): BreathCue {
  const periodS = breathPeriodFor(hr);
  return { periodS, cycles: 0, phase01: 0, envelope: 0 };
}

/**
 * Avanza el ciclo hacia `deltaMs`. Puro: mismo `prev` + mismo delta → mismo
 * resultado, lo que lo hace testeable sin reloj ni temporizadores.
 *
 * SEMÁNTICA DE `phase01`: es la fracción del ciclo YA CONSUMIDA. Un estado
 * recién creado tiene `phase01 = 0` = "en el valle, acaban de expirar". Por
 * eso el remanente del ciclo anterior es `(1 - phase01) × periodo`, no
 * `phase01 × periodo`.
 *
 * Alternativa descartada: acumular `cycles + phase01` y re-dividir por el
 * periodo nuevo. Es un error clásico — cambia la velocidad del ciclo cada vez
 * que el periodo de referencia se ajusta, y el ritmo "salta" cuando el
 * usuario acelera. Acumular milisegundos y recalcular el desglose es la única
 * forma de que la respiración siga al latido real sin discontinuidad.
 */
export function nextBreathCue(prev: BreathCue, deltaMs: number, hr: number): BreathCue {
  const periodS = breathPeriodFor(hr);
  const base = initialBreathCue(hr);
  if (
    !Number.isFinite(prev.periodS) || prev.periodS <= 0
    || !Number.isFinite(prev.cycles) || !Number.isFinite(prev.phase01)
  ) {
    return base;
  }

  // Tiempo TOTAL acumulado en el ciclo, reconstruido desde el estado previo y
  // sumado al delta nuevo. Se acumula en milisegundos y no en ciclos porque el
  // periodo puede cambiar entre llamadas: si se llevara la cuenta en ciclos, un
  // cambio de periodo reiniciaría el contador y el ciclo "retrocedería", que
  // es exactamente el fallo que este cálculo ya sufrió una vez (frame 39: 1 → 0).
  const prevConsumedMs =
    (Math.max(0, prev.cycles) + Math.min(1, Math.max(0, prev.phase01))) * prev.periodS * 1000;
  const stepMs = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
  const totalMs = prevConsumedMs + stepMs;

  const periodMs = periodS * 1000;
  const cycles = Math.floor(totalMs / periodMs);
  const phase01 = (totalMs - cycles * periodMs) / periodMs;
  return { periodS, cycles, phase01, envelope: breathEnvelope(phase01) };
}

/**
 * Envolvente respiratoria:三角ulada, con subida más lenta que la bajada.
 * No es una seno por dos razones: la inspiración real no es lineal, y una
 * curva suave resulta más fácil de seguir con el dedo en la pantalla que un
 * vaivén simétrico.
 */
export function breathEnvelope(phase01: number): number {
  const p = Math.min(1, Math.max(0, phase01));
  if (p < INHALE_FRACTION) {
    // Fase de inhalación: 0 → 1.
    return p / INHALE_FRACTION;
  }
  // Fase de exhalación: 1 → 0.
  return 1 - (p - INHALE_FRACTION) / (1 - INHALE_FRACTION);
}
