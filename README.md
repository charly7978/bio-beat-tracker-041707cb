# Bio-Beat Tracker

Estimación de bienestar por fotopletismografía (PPG) con cámara.
**Producto de bienestar general — no es un dispositivo médico.**

## Requisitos

- Node.js 20+ y npm (o Bun — elige uno; CI usa Bun).
- Copiar `.env.example` a `.env` y completar `VITE_SUPABASE_URL`,
  `VITE_SUPABASE_PROJECT_ID` y `VITE_SUPABASE_PUBLISHABLE_KEY`.
- JAMÁS commitear `.env` ni claves de firma Android (`CAPACITOR_*` solo vía entorno CI).

## Scripts

```sh
npm run dev        # Vite dev (puerto 8080)
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit (estricto)
npm run test       # Vitest
npm run build      # Build producción
npm run check:all  # lint + typecheck + orphans + architecture + feedback + no-sim + test + build + no-sim:dist
```

Guardarraíles propios en `scripts/`: `check-orphan-imports`, `check-architecture`
(anti-duplicación), `check-feedback` (vibración/audio solo vía `src/feedback/`),
`check-no-simulation` (+ variante `dist` post-build).

## Arquitectura

Ver `docs/ARCHITECTURE.md`. Flujo: `CameraView → PPGSignalProcessor →
HeartBeatProcessor → VitalSignsProcessor → Index`.
Fuente única por concepto: `adaptiveEma` (núcleo EMA), `displaySmoothing`
(funciones UI) + `DisplaySmoothing` (clase con hold en procesador),
`RingF32` (DSP numérico) vs `CircularBuffer` (puntos PPG para render),
`feedback/` (hápticos/audio rítmico) + `utils/soundUtils` (solo tono de
sesión terminada) + `utils/haptics` (adaptador delgado al vocabulario).

## Stack

Vite + React 18 + TypeScript estricto + Tailwind + shadcn-ui (toast) +
Supabase + Capacitor (Android) + Vitest.
