# Plan revisado — Cierre del segundo lenguaje visual (residuales verificados)

## Por qué este plan sustituye al "Plan A"

El Plan A describe un estado del repositorio que **ya no existe**. Verificado contra el código actual:

| Afirmación del Plan A | Estado real |
|---|---|
| `text-[7px]`/`[8px]`/`[9px]`/`[10px]` "por doquier" en `Index.tsx` | **Falso.** 0 ocurrencias de `text-[Npx]` en todo `src/`. `scripts/check-typography.mjs` ya vigila el piso de 11 px en DOM (clases Tailwind arbitrarias, `fontSize` inline, `font-size` en CSS) y no existe ningún `fontSize: <11` ni `font-size: <11px`. |
| Hay que crear `MedicalCard/MetricTile/StatusPill/DeckButton` | **Ya existen** (`src/components/medical/`) y ya se usan: `Index.tsx` importa MedicalCard/MetricTile/StatusPill/MedicalModal (5 modales unificados); `ActionButtons.tsx` usa DeckButton. Todos derivan de `COLOR/RADIUS/SPACE/TYPE/TOUCH`. |
| El splash usa "degradado genérico" | **Ya implementado** el lenguaje fósforo/grilla: `Index.tsx:897-918` (`color-mix` de `COLOR.signalTrace` 12/22 %, malla 28/140 px, máscara radial, glow, `TYPE.MICRO`). |
| "Extender `check-architecture` para el piso de 11 px (hoy solo vigila canvas)" | **Falso por partida doble.** `check-architecture.mjs` no vigila tipografía (vigila módulos canónicos de señal). El piso DOM lo vigila `check-typography.mjs`; el del canvas, el bloque D2 de `src/lib/ui/compositor/__tests__/textMetricsCache.test.ts`. **No se toca `check-architecture`.** |
| Microcopy `·EXP` inconsistente | Convención deliberada con leyenda única (`Index.tsx:2109`, `WebrtcCallWidget.tsx:379`), coherente entre canvas, DOM y nube. **Fuera de alcance**: suprimirla rompería el disclaimer de "producto de bienestar, no dispositivo médico". |

El monitor (canvas clínico + DOM del flujo de medición) ya está tokenizado. La intención del Plan A —excelencia percibida— sigue vigente, pero el trabajo real está en **la periferia del DOM que ve un usuario en fallo** y en **cuatro puntos ciegos que los guardarraíles actuales dejan pasar**.

### Defectos reales encontrados (todos con evidencia)

1. **Tipografía bajo el piso en canvas**, invisible para el test D2 porque su regex exige dígitos pegados a `px`: `ppgCanvasRenderer.ts:2014` (`bold ${compact ? 9 : 10}px`) y `VisionOverlay.tsx:281` (`bold 10px`).
2. **Paleta Tailwind cruda en superficies vivas** (`check-colors` solo detecta hex/rgba y solo escanea `.tsx/.jsx/.css`): `CameraErrorBoundary` (familia `blue-*`, ruta "cámara no disponible"), `SignalProcessingErrorBoundary` (rojo/naranja), `VitalSignsErrorBoundary` (verde), `NetworkErrorBoundary` (amarillo); `toast.tsx` (vivo vía `App.tsx`, con `text-red-300/ring-red-400`); `NotFound.tsx` (página **clara** en app oscura + copy en inglés).
3. **Literales rgba/rgb de paleta Tailwind en superficies vivas que el guardarraíl no ve**: `VisionOverlay.tsx` (green-500 `34,197,94`; sky-400 `56,189,248`; amber-400 `251,191,36`/amber-500 `245,158,11`; red-400 `248,113,113`; slate-200 `226,232,240`; slate-400 `148,163,184`), `PoincarePlot.tsx` (violet-500 `139,92,246`; slate-400/700; rose-500 `244,63,94`; degradado `rgb()` calculado por punto) y `ppg3dProjection.ts` (~50 sitios) — parte de ellos nacen en **una sola fuente**: `toneRgb` y `pressureZoneRgb` de `previewWindow.ts` (8 literales), más negros tintados de lente/aura y el cian propio `0,242,255`.
4. **CSS muerto con paleta sembrada**, 0 usos en `src/**/*.tsx` (verificado por grep): bloque glassmorphism (`index.css:130-179`: `.glass-panel`, `.glass-card`, `.glass-card-interactive` con `emerald-500`, `.glow-emerald/cyan/rose/amber`, `.text-glow-*`), bloque de tokens de adquisición (`index.css:69-81` vars `--acq-*`; `index.css:196-238` clases `.acq-*` y `.badge-exp`) y `.text-gradient-soft` (`tailwind.config.ts:84-95`).
5. **Foco visible desalineado del token**: `index.css:311-313` usa `hsl(var(--ring))` (esmeralda `158 64% 52%`) mientras `COLOR.focus` decidió cian (H 210) para separarse del verde del trazo.

**Excluido a propósito:** `ppgCanvasRenderer.ts` salvo la línea 2014. Su `CLINICAL_PALETTE` es el lenguaje clínico IEC 60601-1-8 y sus rgba son equivalentes exactos a tokens (`0,255,65`=TRACE, `103,232,249`=ALARM_LOW, `253,224,71`=ALARM_MEDIUM, `255,51,51`=ALARM_HIGH).

## Decisiones

- **D1 — Los error boundaries se migran con estilos inline derivados de tokens, no con componentes `medical/*`.** Un boundary no debe renderizar en su fallback componentes que podrían volver a lanzar y reentrar en el mismo boundary. Precedente: `RootErrorBoundary`.
- **D2 — Mapa severidad→color por IEC 60601-1-8 (ya codificado en `tokens.ts`):** Camera→`info`, Network→`warning`, SignalProcessing→`danger`, VitalSigns→`danger` (la acción "Modo Degradado" usa `info`). Se mantiene redundancia forma+color+texto (icono + título + mensaje).
- **D3 — Foco: puente CSS con el patrón ya documentado.** `index.css` declara `--focus-ring` (fallback hex + `oklch(...)`) y `:focus-visible` lo usa; un test de paridad (patrón de `fonts.test.ts`) verifica que coincide con `COLOR.focus.css`/`COLOR.focus.hex`. `check-colors.mjs` amplía su exención de vars a `--(acq|focus)-`.
- **D4 — Sin hover en los botones migrados.** La app es touch-first; la accesibilidad la cubre `:focus-visible`. Los estilos inline no tienen hover y añadir states para ratón es deuda inútil.
- **D5 — El guardarraíl D2 pasa a marcar TODOS los literales numéricos < 11 en líneas con `ctx.font =`.** Los pesos tipográficos son 400/600/700/800 (nunca < 11) y los tamaños dinámicos van como variable (`${px}px`), así que un literal < 11 en una línea de fuente solo puede ser un tamaño.
- **D6 — Nuevo rol `vitalsHrv` en tokens, con el violeta que YA existe** (`CLINICAL_PALETTE.TEXT_VIOLET = '#a78bfa'`). Se nombra un color heredado, no se inventa uno. Se añade a `NON_TEXT_ROLES` del test de tokens para que también quede verificado por contraste.
- **D7 — Tabla de equivalencias** (para no inventar tonos): green-500→`success`; sky-400→`info`; amber-400/amber-500→`warning` (dos ámbares pasan a uno); red-400/rose-500→`danger`; slate-200→`textPrimary` (con alfa); slate-400→`textDim`; slate-700→`border`; violet-500→`vitalsHrv`; blanco/negro literales admitidos.
- **D8 — El degradado por punto del Poincaré se tokeniza con el helper propio del repo**: `mix(COLOR.success.hex, COLOR.info.hex, progress)` de `src/design/color.ts` (mezcla en OKLCH, no en sRGB).
- **D9 — `NotFound.tsx`: migrar estilos a tokens y traducir el copy al español** (app íntegramente en español).
- **D10 — Línea semántica/estética en el proyector 3D.** Se migran solo los colores que significan algo y mapean 1:1 a roles existentes (verdes, ámbares, rojo, cyan de estado, slates de texto). Los **tintes estéticos** quedan como literales admitidos y documentados: negros de lente/aura/panel (`3,8,20`, `4,12,24`, `2,8,18`, `2,6,14`, `1,4,10`, `6,14,28`), el cian propio del proyector (`0,242,255`) y los alfas de blanco. Inventar tokens para esas tintas violaría el principio de no inventar constante visual.
- **D11 — El guardarraíl de rgba se despliega en dos pasos** (avisar → migrar → error), porque el inventario se cierra ejecutándolo.
- **D12 — El CSS muerto se borra, no se comenta.** Convención del repo (deuda verificada, 0 usos).
- **D13 — Los guardarraíles nuevos eliminan comentarios antes de escanear** (lección de `stripComments` en `fonts.test.ts`) y amplían el barrido a `.ts`.
- **D14 — El color por tono tiene UNA fuente: `toneRgb`/`pressureZoneRgb` de `previewWindow.ts`.** Tokenizar esos dos helpers propaga el cambio a todos sus consumidores (proyector 3D, guías) sin editar cada sitio; su test pasa de congelar literales a exigir paridad con tokens, que es un invariante más fuerte. La retícula del proyector NO se colapsa a `pressureZoneRgb` completa: su rama "detectado/ideal" usa el cian propio `0,242,255` (estético, D10), no el verde de `IDEAL`.

## Alcance

**Dentro:** tokens (nuevo rol), 2 violaciones de piso tipográfico, `VisionOverlay.tsx`, `PoincarePlot.tsx`, `previewWindow.ts` (fuente única de color por tono), `ppg3dProjection.ts` (semánticos), 4 error boundaries de dominio, `RootErrorBoundary`, `toast.tsx`, `NotFound.tsx`, foco, borrado de CSS muerto, 3 guardarraíles, docs.

**Fuera de alcance:** `Index.tsx`, `src/components/medical/*`, splash/boot, modales, copy `·EXP`, pipeline de señal, `ppgCanvasRenderer.ts` salvo la línea indicada, `OAuthConsent.tsx` (ver deuda), tintes estéticos del proyector 3D (D10).

## Tareas (en orden; cada una deja `npm run check:all` en verde)

### T0 — Rol `vitalsHrv` en tokens
- `src/design/tokens.ts`: añadir `'vitalsHrv'` a la unión `SemanticRole` y al registro `COLOR` con `vitalsHrv: fromHex('#a78bfa')`, con comentario que cite su origen (`CLINICAL_PALETTE.TEXT_VIOLET`, HRV/Poincaré).
- `src/design/__tests__/tokens.test.ts`: añadir `'vitalsHrv'` a `NON_TEXT_ROLES` y un caso en el bloque "continuidad visual" (`expect(COLOR.vitalsHrv.hex).toBe('#a78bfa')`).

### T1a — Piso tipográfico del canvas
- `src/lib/ui/ppgCanvasRenderer.ts:2014`: `bold ${compact ? 9 : 10}px` → `bold ${TYPE.MICRO}px`. La etiqueta ya se recorta con `trimToWidth` y el baseline `trend.y + (compact ? 12 : 14)` admite 11 px.
- Los literales ≥ 11 del canvas (`769`, `1464`, `1913`, `3dProjection 831/994/1031`) **pueden permanecer**: el piso es el invariante, no una lista blanca.

### T1b — `VisionOverlay.tsx` → tokens (tipografía + color)
- Importar `FONT` desde `@/design/tokens` y `rgba` desde `@/design/color`.
- Fuentes (`139`, `143`, `272`, `276`, `281`, `324`): `bold ${TYPE.LABEL}px ${FONT.mono}`, `${TYPE.MICRO}px ${FONT.mono}`, `${TYPE.LABEL}px ${FONT.mono}`. La línea 281 (10 px) sube a `TYPE.LABEL`.
- Mapas `FINGER_GUIDE_COLORS` / `FACE_GUIDE_COLORS` (`30-42`): pasar de string rgba a `ColorToken` (`ok`→`success`, `info`→`info`, `warn`→`warning`, `danger`→`danger`) y construir el string con `rgba(token.hex, 0.9)`.
- Sitios a migrar manteniendo el alfa actual: `75` (elimina el hack `color.replace('0.9','0.4')` → `rgba(token.hex, 0.4)`), `115`, `130`, `144`, `161`, `182-183`, `197`, `224-225`, `231`, `249` (terna → token por tono), `277`, `282`, `286`, `289`, `292`, `325`.
- `76` (`rgba(0,0,0,0)`) y los blancos (`103`, `119`) pueden permanecer.

### T1c — `PoincarePlot.tsx` → tokens (tipografía + color)
- Importar `FONT` de tokens y `rgba`, `mix` de `@/design/color`.
- `89`→`rgba(COLOR.textDim.hex, 0.4)`; `90`, `147`, `158`, `206`: familias literales (`sans-serif`, `monospace`) → `FONT.sans` / `FONT.mono`.
- `123`→`rgba(COLOR.border.hex, 0.25)`; `169`→`rgba(COLOR.textDim.hex, 0.15)`.
- `195`, `196`, `205` (violet-500) → `rgba(COLOR.vitalsHrv.hex, 0.4/0.05/0.85)`.
- `225` (rose-500) → `rgba(COLOR.danger.hex, 0.6)`.
- `231` (degradado `rgb()` calculado) → `mix(COLOR.success.hex, COLOR.info.hex, progress)`.

### T1d — `previewWindow.ts`: los dos helpers de color pasan a tokens (D14)
- `toneRgb` (`545`): `ok`→`COLOR.success.rgb.join(', ')`; `info`→`COLOR.info.rgb…`; `warn`→`COLOR.warning.rgb…`; `danger`→`COLOR.danger.rgb…`.
- `pressureZoneRgb` (`531`): `LIGHT`→`warning`, `IDEAL`→`success`, `HEAVY`→`danger`, `UNKNOWN`→`textDim`.
- Importar `COLOR` desde `@/design/tokens`. Devuelven el mismo formato (`'r, g, b'`) para no cambiar la firma ni los `rgba(${…}, α)` de los consumidores.
- `src/lib/ui/__tests__/previewWindow.test.ts:227-240`: sustituir los literales congelados por paridad con tokens (`expect(toneRgb('ok')).toBe(COLOR.success.rgb.join(', '))`, etc.) y mantener la aserción de que las tres zonas son distintas entre sí.

### T1e — `ppg3dProjection.ts`: solo colores semánticos (D10, después de T1d)
- Importar `rgba` desde `@/design/color` y `COLOR` desde `@/design/tokens`.
- Procedencia sin cambio visual: `SIGNAL_RGB = '0, 255, 65'` → `COLOR.signalTrace.rgb.join(', ')`; `ARR_RGB = '255, 51, 51'` → `COLOR.alarmHigh.rgb.join(', ')` (valores idénticos, ahora derivados).
- Regla por tripleta: `34,197,94`→`COLOR.success`; `245,158,11` y `251,191,36`→`COLOR.warning`; `248,113,113`→`COLOR.danger`; `226,232,240`→`COLOR.textPrimary`; `148,163,184`→`COLOR.textDim`; `103,232,249`→`COLOR.alarmLow`; `6,182,212`→`COLOR.alarmLow` cuando es la rama "detectado" de un ternario (`809-811`, `721`) y `COLOR.info` cuando es informativo (`314`).
- Retícula (`1813-1819`): `!isDetected ? warning : HEAVY→danger : LIGHT→warning : '0,242,255'` — **no** colapsar a `pressureZoneRgb(zone)`: la rama final es el cian estético (D14).
- Máscara facial (`2107`): `cue.tone === 'ok' ? '34,197,94' : cueRgb` → `cue.tone === 'ok' ? COLOR.success.rgb.join(', ') : cueRgb`.
- **No se tocan**: `0,242,255` (`400`, `744`, `875-877`, `881`, `917`, `1819`), los negros tintados (`692-694`, `805`, `839-842`, `1009`), los alfas de blanco (`479`, `847`, `855`, `891`, `907`, `1510`, `1870`, `1887`) ni los `rgba(${SIGNAL_RGB}/${ARR_RGB}, …)` (ya tokenizados por la procedencia).
- Sitios conocidos a migrar: `314-315`, `713-714`, `717-718`, `721-722`, `725-726`, `760`, `819`, `861`, `927`, `951`, `1032`, `1080-1081`, `1109-1110`, `1329`, `1355` (rama else), `1359` (rama else), `1623`, `1712`, `1814-1818`, `1859`, `2107`. La lista no es exhaustiva: **ejecutar el nuevo check en modo warning y migrar todo offender restante** (D11).

### T2 — Error boundaries de dominio → tokens
Aplicar a `CameraErrorBoundary.tsx`, `NetworkErrorBoundary.tsx`, `SignalProcessingErrorBoundary.tsx`, `VitalSignsErrorBoundary.tsx` (**solo** el bloque `render()` de error; la lógica de retry/degraded/permission no se toca):
- Importar `COLOR, TYPE, RADIUS, SPACE, TOUCH` desde `@/design/tokens`.
- Contenedor: `background: color-mix(in oklch, ${a.css} 8%, transparent)`, `border: 1px solid color-mix(in oklch, ${a.css} 35%, transparent)`, `borderRadius: RADIUS.lg`, `padding: SPACE.lg`. Conservar los `min-h-[400px]` existentes.
- Icono `color: a.css`; título `TYPE.TITLE` + `var(--font-display)` + `COLOR.textPrimary`; cuerpo `TYPE.BODY` + `COLOR.textSecondary`; detalle mono (`text-xs` = 12 px) `TYPE.LABEL` + `var(--font-mono)` + `COLOR.textDim`.
- Botones: `type="button"`, `minHeight/minWidth: TOUCH.MIN`, `borderRadius: RADIUS.md`, fondo `color-mix(in oklch, ${a.css} 20%, transparent)`, borde `color-mix(in oklch, ${a.css} 50%, transparent)`, texto `COLOR.textPrimary`, `gap: SPACE.xs`. Sin hover (D4); foco vía T6. Secundarios: `SignalProcessing` naranja→`COLOR.warning`; `VitalSigns` "Modo Degradado"→`COLOR.info`.

### T3 — `RootErrorBoundary.tsx`: completar con tokens
Ya usa `COLOR.bg/textPrimary/danger`; sustituir números sembrados (`16px`, `18px`, `12px 24px`, `8px`) por `SPACE.xl`, `TYPE.TITLE`, `` `${SPACE.md}px ${SPACE.xl}px` ``, `RADIUS.md`.

### T4 — `src/components/ui/toast.tsx` → tokens
La variante `destructive` **está viva** (`useSignalRouter` ×2, `useHealthAnalysis` ×4, `Index.tsx` ×2).
- Mantener Radix, `cva` para layout/animación (`data-[swipe=…]`, `data-[state=…]`) y la API de variantes (`default` | `destructive`).
- Color a estilos inline derivados de tokens en `Toast`, `ToastTitle`, `ToastDescription`, `ToastAction`, `ToastClose`: superficie `color-mix(in oklch, ${COLOR.surface.css} 95%, transparent)`, borde `COLOR.border.css`, `borderRadius: RADIUS.md`, título `TYPE.LABEL` + `COLOR.textPrimary`, descripción `TYPE.MICRO` + `COLOR.textSecondary`, cierre `COLOR.textDim`; destructiva con acento `COLOR.danger`.
- **Eliminar** `text-red-300`, `text-red-50`, `ring-red-400`, `ring-red-600`, `bg-background`, `text-foreground`, `bg-destructive`, `text-destructive-foreground`, `ring-ring`, `ring-offset-background`, `hover:bg-secondary`. `ToastViewport`: solo posicionamiento.

### T5 — `src/pages/NotFound.tsx` → tokens + español
`bg-gray-100`→`COLOR.bg.css`; `text-gray-600`→`COLOR.textDim.css`; enlace→`COLOR.info.css`; cifra 404→`TYPE.HERO_MID` con `var(--font-display)`; copy→español ("Página no encontrada", "Volver al inicio"). Mantener el `log.warn` de ruta inexistente.

### T6 — Token de foco
- `src/index.css`: declarar `--focus-ring: #3adaf2;` y a continuación `--focus-ring: oklch(0.82 0.13 210);` (patrón fallback documentado en `tokens.ts:54-57`; el hex es `COLOR.focus.hex`, derivado con el `oklchToRgb` del repo y verificado por el test de paridad); `:focus-visible` → `outline: 2px solid var(--focus-ring)`.
- Nuevo test `src/design/__tests__/domTokens.test.ts` (patrón de `fonts.test.ts`, con `stripComments`), dos bloques:
  - **Paridad de foco**: `index.css` contiene exactamente `COLOR.focus.css` y `COLOR.focus.hex`, y `:focus-visible` usa `var(--focus-ring)`.
  - **Periferia habla tokens**: boundaries + `toast.tsx` + `NotFound.tsx` importan `@/design/tokens` y no contienen clases de paleta Tailwind.

### T7 — Borrado de CSS muerto (D12)
- `src/index.css:130-179`: borrar el bloque glassmorphism completo (`.glass-panel`, `.glass-card`, `.glass-card-interactive`, `.glow-emerald`, `.glow-cyan`, `.glow-rose`, `.glow-amber`, `.text-glow-emerald`, `.text-glow-cyan`, `.text-glow-rose`).
- `src/index.css:69-81` y `196-238`: borrar las vars `--acq-*` y las clases `.acq-*` + `.badge-exp` (0 usos).
- `tailwind.config.ts:84-95`: borrar el plugin que añade `.text-gradient-soft` (0 usos; queda solo el plugin vacío → eliminarlo entero si no añade nada más).
- Verificación previa obligatoria: `grep` de cada nombre en `src/**/*.{ts,tsx}` = 0 usos (ya verificado; repetir por seguridad antes de borrar).

### T8 — Guardarraíles (último, después de T0–T7)
- **D2** (`textMetricsCache.test.ts`): marcar todo literal < 11 en líneas con `ctx.font =` (D5) y añadir `src/components/VisionOverlay.tsx` a `CANVAS_SOURCES`.
- **`scripts/check-typography.mjs`**: añadir `text-\[(\d*\.?\d+)(rem|em)\]` en tsx/jsx (px = valor × 16) y `font-size:\s*(\d*\.?\d+)(rem|em)` en css, con el piso de 11 px.
- **`scripts/check-colors.mjs`**, tres reglas nuevas (todas con comentarios eliminados antes de escanear, D13, y escaneando también `.ts`):
  1. **Clases de paleta Tailwind** → error `PALETTE_CLASS_VIOLATION`, allowlist vacía: `(text|bg|border|from|to|via|ring|fill|stroke|shadow|outline|decoration|caret|accent)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}`.
  2. **Literales rgba/rgb no blancos ni negros** → **warning primero** (D11): ejecutar, migrar todo offender fuera de las exclusiones, y solo entonces promover a error.
  3. **Excepciones admitidas** (lista explícita en el script): `ppgCanvasRenderer.ts`; `src/design/tokens.ts`, `src/design/color.ts`; carpetas `__tests__`; r=g=b=255 y r=g=b=0; y las tripletas estéticas del proyector (D10): `0,242,255`, `3,8,20`, `4,12,24`, `2,8,18`, `2,6,14`, `1,4,10`, `6,14,28`.
  - Ampliar la exención de vars de `--acq-` a `--(acq|focus)-` (T6).
  - **Higiene posterior a T7**: quitar `#020814` de `ALLOWED_HEX` y reescribir el comentario que lo justificaba citando `.glass-phase` (T7 borra su único uso, `index.css:274`). `#64748b`/`#94a3b8`/`#050505` se mantienen: su único uso real está en `ppgCanvasRenderer.ts`, que el script se salta.

### T9 — Documentación
- `docs/ARCHITECTURE.md`: añadir una sección `## Presentación — tokens` justo después de `## Fuentes de verdad (anti-duplicación)` (hoy no existe sección de presentación): "todo el color y la tipografía visibles —incluidos boundaries, toast, 404, guía de visión, Poincaré y proyector 3D (semánticos)— derivan de `src/design/tokens`; los únicos literales admitidos son blanco/negro y las tintas estéticas documentadas del proyector 3D. Guardarraíles: `check:typography` (piso DOM 11 px), `check:colors` (paleta Tailwind + literales rgba) y el bloque D2 de `textMetricsCache.test.ts` (piso del canvas)".
- Documentar la lista de excepciones estéticas del proyector 3D (D10) junto a la regla, para que la próxima persona sepa que son decisiones, no olvidos.

## Verificación

1. `npm run typecheck`, `npm run lint`.
2. `npm run check:orphans`, `npm run check:architecture`, `npm run check:feedback`, `npm run check:no-sim`.
3. `npm run check:typography` y `npm run check:colors` (pasan tras T0–T7; en T8 deben seguir pasando con el endurecimiento).
4. `npm run test` — especialmente `src/design/__tests__/{tokens,color,fonts,medical-components}.test.ts`, `textMetricsCache.test.ts` (D2 debe fallar antes de T1a/T1b y pasar después), `src/lib/ui/__tests__/previewWindow.test.ts` (tras T1d exige paridad con tokens, no literales congelados), el nuevo `domTokens.test.ts` y los tests de layout del canvas (`renderBudget`, `renderPacing`, `visualFeedback`, `ppg3dProjection`) — T1e no debe mover coordenadas.
5. `npm run build` y `npm run check:no-sim:dist`. Cierre: `npm run check:all`.
6. Manual obligatorio (`npm run dev`):
   - Denegar permiso de cámara → `CameraErrorBoundary` en lenguaje clínico (cian), botones ≥ 44 px.
   - Ruta inexistente → `NotFound` oscura y en español.
   - Toast de validación (edad inválida en Ajustes) y toast destructivo real ("Error de análisis") → superficie y acento de tokens.
   - Guía de visión: modo dedo (reticle/ROI/vector) y modo facial (cajas, ROIs, vector de alineación, LED, etiquetas) → comparar antes/después: cambian los tonos (D7), se mantienen jerarquía y alfas.
   - Poincaré (HRV): puntos, elipse SD1/SD2, eje, línea de identidad → degradado por `mix()` en OKLCH.
   - **Toggle 3D activado**: lente, aura detectada/no detectada, partículas, rim, estela, retícula y badges de estado → solo cambian los tonos semánticos; los negros de lente y el cian propio deben verse idénticos. Las etiquetas de guía y el anillo de presión cambian de tono por T1d (una sola fuente).
   - Tabular por deck y modales → anillo de foco cian en todos los controles.
   - `prefers-reduced-motion: reduce` → sin animaciones nuevas.

## Rollout y reversión

- **Un commit por tarea** (T0…T9), con el prefijo que siga el repo. Cada commit deja `npm run check:all` en verde, así que cualquier tarea se revierte sola sin arrastrar a las demás.
- Si el check manual de una tarea revela un tono inaceptable, se revierte esa tarea y se reevalúa solo su tabla de equivalencias (D7 / D10); las demás tareas no dependen de ella salvo T1d→T1e (fuente única de color por tono) y T0→T1c (`vitalsHrv`).
- Los guardarraíles se endurecen **al final** (T8): hasta entonces, el código antiguo sigue pasando CI, de modo que una reversión nunca deja el repo en rojo.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Cambio de tono visible en guía de visión, Poincaré y proyector 3D | Es el objetivo (un solo lenguaje); validación manual con comparación antes/después y alfas conservados. Los tintes estéticos del 3D están excluidos expresamente (D10). |
| `toneRgb`/`pressureZoneRgb` son fuente única: cambiarlos mueve el tono de TODAS las guías del proyector de golpe | Es la consecuencia deseada de D14 (evita 50 ediciones divergentes); se verifica en el check manual con el toggle 3D y en `previewWindow.test.ts`, que ahora exige paridad con tokens. |
| El regex D5 más estricto marque futuros literales legítimos | Un literal < 11 en una línea `ctx.font` solo puede ser un tamaño (pesos 400/600/700/800; tamaños dinámicos como variable). |
| Regla de rgba promovida a error con offenders no inventariados | Despliegue en dos pasos (D11): warning → inventario → migración → error. |
| Borrar CSS que alguien crea muerto | Cada nombre se re-verifica con grep inmediatamente antes de borrar (T7); los grep actuales dan 0 usos. |
| Regresión visual en la tira de tendencia compacta al subir 9/10→11 px | `trimToWidth` recorta la etiqueta y el baseline admite 11 px; verificar con viewport < 380 px. |
| Tocar toast rompa animaciones de Radix | Solo se mueve color a inline; las clases `data-[state]/data-[swipe]` se conservan intactas. |

## Deuda documentada (fuera de alcance, con motivo)

- `src/pages/OAuthConsent.tsx` sigue la paleta shadcn heredada (`bg-card`, `text-muted-foreground`, `bg-primary`). Página secundaria previa al monitor. Migración en un movimiento: remapear `--background/--foreground/--primary/--accent/--ring/--destructive` de `index.css` a valores derivados de tokens con test de paridad (mismo patrón que T6).
- `ppg3dProjection.ts`: dos cianos distintos para el estado "detectado" (`0,242,255` estético y `103,232,249` = `alarmLow`). Se conservan por decisión (D10); unificarlos es un cambio de identidad visual que debe pedirse expresamente.
- Literales blanco/negro en `Index.tsx`, `ActionButtons.tsx`, `MedicalModal.tsx`: admitidos por el guardarraíl; se convierten con `rgba(token.hex, α)` solo cuando ya se edite esa línea.
- Tamaños literales ≥ 11 en canvas: legales (el piso es el invariante); pendiente de decidir si el test D2 debe emitir warning para empujar su tokenización.
