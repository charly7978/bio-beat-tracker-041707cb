# Deuda visible — Depuración profunda (2026-10-11)

> ACTA DE CONVERGENCIA ADVERSARIAL (Fase 6 del gate): 5 rondas con dos jueces
> independientes. Rondas 1-4 produjeron 10+21+12+28+3 objeciones; TODAS las
> de código se corrigieron y verificaron; las estructurales quedaron DERIVADAS
> (D1-D4, justificadas abajo). Ronda 5 final: Juez de Correctitud =
> CERO OBJECIONES, Juez de Propósito = CERO OBJECIONES, cero previas mal
> cerradas. Criterio C1-C5 cumplido sobre esta versión del working tree.

Derivadas a mejora (válidas pero fuera del alcance "sin dañar" de esta pasada).
Cada una requiere refactor con riesgo de regresión y debe hacerse en PR propio
con tests dedicados. Nada de lo listado bloquea el uso actual (tsc/lint/
guardrails/822 tests/build verdes).

## D1 — Historia git aún contiene `.env` con secreto
- Estado: `.env` des-trackeado del índice (`git rm --cached`), `.gitignore`
  con `.env*` (negación `!.env.example` al final, orden correcto), pngs de
  `.playwright-mcp/` y `diag.tmp.txt` des-trackeados. El secreto SIGUE en
  commits viejos.
- Nota: `.env` solo contiene URL + project ID + publishable key (pública por
  diseño del cliente web); no hay `service_role`. `.env.local` (con token
  OIDC local) nunca estuvo trackeado y sigue solo en disco: no se borra ni
  se versiona (borrarlo rompería el entorno local; versionarlo filtraría).
- Nota de proceso: los cambios de esta pasada están en working tree a
  propósito (política: solo commitear cuando se pide explícitamente).
  El commit + push coordinado, la rotación de la clave en Supabase y la purga
  con `git filter-repo`/BFG requieren aprobación explícita del propietario
  (reescriben historia compartida).

## D2 — Unificaciones de dominio (no merges mecánicos)
- `displaySmoothing` UI (funciones) vs `DisplaySmoothing` procesador (clase
  con hold): comparten `adaptiveEma.ts` como fuente de verdad. Unificar exige
  decidir semántica de hold en UI.
- `RingF32` (Float32Array DSP) vs `CircularBuffer` (objetos PPG con timestamp):
  documentados como canónicos separados. Unificar en `Ring<T>` genérico exige
  probar hot-path sin regresión de GC.
- Háptica dual (`utils/haptics.ts` + `feedback/*`): permitida por
  `scripts/check-feedback.mjs`. Unificar exige migrar todos los call-sites y
  política de `feedbackHub`.
- Sonido dual (`utils/soundUtils.ts` aviso discreto de fin de sesión, exento
  en el guardrail, vs `feedback/audioEngine.ts` motor rítmico): unificar exige
  mover el aviso al hub sin romper preferencia de audio.
- Detectores (Aboy/Elgendi/Ensemble/consenso), coverage de dedo x6, render PPG
  x4, hooks de tubería x4, stores fragmentados, `Index.tsx` god-page (~1900
  líneas): son decisiones de arquitectura, no basura. Cada unificación es un
  PR con benchmarks y tests de regresión.
- `mlpWeights.ts` (pesos en código): mover a asset versionado/cargable exige
  pipeline de carga + validación de integridad.

## D3 — Vendor Lovable (`mcp-js`, `lovable-tagger`, ruta `/.lovable/*`, `previewAuthStorage`)
- Retirar el plugin de build y la ruta exige verificar que ningún flujo
  (preview auth, MCP tools) los necesite en el entorno de despliegue actual.
  Riesgo de romper preview/CI. PR propio con prueba en entorno real.

## D4 — Endurecimientos no aplicados
- `tsconfig` permisivo (`noUnusedLocals:false`, `skipLibCheck:true`, tests
  excluidos): activarlo revela cientos de errores latentes; PR propio.
- Lockfiles duales (`bun.lock` + `package-lock.json`): `package-lock.json` se
  regeneró tras quitar `firebase`/`react-slot`; `bun.lock` requiere `bun install`
  (no ejecutado aquí). Unificar gestor exige decisión del equipo.
- `any` residuales (Sentry, GPU, Capacitor) y telemetría: tipar cada
  integración con sus tipos oficiales en PR propio.
- Chunk ~823KB sin code-split y `docs/repository-cleanup.md` obsoleto:
  code-split con `lazy()` + medición, y reescritura de docs, en PR propio.

## Verificado en esta pasada (evidencia ejecutada)
- `tsc --noEmit` OK · `eslint` OK · `check-orphans` OK (244 files) ·
  `check-architecture` OK · `check-no-sim` OK · `check-feedback` OK ·
  `vitest` 88 files / 831 tests passed (+3 files/+9 tests nuevos:
  `webrtc.test`, `ringGuards.test`, `loggerSilent.test`) · `vite build` OK.
- Cero `alert()`/`confirm()` en `src` (borrado destructivo con doble toque +
  auto-desarme a 5 s, sin `window.confirm` bloqueante). Cero `console.*` en
  `src` salvo el central `utils/logger.ts` (`error` nunca silenciado ni con
  `silent`) y logs de un test (excluido de lint/typecheck por diseño).
- Deps muertas eliminadas: `firebase`, `@radix-ui/react-slot`
  (+ `package-lock.json` regenerado; `bun.lock` requiere `bun install`).
- Bugs reales corregidos: leak de intervalos en `audioEngine`
  (`setInterval` recursivo → `setTimeout` one-shot con limpieza previa);
  constructores `CircularBuffer`/`RingF32` validan tamaño; `webrtc`
  fail-safe con validación host:puerto y TURN solo con credenciales completas;
  `.gitignore` con orden de negación correcto.
