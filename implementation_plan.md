# Implementation Plan — Guía de colocación con visión on-device (mano + rostro) + monitor cardíaco 60 fps

> **Fecha:** 2026-10-11
> **Estado:** APROBADO para implementación (Act mode). Sustituye al plan 3D anterior, archivado en `docs/plans/2026-10-08-onda-recostada-3d.md`.
> **Modo de trabajo:** `research-first-software-engineering`. Hallazgos verificados contra el código real y contra el paquete instalado; las afirmaciones no verificables hoy quedan marcadas como tales.

---

## Fase 0 — Objetivo medible (innegociable)

1. **Colocación:** el usuario coloca el dedo (cámara trasera) o el rostro (frontal) en **≤ 3 s**, con guía derivada de **geometría real** de mano/cara (landmarks on-device), no de heurísticas de color.
2. **Rendimiento:** el monitor sostiene **≥ 58 fps efectivos** con la sección de trazado dentro de presupuesto (`renderBudget.overBudget()` sin secciones del hot path) en hardware capaz.
3. **Honestidad (invariante duro):** ninguna lectura se publica sin evidencia de señal. La geometría ML **nunca** valida una lectura por sí sola; solo puede **retrasar** un veredicto favorable.
4. **Anti-duplicación:** cero código reemplazado sobrevive. `check-orphans`, `check-architecture` y `check:no-sim` en verde.

**Lo que este plan NO hace:** no toca detectores de picos, ensemble, SQI, `VitalSignsProcessor` ni calibración; no genera señales ni overlays decorativos sin evidencia; no introduce dependencia de red en runtime; no crea un segundo pipeline de cámara.

---

## Hallazgos verificados (Fase 1)

### A. Correcciones al plan base (el plan original describía un repo que no coincide)

| Afirmación del plan base | Realidad verificada en código | Consecuencia |
|---|---|---|
| `PPGSignalMeter` debe unificar a `{ alpha: false, desynchronized: true }` | **`alpha: false` YA está** (`recomputeLayout` y el fallback del loop). Falta **solo** `desynchronized: true`. | El trabajo es una propiedad añadida, no una unificación. |
| `ppgCanvasRenderer` necesita caché offscreen de grilla/ECG | **Ya existe**: `gridCacheCanvas` (clave `${w}_${h}_${dpr}`) y `_bgCache` (clave `${W}x${H}`). | Tarea **ya hecha**; se retira del alcance. |
| `PPGSignalProcessor` importa `fingerPlacementProfile` (líneas 42–47) | `fingerPlacementProfile` es importado por **`src/lib/finger/fingerSceneClassifier.ts:9`** (`passesUnifiedFingerAcquire`); además `PPGSignalProcessor.ts:46` importa del mismo módulo. | Borrar `fingerPlacementProfile.ts` obliga a migrar `fingerSceneClassifier.ts` y su test. |
| Retícula oval gym ~líneas 966–1036 | Es **JSX inline** (220×280, `dashed`, `borderRadius 110px`) con bloque "ROI rPPG" y pill de estado; gobernada por la prop **`faceDetected`** que `Index` pasa desde el worker. | Sustituir por `<VisionOverlay>` **y** reconectar `faceDetected` = `present AND señal`. |
| Worker PPG: añadir `case setVisionHint/setVisionRoiSeed` | El worker ya tiene `setGymReferenceBpm` como molde exacto. | Menos riesgo; hay plantilla. |
| `useFrameLoop` debe exponer `lastTimestampMs` | Ya descarta duplicados (`lastFrameTsRef`) y garantiza monotonicidad estricta. | El timestamp ya existe: hay que **leerlo**, no crearlo. |
| `selectRoi(seed?)` / `observeContact(hint?)` | Firmas reales: `selectRoi(tiles, out, smooth = 0.35)`; `observeContact(state, dcLevel, acAmplitude, saturationRatio)` + `updateContact(state, ev)`. | Se respetan las firmas reales. |
| `renderBudget`: añadir sección `vision` | `RENDER_SECTIONS` es union congelado + array + mapa `BUDGET_MS`. | Toca tres puntos, no uno. |

### B. Hechos del paquete instalado (`@mediapipe/tasks-vision@1.1.0`, pin exacto)

- Versión real publicada: **1.1.0** (el plan base asumía `0.10.x`).
- `FilesetResolver.forVisionTasks(basePath?: string, useModule?: boolean): Promise<WasmFileset>`.
- `WasmFileset { wasmLoaderPath, wasmBinaryPath, assetLoaderPath?, assetBinaryPath? }`.
- `BaseOptions { modelAssetPath?, modelAssetBuffer?, delegate?: "CPU" | "GPU" }`.
- `HandLandmarkerResult { landmarks: NormalizedLandmark[][]; worldLandmarks: Landmark[][]; handednesses: Category[][] (deprecado); handedness: Category[][] }`.
- `HandLandmarkerOptions { numHands?, minHandDetectionConfidence?, minHandPresenceConfidence?, minTrackingConfidence? }` (extiende `VisionTaskOptions` → `runningMode`, `canvas`).
- `FaceDetector.detectForVideo(...) : DetectionResult` (= `FaceDetectorResult`), con `DetectionResult { detections: Detection[] }`.
- `Detection { categories: Category[]; boundingBox?: BoundingBox; keypoints: NormalizedKeypoint[] }` — **la boundingBox está en PÍXELES** (`originX/originY/width/height/angle`), no normalizada. El plan base la asumía normalizada: hay que normalizar por `videoWidth/videoHeight`.
- `NormalizedKeypoint { x, y, label?, score? }` (2D normalizado). `NormalizedLandmark { x, y, z, visibility, presence? }` (z: menor = más cerca).
- `Category { score, index, categoryName, displayName }`.
- Ambos `detectForVideo(ImageSource, timestamp, imageProcessingOptions?)` son **síncronos**.

### C. Activos vendorizados (offline, con hash)

| Activo | Bytes | SHA-256 |
|---|---|---|
| `public/models/hand_landmarker.task` | 7 819 105 | `FBC2A30080C3C557093B5DDFC334698132EB341044CCEE322CCF8BCF3607CDE1` |
| `public/models/blaze_face_short_range.tflite` | 229 746 | `B4578F35940BF5A1A655214A1CCE5CAB13EBA73C1297CD78E1A04C2380B0152F` |
| `public/wasm/vision_wasm_internal.js` | 335 393 | `7C652617B5BEF832F42878CE8C5F752B0724BCA6054E4BC1013A37D4B1949723` |
| `public/wasm/vision_wasm_internal.wasm` | 12 997 248 | `782EDA3EC1F414FDB4F1D66A8B59093EB4D5AB437E06117796ABF05962D68EEF` |
| `public/wasm/vision_wasm_module_internal.js` | 335 431 | `70EFF3956521B7DE058D7173A4935C95E4A223C26EA624B9F5A936D3A043DCB0` |
| `public/wasm/vision_wasm_module_internal.wasm` | 12 997 272 | `EE03B14A878E6C3C053A1BFA62E166DC45244BE54DC0BBE61C578F710B771F6A` |
| `public/wasm/vision_wasm_nosimd_internal.js` | 335 196 | `510FC70A170EB8B46767A7ABAB2AF89A7A8341FA5B3EBFB8A5DE41A79B7FA9DF` |
| `public/wasm/vision_wasm_nosimd_internal.wasm` | 12 168 316 | `B802041D105876865D6A0806F2FF7C4419A7F1B80BC01340FE36E759C2030011` |

### D. Prácticas avanzadas adoptadas (además de MediaPipe)

1. **One Euro Filter** (Casiez, Roussel & Vogel, CHI 2012) para landmarks, en lugar de EMA plano: adapta la frecuencia de corte a la velocidad (menos latencia al moverse, más suavizado en reposo).
2. **Gating por IoU + ROI predictivo**: una detección que no solapa con la anterior se rechaza salvo re-enganche; entre inferencias el ROI extrapola con la velocidad del landmark (la guía no va a tirones a 6–10 Hz).
3. **Pose de cabeza (yaw/pitch/roll) desde 6 keypoints** → guía de frontalidad y **ponderación de la ROI rPPG por frontalidad**.
4. **Fusión de evidencia log-odds** con regla de asimetría demostrable: la geometría es un *prior* acotado que solo puede *retrasar* OPTIMAL (nunca adelantarlo). Se fija con test de propiedad.
5. **Predicción conforme** para el intervalo de confianza de HR (cobertura calibrada sobre residuos de la sesión).
6. **Separación de capas de canvas** (estática vs dinámica) + **caché de gradientes**: el mayor salto real de fps (el chrome se redibuja hoy entero cada frame).
7. **Guardarraíles nuevos**: prohibición programática de `shadowBlur`/`create*Gradient` en el hot path; prohibición de `getImageData` en el canvas de presentación; tests de propiedad; golden test de la capa estática.
---

## Types

### 1. Tipos canónicos de visión — `src/lib/vision/visionTypes.ts` (nuevo)

```ts
export type VisionDelegate = 'GPU' | 'CPU';
export type VisionStatus = 'UNLOADED' | 'LOADING' | 'READY' | 'DEGRADED' | 'DISABLED';

export type VisionDegradationReason =
  | 'NO_WEBGL'
  | 'MODEL_LOAD_FAIL'
  | 'CONTEXT_LOST'
  | 'PERF_BUDGET'
  | 'OFFLINE_MISSING_ASSET';

export interface VisionDegradation {
  reason: VisionDegradationReason;
  detail: string;
}

/** Punto normalizado [0,1] del frame. `z` con la semántica de MediaPipe (menor = más cerca). */
export interface NormalizedPoint {
  x: number;
  y: number;
  z: number;
}

export interface HandVisionFrame {
  present: boolean;
  handedness: 'Left' | 'Right' | 'Unknown';
  handednessScore: number;
  /** 21 puntos, orden MediaPipe: 0 = wrist … 4 = thumb_tip … 20 = pinky_tip. */
  landmarks: readonly NormalizedPoint[];
  /** Escala de worldLandmarks: proxy adimensional de distancia. */
  worldScale: number;
  detectionConfidence: number;
  trackingConfidence: number;
  /** true si el frame es extrapolación entre inferencias (no inferencia nueva). */
  predicted: boolean;
  timestampMs: number;
}

export interface FaceVisionFrame {
  present: boolean;
  score: number;
  /** Bounding box NORMALIZADA [0,1] (el paquete la entrega en píxeles). */
  box: { x: number; y: number; w: number; h: number };
  /** 6 keypoints BlazeFace: 0=right_eye,1=left_eye,2=nose_tip,3=mouth,4=right_ear,5=left_ear. */
  keypoints: readonly NormalizedPoint[];
  pose: HeadPose;
  predicted: boolean;
  timestampMs: number;
}

export interface HeadPose {
  /** Grados; 0 = frontal. */
  yaw: number;
  pitch: number;
  roll: number;
  /** 0..1, 1 = pose estimada con alta confianza. */
  confidence: number;
}

export interface FingerGeometryScore {
  coverage: number;
  centering: number;
  spread: number;
  stability: number;
  pulpFacing: number;
  overall: number;
}

export interface FaceGeometryScore {
  boxFill: number;
  frontality: number;
  stability: number;
  eyeOpenness: number;
  overall: number;
}

export interface VisionRoiSeed {
  kind: 'finger' | 'face-forehead' | 'face-cheeks';
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  confidence: number;
  timestampMs: number;
}

/** Evidencia débil conjuntiva. NUNCA un veredicto por sí sola. */
export interface VisionContactHint {
  geometryOverall: number;
  status: VisionStatus;
  timestampMs: number;
}

/** Resultado de la fusión de evidencia (auditable, no opaco). */
export interface VisionEvidenceResult {
  /** Log-odds posterior. */
  posterior: number;
  /** ¿La evidencia permite declarar contacto óptimo? */
  decided: boolean;
  reason: 'GEOMETRY_ONLY' | 'SIGNAL_ONLY' | 'BOTH' | 'INSUFFICIENT';
}

/** Intervalo de confianza conforme del HR. */
export interface HrInterval {
  low: number;
  high: number;
  /** Cobertura empírica objetivo (p. ej. 0.9). */
  coverage: number;
  /** Muestras de calibración usadas. 0 = intervalo no calibrado (no mostrar). */
  calibrated: number;
}
```

### 2. Umbrales canónicos — `src/config/vitalThresholds.ts` (extender `OPTICS`)

```ts
OPTICS: {
  // … existente …
  VISION: {
    HAND: {
      MIN_DETECTION: 0.5, MIN_PRESENCE: 0.5, MIN_TRACKING: 0.5,
      INFER_INTERVAL_MS: 100, MAX_HANDS: 1,
      COVERAGE_OK: 0.18, CENTER_OK: 0.75, STABILITY_OK: 0.6, PULP_OK: 0.55,
      OVERALL_GUIDE_OK: 0.65,
      IOU_REJECT: 0.25,        // IoU mínimo con la detección previa
      REACQUIRE_FRAMES: 5,     // frames de re-enganche tras rechazo
    },
    FACE: {
      MIN_DETECTION: 0.5, MIN_SUPPRESSION: 0.3, INFER_INTERVAL_MS: 150,
      FILL_OK: 0.22, FRONTALITY_OK: 0.7, STABILITY_OK: 0.6,
      OVERALL_GUIDE_OK: 0.65,
      IOU_REJECT: 0.20, REACQUIRE_FRAMES: 4,
    },
    /** One Euro: valores base; el ROI los usa con dt real. */
    ONE_EURO: { MIN_CUTOFF: 1.0, BETA: 0.007, D_CUTOFF: 1.0 },
    /** Fusión de evidencia. */
    EVIDENCE: {
      /** Peso máximo del prior geométrico, en log-odds. */
      GEOMETRY_PRIOR_MAX: 0.6,
      /** Frames extra exigidos cuando la geometría no llega al umbral. */
      EXTRA_STABLE_FRAMES: 8,
      GEOMETRY_FLOOR: 0.5,
    },
    /** Predictor conforme de HR. */
    CONFORMAL: { MIN_SAMPLES: 12, COVERAGE: 0.9, MAX_INTERVAL_BPM: 25 },
    /** Presupuesto de tiempo por inferencia (ms). Si se excede, se marca DEGRADED. */
    INFER_BUDGET_MS: 12,
  },
}
```

### 3. Sin cambios de forma en tipos clínicos

`ProcessedSignal`, `ContactVerdict`, `CoachingResult`, `RoiSelection`, `PpgRenderState` **no cambian de forma**. `ProcessedSignal.diagnostics` recibe campos **opcionales** (`visionStatus?`, `visionGeometryOverall?`), degradables a `undefined`.

---

## Files

### Nuevos

| Ruta | Propósito |
|---|---|
| `src/lib/vision/visionTypes.ts` | Tipos canónicos (única definición). |
| `src/lib/vision/visionLoader.ts` | Singleton: `FilesetResolver` + `HandLandmarker`/`FaceDetector` perezosos, GPU→CPU, estado `VisionStatus`, verificación de assets. |
| `src/lib/vision/oneEuroFilter.ts` | Filtro 1€ n-dimensional, zero-alloc. |
| `src/lib/vision/landmarkTracker.ts` | Gating IoU + ROI predictivo + puente One Euro (base común mano/rostro). |
| `src/lib/vision/handTracker.ts` | Adaptador mano: throttle 100 ms, `detectForVideo`, 1€, emite `HandVisionFrame`. |
| `src/lib/vision/faceTracker.ts` | Adaptador rostro: throttle 150 ms, normalización de bbox, pose, ROI frente/pómulos. |
| `src/lib/vision/fingerGeometry.ts` | Geometría pura de mano. |
| `src/lib/vision/faceGeometry.ts` | Geometría pura de rostro + pose. |
| `src/lib/vision/visionEvidence.ts` | Fusión log-odds + regla de asimetría. |
| `src/lib/vision/guidanceMapper.ts` | Geometría → vocabulario existente; nunca `ContactVerdict` nuevo. |
| `src/components/VisionOverlay.tsx` | Única capa visual de guía (canvas propio). |
| `src/lib/measurement/conformalHr.ts` | Intervalo conforme de HR. |
| `src/lib/ui/gradientCache.ts` | Caché de gradientes por clave de layout. |
| `src/lib/vision/__tests__/*` | Suites de geometría, evidencia, loader, 1€. |
| `docs/vision-guidance.md` | Procedencia de modelos/WASM, hashes, política de degradación. |
| `docs/adr/*.md` | Decisiones con fuentes. |

### Modificados

| Archivo | Cambio |
|---|---|
| `src/components/CameraView.tsx` | Trackers por modo; handle ampliado (`getVisionStatus`, `getLastHandFrame`, `getLastFaceFrame`); sustituir la retícula gym por `<VisionOverlay>`; reset en cambio de cámara/modo. |
| `src/pages/Index.tsx` | Pasar `present AND señal` a `faceDetected`; alimentar `setVisionHint`/`setVisionRoiSeed`. |
| `src/components/PPGSignalMeter.tsx` | `desynchronized: true`; sección `vision` en el budget. |
| `src/lib/ui/ppgCanvasRenderer.ts` | Separación de capas estática/dinámica + caché de gradientes (sin cambio de paleta ni fiduciales). |
| `src/modules/signal-processing/PPGSignalProcessor.ts` | `setVisionHint`/`setVisionRoiSeed`; `selectRoi` con seed; `observeContact` con hint; **eliminar** imports de `fingerPlacementProfile` y `GymFaceTracker`. |
| `src/lib/finger/fingerSceneClassifier.ts` | Migrar `passesUnifiedFingerAcquire` al nuevo módulo de geometría. |
| `src/hooks/useSignalProcessor.ts` | Passthroughs `setVisionHint`/`setVisionRoiSeed`. |
| `src/workers/ppgSignal.worker.ts` | `case setVisionHint`/`setVisionRoiSeed` (molde `setGymReferenceBpm`). |
| `src/hooks/useFrameLoop.ts` | Exponer el timestamp monotónico vigente. |
| `src/lib/optics/roiSelector.ts` | `selectRoi(tiles, out, smooth?, seed?)`. |
| `src/lib/optics/contactModel.ts` | `observeContact(..., hintGeometry?)`; `updateContact` acepta el hint. |
| `src/config/vitalThresholds.ts` | Bloque `OPTICS.VISION`. |
| `scripts/check-architecture.mjs` | `REQUIRED_FILES` de visión; prohibición de `shadowBlur`/`create*Gradient` en hot path; prohibición de `getImageData` en el canvas de presentación. |
| `docs/ARCHITECTURE.md`, `docs/dependency-audit.md`, `.licenses/` | Documentación y licencia Apache-2.0. |

### Eliminados (con migración)

| Ruta | Destino |
|---|---|
| `src/lib/finger/fingerPlacementProfile.ts` | `fingerGeometry.ts` + `guidanceMapper.ts`; `fingerSceneClassifier` migra su import. |
| `src/lib/finger/__tests__/fingerPlacementProfile.test.ts` | Portado a `fingerGeometry.test.ts`. |
| `src/lib/gym/gymFaceTracker.ts` | `faceTracker.ts` + `faceGeometry.ts` (pesos 60/40 preservados como aserción). |
| `src/lib/gym/__tests__/gymFaceTracker.test.ts` | Portado a `faceTracker.test.ts`. |
| Retícula gym inline en `CameraView.tsx` | `<VisionOverlay>`. |

### Configuración

- `package.json`: `@mediapipe/tasks-vision` fijado a `1.1.0` (exacto). ✔ hecho.
- `vite.config.ts`: `assetsInclude: ['**/*.task','**/*.tflite']`. Los assets viven en `public/`, se sirven tal cual en dev y se empaquetan en el APK.
- `android`/`capacitor.config.ts`: sin cambios (assets empaquetados, cero red en runtime).

---

## Functions

### Nuevas

- `loadVisionAssets(opts?): Promise<VisionStatus>` — `visionLoader.ts`. Carga perezosa única; GPU con fallback CPU; registra degradación tipada.
- `getVisionStatus(): VisionStatus` / `getVisionDegradation(): VisionDegradation | null` / `disposeVision(): void` — `visionLoader.ts`.
- `createOneEuro(cfg): OneEuroFilter`; `filter(x, dtMs)`; `reset()` — `oneEuroFilter.ts`.
- `pumpHandVideo(video, nowMs): HandVisionFrame | null` — `handTracker.ts`. `null` = sin inferencia este tick.
- `pumpFaceVideo(video, nowMs): FaceVisionFrame | null` — `faceTracker.ts`.
- `scoreFingerGeometry(lm, out): FingerGeometryScore`; `fingerRoiFromLandmarks(lm, out): VisionRoiSeed` — `fingerGeometry.ts` (puras, zero-alloc).
- `scoreFaceGeometry(box, kp, out): FaceGeometryScore`; `estimateHeadPose(kp, out): HeadPose`; `faceRoisFromDetection(...): VisionRoiSeed[]` — `faceGeometry.ts`.
- `fuseVisionEvidence(signalLogOdds, geometryOverall, out): VisionEvidenceResult` — `visionEvidence.ts`. Regla: `∂P(OPTIMAL)/∂geometryOverall ≤ 0`.
- `mapFingerGuidance(geo, verdict): CoachingResult`; `mapFaceGuidance(geo, facePresent): CoachingResult`; `visionHintForProcessor(...): VisionContactHint` — `guidanceMapper.ts`.
- `createConformalHr()`; `pushResidual(r)`; `interval(bpm): HrInterval` — `conformalHr.ts`.
- `getGradient(key, w, h, build)` — `gradientCache.ts`.

### Modificadas

- `selectRoi(tiles, out, smooth = 0.35, seed?)` — el seed inicializa pesos con prior gaussiano sobre las celdas intersectadas; **sin seed, bit-idéntico**.
- `observeContact(state, dcLevel, acAmplitude, saturationRatio, hintGeometry?)` — el hint solo puede exigir más frames para OPTIMAL.
- `PPGSignalProcessor.setVisionHint(h)` / `setVisionRoiSeed(s)` — reseteados en `resetSession()` y cambio de modo.
- `PPGSignalProcessor.processGymFrame` — consume `FaceTracker` en lugar de `GymFaceTracker`.

### Eliminadas

- `classifyFingerPlacement`, `smoothPlacementMode`, `passesUnifiedFingerAcquire` (`fingerPlacementProfile.ts`) → geometría + evidencia.
- `GymFaceTracker.processFrame/reset` → `pumpFaceVideo` + `faceRoisFromDetection`.

---

## Classes

- `VisionAssetLoader` (`visionLoader.ts`): singleton idempotente, reintento determinista (contador, sin `Math.random`), `dispose()`.
- `OneEuroFilter` (`oneEuroFilter.ts`): estado mut, cero allocs en `filter`.
- `HandTracker` / `FaceTracker`: envuelven `HandLandmarker`/`FaceDetector`; buffers reutilizados; `pump/reset/close`. Sin estado React.
- `VisionOverlay` (componente React + canvas propio): props `{ hand, face, mode, quality }`; respeta `prefers-reduced-motion`; `aria-hidden`.
---

## Dependencies

- **Nueva:** `@mediapipe/tasks-vision` **`1.1.0`** (pin exacto, ya instalado; `package.json` sin rango). Provee `HandLandmarker` (mano) y `FaceDetector` (rostro), `delegate` GPU con fallback CPU, `runningMode: 'VIDEO'`.
- **Modelos vendorizados:** `public/models/hand_landmarker.task` y `public/models/blaze_face_short_range.tflite` (hashes en §C).
- **WASM vendorizado:** `public/wasm/` (misma versión que el paquete: acopla JS y WASM por construcción).
- **Sin cambios:** React, Vite, Tailwind, Capacitor, Supabase, Zod, Zustand. Cero dependencias de render nuevas (sin Three.js). Cero red en runtime.
- **Integración:** import dinámico `await import('@mediapipe/tasks-vision')` solo al arrancar la medición (code-split; el bundle inicial no crece).
- **Descartado con motivo:** `face_landmarker` (478 pts; coste 3–5× para una ROI que resuelve BlazeFace), modelos rPPG neuronales en este alcance (exigen dataset/GPU y arriesgan el determinismo), CDN de modelos/WASM (rompe el invariante offline), `@tensorflow/tfjs` directo (redundante), y mantener la heurística propia en paralelo (duplicación prohibida por `check-architecture`).

---

## Testing

### Nuevas suites (vitest)

| Suite | Contenido |
|---|---|
| `src/lib/vision/__tests__/oneEuroFilter.test.ts` | Reposo → salida suave; movimiento brusco → latencia baja; `dt` irregular saneado; `reset` limpia estado; determinismo. |
| `src/lib/vision/__tests__/fingerGeometry.test.ts` | Invariantes: salidas en `[0,1]`; determinismo; `overall` monótono con mejor centrado/cobertura; mano centrada vs parcial vs lateral vs temblor. |
| `src/lib/vision/__tests__/faceGeometry.test.ts` | `boxFill`/`frontality`/`stability`; frontal vs perfil; cara pequeña; oclusión parcial; `estimateHeadPose` con keypoints sintéticos conocidos (yaw/pitch/roll esperados ±tolerancia). |
| `src/lib/vision/__tests__/visionEvidence.test.ts` | **Propiedad (fast-check):** para todo par `(signalLogOdds, geometryOverall)`, `P(OPTIMAL|geometry bajo) ≤ P(OPTIMAL|geometry alto)`; geometría perfecta + señal nula ⇒ `decided = false`; `reason` coherente. |
| `src/lib/vision/__tests__/guidanceMapper.test.ts` | **Honestidad conjuntiva:** geometría perfecta + `NO_CONTACT` ⇒ sigue `NO_CONTACT`; `UNKNOWN` nunca aconseja presión; el tono nunca sube por geometría. |
| `src/lib/vision/__tests__/visionLoader.test.ts` | Inyección de un `FilesetResolver` de prueba (permitido en `__tests__`): singleton idempotente; fallback GPU→CPU; degradación tipada; `dispose` no deja estado. |
| `src/lib/measurement/__tests__/conformalHr.test.ts` | Cobertura empírica ≥ objetivo sobre residuos; sin muestras suficientes ⇒ `calibrated = 0` (no inventar intervalo); intervalo acotado por `MAX_INTERVAL_BPM`. |
| `src/lib/ui/__tests__/gradientCache.test.ts` | Reutiliza el mismo objeto para la misma clave; reconstruye al cambiar la clave; `size` acotado. |

### Regresión (debe pasar sin tocar expectativas)

`SignalQualityIndex`, `arrhythmia-processor`, `BloodPressureProcessor`, `PPGSignalSplitter`, `hapticLanguage`, `tokens`, `phaseModel`, `renderBudget`, `renderPacing`, `ppgMonitorClinical`, `waveHonesty`. Su verde prueba que el camino **sin** `seed`/`hint` es bit-idéntico al actual.

### Guardarraíles

- `check:orphans` — tras borrar `fingerPlacementProfile`/`gymFaceTracker` no queda ningún import huérfano.
- `check:architecture` — módulos canónicos de visión presentes; sin wrappers paralelos; sin `shadowBlur`/`create*Gradient` en el hot path; sin `getImageData` en el canvas de presentación.
- `check:no-sim` — sin `Math.random`/mock/fake/dummy/synthetic/simulate en `src` productivo.
- `check:no-sim:dist` — el artefacto de build tampoco los contiene.

### Verificación manual en dispositivo

`npm run check:all` en verde; 60 fps sostenidos con `overBudget()` sin secciones del hot path; delegación GPU activa en `chrome://inspect`; modo avión (assets locales); APK Capacitor (trasera+flash y frontal); 320 px; `prefers-reduced-motion`.

---

## Implementation Order

Cada paso deja `npm run check:all` en verde antes de pasar al siguiente.

0. **Paso 0 — Inventario y activos.** ✔ Completado: plan archivado, importadores localizados, `@mediapipe/tasks-vision@1.1.0` instalado, WASM y modelos vendorizados con hash.
1. **Paso 1 — Fundación visión (sin UI).** `visionTypes.ts`, `oneEuroFilter.ts`, `visionLoader.ts` + `OPTICS.VISION`. Suites de 1€ y loader. Criterio: carga GPU→CPU verificable en consola; `DISABLED` elegante sin WebGL.
2. **Paso 2 — Geometría pura + pose + tests.** `fingerGeometry.ts`, `faceGeometry.ts` (incluye `estimateHeadPose`). Sin importar MediaPipe aquí (testeable sin modelo). Criterio: vitest verde, incluidas las propiedades.
3. **Paso 3 — Trackers + evidencia honesta.** `landmarkTracker.ts`, `handTracker.ts`, `faceTracker.ts`, `visionEvidence.ts`, `guidanceMapper.ts`. Migrar y **borrar** `fingerPlacementProfile.ts` (con `fingerSceneClassifier` y su test) y `gymFaceTracker.ts` (con `processGymFrame` y su test) en el mismo commit que migra sus callers. Actualizar `check-architecture.mjs`.
4. **Paso 4 — Worker y hooks.** `case setVisionHint`/`setVisionRoiSeed` en el worker (molde `setGymReferenceBpm`); passthroughs en `useSignalProcessor.ts`; timestamp leído de `useFrameLoop.ts`. Criterio: los hints fluyen sin alterar la contrapresión (cola-1 intacta).
5. **Paso 5 — Cámara + `VisionOverlay`.** Trackers por modo en `CameraView`; sustituir la retícula gym; reconectar `faceDetected` a `present AND señal`.
6. **Paso 6 — Render 60 fps.** **Separación de capas** (estática/dinámica) + **caché de gradientes** + `desynchronized: true` + sección `vision` en el budget. Golden test de la capa estática. Criterio: 60 fps estables sin cambio visual clínico.
7. **Paso 7 — Intervalo conforme de HR.** `conformalHr.ts` + exposición en diagnóstico.
8. **Paso 8 — Docs, ADRs, `.licenses`** y verificación final.

---

## Riesgos y honestidad

| Riesgo | Mitigación |
|---|---|
| `detectForVideo` bloquea el hilo UI en móviles lentos | Throttle 100/150 ms; skip si `document.hidden` o si la inferencia excede `INFER_BUDGET_MS`; degradación a `DEGRADED` (la señal clásica sigue, honesta). |
| Falsos positivos de "mano detectada sin contacto" | Regla conjuntiva demostrable: la geometría solo puede **retrasar** OPTIMAL. Fijada por test de propiedad. |
| Separación de capas rompe la paridad visual | Golden test de las operaciones de dibujo de la capa estática (obligatorio antes de merge). |
| WASM/modelo incompatible con `file://` en WebView antigua | Fallback a CPU → `DISABLED` con mensaje veraz; **nunca** landmarks inventados. |
| Deriva entre versiones JS y WASM | Ambas vendorizadas del **mismo** paquete (1.1.0) y verificadas por hash. |
| Coste de la fusión/SQI por frame | `renderBudget` mide por sección; la fusión de evidencia es O(1) y no toca el hot path de píxeles. |
| Confusión con `faceDetected` huérfano | Se reconecta explícitamente a `present AND señal` en el mismo commit que borra la retícula. |

### Lo que este plan NO promete

- No añade información clínica: la geometría guía la colocación, **no** produce valores.
- No simula nada: sin `Math.random`, sin fixtures fuera de `__tests__`, sin landmarks fabricados.
- No reescribe el DSP: detectores, ensemble, SQI, vitales y calibración quedan intactos.
