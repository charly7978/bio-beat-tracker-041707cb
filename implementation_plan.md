# Implementation Plan — Reimplementación de la previsualización frontal (FSM + envolvente rAF + latencia por ventana + reloj inyectable)

> **Raíz:** `c:\Users\carlo.ROLITO\.antigravity-ide\Nueva carpeta\bio-beat-tracker-041707cb`
> **Base:** `600f1e3` (HEAD, `main`). La feature ya existe implementada y commiteada (`1616fa6` + `600f1e3`); por decisión del usuario (2026-10-10) este plan la **reimplementa con una arquitectura distinta**.
> **Nota:** el plan anterior de este archivo (onda 3D "recostada", base `dc3705e`) sigue recuperable con `git show HEAD:implementation_plan.md`.
> **Alcance:** exclusivamente la capa de retroalimentación de la pantalla frontal del modo gym/rPPG (geometría ampliada, animación de pulso, chip de latencia, seguimiento de pulso). **No** toca detección de latidos, pipeline DSP, ni el modo 2D/finger.

---

## Overview

**Objetivo medible (Fase 0):** la animación de pulso, el chip de latencia y la píldora de BPM de la pantalla frontal deben calcularse con una arquitectura desacoplada y auditable: (1) el ciclo de vida modelado como **máquina de estados finita pura** (reducer con grafo de transiciones) que hace inalcanzables los estados imposibles; (2) la **envolvente de animación** calculada una sola vez por frame de display en un **loop `requestAnimationFrame` propio que usa el timestamp de rAF**, con **cero estado de React por frame**; (3) la **latencia** medida como **ventana rolling** (mediana/p95 de los últimos N latidos) en lugar de una muestra única; (4) un **reloj inyectable** (`getMonotonicNow`) para pruebas deterministas.

**Criterios de éxito innegociables:** `npm run check:all` en verde; un test que espía `setState` prueba que la animación **no** provoca re-render por frame; un test prueba que la ventana de latencia tolera un frame perdido sin marcarse ALTA/CRÍTICA; un test exhaustivo del reducer prueba que ninguna secuencia de eventos produce un estado imposible; verificación visual en modo gym (móvil y escritorio) y modo finger sin regresión.

**Contexto y por qué (smells actuales, con evidencia):** hoy `Index.tsx` (líneas 809–891) calcula `frontPulse` en un `useMemo` de React atado a la cadencia de render (con un `eslint-disable` por cierres sobre refs y un workaround comentado de "latencia fantasma de ~33 ms del edge"); la latencia es **una muestra** rAF por latido; y el ciclo de vida vive disperso en refs booleanos dentro del componente gigante. Evidencia que respalda el cambio:
- **reactperf.dev — `requestAnimationFrame`:** *"For any visual animation, requestAnimationFrame is the right scheduler"*; el timestamp de rAF es *"more reliable than calling performance.now() inside the callback. It reflects the actual frame start"*; el reloj de render deriva 2–3 ms perceptibles. → El `useMemo` por render es el anti‑patrón; un loop rAF con su timestamp es la solución.
- **reactperf.dev — Animation Tier List:** la animación con *per‑frame logic* (envolvente, física) es **A‑tier**: loop rAF sobre propiedades `transform`/`opacity` (compositor). *"Never animate layout properties at 60fps"* (hoy el anillo usa `inset`, D‑tier). → Envolvente imperativa sobre `transform`/`opacity`, NO `box-shadow` (C‑tier) ni `inset` (D‑tier).
- **Kyle Shevlin — `useReducer` as FSM:** modelar el ciclo como `NEXT_STATE_GRAPH[state][event]` *elimina estados imposibles* y hace auditable cada transición. → FSM pura para el ciclo de vida.

**Enfoque:** conservar la matemática validada (curva de decaimiento, umbrales SQI≥30, rango fisiológico 30–220, atenuación por coherencia, mediana de RR, precedencia RR>Kalman) **sin cambios de comportamiento** —está testeada y es la frontera anti‑lectura‑falsa— y cambiar la **estructura y el modelo de conducción**: monolito `frontPreview.ts` → módulos cohesivos de una sola responsabilidad; `useMemo` → hook con loop rAF; muestra única de latencia → `LatencyWindow`; refs booleanos → FSM; `performance.now()` inline → reloj inyectable.

**Lo que NO hace:** no altera el pipeline DSP ni la detección; no simula datos (todo sale de telemetría real); no cambia el modo 2D/finger; no reescribe la matemática fisiológica validada.

---

## Types

### Nuevas (dominio de la retroalimentación frontal)

```ts
// src/lib/gym/frontClock.ts
/** Reloj inyectable: () => ms monotónicos. Permite tests deterministas. */
export type Clock = () => number;
/** Reloj del sistema (performance.now con respaldo Date.now, vía getMonotonicNow). */
export const systemClock: Clock;
```

```ts
// src/lib/gym/frontFeedbackMachine.ts
export type FrontFeedbackStatus = 'idle' | 'warming' | 'tracking' | 'lost';
export interface FrontFeedbackState {
  status: FrontFeedbackStatus;
  sinceMs: number;      // instante de entrada al estado (para timeouts)
  lastBeatMs: number;   // 0 si aún no hay
  bpm: number;          // 0 si desconocido
  lostReason?: string;  // motivo auditable al entrar en 'lost'
}
export type FrontFeedbackEvent =
  | { type: 'SESSION_START'; nowMs: number }
  | { type: 'SESSION_STOP';  nowMs: number }
  | { type: 'FACE_PRESENT';  nowMs: number }
  | { type: 'FACE_ABSENT';   nowMs: number }
  | { type: 'BEAT';          nowMs: number; bpm: number }
  | { type: 'SQI';           nowMs: number; value: number }
  | { type: 'MOTION';        nowMs: number; score: number }
  | { type: 'TICK';          nowMs: number };
/** Grafo de transiciones permitidas (patrón Shevlin: estados imposibles inalcanzables). */
export const NEXT_STATE_GRAPH: Record<
  FrontFeedbackStatus,
  Partial<Record<FrontFeedbackEvent['type'], FrontFeedbackStatus>>
>;
export const FRONT_WARMUP_TIMEOUT_MS = 6000;  // warming sin BEAT -> lost
export const FRONT_LOST_TO_IDLE_MS  = 2500;   // lost sin recuperación -> idle
```

```ts
// src/hooks/useFrontPreviewFeedback.ts
export interface FrontTelemetry {
  faceDetected: boolean;
  sqi: number;
  coherence?: number;
  coherenceWarm?: boolean;
  kalmanBpm?: number;
  beatMarker: number;           // 1 = pico REAL este publish (nivel, no edge)
}
export interface FrontPulseTarget {
  scaleEl: HTMLElement | null;  // óvalo: recibe transform scale por frame
  glowEl?:  HTMLElement | null; // capa de resplandor: recibe opacity por frame
  ringEl?:  HTMLElement | null; // anillo de latido: recibe transform scale + opacity
}
export interface FrontFeedbackSnapshot {
  lifecycle: FrontFeedbackState;
  bpm: FrontBpmDisplay | null;
  latencyChip: LatencyChip | null;
  trackedBpm: number;
  pulseBeatCount: number;
  beatSeq: number;
}
export interface UseFrontPreviewFeedbackInput {
  measurementMode: 'finger' | 'gym';
  isMonitoring: boolean;
  telemetry: FrontTelemetry;
  clock?: Clock;
}
```

```ts
// src/lib/gym/frontLatency.ts (ampliación)
export interface LatencyStats { median: number; p95: number; worst: number; count: number; }
```

### Movidas (sin cambio de forma; cambian de archivo, se re-exportan desde `frontPreview.ts`)
`FrontPreviewGeometry`, `SmartPulseInput`, `SmartPulseOutput`, `LatencyVerdict`, `LatencyChip`, `FrontBpmDisplay`, `PulseTrackResult`.

---

## Files

### Modificados

| Ruta | Cambio |
|---|---|
| `src/lib/gym/frontPreview.ts` | Pasa a ser **fachada**: conserva `resolveFrontPreviewGeometry` + constantes de geometría, `resolveFrontBpmDisplay`, `physiologicBpm`; **re-exporta** desde los nuevos módulos (`FrontPulseTracker`, `resolveSmartPulseAnim`, `measureFeedbackLatency`, `resolveLatencyVerdict`, `formatLatencyChip`, `LatencyWindow`, FSM, `Clock`). Superficie pública **inalterada** → `ppgCanvasRenderer.ts`, `CameraView.tsx`, `Index.tsx` y `frontPreview.test.ts` siguen compilando sin tocar sus imports. |
| `src/pages/Index.tsx` | **Elimina** el bloque 809–891 (refs/state/effects/useMemo de front preview) y las props inline de `<CameraView>` (1116–1129). Lo sustituye por `const front = useFrontPreviewFeedback({ measurementMode, isMonitoring: session.isMonitoring, telemetry })` con `telemetry` derivado de `gymStatus`/`lastSignal?.quality`/`router.beatMarker`. Pasa a `<CameraView>` las props de baja frecuencia del `snapshot` + `registerPulseTarget`. |
| `src/components/CameraView.tsx` | Deja de aplicar el pulso en el render (quita `transform`/`box-shadow`/anillo por JSX). Añade refs `scaleEl`/`glowEl`/`ringEl` y un `useEffect` que llama `registerPulseTarget`. El óvalo mantiene estilos estáticos (tamaño, borde, borderRadius). El anillo pasa a tamaño fijo animado por `transform: scale()` + `opacity` (compositor), no por `inset`. Props de baja frecuencia (`bpm`, `latencyChip`, `lifecycle`, `beatSeq`, `trackedBpm`, `pulseBeatCount`, `gymStatus`, `hideGuide`) se conservan. |

### Nuevos

| Ruta | Propósito |
|---|---|
| `src/lib/gym/frontClock.ts` | `Clock` + `systemClock` (getMonotonicNow). Reloj inyectable. |
| `src/lib/gym/frontPulseTracker.ts` | `FrontPulseTracker` + constantes RR/BPM (movidas de `frontPreview.ts`, sin cambio). |
| `src/lib/gym/frontPulseEnvelope.ts` | `resolveSmartPulseAnim` + `SmartPulseInput/Output` + `FRONT_PULSE_SQI_MIN` (movidas, sin cambio de comportamiento). |
| `src/lib/gym/frontLatency.ts` | `measureFeedbackLatency`, `resolveLatencyVerdict`, `formatLatencyChip`, presupuestos (movidos) + **nuevo** `LatencyWindow` y `resolveLatencyWindowChip`. |
| `src/lib/gym/frontFeedbackMachine.ts` | FSM pura: `FrontFeedbackState/Event`, `NEXT_STATE_GRAPH`, `frontFeedbackReducer`, timeouts. |
| `src/hooks/useFrontPreviewFeedback.ts` | Hook que orquesta tracker + ventana de latencia + FSM + **loop rAF** + `registerPulseTarget` + snapshot de baja frecuencia. |
| `src/lib/gym/__tests__/frontFeedbackMachine.test.ts` | Exhaustivo del reducer (toda transición, guards, estados imposibles). |
| `src/lib/gym/__tests__/frontLatency.test.ts` | `LatencyWindow` (mediana/p95 robustas a 1 outlier, vacío, reset) + `measureFeedbackLatency` bordes. |
| `src/lib/gym/__tests__/frontPulseEnvelope.test.ts` | Paridad de `resolveSmartPulseAnim` con los gates actuales + determinismo por reloj inyectado. |
| `src/hooks/__tests__/useFrontPreviewFeedback.test.ts` | Hook con rAF/reloj mock: cero setState por frame; edge BEAT alimenta tracker + ventana; `registerPulseTarget` recibe escrituras imperativas; snapshot throttled; reduced-motion; cleanup cancela rAF. |

### NO se modifican
`src/lib/ui/ppgCanvasRenderer.ts` (solo consume constantes de lente vía fachada), `src/lib/ui/ppg3dProjection.ts`, pipeline DSP, modo 2D/finger, `package.json`.

---

## Functions

### Modificadas / movidas (comportamiento idéntico; nueva ubicación)
- `resolveFrontPreviewGeometry(viewportW?, plotW?, plotH?)` — **queda** en `frontPreview.ts`. Sin cambios.
- `resolveFrontBpmDisplay(kalmanBpm, trackedBpm, acceptedBeats)` — **queda** en `frontPreview.ts`. Sin cambios.
- `FrontPulseTracker` — **movida** a `frontPulseTracker.ts`; re-export en fachada. Sin cambios.
- `resolveSmartPulseAnim(input)` — **movida** a `frontPulseEnvelope.ts`; re-export. Sin cambios (misma curva, mismos gates).
- `measureFeedbackLatency`, `resolveLatencyVerdict`, `formatLatencyChip` — **movidas** a `frontLatency.ts`; re-export. Sin cambios.

### Nuevas

| Función | Archivo | Propósito |
|---|---|---|
| `frontFeedbackReducer(state, event)` | `frontFeedbackMachine.ts` | Aplica `NEXT_STATE_GRAPH` con guards (BEAT→tracking solo si bpm∈30–220; SQI→lost si `<30`; TICK con timeouts). Transición no permitida devuelve el mismo estado. |
| `LatencyWindow.push/median/p95/worst/count/reset` | `frontLatency.ts` | Ventana rolling (capacidad 8) de latencias reales; mediana robusta y p95 del peor reciente. Ignora `<0`/no finitos. |
| `resolveLatencyWindowChip(window)` | `frontLatency.ts` | Chip con texto = mediana; veredicto escalado a CRÍTICA si `p95 > 200`. Envoltura sobre `formatLatencyChip`. |
| `useFrontPreviewFeedback(input)` | `useFrontPreviewFeedback.ts` | Hook dueño del loop rAF y del estado de retroalimentación (ver Classes/Hook). |

---

## Classes

### Modificadas (movidas, sin cambio de comportamiento)
- `FrontPulseTracker` — `frontPulseTracker.ts`. Igual API: `pushBeat`, `getTrackedBpm`, `getCount`, `getLastBeatMs`, `reset`.

### Nuevas

| Clase | Archivo | Métodos clave | Herencia |
|---|---|---|---|
| `LatencyWindow` | `frontLatency.ts` | `push(ms)`, `median()`, `p95()`, `worst()`, `count()`, `reset()` | — (usa `RingBuffer<number>` de `src/utils/RingBuffer.ts` si encaja; si no, buffer circular propio sin allocations en caliente) |

### Hook (no es clase, pero es la pieza arquitectónica central)
- **`useFrontPreviewFeedback`** (`src/hooks/useFrontPreviewFeedback.ts`):
  - Refs: `trackerRef`, `latencyRef`, `fsmRef`, `lastBeatMsRef`, `prevMarkerRef`, `telemetryRef` (se actualiza cada render), `targetRef`, `reducedRef`, `clock`.
  - Estado del reducer sobre `fsmRef`; el **loop rAF** lee `fsmRef.current` (no re-suscribe por frame).
  - **Loop rAF** (`frame(nowMs)`): lee `telemetryRef`; detecta edge BEAT (`beatMarker===1 && prev!==1` y gym+monitoring) → `tracker.pushBeat`, `latency.push(measureFeedbackLatency(lastBeatMs, nowMs))`, `beatSeq++`, `dispatch BEAT`. Calcula `envelope = resolveSmartPulseAnim({...nowMs})`. Si hay target y `envelope.shouldAnimate`: escribe `scaleEl.style.transform`, `glowEl.style.opacity`, `ringEl.style.transform/opacity`. Si no: restaura identidad/0. **Throttle** (≥250 ms) del `setState` del snapshot.
  - **Gate por ciclo de vida:** la envolvente solo se aplica si `status ∈ {warming, tracking}`; en `idle`/`lost` se fuerza apagado.
  - `registerTarget(t)`, listener `reducedMotion`, `clock` inyectable (default `systemClock`). Cleanup: `cancelAnimationFrame`.
  - **Cero estado de React por frame**: el snapshot solo cambia a baja frecuencia; la animación es imperativa.

---

## Dependencies

**Ninguna nueva.** Se reutiliza `RingBuffer` (`src/utils/RingBuffer.ts`) si su API encaja con `LatencyWindow`; en su defecto, buffer circular interno. Reloj: `getMonotonicNow` (`src/utils/physio.ts`). No se toca `package.json`. Se conserva la decisión del repo de Canvas 2D puro + funciones puras (sin Three.js). Verificar con `check:architecture` / `check:orphans` que `src/lib/gym/front*` y `src/hooks/useFrontPreviewFeedback.ts` respetan capas.

---

## Testing

### Nuevos
- **`frontFeedbackMachine.test.ts`**: cada transición del grafo; rechazo de estados imposibles (p. ej. `BEAT` con bpm=250 no lleva a tracking; `FACE_ABSENT` desde `idle` es no‑op); timeouts (`warming`→`lost` a los 6 s; `lost`→`idle` a los 2.5 s); `reset` por `SESSION_STOP`.
- **`frontLatency.test.ts`**: `LatencyWindow` con 1 outlier entre 8 (la mediana no se mueve, `p95` sí); ventana vacía (`median()===-1`); `reset`; `measureFeedbackLatency(-1/NaN/reloj invertido)`; paridad de `formatLatencyChip` (bordes 100/101, CRÍTICA >200, `MS ?`).
- **`frontPulseEnvelope.test.ts`**: paridad exacta con los asserts actuales de `resolveSmartPulseAnim` (reduced-motion→0, sin `lastBeatMs`→0, SQI<30 sin marcador→0, rango 30–220, decaimiento, coherencia ×0.55/0.8/1). Determinismo: mismo `nowMs` inyectado ⇒ misma salida.
- **`useFrontPreviewFeedback.test.ts`** (jsdom + rAF/`matchMedia` mock + reloj inyectado): (1) espía `setState`/re‑render → **no** se llama por frame durante la animación; (2) edge BEAT ⇒ `tracker.getCount()` y `latency.count()` incrementan; (3) `registerTarget({scaleEl,glowEl,ringEl})` recibe `style.transform/opacity` escritos por el loop; (4) snapshot (bpm/chip) se actualiza como máximo cada ~250 ms; (5) `reducedMotion=true` ⇒ sin escrituras imperativas; (6) unmount ⇒ `cancelAnimationFrame`.

### Regresiones que deben seguir verdes (`check:all`)
- `frontPreview.test.ts` (fachada intacta: imports y asserts sin cambios).
- `textMetricsCache.test.ts` (bloque D2), `renderBudget.test.ts`, `renderPacing.test.ts`.
- `check:no-sim`, `check:architecture`, `check:orphans`, `check:feedback`.

### Validación manual (obligatoria)
`npm run dev` → modo gym: el anillo late suave al ritmo cardíaco real (transform/opacity, sin `inset`); el chip de latencia muestra la mediana y tolera un frame perdido; la píldora de BPM prioriza RR>Kalman; reduced‑motion congela; ancho móvil sin recorte; **modo finger idéntico** al actual.

---

## Implementation Order

Cada paso deja `npm run check:all` en verde.

1. **Fachada + extracción pura (cero cambio de comportamiento).** Crear `frontClock.ts`, `frontPulseTracker.ts`, `frontPulseEnvelope.ts`, `frontLatency.ts`; mover el código desde `frontPreview.ts`; convertir `frontPreview.ts` en fachada re-export. Tests existentes pasan sin tocar imports.
2. **`LatencyWindow`** en `frontLatency.ts` + `frontLatency.test.ts` (nuevos) + `resolveLatencyWindowChip`. check:all.
3. **FSM** `frontFeedbackMachine.ts` + `frontFeedbackMachine.test.ts` (exhaustivo). Aún sin cablear. check:all.
4. **Hook** `useFrontPreviewFeedback.ts` con rAF/reloj inyectables + `registerPulseTarget` + snapshot throttled + gate por ciclo de vida. Unit‑test del hook. check:all.
5. **Cablear `Index.tsx`**: sustituir 809–891 y las props 1116–1129 por el hook; pasar `registerPulseTarget` y snapshot. check:all.
6. **Cablear `CameraView.tsx`**: refs `scaleEl/glowEl/ringEl`, registro imperativo, anillo por `transform`+`opacity`, quitar animación del render. check:all.
7. **Calibración y verificación final**: visual gym (móvil+escritorio), finger sin regresión, `check:all` completo.

**Orden justificado:** matemática pura antes que estado; estado (FSM/ventana) antes que el loop; el loop antes de cablear UI; la UI al final para poder verificar cada capa aislada.

---

## Riesgos y honestidad

| Riesgo | Mitigación |
|---|---|
| **Conflicto de estilos** entre la escritura imperativa (`transform`/`opacity` del hook) y el render de React del óvalo. | React **no** escribe `transform`/`opacity`/`box-shadow` del óvalo/anillo (se quitan del JSX); el hook es el único dueño de esas propiedades. Test del hook lo verifica. |
| **Tres loops rAF** (captura RVFC en `useFrameLoop`, render de canvas en `PPGSignalMeter`, front‑preview aquí). | El loop front‑preview solo corre en gym+monitoring, hace trabajo mínimo (2–3 writes de estilo) y se auto‑pausa con la pestaña oculta (beneficio de rAF). Si el presupuesto lo exige, se puede consolidar en un `onFrame(nowMs)` invocado por un loop existente (opción documentada, no elegida por ahora para preservar testeabilidad). |
| **Gate por ciclo de vida** (`idle`/`lost` apagan la envolvente) cambia sutilmente el comportamiento frente al modelo actual. | Es un refinamiento deliberado de "sin dato no hay promesa"; la matemática de la envolvente (`resolveSmartPulseAnim`) queda intacta y su test de paridad pasa. Verificado visualmente. |
| **`LatencyWindow` con `RingBuffer` ajeno**. Si la API de `RingBuffer` no encaja (p. ej. exige capacidad fija distinta), se implementa buffer circular interno sin allocations. |
| **Reglas de arquitectura/orphans** al añadir `src/lib/gym/front*` y el hook. | Todo export se consume (fachada + hook + tests). `check:architecture`/`check:orphans` en cada paso. |

### Lo que este plan NO promete
- No cambia la matemática fisiológica validada (curva, umbrales, rangos, mediana de RR): solo su estructura y su modelo de conducción.
- No simula datos ni maquilla lecturas; la latencia y el pulso salen de telemetría real.
- No toca el modo 2D/finger ni el pipeline DSP.

---

## Resumen de verificación al cierre
- `npm run check:all` en verde (tests existentes vía fachada + 4 archivos de test nuevos).
- Prueba de **cero re-render por frame** (espía de `setState`) y de **escrituras imperativas** sobre `transform`/`opacity`.
- Prueba de **ventana de latencia** robusta a un frame perdido.
- Prueba exhaustiva de la **FSM** (sin estados imposibles).
- Verificación visual en navegador: gym (móvil+escritorio) y finger.
