# Guía visual 3D — Procedencia de modelos y política de degradación

## Modelos auto-hospedados (offline-first)

Los assets viven en `public/` y se empaquetan con la app. Cero red en runtime.

| Asset | URL oficial | Fecha descarga | SHA-256 |
|---|---|---|---|
| `public/models/hand_landmarker.task` | https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task | 2026-10-11 | `FBC2A30080C3C557093B5DDFC334698132EB341044CCEE322CCF8BCF3607CDE1` |
| `public/models/blaze_face_short_range.tflite` | https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite | 2026-10-11 | `B4578F35940BF5A1A655214A1CCE5CAB13EBA73C1297CD78E1A04C2380B0152F` |
| `public/wasm/` | Copiado del tarball npm `@mediapipe/tasks-vision@0.10.14` (misma versión que `package.json`) | 2026-10-11 | Ver `package-lock.json` |

## Runtime

- `@mediapipe/tasks-vision@0.10.14` (pin exacto), import dinámico solo al arrancar medición.
- Delegate GPU con fallback CPU. Sin WebGL → `DISABLED` elegante.
- Throttle fuera del hot-path PPG: mano 100 ms, rostro 150 ms. Nunca roba fps al worker de señal.

## Política de degradación honesta

| Estado | Comportamiento |
|---|---|
| `READY` | Landmarks reales deforman la guía viva |
| `DEGRADED` | Guía estática con señal clásica (heurística de color) |
| `DISABLED` | Sin guía ML, solo video + señal clásica |
| Fallo de hash | `DEGRADED`, nunca landmarks inventados |

## Regla conjuntiva

El ML **nunca valida una lectura por sí solo**. La geometría solo puede retrasar/exigir
más frames estables, jamás adelantar OPTIMAL. La autoridad final es la evidencia de
señal (firma de hemoglobina, pulsatilidad, firma de contacto).
