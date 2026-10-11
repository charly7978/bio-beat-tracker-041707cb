<<<<<<< HEAD
# Implementation Plan

## Overview

Integrar la guía dactilar existente (lensGuide.ts/lensGuideRenderer.ts) en el render principal del monitor cardiaco, ampliando la lente durante la colocación/estabilización (M1/M2) y compactándola como PIP al alcanzar READY. La lente volverá a ampliarse si se pierde el contacto. Se añadirá animación de entrada completa (iris + lock-on + barrido) y se mostrará el centroide real del dedo cuando sea válido. La guía ya existe pero no está conectada al render principal; el trabajo consiste en integrarla y controlar su tamaño por fase.

## Types

No se requieren nuevos tipos. Se utilizarán los existentes:
- `LensPhase` ('CALIBRATION' | 'LIVE_MONITORING') de lensGuide.ts
- `LensGuideReadout` de lensGuide.ts
- `LensIntroClock` de lensGuide.ts
- `AcquisitionStage` ('SEARCHING' | 'STABILIZING' | 'READY') de AcquisitionStabilizer.ts
- `MeasurementPhase` (M0-M4) de phaseModel.ts

## Files

### Archivos a modificar

**src/components/PPGSignalMeter.tsx**
- Ya tiene `lensIntroRef` inicializado con `createLensIntroClock()` (línea 179)
- Añadir lógica para reiniciar el reloj cuando cambia la fase (M0→M1, M1→M2, M2→M3, M3→M1/M2)
- Pasar `lensIntroRef.current` al render state cuando se construya `PpgRenderState`
- Sincronizar la inicialización de la intro con el inicio de monitoreo

**src/lib/ui/ppgCanvasRenderer.ts**
- `drawLiveFingerOpticalLens` ya llama a `drawFingerGuide` (línea 1990) pero necesita asegurarse que usa el radio correcto por fase
- Modificar `drawAcquisitionOverlay` para usar `calibrationLensRadius` en M1/M2 y `pipLensRadius` en READY
- Asegurar que `drawFingerGuide` y `drawLensChrome` se llamen con el frameW/frameH correctos para mapeo del centroide
- Verificar que el clip circular de la lente no interfiera con el dibujo de la guía

**src/lib/ui/ppg3dProjection.ts**
- `drawFloorOpticalLens3D` ya existe (línea 333) pero no integra la guía dactilar completa
- Añadir llamada a `drawFingerGuide` y `drawLensChrome` dentro del clip elíptico con el tiltRatio correcto
- Asegurar que el centroide se mapee correctamente a la perspectiva 3D

**src/components/CameraView.tsx**
- No requiere cambios significativos (ya pasa stream y dimensiones)

**src/pages/Index.tsx**
- No requiere cambios significativos (ya conecta props al medidor)

### Archivos nuevos

**src/lib/ui/__tests__/lensGuideIntegration.test.ts** (nuevo)
- Tests de integración de la guía con el render principal
- Tests de mapeo de centroide con diferentes aspect ratios (4:3, 16:9)
- Tests de transición de fases (M1→M2→M3→M1)
- Tests de comportamiento con reduced-motion

## Functions

### Funciones nuevas

**src/components/PPGSignalMeter.tsx**
```typescript
// Función para reiniciar el reloj de intro cuando cambia la fase
const resetLensIntroOnPhaseChange = (newPhase: MeasurementPhase) => {
  if (lensIntroRef.current.phase !== newPhase) {
    lensIntroRef.current.phase = newPhase;
    lensIntroRef.current.appearAt = performance.now();
    lensIntroRef.current.lockAt = -1;
    lensIntroRef.current.wasDetected = false;
  }
};
```

### Funciones modificadas

**src/lib/ui/ppgCanvasRenderer.ts - drawAcquisitionOverlay**
- Añadir lógica para determinar el radio de la lente según `acquisitionStage`:
  - `acquisitionStage === 'READY'` → usar `pipLensRadius(plot.w)`
  - `acquisitionStage !== 'READY'` → usar `calibrationLensRadius(plot.w, plot.h)`
- Asegurar que `resolveLensReadout` reciba `frameW` y `frameH` del video actual
- Pasar `sweepPulse` real para destello de latido en el aro

**src/lib/ui/ppg3dProjection.ts - drawFloorOpticalLens3D**
- Añadir integración de `drawFingerGuide` y `drawLensChrome` con el mismo `LensGuideFrame` que el 2D
- Aplicar `tiltRatio` correcto para perspectiva 3D

**src/components/PPGSignalMeter.tsx - render loop**
- Avanzar `lensIntroRef` en cada frame con `advanceLensIntro`
- Pasar el resultado al render state

### Funciones existentes a reutilizar

Ya existen y se usarán sin modificaciones:
- `calibrationLensRadius(plotW, plotH)` - lensGuide.ts
- `pipLensRadius(plotW)` - lensGuide.ts
- `createLensIntroClock()` - lensGuide.ts
- `advanceLensIntro(clock, phase, detected, now, reducedMotion)` - lensGuide.ts
- `resolveLensReadout(source)` - lensGuide.ts
- `mapFrameToLens(fx, fy, frameW, frameH)` - lensGuide.ts
- `lensGuideFrame(params)` - lensGuideRenderer.ts
- `drawFingerGuide(ctx, frame)` - lensGuideRenderer.ts
- `drawLensChrome(ctx, frame)` - lensGuideRenderer.ts

## Classes

No se requieren nuevas clases ni modificaciones de clases existentes.

## Dependencies

No se requieren nuevas dependencias. Se usarán las existentes:
- React hooks (useRef, useEffect, useCallback)
- Canvas API estándar
- Módulos internos ya existentes

## Testing

### Enfoque de testing

**Unit tests nuevos (src/lib/ui/__tests__/lensGuideIntegration.test.ts)**
1. Test de mapeo de centroide con diferentes aspect ratios:
   - Frame 640×480 (4:3) → crop cuadrado centrado
   - Frame 1280×720 (16:9) → crop cuadrado centrado
   - Frame portrait 720×1280 → crop cuadrado centrado
   - Casos límite: centroide fuera del crop, centroide null

2. Test de transición de fases:
   - M0 → M1: reloj se reinicia, appear inicia
   - M1 → M2: lente sigue grande, progreso avanza
   - M2 → M3: lente se contrae a PIP, traceFade 0.42→1
   - M3 → M1 (pérdida contacto): lente se expande de nuevo

3. Test de comportamiento con reduced-motion:
   - reduced-motion=true: lente aparece estática sin animación
   - reduced-motion=false: animación completa (iris + lock + scan)

4. Test de radios responsivos:
   - plot.w=320, plot.h=480 → radio mínimo respetado
   - plot.w=380, plot.h=600 → radio máximo respetado
   - plot.w ancho, plot.h corto → radio limitado por altura

**Tests de render existentes a actualizar**
- Verificar que `ppgCanvasRenderer.test.ts` no rompa con los cambios
- Verificar que `ppg3dProjection.test.ts` incluya la guía 3D

**Validación manual**
- Ejecutar en dispositivo real con cámaras 4:3 y 16:9
- Probar transición M1→M2→M3→M1
- Verificar que el centroide se alinea con la lente
- Verificar que la animación de entrada funciona
- Verificar reduced-motion en configuración del sistema

## Implementation Order

1. **Preparación de PPGSignalMeter** ✅
   - Añadir lógica para reiniciar `lensIntroRef` cuando cambia la fase
   - Avanzar el reloj en el render loop
   - Pasar `lensIntroRef.current` al render state

2. **Integración en ppgCanvasRenderer (2D)** ✅
   - Modificar `drawAcquisitionOverlay` para usar radio dinámico por fase
   - Asegurar que `resolveLensReadout` reciba frameW/frameH correctos
   - Verificar que `drawFingerGuide` se llama con todos los parámetros necesarios

3. **Integración en ppg3dProjection (3D)** ✅
   - Añadir `drawFingerGuide` y `drawLensChrome` dentro de `drawFloorOpticalLens3D`
   - Aplicar perspectiva correcta con tiltRatio

4. **Alineación de guías DOM y Canvas** ✅
   - Añadir `getTraceRevealed()` al handle de PPGSignalMeter
   - Cambiar `hideGuide` en Index.tsx para usar `ppgMeterRef.current?.getTraceRevealed?.() === true`
   - Esto alinea la guía DOM con el estado del canvas (traceRevealed con fade smoothing)

5. **Tests** ✅
   - Crear `lensGuideIntegration.test.ts`
   - Añadir tests de mapeo de centroide
   - Añadir tests de transición de fases
   - Añadir tests de reduced-motion

6. **Verificación** ✅
   - Ejecutar `npm run typecheck` ✓
   - Ejecutar `npm run lint` ✓
   - Ejecutar `npm run test` ✓ (817 tests)
   - Ejecutar `npm run build` ✓
   - Ejecutar `npm run check:architecture` ✓
   - Ejecutar `npm run check:feedback` ✓
   - Ejecutar `npm run check:no-sim` ✓
   - Ejecutar `npm run check:no-sim:dist` ✓
   - Prueba manual en dispositivo real (pendiente del usuario)

## Consideraciones especiales

- **Honestidad técnica**: No inventar posición del dedo. El centroide solo se muestra si existe en `diagnostics.fingerCenter` y es mapeable al crop. Si no existe, no se dibuja marcador.
- **Accesibilidad**: reduced-motion congela animaciones pero mantiene la información (estado, tono, progreso).
- **Performance**: Las animaciones usan `now` (reloj de pared) no frame count, independientes de FPS. No se crean nuevos gradientes por frame.
- **Layout**: La lente grande no debe tapar métricas ni el tacograma inferior. `calibrationLensRadius` ya respeta márgenes del plot.
- **3D**: La guía en 3D debe usar el mismo estado que el 2D, solo proyectada con tiltRatio.
=======
# Implementation Plan — Onda cardíaca RECOSTADA sobre la grilla 3D (perspectiva real, punto a punto)

> **Raíz:** `c:\Users\carlo.ROLITO\.antigravity-ide\Nueva carpeta\bio-beat-tracker-041707cb`
> **Base:** `dc3705e` ("Ajustó frecuencia de pulso"; hay un `src/lib/ui/ppgCanvasRenderer.ts` modificado sin commitear que NO se toca en este plan).
> **Alcance:** exclusivamente la capa de render 3D del monitor cardíaco. Nada de detección, pipeline ni UI 2D.
> **Decisión del usuario (2026-10-08):** geometría "onda recostada" — la onda conserva el eje temporal izquierda→derecha, pero su plano se **inclina hoacia atrás apoyando la base en el borde frontal del piso**, con proyección pinhole real muestra por muestra. La onda queda literalmente recostada sobre la grilla, con encogimiento y desplazamiento hacia el punto de fuga en las crestas.
> *(Nota: el plan anterior de `implementation_plan.md` (consenso de detectores de latidos, base `7323d27`) fue reemplazado por este; sigue recuperable con `git show HEAD:implementation_plan.md`.)*

---

## Overview

Hoy el modo 3D del monitor (`src/lib/ui/ppg3dProjection.ts`) dibuja la grilla con proyección pinhole **real** (ley 1/z, punto de fuga, `floorPoint(xWorld, zWorld)`), pero la onda cardíaca se dibuja como una **cortina vertical a profundidad FIJA** (`WAVE_D_FRONT = 0.05` y `WAVE_D_BACK = 0.20` para TODAS las muestras). Todas las muestras comparten la misma escala: la onda es un cartel 2D paralelo a la pantalla, pegado delante de un suelo 3D. Por eso no se ve "recostada sobre la grilla": no comparte su geometría.

El cambio consiste en dar **profundidad real por muestra** a la onda: cada muestra `(u, h)` —posición horizontal normalizada y altura normalizada— se proyecta sobre un **plano inclinado** cuya base (h=0) yace EXACTAMENTE sobre la fila frontal de la grilla (z = Z_NEAR) y cuya profundidad crece con la altura:

```
d(h) = h · TILT_Z × intensity        (0 ≤ h ≤ 1, TILT_Z ≈ 0.16)
punto = project(u, d(h), h)          ← MISMA función pinhole que la grilla
```

Consecuencias geométricas (todas deseadas y verificables):
- **Base apoyada en la grilla:** h=0 ⇒ d=0 ⇒ `y = horizonY + floorSpanY`, idéntico a la fila frontal luminosa que ya dibuja `drawGrid3D` (sección 8). La onda nace del borde de la grilla, no flota.
- **Crestas que se alejan y encogen:** h=1 ⇒ d=TILT_Z ⇒ escala `s = Z_NEAR / z(d)` ≈ 0.55–0.7 según intensidad. La cresta se acerca al punto de fuga en X y en Y con el mismo factor 1/z que las filas de la grilla. Es encogimiento real, no un truco de alpha.
- **Sombra en el piso con profundidad coherente:** la sombra de cada muestra cae en `floorPoint(u, d(h))`; la sombra de una cresta se hunde más en la grilla que la sombra del valle. Físicamente correcto con luz cenital.
- **Columnas láser inclinadas:** los fiduciales SYS/DIA/DIC conectan cresta→sombra por una línea que se inclina con el plano; los anillos de impacto quedan *dentro* de la grilla.

Se conserva TODO lo demás: eje temporal izquierda→derecha, amplitud honesta (`waveHonesty`, `amplitudeStats`), fiduciales fisiológicos, lente óptica del dedo (z=2.45, queda por detrás del máximo alcance de la onda ≈ z 2.0), control de intensidad, pools sin asignaciones GC, `shadowBlur = 0`, y el modo 2D clínico intacto (toggle existente en `ActionButtons` → `usePpg3dSettings`).

**Lo que NO hace este plan:** no cambia la detección de latidos, ni el buffer, ni el barrido erase-ahead del modo 2D, ni añade Three.js (se mantiene Canvas 2D puro con matemática de proyección propia, según la decisión arquitectónica ya documentada en `src/store/ppg3dSettings.ts`).

---

## Types

### 1. `Projector` (extendido) — `src/lib/ui/ppg3dProjection.ts`

```ts
export interface Projector {
  horizonY: number;
  nearY: number;
  vpX: number;
  plotX: number;
  plotW: number;
  zNear: number;
  zFar: number;
  floorSpanY: number;
  /** Profundidad-base de la onda (= borde frontal de la grilla). */
  waveDBase: number;          // = 0
  /** Alcance en profundidad por altura completa (ya clampado × intensity). */
  waveTiltZ: number;          // TILT_Z_BASE × intensity
  project: (u: number, d: number, h: number) => ProjPoint;
  scaleAt: (d: number) => number;
  floorPoint: (xWorld: number, zWorld: number) => ProjPoint;
  /**
   * Punto de la onda en el plano inclinado: base en el borde frontal de la
   * grilla, profundidad proporcional a la altura. Único dueño de la fórmula
   * d(h); la onda, la sombra y el eje de amplitud DEBEN usar esta función.
   */
  wavePlanePoint: (u: number, h: number) => ProjPoint;
  /** Sombra en el piso del mismo punto (h=0, misma profundidad d(h)). */
  waveFloorShadow: (u: number, h: number) => ProjPoint;
}
```

### 2. `WaveGeom` (sin cambios de forma) — `src/lib/ui/ppg3dProjection.ts`

```ts
export interface WaveGeom {
  waveBaseY: number;  // y 2D de la línea base (sigue calculándose en drawSignal)
  waveH: number;      // altura 2D disponible
  midValue: number;   // valor medio de amplitud
}
```
No se añaden campos: `drawSignal` de `ppgCanvasRenderer.ts` no cambia de contrato.

### 3. Constantes nuevas de calibración — `src/lib/ui/ppg3dProjection.ts`

```ts
const WAVE_D_BASE = 0.0;      // la onda se apoya en la fila frontal de la grilla (z = Z_NEAR)
const TILT_Z_BASE = 0.16;     // profundidad ganada por altura completa (unidades z-normalizadas)
const RIBBON_DEPTH_Z = 0.15;  // grosor de la cinta en profundidad (antes WAVE_D_BACK - WAVE_D_FRONT)
const CREST_BANDS = 4;        // bandas de escala para stroke variable de la cresta
```
Se **retiran** `WAVE_D_FRONT` y `WAVE_D_BACK` (sus únicos consumidores son las funciones que se reescriben).

---

## Files

### Modificados

| Ruta | Cambio |
|---|---|
| `src/lib/ui/ppg3dProjection.ts` | (1) `makeProjector` expone `waveDBase`, `waveTiltZ`, `wavePlanePoint`, `waveFloorShadow`. (2) `drawWaveRibbon3D` reescrito sobre el plano inclinado (detalle en Functions). (3) `drawGridReferences3D` se muda al plano inclinado para que la escala de amplitud quede pegada a la onda. (4) Cabecera del archivo actualizada para describir la geometría real. |
| `src/store/ppg3dSettings.ts` | Solo el comentario del header: documentar que `intensity` escala ahora la **inclinación** (TILT_Z) además del lift. Sin cambios de API ni de persistencia (mismos campos, misma versión). |

### Nuevos

| Ruta | Propósito |
|---|---|
| `src/lib/ui/__tests__/ppg3dProjection.test.ts` | Tests de la matemática del plano inclinado + smoke de dibujo con ctx stub (ver Testing). |

### NO se modifican (verificado por import-graph)

| Ruta | Razón |
|---|---|
| `src/lib/ui/ppgCanvasRenderer.ts` | `drawSignal` ya delega en 3D vía `drawWaveRibbon3D(ctx, state, coords, geom, count)` y en 2D vía su rama propia. La firma no cambia. (Hay cambios sin commitear en este archivo por otra tarea: se respeta su estado actual.) |
| `src/components/PPGSignalMeter.tsx` | El cableado (`drawGrid3D` antes de `drawSignal`, `state.threeD = { enabled, intensity }`) ya es correcto. |
| `src/components/ActionButtons.tsx` | El toggle 3D existe y persiste. |
| Modo 2D (`drawECGGrid`, erase-ahead, phosphor passes) | Intacto por diseño. |

---

## Functions

### Modificadas en `src/lib/ui/ppg3dProjection.ts`

#### `makeProjector(state: PpgRenderState): Projector`
- Añade `waveDBase = WAVE_D_BASE` y `waveTiltZ = TILT_Z_BASE × intensity` (intensity ya viene clampado 0.6–1.4 como hoy).
- `wavePlanePoint(u, h)`: `d = waveDBase + clamp(h,0,1) · waveTiltZ; return project(u, d, h)`.
- `waveFloorShadow(u, h)`: `d = waveDBase + clamp(h,0,1) · waveTiltZ; return floorPoint((u-0.5) · plot.w, Z_NEAR + d · (Z_FAR - Z_NEAR))`.
- Todo lo demás (horizon, nearY, vpX, floorSpanY, project, scaleAt, floorPoint) queda idéntico: la grilla NO cambia.

#### `drawGridReferences3D(ctx, proj, plot, stats)`
- Los 5 ticks de amplitud pasan de `proj.project(0, WAVE_D_FRONT, h)` a `proj.wavePlanePoint(0, h)`, de modo que la regla numérica de amplitud queda dibujada SOBRE el plano inclinado, coincidente con el borde izquierdo de la onda.
- Las etiquetas se alinean a la escala del punto (`p.scale` solo para opacidad; el tamaño de fuente sigue saliendo de `TYPE` — el test D2 de `textMetricsCache.test.ts` exige ≥11 px y `TYPE` importado).

#### `drawWaveRibbon3D(ctx, state, coords, geom, count?)`
Reescritura interna; firma idéntica. Geometría por muestra i (con `u_i` de `coords[i].x` y `h_i` de `coords[i].y`, ya normalizados como hoy):

| Curva | Fórmula | Uso |
|---|---|---|
| Base `B(i)` | `wavePlanePoint(u_i, 0)` | pie de la onda, apoyado en la fila frontal |
| Cresta frontal `F(i)` | `wavePlanePoint(u_i, h_i)` | trazo brillante + cara frontal |
| Cresta trasera `K(i)` | `wavePlanePoint(u_i, h_i)` desplazada `+RIBBON_DEPTH_Z` en d | cara superior de la cinta (bisel) |
| Sombra `S(i)` | `waveFloorShadow(u_i, h_i)` | sombra proyectada en la grilla |

Capas de dibujo (en orden, dentro del clip del plot ya existente):
1. **Sombra en el piso** `S(i)`: mismo trazo suavizado por segmentos normal/arritmia de hoy, pero con la curva profunda. Alpha 0.16/0.38 como hoy.
2. **Cara frontal inclinada** `B → F` (cierre por `F` inverso): relleno con gradiente vertical atado a `horizonY..nearY` (el `wallGrad` actual). Es la "pared" que ahora está inclinada: es literalmente el plano de la onda recostado sobre la grilla.
3. **Cara superior** `F → K`: mismo `topGrad` actual.
4. **Cresta** sobre `F(i)`: se trocea en `CREST_BANDS` bandas de escala cuantizada (como ya se trocea por color normal/arritmia) para que el `lineWidth` se acerque al grosor físico en cada profundidad. Sin `shadowBlur`, como el resto.
5. **Fiduciales** SYS/DIA/DIC/T: columna `F(i) → S(i)` (línea inclinada punteada), anillo de impacto elíptico en `S(i)` con radio `× scale de S(i)`, etiquetas sobre `F(i)` con las mismas reglas de colisión ≥48 px y máx 3 por tipo que hoy (esas reglas miden px de pantalla, siguen válidas).
6. **Cursor de cabeza** en `F(n-1)`: anillos concéntricos con la escala de la muestra (ya no `sFront` constante).

Pools (`POOL_PF_*`, `POOL_PB_*`, `POOL_PFLOOR_*`) se reutilizan con el mismo propósito: `PF` = crestas frontales, `PB` = crestas traseras, `PFLOOR` = sombras; se añade `POOL_PF_SCALE[i]` = escala **por muestra** (antes constante `sFront`), que alimenta bandas y radios. Cero asignaciones nuevas por frame.

#### `drawGrid3D(ctx, state)`
- Solo la sección 8 (borde frontal) se referencia como la MISMA línea que `wavePlanePoint(u, 0)` por construcción (misma fórmula, mismos operands). Sin cambio visual de la grilla.

### Nuevas

| Función | Archivo | Propósito |
|---|---|---|
| `_bandForScale(s, sMin, sMax)` (interna) | `ppg3dProjection.ts` | Cuantiza la escala de cada muestra a `[0..CREST_BANDS-1]` para el stroke troceado de la cresta. Sin GC: opera sobre índices de los pools. |

### Eliminadas

| Símbolo | Motivo | Migración |
|---|---|---|
| `WAVE_D_FRONT`, `WAVE_D_BACK` | Profundidad fija de la cortina; el plano inclinado los reemplaza por `WAVE_D_BASE` + `RIBBON_DEPTH_Z` | Solo se usaban dentro de `ppg3dProjection.ts` (verificado con `search_codebase`). |

---

## Classes

**Ninguna.** Toda la capa de render 3D es funcional pura sobre Canvas 2D (convención del proyecto: `ppg3dProjection.ts`, `ppgCanvasRenderer.ts`). No se introducen clases ni se toca la jerarquía existente.

---

## Dependencies

**Ninguna nueva.** Se confirma la decisión ya tomada en el repo: Canvas 2D puro con matemática de proyección propia, sin Three.js/React-Three-Fiber (documentado en el header de `src/store/ppg3dSettings.ts`: más liviano en móvil, sin romper el build). No se toca `package.json`.

---

## Testing

### Nuevo: `src/lib/ui/__tests__/ppg3dProjection.test.ts`

Construcción de un `PpgRenderState` mínimo (mismo patrón que `src/lib/ui/__tests__/visualFeedback.test.ts` y `phaseGuidance.test.ts`: layout fijo, `props` mínimos, `buffer: null`, `threeD: { enabled: true, intensity: 1 }`). Un `ctx` stub tipo Proxy que registra `moveTo/lineTo/bezierCurveTo/ellipse/fill/stroke` sin ejecutar canvas real (jsdom no tiene 2D real).

Aserciones matemáticas (el corazón del plan — la perspectiva es aritmética, se verifica sin dispositivo):

1. **Apoyo en la grilla:** `wavePlanePoint(u, 0).y === horizonY + floorSpanY` (base de la onda == fila frontal de la grilla, tolerancia 1e-9), para todo u.
2. **Monotonía de encogimiento:** para u fijo, `wavePlanePoint(u, 1).scale < wavePlanePoint(u, 0).scale`; la escala decrece monótonamente con h.
3. **Recostado real (crestas hacia el punto de fuga):** para u=0.2, `|wavePlanePoint(0.2, 1).x − vpX| < |wavePlanePoint(0.2, 0).x − vpX|` (la cresta está más cerca del punto de fuga que su base — imposible con la cortina de profundidad fija).
4. **Sombra coherente:** `waveFloorShadow(u, h).y ≤ wavePlanePoint(u, 0).y` (la sombra nunca cae por delante de la base) y avanza hacia el horizonte al crecer h.
5. **Intensidad:** `intensity 0.6` ⇒ `waveTiltZ = 0.096`; `1.4` ⇒ `0.224`; fuera de rango se clamp igual que hoy.
6. **Grosor de cinta:** la cresta trasera `K(i)` (RIBBON_DEPTH_Z añadido) siempre tiene `scale` ≤ la frontal `F(i)` para la misma muestra.
7. **Smoke de dibujo:** `drawWaveRibbon3D` con coords sintéticas (sinusoide de 200 muestras + tramo `isArr`) no lanza, y ocurre al menos un `bezierCurveTo` con coordenadas dentro del rect del plot; con `traceRevealed=false` dibuja la versión apagada sin lanzar.
8. **Eje de amplitud pegado al plano:** tras `drawGrid3D`, los ticks de amplitud caen en el rango `y ∈ [wavePlanePoint(0,1).y, wavePlanePoint(0,0).y]` (±2 px).
9. **Sin estado global con fugas:** llamar `makeProjector` con dos states distintos y verificar independencia (una llamada no muta a la otra).

### Regresiones existentes que deben seguir verdes (se ejecutan en `check:all`)

| Archivo | Qué vigila |
|---|---|
| `src/lib/ui/compositor/__tests__/textMetricsCache.test.ts` (bloque D2) | `ppg3dProjection.ts` sigue importando `TYPE` de tokens y sin fuentes <11 px en `ctx.font`. |
| `src/lib/ui/__tests__/visualFeedback.test.ts`, `phaseGuidance.test.ts` | `PpgRenderState` no cambia de forma. |
| `src/lib/ui/__tests__/renderBudget.test.ts`, `renderPacing.test.ts` | Secciones y presupuestos intactos (no se añaden secciones de render). |
| `scripts/check-no-simulation.mjs` (`check:no-sim`) | Sin `Math.random` ni datos simulados en el pipeline. |
| `scripts/check-architecture.mjs`, `check-orphan-imports.mjs` | Imports y capas respetados. |

### Validación manual (obligatoria — la calibración final es visual)

`npm run dev` → activar el toggle 3D (botón Box en `ActionButtons`, persiste) y verificar en el navegador:
- La base de la onda toca exactamente la línea frontal verde de la grilla.
- Al latir, la cresta se encoge y se acerca al horizonte (mismo carácter de perspectiva que las filas de la grilla).
- La sombra se hunde en la grilla hacia atrás en cada cresta.
- Fiduciales: columnas inclinadas, anillos dentro de la grilla.
- Toggle OFF ⇒ modo 2D idéntico al actual (regresión visual por comparación).

---

## Implementation Order

Cada paso deja `npm run check:all` en verde.

1. **Proyector inclinado.** En `makeProjector`: `waveDBase`, `waveTiltZ`, `wavePlanePoint`, `waveFloorShadow` + constantes `WAVE_D_BASE`, `TILT_Z_BASE`, `RIBBON_DEPTH_Z`. Tests 1–6 del bloque nuevo (matemática pura, sin tocar dibujo aún). *La física primero: si la fórmula está mal, nada de lo demás la salva.*
2. **Eje de amplitud.** `drawGridReferences3D` migra a `wavePlanePoint`. La regla queda pegada al plano de la onda.
3. **Reescritura de `drawWaveRibbon3D`.** Capas 1–6 (sombra, cara frontal inclinada, cara superior, cresta por bandas, fiduciales, cursor). Eliminar `WAVE_D_FRONT/WAVE_D_BACK`. Tests 7–9.
4. **Calibración.** Ajuste de `TILT_Z_BASE` y `RIBBON_DEPTH_Z` con la app real en navegador (validación manual). Documentar los valores elegidos y el por qué en el header del archivo.
5. **Cierre.** `npm run check:all` completo (lint + typecheck + orphans + architecture + feedback + no-sim + tests + build + no-sim:dist). Verificación visual final en modo 2D y 3D.

**Orden justificado:** la matemática antes que el dibujo; el eje antes que la onda (queda alineado de una vez); la calibración al final porque necesita ojo humano sobre el resultado, no números a priori.

---

## Riesgos y honestidad

| Riesgo | Mitigación |
|---|---|
| **Legibilidad de las crestas** con fuerte inclinación (se encogen hasta ~50 %). | `intensity` (0.6–1.4) ya es el mando del usuario; `TILT_Z_BASE = 0.16` es un punto de partida conservador calibrable en el paso 4. El trazo de cresta por bandas de escala compensa grosor físico. |
| **Coste por frame** de dos caras rellenas + cresta troceada en ≤4×2=8 trazos. | Ya hay 6+ trazos por frame en la versión actual (sombra, top, wall, crest×segmentos, fiduciales). Las bandas añaden ≤4 beginPath; `renderBudget` mide por sección si algo se descontrola. Sin `shadowBlur`, sin `measureText`, sin asignaciones: se conservan todas las reglas de rendimiento existentes. |
| **La sombra profunda se solapa con la lente del dedo** (z=2.45). | El alcance máximo de la onda es `d ≤ waveTiltZ·1.4 + RIBBON_DEPTH_Z ≈ 0.45` ⇒ z ≤ ~3.1 solo en el caso extremo (crestas al 100 % de altura); las crestas típicas (h≈0.6–0.8) quedan en z≈1.6–2.0, por delante de la lente. La lente se dibuja en `drawGrid3D` (capa anterior): la onda pasa por delante, nunca detrás. Si el solape resulta feo en calibración, se sube `TILT_Z` o se recorta el alpha de sombra cerca de z>2.2. |
| **WebViews viejas / roundRect** | El polyfill ya existe en `ppgCanvasRenderer.ts`. No se usan nuevas APIs de canvas. |
| **Apariencia subjetiva final** | La perspectiva es correcta por construcción (misma pinhole que la grilla, verificada por tests), pero el "gusto" del ángulo se decide en el navegador con el ojo del usuario. Por eso el paso 4 existe y el usuario puede calibrar con `intensity`. |

### Lo que este plan NO promete

- No añade nueva información clínica: es presentación pura sobre las mismas coordenadas honestas (`waveHonesty`, `amplitudeStats`).
- No simula nada: la onda dibujada sigue siendo exactamente la señal medida, muestra por muestra.
- No toca el modo 2D, que permanece como está (clínico, phosphor 3-pass, erase-ahead).

---

## Resumen de verificación al cierre

- `npm run check:all` en verde (los tests existentes más el archivo nuevo).
- Pruebas nuevas del plano inclinado: 9 aserciones (apoyo en grilla, encogimiento monótono, alejamiento al punto de fuga, sombra coherente, intensidad, cinta, smoke, eje pegado, independencia de proyectores).
- Verificación visual en navegador con el toggle 3D ON/OFF.




>>>>>>> b8273325fa8feed4c0c0e3120bf99f333546355b
