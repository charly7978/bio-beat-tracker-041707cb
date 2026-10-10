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
