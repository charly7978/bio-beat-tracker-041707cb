# Implementation Plan — Detección de Latidos, Ritmo y Arritmias: "CONSENSO"

> **Raíz:** `c:\Users\carlo.ROLITO\.antigravity-ide\Nueva carpeta\bio-beat-tracker-041707cb`
> **Base:** `7323d27` (motor óptico COPARO completo, 78 archivos de test en verde)
> **Alcance:** exclusivamente detección de latidos, ritmo cardíaco y arritmias. Nada más.
> **Decisión del usuario:** ensemble real de 3 detectores + verificación morfológica + prueba contra señal conocida.
> **Fecha:** 2026-09-28

---

## Overview

Reemplazar la detección de latidos por un **consenso real entre tres detectores independientes**, con verificación morfológica de cada pico candidato y un banco de pruebas contra señal sintética de referencia conocida.

### El fallo que reencuadra el problema

El usuario lleva quince años viendo apps que median pulso bien, y hoy esta no es fiable. La auditoría encontró por qué, y no es un problema de parámetros:

```ts
// src/modules/signal-processing/detectors/PeakDetectionEnsemble.ts
const el = ElgendiPeakDetector.detect({ ... });     // ← UN SOLO detector
// ...
const nE = el.peaks.length || 1;                    // ← su propio recuento
const agreeEl = clamp(sortedTimes.length / nE, 0, 1); // ← siempre 1.0
let confidence = agreeEl * 0.50 + clamp(el.confidence, 0, 1) * 0.50;
```

**El "ensemble" ejecuta un detector y su "acuerdo" es `salidos / propios`, que vale 1 por construcción.** El 50 % de la confianza es un constante. La confianza no mide acuerdo: se valida a sí misma. El campo `agreement: { elgendi: 1 }` es una mentira estructural, y todo lo que cuelgue de él —la confianza, el SQI, la emisión de picos, la háptica— hereda esa mentira.

### Lo que dice la evidencia, no la intuición

**Charlton et al., Physiological Measurement 43:085007 (2022)** — el benchmark de referencia: 16 detectores de picos open-source sobre 8 conjuntos de datos, ~20.000 horas de PPG. **Aboy ganó; Elgendi no.** La razón que el trabajo documenta: los métodos basados en umbral adaptativo son frágiles porque **el error de un pico deforma el umbral y oculta el latido siguiente**. Es un fallo en cascada, y la PPG de dedo —con presión variable y micro-artefactos— es exactamente donde ese fallo se dispara.

**Goda, Charlton & Behar (2023)** — `Aboy++`: F1 **85.5 %** frente al 80.99 % del Aboy original, y **57 veces más rápido**. La mejora vino de robustez, no de arquitectura nueva: decisión con contexto de señal completo y un modelo auto-descrito en vez de un umbral local.

**Elgendi 2013 (PLoS ONE 8:e73557)** — el algoritmo que sí está implementado, y sí es bueno: derivada, dos máximos móviles, umbral adaptativo, *search-back*. Pero es de la familia que el benchmark los penaliza. **No se borra: pasa a ser un voto más.**

### La idea: la confianza como ENTIDADMEDIBLE

Hoy la confianza es una fórmula sobre números que se validan a sí mismos. En el diseño nuevo, la confianza es **cuántos detectores independientes vio el mismo latido, en la misma ventana, con la morfología correcta**.

Eso la convierte en algo falsable: si tres detectores independientes concuerdan, la confianza es alta **porque hay tres evidencias independientes**, no porque una fórmula lo decida. Y cuando discrepan, la app lo sabe antes de que el usuario note nada.

### Lo que este plan NO promete

- **No** es un dispositivo médico ni diagnostica fibrilación auricular. El meta-análisis de FA por variabilidad (Front Cardiovasc Med 2025) reporta sensibilidad y especificidad **derivadas de ECG**, no de PPG de dedo. La PRV difiere de la HRV por variabilidad del tiempo de tránsito del pulso (Frontiers Physiol 2025). Por eso el sistema **no dice "tienes FA"**: dice "ritmo irregular detectado, consulta a un profesional".
- **No** deep learning ni ML. Tres detectores clásicos, cada uno con un sesgo distinto, y el consenso entre ellos. Es trazable, auditable y explicable.
- **No** mejora instantáneamente. Una app que miente con seguridad es peor que una que duda.


> **Raíz:** `c:\Users\carlo.ROLITO\.antigravity-ide\Nueva carpeta\bio-beat-tracker-041707cb`
> **Base:** `7ecf113` (feedback nativo + APK optimizado, 653 tests en verde)
> **Origen:** el usuario lleva dos años sin conseguir una toma de señal estable con el dedo en la cámara trasera.
> **Decisión de producto:** motor completo — todo lo que la app pueda resolver sola desde la cámara, sin pedirle nada al usuario salvo cubrir el lente.
> **Fecha:** 2026-09-28

---


---

## Tipos

### 1. `src/lib/detection/contracts.ts` — El contrato de detector

Cada detector implementa la misma forma. La independencia es la clave: si comparten implementacion, un error común se correlaciona y el consenso miente.

```ts
/** Identidad del detector. Un voto por detector, nunca por implementación. */
export type DetectorId = 'aboy' | 'elgendi' | 'morphology';

export interface DetectorWindow {
  /** Señal filtrada en banda cardíaca, centrada en cero. */
  signal: Float32Array;
  timestampsMs: Float64Array;
  samplingRateHz: number;
  /** Frecuencia cardíaca estimada en la ventana, si se conoce. Aboy la usa. */
  hrHintBpm?: number;
  sqi?: number;
}

export interface DetectorVerdict {
  id: DetectorId;
  /** Índices de los picos SISTOLICOS dentro de `window.signal`. */
  peaks: number[];
  /** Confianza propia 0..1, según su criterio interno (no es la final). */
  selfConfidence: number;
  /** ms que tardó. Para el diagnóstico de coste. */
  elapsedMs: number;
}
```

### 2. `src/lib/detection/consensus.ts` — El consensu

```ts
export interface BeatVote {
  /** Índice del pico en la ventana original. */
  index: number;
  /** Timestamp del pico. */
  timeMs: number;
  /** Qué detectores lo vieron. */
  detectors: DetectorId[];
}

export interface ConsensusBeat extends BeatVote {
  /** agreement = detectores.length / 3. 1/3, 2/3 o 3/3. */
  agreement: number;
  /** Verificación morfológica: ¿parece un pulso y no un ruido? */
  morphologyScore: number;
  /** Confianza FINAL = f(agreement, morphology, sqi). Nunca 1 por construcción. */
  confidence: number;
  /** Por qué se descartó, si se descartó. Trazabilidad. */
  rejectedReason?: string;
}

export interface ConsensusResult {
  beats: ConsensusBeat[];
  /** Agreement por detector: cuántos del total vio cada uno. */
  agreement: Record<DetectorId, number>;
  /** Agreement medio de los picos aceptados, 0..1. */
  meanAgreement: number;
  /** true si los tresdetectores convergen. Base del SQI de ritmo. */
  converged: boolean;
  reason: 'OK' | 'INSUFFICIENT_WINDOW' | 'NO_CONSENSUS' | 'LOW_SQI';
}
```

**Por qué `agreement` es REAL ahora:** se cuenta cuántos detectores independientes vieron el mismo pico. Si Aboy dice que hay 12 picos y Elgendi 11, el agreement es 11/12, no 12/12. Eso es información, no un constante.

### 3. `src/lib/detection/morphology.ts` — Verificación de forma de pulso

```ts
export interface MorphologyVerdict {
  score: number;        // 0..1
  isPulseLike: boolean;
  reasons: string[];    // por qué no lo es
}

export function verifyPulseMorphology(
  signal: Float32Array,
  peakIndex: number,
  samplingRateHz: number,
  lastAcceptedPeakIndex: number,
): MorphologyVerdict;
```

**Requisito para que un pico sea un pulso real** (criterios physiologicos, noheurísticos):
- **Pico sistólico agudo**: la subida desde el valley es más rápida que la bajada al dicrotic notch. Un pico de ruido tiende a ser simétrico; un pulso no.
- **Valle antes del pico**: la señal debe estar en un mínimo relativo. Un pico sobre una meseta plana es deriva, no pulso.
- **Pendiente de subida consistente**: la derivada en la subida es positiva y de magnitud esperable.
- **Refractario physiologic**: respeta el mínimo RR (ya implementado).

Un pico que no pasa esto es **ruido estructural** (sacudida de cámara, muesca dicrotica, artefacto de presión) y no debe contar como latido ni para FC ni para arritmia.

---

## Archivos

### Nuevos — el motor de consenso

| Ruta | Propósito |
|---|---|
| `src/lib/detection/contracts.ts` | Contrato común de detector. |
| `src/lib/detection/aboyDetector.ts` | Adaptación de Aboy/Aboy++ (F1 85.5 %, el mejor del benchmark). |
| `src/lib/detection/morphology.ts` | Verificación de que un pico es un pulso y no ruido. |
| `src/lib/detection/consensus.ts` | Fusión por acuerdo entre detectores + confianza real. |
| `src/lib/detection/__tests__/aboyDetector.test.ts` | El detector recupera el ritmo exacto en señal limpia. |
| `src/lib/detection/__tests__/morphology.test.ts` | Distingue pulso de pico de ruido. |
| `src/lib/detection/__tests__/consensus.test.ts` | Agreement real, confianza no-circular, rechazo con motivo. |
| `src/lib/detection/__tests__/syntheticSignal.test.ts` | **Banco de referencia**: señal PPG sintética con latidos conocidos → verifica F1, recall y precision contra la verdad. |
| `src/lib/detection/fixtures/syntheticPpg.ts` | Generador de PPG de referencia (para TESTS, no para el pipeline). |

### Modificados

| Ruta | Cambio |
|---|---|
| `src/modules/signal-processing/detectors/PeakDetectionEnsemble.ts` | **Reemplazado** por el consenso. Pasa a ser un orquestador delgado que llama a los tres detectores. `agreement` ahora es real. |
| `src/modules/signal-processing/detectors/ElgendiPeakDetector.ts` | Se mantiene, pero como UN voto. Se le añade el hook de Morphology después. |
| `src/modules/HeartBeatProcessor.ts` | Consume el `ConsensusResult` en vez del `PeakDetectionResult`. Emite picos solo con `agreement ≥ 2/3` y `morphologyScore` alto. |
| `src/types/measurements.ts` | `agreement` pasa a `Record<DetectorId, number>` real; añade `consensusConverged`. |
| `src/modules/vital-signs/arrhythmia-processor.ts` | Gatea el análisis por convergencia del consenso: **no analiza ritmo si los detectores no coinciden**. Una arritmia "detectada" con detectores discrepando es un falso positivo. |

### A eliminar

| Ruta | Motivo |
|---|---|
| El cálculo `agreeEl = sortedTimes.length / nE` | Es circular por construcción. Se sustituye por el conteo real de votos. |

---

## Funciones

### Nuevas

| Funcion | Archivo | Proposito |
|---|---|---|
| `aboyDetect(w: DetectorWindow): DetectorVerdict` | `aboyDetector.ts` | Aboy adaptado: estima FC espectral inicial, filtra en 3 pasadas con esa FC, y decide picos con **contexto de señal completo** (no umbral local). |
| `verifyPulseMorphology(...)` | `morphology.ts` | ¿Es esto un pulso? Picos sysagudos sobre valle. |
| `fuseByConsensus(verdicts, window): ConsensusResult` | `consensus.ts` | Empareja picos por tiempo (±tolerancia RR), cuenta votos, aplica morfología, calcula confianza. |
| `generateSyntheticPpg(opts)` | `fixtures/syntheticPpg.ts` | **Solo para tests.** PPG con latidos, ruido y artefactos controlados, con verdad conocida. |
| `scoreAgainstTruth(detected, truth)` | `syntheticSignal.test.ts` | Calcula TP/FP/FN → precision, recall, F1. |

### Modificadas

| Funcion | Archivo | Cambio |
|---|---|---|
| `PeakDetectionEnsemble.analyze` | `PeakDetectionEnsemble.ts` | Orquesta los 3 detectores y devuelve `ConsensusResult`. |
| `processRRData` | `arrhythmia-processor.ts` | Rechaza análisis si `!converged`. |

---

## Clases

| Clase | Archivo | Nota |
|---|---|---|
| `AboyDetector` | `aboyDetector.ts` | Estado de la estimación espectral por ventana. Sin estado global. |
| `MorphologyVerifier` | `morphology.ts` | Reusa los filtros ya existentes. |

**Ninguna hereda de `ElgendiPeakDetector` ni al revés.** La independencia de implementación es requisito para que el consenso signifique algo.

---

## Dependencias

**Ninguna.** Los tres detectores son DSP clásico. Aboy es de implementación published y sencilla (filtros + picos). No hay pesos, no hay inferencia, no hay caja negra.

**El generador sintético** se escribe a mano para los tests. `check:no-sim` vigila el pipeline, no los fixtures de test, y esos fixtures están en `__tests__/fixtures/` para que quede obvio que no se usan en producción.

---

## Pruebas

### El banco que cambia la conversación

| Archivo | Qué prueba |
|---|---|
| `syntheticSignal.test.ts` | Genera PPG con **latidos en posiciones conocidas** + ruido + artefactos. Mide precision, recall y F1 de los tres detectores y del consenso. **Si el consenso no supera al mejor detector individual, el diseño está mal y el test lo dice.** |
| `aboyDetector.test.ts` | Recupera la FC exacta en señal limpia a 60, 90 y 150 lpm. |
| `morphology.test.ts` | Un pulso real pasa; un pico de ruido simétrico NO. Una meseta NO. Una muesca dicrotica NO cuenta como latido. |
| `consensus.test.ts` | 3/3 → confianza alta. 1/3 solo → rechazado. Agreement cae si un detector va descaminado. **La confianza de 1 detector NO da confianza alta.** |

### Modificadas

| Archivo | Cambio |
|---|---|
| `PeakDetectionEnsemble.test.ts` | Verifica agreement real (no siempre 1). |
| `arrhythmia-processor.test.ts` | Con `converged=false`, no reporta arritmia. |

### Lo que no es unitario

**Nada del plan depende de la pantalla para ser correcto.** A diferencia de la fase óptica, aquí SÍ puedo verificar la exactitud contra verdad conocida sin dispositivo. Esa es la diferencia: la exposición necesita un ojo; la detección de latidos necesita aritmética.

---

## Orden de implementación

Cada paso deja `check:all` en verde.

### Paso 1 — El banco de verdad primero
`fixtures/syntheticPpg.ts` + `syntheticSignal.test.ts`, y medir **el estado ACTUAL** (Elgendi solo). Establece la línea base real contra la cual se mejora. Sin esto, cualquier "mejora" es opinión.

### Paso 2 — Aboy
`aboyDetector.ts` + tests. El detector que ganó el benchmark. Se mide su F1 contra la línea base.

### Paso 3 — Morfología
`morphology.ts` + tests. Filtra lo que no es pulso ANTES de contar.

### Paso 4 — Consenso
`consensus.ts` + tests. Fusión, agreement real, confianza no-circular. **Se verifica que el consenso supera al mejor individual.**

### Paso 5 — Cableado
`HeartBeatProcessor` consume el consenso. `arrhythmia-processor` gatea por convergencia. `PeakDetectionEnsemble` se reduce a orquestador.

### Paso 6 — Cierre
`check:all`, APK, y el número de F1 reportado con su línea base al lado.

**Orden justificado:** la verdad primero, para no optimizar a ciegas. Aboy antes que morfología porque aporta el detector que gana. Morfología antes que consenso porque filtrar basura antes de vote es mejor que descartarla después. Consenso al final porque necesita los tres detectores.

---

## Riesgos y honestidad

| Riesgo | Mitigación |
|---|---|
| **El consenso no supera al mejor detector individual.** | El test del Paso 4 lo mide y lo dice. Si falla, el diseño se revisa, no se maquilla. |
| **Aboy es más lento** (3 filtradas por ventana). | Goda et al. reportaron 57× más rápido que Aboy original. A 30 fps en un worker, hay margen de sobra. Se mide `elapsedMs` por detector. |
| **La morfología rechaza pulsos reales** (suavizados, de baja amplitud). | Los criterios son fisiológicos, no de brillo. Un pulso real SIEMPRE tiene subida más rápida que bajada. Se prueba con señal de amplitud baja. |
| **La arritmia se deja de detectar** al gatear por convergencia. | Es intencional: una arritmia detectada con detectores discrepando es un falso positivo. Se prefiere no señalar antes que señalar mal. La UI explica por qué. |
| **El generador sintético no se parece a la PPG real.** | Limitación real. Se acota con lo que sí se parece: banda cardíaca, Rise rápido + dicrotic notch, ruido de contacto. La validación final es en el dispositivo, no en el banco. |

### Lo que este plan NO promete

- Precisión de dispositivo médico. El banco mide exactitud algorítmica, no exactitud clínica.
- Detección de fibrilación auricular. El sistema señala "ritmo irregular", no diagnostica.
- Que un banco sintético sustituya la prueba en dedo humano. No la sustituye; acota el error antes de tocar el dispositivo.

---

## Referencias

- **Charlton PH, Kotzen K, Mejía-Mejía E, Aston PJ, Budidha K, Mant J, Pettit C, Behar JA, Kyriacou PA. Detecting beats in the photoplethysmogram: benchmarking open-source algorithms. Physiological Measurement 2022;43(8):085007.** 16 detectores, 8 conjuntos, ~20.000 h. Aboy gana; Elgendi no.
- **Goda MÁ, Charlton PH, Behar JA. Robust peak detection for photoplethysmography signal analysis (Aboy++). arXiv 2023;2307.10398 / CinC.** F1 85.5 % vs 80.99 %; 57× más rápido.
- **Elgendi M. Fast QRS detection with an optimized knowledge-based method. PLoS ONE 2013;8(9):e73557.** El algoritmo ya implementado: derivada, dos máximos móviles, umbral adaptativo, search-back.
- **Yin Z, Liu C, Xie C, et al. Identification of atrial fibrillation using heart rate variability: a meta-analysis. Front Cardiovasc Med 2025;12:1581683.** Sensibilidad/especificidad pooled de FA por variabilidad.
- **Hershkovitz O, et al. Pulse rate variability is not the same as heart rate variability. Front Physiol 2025.** PRV ≠ HRV por variabilidad del tiempo de tránsito del pulso.