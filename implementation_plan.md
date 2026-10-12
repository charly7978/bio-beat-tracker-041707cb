# Implementation Plan

## Overview

Renovar por completo la experiencia visual y emocional de Bio-Beat-Tracker (la superficie de medición en canvas y todas las pantallas DOM) e integrar, dentro del monitor cardíaco 3D, una ventana de previsualización del dedo con volumen y profundidad real sobre la que fluyen las ondas cardíacas, todo ello anclado en un sistema de validación de posición robusto que elimina el falso positivo que hoy declara la posición "perfecta" cuando no lo es.

El plan se apoya en tres hallazgos de la investigación silenciosa:

1. **La solución al falso positivo ya existe y solo hay que conectarla.** `src/lib/finger/placementVerdict.ts` implementa `resolvePlacementVerdict`, `computeOcclusionScore` y `computeCoreCentroid` (seis ejes independientes: oclusión, centrado, saturación, subexposición, pulsatilidad-PI, periodicidad) con más de 30 tests verdes. El caso de regresión está documentado en el propio test: un móvil apoyado en una mesa, sin dedo, produce una escena estática, brillante y uniforme sobre la que el ensemble puntúa ~0.91 y la UI dice "PERFECTO". El pipeline (`PPGSignalProcessor.extractROI`) ya calcula todo lo que esas funciones necesitan (centroide normalizado `trackedCentroid`, `coverageRatio`, la rejilla de tiles RGB y el `grayBuffer` de luminancia), pero nada se conecta: la guía vigente (`design/phaseModel.ts`) solo mira saturación/exposición/PI/SQI. **El arreglo es cableado, no algoritmos nuevos.**

2. **La ventana 3D ya está a medio construir.** `drawFloorOpticalLens3D` (en `ppg3dProjection.ts`) ya proyecta el vídeo del dedo "acostado" en perspectiva pinhole real sobre el piso del monitor (clip elíptico, inclinación, scanlines, badge "POSICIONAR YEMA"), y la onda ya es un "muro" volumétrico sobre la misma grilla. La renovación evoluciona esa base; no empieza de cero.

3. **El stack de render es el correcto y se mantiene.** La investigación web (web.dev sobre WebGPU, documentación de MediaPipe Hand Landmarker y análisis de rendimiento de React-Three-Fiber) confirma: WebGPU sigue sin ser universal en móvil (requiere Android 12+/Chrome 121+/GPU Qualcomm-ARM); MediaPipe Hand Landmarker es pesado (WASM+GPU) e inadecuado aquí porque el dedo está pegado al lente, no al aire; R3F penaliza el rendimiento en móvil. **Decisión (ya documentada en el repo): Canvas 2D + matemática de proyección pinhole propia, sin Three.js/WebGL/WebGPU.** La literatura rPPG valida los ejes de presión de contacto (saturación = exceso, subexposición = falta) que el veredicto ya usa.

Alcance confirmado con el usuario: **renovación visual completa de toda la app (DOM + canvas)** con un sistema de diseño unificado, más la ventana 3D y la validación. El rediseño visual/emocional va primero; la corrección funcional se apoya sobre esa base. Este documento es el plan rector de todo el esfuerzo y sustituye al `implementation_plan.md` anterior (que trataba solo de la onda 3D recostada); el anterior sigue recuperable con `git show HEAD:implementation_plan.md`.

---

## Types

### Nuevas (capa de diseño emocional) — `src/design/careSystem.ts`

Sistema que traduce la intención médica/emocional a tokens concretos y verificables. No inventa: consume el estado real del pipeline.

```ts
/** Estado emocional que la UI comunica en cada momento. */
export type CareState =
  | 'WELCOME'   // M0: bienvenida serena, CTA dominante
  | 'GUIDE'     // M1: acompañando a la colocación (contención, no presión)
  | 'HOLD'      // M2: "mantén así", calma mientras estabiliza
  | 'ALIVE'     // M3: midiendo, latido visible, confianza
  | 'CARE'      // resultado/recuperación, tono cálido
  | 'SOOTHE';   // error/ausencia: sin alarmar, ofreciendo salida

/** Un "aliento" = ciclo de animación calmado (respiración guiada). */
export interface BreathRhythm { periodMs: number; amplitudePct: number; }

export interface CareSurface {
  state: CareState;
  /** Tinte de fondo (OKLCH L, C, hue) — deriva de tokens.colors. */
  wash: { l: number; c: number; hue: number };
  /** Ritmo de respiración de la superficie; null = estática (reduced-motion). */
  breath: BreathRhythm | null;
  /** Ritmo de acento del héroe (latido suave) al medir. */
  accentPulse: boolean;
  /** Copy de acompañamiento honesto (nunca promete lo que el pipeline no tiene). */
  reassurance: string;
}

/** Mapas puros CareState → superficie y CareState → micro-copy. */
export function resolveCareSurface(input: PhaseDescriptor): CareSurface;
export const CARE_COPY: Record<CareState, { title: string; sub: string }>;
```

### Modificadas — `src/lib/finger/placementVerdict.ts`

Sin cambio de forma de `PlacementMeasurements` ni del resolver. Se añaden dos campos de salida al `PlacementVerdict` para que la UI 3D pueda guiar sin recalcular:

```ts
export interface PlacementVerdict {
  verdict: 'OPTIMAL' | 'ALIGNING' | 'ABSENT';
  blocking: PlacementAxis | null;
  confidence: number;                 // 0..1
  headline: string;                   // instrucción direccional accionable
  /** NUEVO — vector de corrección normalizado [-1..1] para la flecha 3D. */
  guideVector: { dx: number; dy: number };
  /** NUEVO — sub-puntaje por eje (0..1) para anillos de la ventana 3D. */
  axisScores: Record<PlacementAxis, number>;
}
```

### Extendidas — `src/lib/ui/ppgCanvasRenderer.ts` (`PpgRenderState.diagnostics`)

```ts
// dentro de diagnostics:
placement?: {
  verdict: 'OPTIMAL' | 'ALIGNING' | 'ABSENT';
  headline: string;
  guideVector: { dx: number; dy: number };
  axisScores: Record<string, number>; // occlusion|centering|saturation|underexposure|pulsatility|periodicity
  blockingAxis: string | null;
};
```

Esta es la ÚNICA frontera entre el veredicto robusto y la UI. La UI nunca recomputa: consume `diagnostics.placement`.

---

## Files

### Nuevos

| Ruta | Propósito |
|---|---|
| `src/design/careSystem.ts` | Sistema de diseño emocional puro (`CareState`, `resolveCareSurface`, `CARE_COPY`, `BreathRhythm`). Traduce la fase real a superficie + copy de acompañamiento. Sin dependencias salvo tipos de `phaseModel`. |
| `src/design/__tests__/careSystem.test.ts` | Tests del mapa fase→CareState y copy (una sola aserción por estado; copy no vacío; reduced-motion ⇒ `breath: null`). |
| `src/lib/finger/placementVerdictBridge.ts` | Puente puro: `buildPlacementMeasurements(snapshot)` construye el `PlacementMeasurements` canónico desde las métricas reales del pipeline (usa `trackedCentroid`, `coverageRatio`, `saturationRatio`, `underexposureRatio`, `PI`, periodicidad, `roiRedCv`, luminancia de tiles para oclusión). Sin I/O, testeable. |
| `src/lib/finger/__tests__/placementVerdictBridge.test.ts` | Verifica que el puente produce el `PlacementMeasurements` correcto y que la escena estática brillante sin dedo sigue dando ABSENT end-to-end. |
| `src/lib/ui/__tests__/fingerPreview3d.test.ts` | Tests de la matemática de la ventana 3D (proyección de la guía, radios de anillos por eje, posición de la flecha). Smoke de dibujo con ctx stub. |

### Modificados

| Ruta | Cambio |
|---|---|
| `src/lib/finger/placementVerdict.ts` | Añadir `guideVector` y `axisScores` a la salida del resolver (campos derivados de los ejes ya calculados; no cambia la lógica de decisión ni los tests existentes). |
| `src/lib/finger/placementVerdictBridge.ts` | (nuevo) Construye medidas canónicas y llama `resolvePlacementVerdict`. |
| `src/modules/signal-processing/PPGSignalProcessor.ts` | En `buildFingerDiagnostics` (o justo tras `extractROI`), invocar el puente con las métricas reales y adjuntar `diagnostics.placement`. Consumir `computeOcclusionScore`/`computeCoreCentroid` sobre el `grayBuffer` y la rejilla de tiles ya existentes. Sin nuevo cómputo pesado: se reutilizan datos del frame. |
| `src/lib/ui/ppgCanvasRenderer.ts` | (1) `PpgRenderState.diagnostics.placement` ya tipado. (2) `drawFloorOpticalLens3D` delega el layout en `fingerPreview3d.ts` y pinta anillos/guía desde `diagnostics.placement`. (3) Renovación visual del resto de secciones (ver abajo) consumiendo `careSystem` y `tokens`. (4) El badge "POSICIONAR YEMA"/"PERFECTO" se sustituye por el `headline` del veredicto (adiós al falso positivo). |
| `src/lib/ui/ppg3dProjection.ts` | Extraer de `drawFloorOpticalLens3D` un layout puro reutilizable (cx/cy/rx/ry/innerRx/innerRy/tiltRatio) hacia `fingerPreview3d.ts`; el dibujo lo consume. Añadir hook para que la onda fluya "sobre" la ventana (orden de capas ya correcto; solo exponer el punto de apoyo). |
| `src/lib/ui/fingerPreview3d.ts` | (nuevo) Geometría pura de la ventana 3D: `layoutFingerPreview(proj, plot)`, `guideArrow(verdict)`, `axisRings(axisScores)`. Sin canvas; testeable. |
| `src/design/phaseModel.ts` | `resolveGuidance` consume `diagnostics.placement` cuando existe (prioridad al eje bloqueante) en lugar de solo saturación/exposición. El veredicto robusto pasa a ser la fuente de la guía. |
| `src/components/PPGSignalMeter.tsx` | Cablear `diagnostics.placement` (ya viaja en `p.diagnostics`). Aplicar `CareSurface` al fondo/CTA/copy del monitor. |
| `src/pages/Index.tsx` (y pantallas DOM asociadas) | Renovación visual/emocional: fondos con `wash`, respiración guiada en idle/colocación, tipografía y color de `tokens`, micro-copy de `CARE_COPY`. Reducido: sin respiración. |
| `src/design/tokens.ts` | Extender la paleta con los tintes `wash` por estado (OKLCH ya soportado) y tokens de la ventana 3D. Sin romper el piso tipográfico de 11 px ni los contrastes AA verificados. |

### NO se modifican

- **Pipeline de detección de latidos / buffer / filtros** (`detectors`, `BandpassFilter`, `tileFusion`): el falso positivo es de *presentación y veredicto*, no de muestras.
- **Modo 2D clínico** (`drawECGGrid`, erase-ahead, phosphor): intacto; la renovación es de acabado, no de lógica de trazo.
- **`src/store/ppg3dSettings.ts`**, **`ActionButtons`**: el toggle 3D ya existe y persiste; no se toca su API.

---

## Functions

### Nuevas

| Función | Firma | Archivo | Propósito |
|---|---|---|---|
| `resolveCareSurface` | `(input: PhaseDescriptor) => CareSurface` | `src/design/careSystem.ts` | Mapea fase real → estado emocional + superficie (wash/breath/accent) + copy. Pura. |
| `buildPlacementMeasurements` | `(s: PlacementSnapshot) => PlacementMeasurements` | `src/lib/finger/placementVerdictBridge.ts` | Construye las medidas canónicas desde métricas reales; llama `computeOcclusionScore`/`computeCoreCentroid` con los datos del frame. Pura. |
| `layoutFingerPreview` | `(proj: Projector, plot: Rect) => PreviewLayout` | `src/lib/ui/fingerPreview3d.ts` | Calcula cx/cy/rx/ry/innerRx/innerRy/tiltRatio en perspectiva pinhole (extraído de `drawFloorOpticalLens3D`). Pura. |
| `guideArrow` | `(verdict: PlacementVerdict) => ArrowGeom` | `src/lib/ui/fingerPreview3d.ts` | Convierte `guideVector` en geometría de flecha 3D sobre la ventana. Pura. |
| `axisRings` | `(axisScores: Record<PlacementAxis, number>) => RingGeom[]` | `src/lib/ui/fingerPreview3d.ts` | Un anillo concéntrico por eje con grosor ∝ sub-puntaje. Pura. |

### Modificadas

| Función | Archivo | Cambio |
|---|---|---|
| `resolvePlacementVerdict` | `src/lib/finger/placementVerdict.ts` | Añade `guideVector` y `axisScores` a la salida (derivados de ejes ya computados; decisión intacta). |
| `buildFingerDiagnostics` | `src/modules/signal-processing/PPGSignalProcessor.ts` | Invoca el puente y adjunta `diagnostics.placement`. Reutiliza `grayBuffer`/tiles del frame. |
| `resolveGuidance` | `src/design/phaseModel.ts` | Cuando `diagnostics.placement` existe, guía por el eje bloqueante (más el `headline`); mantiene el resto de umbrales como respaldo. |
| `drawFloorOpticalLens3D` | `src/lib/ui/ppg3dProjection.ts` (movida a `ppgCanvasRenderer` en uso) | Consume `layoutFingerPreview` y pinta anillos/flecha/guía desde `diagnostics.placement`; sustituye el badge binario por el `headline`. |
| Secciones de `drawSignal`, `drawHeader`, `drawMetricsBar`, `drawFooter` | `src/lib/ui/ppgCanvasRenderer.ts` | Renovación visual: lavado de fondo por `CareSurface`, tipografía `tokens`, transición de fases suave. Sin cambiar la lógica de datos. |

### Eliminadas

| Símbolo | Archivo | Migración |
|---|---|---|
| Badge binario "PERFECTO" | `ppg3dProjection.ts` | Reemplazado por `diagnostics.placement.headline` (veredicto real). |

---

## Classes

**Ninguna.** Toda la capa de presentación (canvas 3D, careSystem, puente de veredicto) es funcional pura, coherente con la convención del proyecto (`ppg3dProjection.ts`, `phaseModel.ts`, `placementVerdict.ts`). No se introduce ni se altera ninguna jerarquía de clases.

---

## Dependencies

**Ninguna nueva.** Se confirma la decisión arquitectónica ya documentada en el repo: Canvas 2D con matemática de proyección pinhole propia. La investigación web descarta añadir Three.js/React-Three-Fiber (penalización de rendimiento en móvil) y WebGPU (soporte móvil aún no universal: Android 12+/Chrome 121+/GPU Qualcomm-ARM). MediaPipe Hand Landmarker se descarta como detector de posición: es pesado y el dedo está pegado al lente, no al aire; la posición honesta ya la da `trackedCentroid`/tiles. No se toca `package.json`.

---

## Testing

### Nuevos

- `src/design/__tests__/careSystem.test.ts` — cada fase mapea a un `CareState` esperado; `CARE_COPY` no vacío; reduced-motion ⇒ `breath: null`; `resolveCareSurface` es pura (misma entrada, misma salida).
- `src/lib/finger/__tests__/placementVerdictBridge.test.ts` — el puente construye `PlacementMeasurements` correcto; **regresión clave**: la escena estática brillante sin dedo (móvil en mesa) produce `ABSENT` end-to-end; dedo bien colocado produce `OPTIMAL`.
- `src/lib/ui/__tests__/fingerPreview3d.test.ts` — matemática de `layoutFingerPreview` (perspectiva 1/z, radios acotados), `guideArrow` (dirección coherente con `guideVector`), `axisRings` (un anillo por eje, grosor acotado). Smoke de `drawFloorOpticalLens3D` con ctx stub (sin canvas real).

### Existentes que deben seguir verdes (`npm run check:all`)

| Archivo | Qué vigila |
|---|---|
| `src/lib/finger/__tests__/placementVerdict.test.ts` | El resolver no rompe su contrato al añadir campos (veredicto/blocking/confidence intactos). |
| `src/design/__tests__/phaseModel.test.ts` | La guía sigue traduciendo telemetría; la nueva rama `placement` no rompe los umbrales actuales. |
| `src/lib/ui/compositor/__tests__/textMetricsCache.test.ts` (D2) | Sin fuentes <11 px; `TYPE` respetado en el rediseño. |
| `src/lib/ui/__tests__/visualFeedback.test.ts`, `renderBudget.test.ts`, `renderPacing.test.ts` | La renovación visual no añade secciones de render ni rompe presupuestos. |
| `scripts/check-no-simulation.mjs`, `check-architecture.mjs`, `check-orphan-imports.mjs` | Sin datos simulados; capas e imports respetados. |

### Validación manual (obligatoria)

`npm run dev` → toggle 3D ON:
- Sin dedo en mesa iluminada: **NO** aparece "perfecto"; aparece guía direccional honesta (`headline`).
- Dedo centrado y con pulso: la ventana muestra OPTIMAL con anillos completos.
- Dedo descentrado: flecha 3D apunta en la dirección correcta; anillo de centrado adelgazado.
- Fases M0→M3: lavado de fondo y respiración coherentes; reduced-motion congela la respiración pero mantiene la guía.

---

## Implementation Order

Cada paso deja `npm run check:all` en verde.

1. **Sistema de diseño emocional.** `careSystem.ts` + tests + extensión de `tokens.ts` con los tintes `wash`. Base visual/emocional primero: todo lo demás la consume.
2. **Puente de veredicto (el arreglo funcional).** `placementVerdictBridge.ts` + campos `guideVector`/`axisScores` en el resolver + tests de regresión del falso positivo. *La corrección crítica antes que el acabado.*
3. **Cableado del pipeline.** `PPGSignalProcessor.buildFingerDiagnostics` adjunta `diagnostics.placement`; `phaseModel.resolveGuidance` lo consume. El falso positivo deja de llegar a ninguna superficie.
4. **Geometría 3D de la ventana.** `fingerPreview3d.ts` (`layoutFingerPreview`, `guideArrow`, `axisRings`) + tests. Extraer el layout de `drawFloorOpticalLens3D` sin cambiar su dibujo aún.
5. **Integración 3D + guía en vivo.** `drawFloorOpticalLens3D` pinta anillos/flecha y sustituye el badge por `headline`. Verificar que la onda fluye sobre la ventana (orden de capas).
6. **Renovación visual de superficies.** Aplicar `CareSurface` en canvas (`PPGSignalMeter`, secciones del renderer) y DOM (`Index.tsx` y pantallas). Reducido: sin respiración.
7. **Calibración y cierre.** Ajuste fino de `wash`/tintes en navegador; `npm run check:all` completo (lint + typecheck + orphans + architecture + feedback + no-sim + tests + build + no-sim:dist); verificación visual final 2D/3D y del falso positivo corregido.

**Orden justificado:** el sistema emocional y el arreglo del falso positivo son la base (emocional y funcional) sobre la que se apoya todo lo demás; la geometría 3D llega cuando ya existe un veredicto que guiar; el acabado visual se aplica al final sobre una base estable y verificada.

---

## Lo que este plan NO promete

- No toca el pipeline de detección ni la señal medida: la onda dibujada sigue siendo la señal real, muestra por muestra.
- No simula ni suaviza datos de salud; solo traduce telemetría real a presentación.
- No añade dependencias de 3D pesadas (decisión de arquitectura ya tomada).
- No cambia el modo 2D clínico salvo en acabado visual, no en lógica de trazo.
