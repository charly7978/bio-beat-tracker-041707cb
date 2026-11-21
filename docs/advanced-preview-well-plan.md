# PLAN — Ventana de previsualización avanzada ("well" en el punto de fuga del monitor 3D)

> Estado: **PLAN APROBADO, SIN EJECUTAR AÚN**.
> Ventana objetivo: la vista de la cámara proyectada en el horizonte/punto de fuga
> del monitor cardíaco 3D, ergonómica al tamaño de la yema del dedo, con guía
> dinámica de colocación real, sin obstruir las ondas cardiacas.

## Principio rector

La ventana es un **instrumento óptico**, no un mini-juego. Todo lo que dibuja es
proyección de evidencia canónica (`FingerPlacementEvidence` de
`src/lib/finger/fingerPlacementEvidence.ts`, la única fuente de verdad de
colocación/presión). Nada dentro de la ventana decide medición; solo presenta lo
ya medido. Filosofía del repo ("no reading sobre false reading"): si no hay
señal, la ventana estática es honesta — nunca pulsa con datos inventados.

## Base existente (no reinventar)

- `src/lib/ui/ppg3dProjection.ts` → `drawPreviewWell3D`, `computeFloorPreviewGeometry`:
  quad proyectado con perspectiva (ley 1/z) en el punto de fuga del piso 3D.
- `src/lib/ui/fingerPlacementOverlay.ts` → guía completa con fases
  `INACTIVE → SEARCH → ALIGN → PRESSURE → LOCKED`: huella fantasma, haz de
  corrección, anillo de cobertura, zócalo de instrucción, velos con contrato
  `wellVeilAt` (≥70% de transmisión en la banda del dedo, testeado).
- `WELL_CROP_FRAC = 0.90`: pintado del video de la track dentro del well.
- `src/components/PressureCoach.tsx` → guía visible retirada de la vista; queda
  solo `srOnly` para lectores de pantalla. El texto vive DENTRO del cristal.
- `src/config/vitalThresholds.ts` → `PLACEMENT` / `PRESSURE` (fuente única de
  umbrales). `OVERLAY` expone la geometría de la guía.

## Reglas duras (no negociables)

1. Las animaciones NUNCA avanzan modelos de presión, adquisición ni medición.
2. El estado de springs/animaciones vive en refs del render state (nunca en un
   updater de React ni en loop de animación de canvas).
3. Fuente única de umbrales: `vitalThresholds.ts`. DSP: `signalProcessing.ts`.
4. Prohibido crear módulos paralelos "V2/Final/Advanced": se REEMPLAZA el módulo
   canónico (`ppg3dProjection.ts` / `fingerPlacementOverlay.ts`). `check:architecture`
   rompería el build.
5. Sin `Math.random` ni palabras mock/fake/dummy/synthetic/simulate en `src/**`
   (`check:no-sim`).
6. La ventana vive en el carril reservado (`captureLane` layout vertical) y jamás
   se superpone al plot de la onda.

---

## Fase 0 — Geometría ergonómica de la ventana (fundación)

**Objetivo:** que el tamaño y forma correspondan a un dedo real, no a un ratio arbitrario.

1. **Forma de yema:** reemplazar el contorno rectilíneo del quad proyectado por
   una **superelipse (squircle, exponente n≈4)** con proporción ancho:alto ≈
   1:1.35 (falange distal de índice adulto, ~16×22 mm). Dibujado con
   `ctx.bezierCurveTo` sobre el quad de `computeFloorPreviewGeometry`: la
   perspectiva del piso 3D se conserva (lado lejano más angosto, 1/z), solo
   cambia el contorno.
2. **Crecimiento fluido small → fingertip:** spring amortiguado criticamente
   (ω≈8 rad/s, ζ≈1), avanzado con `t` de rVFC — no `easeOut` CSS. Estado del
   spring en `useRef` del render state. Tamaño inicial: ~14% del ancho del plot
   (apenas visible en el horizonte); final: diámetro proyectado de una yema
   (~34–38% del ancho del quad cercano). La transición se dispara con
   `cameraRef.optimizeForFinger()` al entrar en `STABLE_CONTACT` (mismo evento
   que hoy, no un timer nuevo).
3. **Ergonomía pasiva:** la ventana no captura eventos táctiles (vive dentro del
   canvas) y su posición en el punto de fuga queda en el carril reservado, así
   nunca tapa la onda.
4. **Test de layout:** `captureLane ∩ plot = ∅` en 390×844, 430×932 y landscape.

## Fase 1 — Transparencia real del dedo (el video visible)

5. **Corrección de blancos por flash:** tone-mapping por curva LUT (Reinhard
   suave sobre canal R) solo dentro de la ventana — presentación pura, no toca
   las métricas del worker.
6. **Refuerzo de textura capilar:** unsharp masking ligero (radio 2 px,
   strength 0.4) para que el usuario vea su lecho capilar latir. Implementación:
   `ctx.filter = 'contrast(1.1) saturate(1.15)'` con feature-detect (iOS Safari
   no soporta `filter` 2D en todas las versiones) y fallback manual.
7. **Endurecer el contrato de velos:** los nuevos pases pasan por el test
   paramétrico existente de `wellVeilAt` (≥70% de transmisión).

## Fase 2 — Guía dinámica de ubicación (en serio, sincronizada con latidos reales)

8. **Vector de corrección con magnitud real:** el fantasma de huella se
   desplaza con el EMA del centroide (ya existe en `fingerPlacementEvidence`);
   opacidad/velocidad de los trazos punteados escalan con el `offset` medido.
   Triple codificación: forma + movimiento + texto en zócalo (accesibilidad,
   nunca color-only).
9. **Anillo de cobertura como progreso continuo:** arco de progreso
   (`seal / COVER_GOOD`, con `COVER_MIN` de `VITAL_THRESHOLDS.PRESSURE`) que se
   llena según qué parte del lente falta cubrir, no un binario.
10. **Coherencia con latido real (crítico):** cuando `readiness === 'READY'`,
    la confirmación (elipse que colapsa) se sincroniza con el latido detectado
    (`ibiDisplay` / pulso del buffer de `PpgRenderState`, mismo reloj
    `presentationTime`), nunca con un `setInterval`. Cada latido validado por el
    worker = un pulso de confirmación en el anillo. Evidencia visual de que la
    app SÍ toma latidos.
11. **Háptico en sintonía:** verificar que el patrón de confirmación de
    `src/utils/haptics.ts` (disparado solo desde `useSignalRouter`, con settle +
    cooldown) coincide temporalmente con el pulso visual del punto 10 — el mismo
    evento los dispara.

## Fase 3 — Sofisticación visual

12. **Bisel de cristal:** doble trazo (highlight 1px arriba, sombra 1px abajo) +
    reflejo especular móvil (gradiente diagonal con
    `globalCompositeOperation: 'screen'`, ciclo ~4 s, opacidad ≤0.06 — limitado
    por el test de velos).
13. **Sombra proyectada 3D:** reflejo/sombra de la ventana sobre la grilla con
    perspectiva (alpha ≤0.15) — ancla la ventana al mundo 3D.
14. **Beat-glow honesto:** el halo interior del borde pulsa con la AC real del
    buffer (amplitud honesta vía `realSignalStrength`). Sin señal → sin pulso.
15. **Zócalo tipográfico:** texto de `guidance` (headline + `detail` con datos
    reales, ej. cobertura % medida) dentro del cristal con scrim inferior;
    `PressureCoach` queda solo `srOnly` (ya está así — conservarlo).

## Fase 4 — Verificación (orden del repo)

16. **Tests nuevos/extendidos** (vitest, contexto 2D de grabación como los
    existentes en `src/lib/ui/__tests__/`):
    - Geometría: superelipse dentro del quad; spring converge al tamaño diana;
      `captureLane` sin solape con la onda.
    - Transparencia: `wellVeilAt` + nuevos pases ≥70%.
    - Sincronía: confirmación disparada por beat del buffer, no por timer
      (mock de reloj determinista).
    - Contrato: la guía nunca contradice `guidance.action` del modelo
      (plantilla: casos IDEAL/LIGHT/HEAVY/NO_FINGER existentes).
17. **`npm run check:all`** completo (lint → typecheck → check:orphans →
    check:architecture → check:no-sim → test → build → check:no-sim:dist).

## Archivos a tocar (y solo estos)

| Archivo | Cambio |
|---|---|
| `src/lib/ui/ppg3dProjection.ts` | Contorno superelipse, sombra proyectada, layout del well |
| `src/lib/ui/fingerPlacementOverlay.ts` | Fases reforzadas, anillo de progreso, beat-sync, bisel |
| `src/components/PPGSignalMeter.tsx` | Pase del beat clock a la guía (solo refs, sin estado React) |
| `src/config/vitalThresholds.ts` | Solo si hace falta un umbral de OFF/ON de la ventana (fuente única) |
| `src/lib/ui/__tests__/…` | Tests de contrato de las fases 0–3 |

**No se toca:** worker (`ppgSignal.worker.ts`), `useSignalProcessor`,
`fingerPlacementEvidence.ts` (modelo), `PPGSignalProcessor`, timestamps, ISP
lock de cámara. La ventana consume; nunca decide.
