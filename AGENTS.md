# AGENTS.md — Bio Beat Tracker

PPG por contacto (dedo sobre cámara trasera + flash) en Vite + React 18 + TS, con Capacitor (APK Android) y Supabase. El mapa técnico real es `docs/ARCHITECTURE.md`; `README.md` es boilerplate de Lovable: ignóralo. `.refact/`, `.kilo/`, `.agent-cache/` son estado de herramientas externas: no los edites ni los incluyas en commits.

## Comandos
- Verificación completa (este orden exacto): `npm run check:all` = lint → typecheck → check:orphans → check:architecture → check:no-sim → test → build → check:no-sim:dist.
- CI (`.github/workflows/ci.yml`) instala con **bun** (`bun install` / `bun run …`); en local usa npm. `bun.lock` y `package-lock.json` coexisten: no mezcles gestores en el mismo cambio.
- Un solo test: `npx vitest run src/.../X.test.ts`. Vitest: jsdom, pool `threads` (por timeouts de forks en Windows — no cambiar a `forks` sin medir), timeout 30 s, alias `@` → `src/`.
- APK: entregar un APK Android junto con los cambios de Bio Beat. Usar el workflow manual (`apk.yml`, `workflow_dispatch`) o compilar con JDK 21, Android SDK y `npx cap sync android`. Verificar firma y SHA-256. Mantener la clave de firma fuera del repositorio.

## Guardarraíles que impone CI (romperlos = build rojo)
- `check:architecture` exige módulos canónicos únicos: prohibido crear procesadores "V2/Final/Advanced/New", la carpeta `src/lib/ppg/` o `CameraPreview.tsx`. Ante una mejora, REEMPLAZA el módulo canónico; nunca dupliques uno paralelo.
- `check:no-sim`: prohibido `Math.random` y las palabras mock/fake/dummy/synthetic/simulate en `src/**` (tests excluidos). Filosofía: "priorizar 'no reading' sobre false reading" — si la señal no alcanza, `0` / `--` / `INSUFFICIENT`, nunca un número inventado (`docs/no-simulation-audit.md`).
- Fuentes de verdad únicas: umbrales fisiológicos, firma de dedo y modelo de presión (`VITAL_THRESHOLDS.PRESSURE`) → `src/config/vitalThresholds.ts`; DSP/ventanas → `src/config/signalProcessing.ts`; contrato de medición → `src/types/measurements.ts`.

## Arquitectura (lo que no se deduce de los nombres)
- Cadena: `CameraView` → `useFrameLoop` (rVFC) → `useSignalProcessor` → Worker `src/workers/ppgSignal.worker.ts` (`PPGSignalProcessor`) → `ProcessedSignal` → `useSignalRouter` → `useHeartBeatProcessor` (BPM/RR) y `useVitalSignsProcessor` (SpO₂/PA/respiración/arritmias). El DSP corre en Worker; React solo enruta y muestra.
- `Index.tsx` llama `cameraRef.optimizeForFinger(redLevel)` UNA vez al entrar en `STABLE_CONTACT`; el pipeline de colocación de dedo vive en `PPGSignalProcessor` (firma RGB + pulsátil), no en la cámara.
- Presión: `src/lib/finger/fingerPlacementEvidence.ts` es el **ÚNICO** clasificador (modelo transmural). `DC` sube / `AC` se colapsa / varianza plana → `HEAVY`; cobertura baja o pulso débil sin colapso → `LIGHT`; PI cerca del mejor reciente → `IDEAL`. UI y hápticos leen `diagnostics.placementEvidence.pressure` y `pressureScore`. `check:architecture` prohíbe `estimateFingerPressure` y el campo `fingerPressure`.

## Fotometría de cámara (reglas duras)
- **ISP lock diferido**: AE/AWB van en `continuous` mientras se coloca el dedo y se fijan en `manual` una sola vez en `STABLE_CONTACT` (`CameraView.optimizeForFinger`). No "arregles" esto bloqueando manual al abrir la cámara: congelar la escena vacía retrasaba la convergencia ~25–30 s.
- **Orden de `applyConstraints`**: en `advanced`, un entry que falla impide aplicar los siguientes, y Chrome ignora el valor de exposición (iso/exposureTime/EC) enviado en la misma llamada que el cambio a `exposureMode: 'manual'`. Modo primero, valor después, en llamadas separadas; verifica el lock leyendo `getSettings()` tras aplicar (ya expuesto en `getDiagnostics`).
- **Timestamps de sub-frame**: el timestamp de muestra es `metadata.presentationTime` de rVFC (misma base monótona que `performance.now()`, precisión µs); `now` es hora de event loop y arrastra jitter a la fs estimada y a los RR. `mediaTime` puede ser 0 en streams en vivo: úsalo solo como identificador de frame (frames perdidos en `ppgPerf`), nunca como reloj de muestra. No mezcles bases de tiempo en un mismo buffer.
- **Lente ↔ flash**: `facingMode: environment` NO garantiza la lente principal en Android multi-lente (Chrome puede abrir gran angular/tele en Samsung/Huawei) y las labels de `enumerateDevices` dependen de vendor/locale — no filtres cámaras por string de label. Proxy web fiable de "lente junto al flash": `getCapabilities().torch` de la track elegida. El escaneo de co-ubicación (`src/lib/device/lensCoLocation.ts`, ~500 ms con torch) es SOLO diagnóstico de colocación: alerta si la lente activa queda oscura con torch confirmado, pero NO debe usarse como gate de medición ni avanzar filtros de estado dentro de React.
- Todo control ISP va capability-gated y best-effort (`advanced`, nunca `exact`): iOS Safari no implementa modos manuales ni `getCapabilities` completo (Firefox tampoco), el torch iOS <17.5 no existe y Safari 18 devuelve `getSettings().torch` stale. `CameraView` ya prueba 4 sintaxis de torch y verifica con settings — no simplificar.

## Reglas del pipeline (heredadas y vigentes)
- Mantén estimadores y publicación de RR libres de EMAs de presentación: un solo filtro de display, dueño por ref, vive en el signal router y suaviza las muestras aceptadas, para que la latencia de display nunca se apile.
- Mantén snapshots crudos de vitales separados de los valores renderizados; nunca avances un filtro con estado dentro de un updater de React ni en un loop de animación de canvas (la cadencia de replay/render no debe afectar las mediciones).
- Preserva los gates de señal, la aceptación fisiológica de RR y las funciones de límites clínicos al cambiar el suavizado de display; los tests A/B deterministas miden retardo de software, no exactitud clínica.
- Presión = bucle cerrado: el veredicto canónico alimenta el gauge (2D y 3D) y los hápticos. El háptico se dispara solo en `useSignalRouter`, con settle + cooldown; todos los patrones viven en `src/utils/haptics.ts` (nunca llames `navigator.vibrate` fuera de ahí).
- No inventes presión absoluta (mmHg/N): la cámara no mide fuerza. `HEAVY` exige lente sellada + AC colapsada/plana; en la zona intermedia se mantiene el veredicto (histéresis) para no pedir "aprieta más" cuando la AC ya cayó.

## Riesgos y limitaciones
- Edge proxy compatibility must validate each user session and forward that user's JWT with the public key; never use administrative credentials or cross-user caches, so database row policies remain effective.
- Calibration presentation updates must preserve measurement status, precision and missing values; never fill missing modalities or clamp outputs to normal ranges, because calibration is not evidence of a measurement.
- SpO₂ y PA no tienen validación clínica: la PA usa un MLP con etiquetas sintéticas generadas en `training/` (Python); nunca presentes estados `VALID` como exactitud clínica.
- `docs/medical-validation.md` NO existe en este repo; si un protocolo lo cita como referencia, es aspiracional, no una fuente real.

## PROTOCOLO PERMANENTE: investigar antes de programar
- **Obligatorio para todos los cambios:** leer y aplicar `.agents/skills/biobeat-investigacion-integral/SKILL.md` antes de tocar código; respetar `docs/investigacion-visor-optico-2026-11.md` cuando se trabaje en el visor.
- Contrastar medicina/PPG, estándares y documentación técnica primaria, comparar alternativas, analizar riesgos y límites físicos de cada sensor; registrar por qué se elige una solución. La creatividad no justifica atribuir observaciones que la cámara no mide.
- Integrar exclusivamente la evidencia del Worker, el estabilizador y `diagnostics.placementEvidence`; Canvas sólo presenta. Ningún pulso luminoso por temporizador; huella gráfica ilustrativa, nunca patrón biométrico reconstruido.
- **Punto de control indispensable:** tras pulsar Iniciar deben seguir visibles el monitor, la onda, las métricas y la imagen; comprobar sin contacto, punta/yema inclinada, contacto parcial, calidad baja/alta, READY, pérdida de cámara, pausa y movimiento reducido.
- El fallo anterior del 21/11/2026 dejó `reduced` y `nowMs` sin declarar en `ppg3dProjection.ts`. Revisar dependencias de ámbito y ejecutar `npm run check:all` más pruebas móviles si se dispone de entorno; si no, no declarar la entrega verificada clínicamente ni funcional en celular. Mantener cambios visuales acotados, reversibles y sin alterar el pipeline.
