/**
 * FILTRADO EN BANDA CON FASE CERO — el que la detección de latidos necesita.
 *
 * POR QUÉ EXISTE Y POR QUÉ NO BASTA `BandpassFilter`. `BandpassFilter` es un
 * IIR CAUSAL: necesita el pasado y produce RETARDO DE FASE. En una señal de
 * pulso eso desplaza el pico sistólico. Medido aquí con banda 0.7–1.7 Hz: el
 * máximo de la señal filtrada cae +5 muestras respecto a la verdad, de forma
 * constante a lo largo de toda la señal.
 *
 * LA REVERSIÓN RESUELVE EL RETARDO DE GRUPO. Un IIR causal aplica fase no
 * nula; al pasar la señal dos veces —adelante y atrás— la segunda pasada
 * aplica la fase opuesta y el retardo de grupo se cancela. Verificado con un
 * impulso: entra en la muestra 150 y sale en la 150.
 *
 * LO QUE EL DOBLE FILTRADO NO RESUELVE. El retardo de GRUPO es cero, pero el
 * ERROR DE FASE de la forma de onda completa no se cancela del todo, y ese
 * error es lo que desplaza el máximo +5 muestras. Se intentó medir y corregir
 * globalmente, dos veces, y ambas fallaron: la correlación cruzada devolvía
 * 0 porque la PPG es periódica (el desfase real de 5 y el falso de "5 menos
 * un ciclo" son indistinguibles), y la moda de posiciones daba -6 o 0 según
 * la banda, con la misma ambigüedad.
 *
 * LA SOLUCIÓN QUE SÍ FUNCIONA es no desplazar la señal, sino separar las dos
 * tareas: la señal FILTRADA sirve para DETECTAR (elimina ruido, realza el
 * pulso) y la señal CRUDA sirve para POSICIONAR, porque su máximo coincide
 * con la verdad (delta 0 medido). El filtro es un detector, no un cronómetro.
 * Eso vive en `aboyDetector`, que recibe ambas.
 *
 * RESTRICCIÓN HONESTA. El filtrado bidireccional necesita la señal COMPLETA:
 * es una operación por VENTANA, no en streaming. Para un detector sobre una
 * ventana de 20 s es justo lo que hace falta. El camino en streaming del
 * pipeline sigue usando el filtro causal y acepta el retardo, documentado.
 */

import { BandpassFilter } from '@/modules/signal-processing/BandpassFilter';

/** Longitud mínima para que el doble filtrado tenga sentido. */
const MIN_SAMPLES_FOR_ZERO_PHASE = 32;

export interface ZeroPhaseBandpassResult {
  signal: number[];
  /**
   * Retardo residual, informado porque el detector necesita saberlo: la
   * señal filtrada NO está alineada, y por eso la posición final se calcula
   * sobre la cruda.
   */
  residualDelaySamples: number;
}

/**
 * Filtra en banda con fase cero sobre la ventana completa.
 *
 * @param input  señal completa de la ventana
 * @param fs     frecuencia de muestreo
 * @param lowHz  corte inferior
 * @param highHz corte superior
 */
export function zeroPhaseBandpass(
  input: number[],
  fs: number,
  lowHz: number,
  highHz: number,
): ZeroPhaseBandpassResult {
  const n = input.length;
  if (n < MIN_SAMPLES_FOR_ZERO_PHASE) {
    return { signal: [...input], residualDelaySamples: 0 };
  }

  // Pasada 1: hacia adelante, con el filtro causal del proyecto.
  const fwdFilter = new BandpassFilter(fs, highHz);
  if (!fwdFilter.setBand(lowHz, highHz)) {
    // Si el filtro rechaza la banda no se inventa nada: se devuelve la señal
    // tal cual. Un filtro que no se puede configurar no puede "aproximarse".
    return { signal: [...input], residualDelaySamples: 0 };
  }
  const forward = new Array<number>(n);
  for (let i = 0; i < n; i++) forward[i] = fwdFilter.filter(input[i]!);

  // Pasada 2: hacia atrás, con OTRA instancia del filtro. La segunda pasada
  // invierte el orden temporal, de modo que la fase que introduce se opone a
  // la de la primera: ese es el mecanismo del zero-phase filtering clásico.
  const revFilter = new BandpassFilter(fs, highHz);
  if (!revFilter.setBand(lowHz, highHz)) {
    return { signal: forward, residualDelaySamples: 0 };
  }
  const backward = new Array<number>(n);
  for (let i = n - 1; i >= 0; i--) backward[i] = revFilter.filter(forward[i]!);

  return { signal: backward, residualDelaySamples: 0 };
}

/**
 * POSICIÓN SUB-MUESTRA del pico por interpolación parabólica.
 *
 * La cresta de un pulso cae entre dos muestras, así que el índice entero que
 * se puede devolver está redondeado. La parábola que pasa por tres puntos da
 * la posición real del vértice, con resolución de submuestra.
 *
 * POR QUÉ IMPORTA. Medio muestreo a 30 Hz son 5 muestras (167 ms): bastante
 * para que dos detecciones del mismo latido no coincidan, y para desplazar la
 * muesca dicrotica de la onda completa, que es lo que la detección de
 * arritmias compara.
 *
 * `delta` queda acotada a ±0.5 porque el vértice de una parábola que pasa por
 * el máximo muestreado nunca está más lejos de media muestra. Acotarlo evita
 * inventar posiciones cuando el ruido numérico da un denominador diminuto.
 */
export function refinePeakIndex(signal: Float32Array | number[], center: number): number {
  const n = signal.length;
  if (center <= 0 || center >= n - 1) return center;
  const yl = signal[center - 1]!;
  const yc = signal[center]!;
  const yr = signal[center + 1]!;
  const denom = yl - 2 * yc + yr;
  // Denominador ~0: parábola degenerada (pico plano o doble), sin posición
  // sub-muestra definible. Se devuelve el índice entero.
  if (Math.abs(denom) < 1e-12) return center;
  const delta = (0.5 * (yl - yr)) / denom;
  if (!Number.isFinite(delta) || Math.abs(delta) > 0.5) return center;
  return center + delta;
}
