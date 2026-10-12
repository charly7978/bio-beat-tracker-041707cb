# Plan: Guía viva de colocación del dedo + viaje visual del monitor cardíaco

## Problema

La app indica "PERFUSIÓN ÓPTIMA" / "MANTÉN ASÍ" / "PERFECTO" (verde) cuando el dedo está mal colocado y la medición no es confiable. La ventana visualizadora no guía al usuario hacia la posición exacta.

## Diagnóstico (evidencia en código)

Cadena exacta del falso verde, cuatro agujeros conectados:

1. **Badge verde sin posición** — `resolveStatusBadge` (`src/lib/ui/acquisitionStatus.ts:70-74`, dibujado en la ventana 3D): solo exige `detected` (umbral permisivo: `MIN_COVERAGE: 0.09` = ~9% de tiles rojos), no saturación, `contactState !== 'UNSTABLE_CONTACT'` y `quality >= 30` (la publicación de BPM pide 10). Ninguna condición mide **dónde** está el dedo.
2. **Presión "IDEAL" auto-cumplida** — `estimateFingerPressure` (`src/modules/signal-processing/PPGSignalProcessor.ts:1554-1573`): la cobertura se mide sobre un ROI que **sigue al dedo** (`trackedCentroid` → `computeRoiRect`, ROI = 82% del lado corto). El ROI se recentra en el dedo, la cobertura queda 0.82-0.88 → `IDEAL` → cue `HOLD` "MANTÉN ASÍ" (`src/lib/ui/previewWindow.ts:268-275`) aunque el dedo cubra medio lente.
3. **Retícula ciega** — la corrección viva (`tipOffset`) solo existe con los 21 landmarks de MediaPipe (`visionHandLandmarks` → `src/pages/Index.tsx:1161`). Con el dedo **sobre** el lente la cámara ve piel, no mano: `hasLm = false` → la rama `CENTER` ("centra la yema") es código muerto en la práctica.
4. **Veredicto óptico = presión, no posición** — `contactModel` (DC + pulsatilidad) da OPTIMAL a un dedo bien apretado pero mal colocado → `resolveAcquisitionStatus` = `VALID` → badge verde.

Hallazgo de arquitectura: `design/phaseModel.ts` (M0_IDLE→M4_RESULT, "un héroe por fase", énfasis de datos) existe y está testeado, pero `derivePhase` **no se consume en producción** (solo tests). La pantalla real tiene 4-6 textos compitiendo (header + badge + hint + cue + manómetro + barra SQI) y **tres superficies pueden decir "todo bien" a la vez** (badge 3D, cue 3D, píldora 2D).

Literatura de referencia (verificada en research): contacto/área↔presión↔calidad (arXiv:1902.09044), SQI mostrado al usuario para optimizar colocación (OpenPPG, CinC 2025), control de presión por amplitud con feedback en vivo (CamPressID, TU Delft 2022), campana de presión por contactabilidad, feedback multimodal co-localizado y proporcional (estudios VR médicos 2026), **calibración de confianza**: el usuario debe saber cuándo confiar (estudios de apps de salud 2026), explicabilidad = confianza (EyeGuide), simplicidad + estética = preferencia (JMIR 2022), persistencia de fósforo CRT en Canvas2D (técnica de decaimiento exponencial + grosor por velocidad), marching squares/metaballs para contornos orgánicos desde campos escalares.

## Decisiones tomadas

| Decisión | Resolución |
|---|---|
| Fuente de verdad de posición | Geometría de cobertura derivada de la imagen sobre **ROI fijo** centrado en el eje óptico (datos ya existentes: rejilla 5×5 + rect del ROI en coords de frame). Sin ML; funciona con el lente cubierto |
| Alcance | Viaje completo (splash → colocación → medición → resultado) en 3 fases ordenadas |
| Superficie | Híbrido: héroes (texto, ilustración, banners) en DOM; visuales vivos guiados por datos en canvas. DOM a ~10Hz, canvas a 60fps |
| Onda | Persistencia de fósforo sutil (~1s), grosor modulado por velocidad, desactivable, congelada con `prefers-reduced-motion` |
| Voz | **Sin apoyo verbal/audio de guía** (constraint del usuario). Solo visual, cálido y explicativo por escrito. El audio/háptico por latido existente queda intacto |
| Silueta | Campo escalar continuo (`combinedScore` por tile) + metaballs de base radial + marching squares con interpolación → contornos orgánicos multinivel. Costo cero en el hot loop |
| Movimiento | Muelles críticamente amortiguados (integración con substeps), hit-stop 60-100ms, trauma-shake² en degradaciones; todo bajo `prefers-reduced-motion` y presupuesto medido |
| Render | Canvas2D como ruta principal (WebView de Capacitor sin WebGPU garantizado — `renderBackend.ts`); WebGPU solo acelerador opcional futuro |

## Restricciones duras

- **CPU móvil ≤ 1.2 GHz**: toda adición de trabajo por frame se mide y se degrada sola (`renderBudget`/`renderPacing` existen).
- **PROHIBIDO CÓDIGO SIMPLIFICADO O BÁSICO**: lógica avanzada, pura y visible; nada de atajos.
- **Accesibilidad**: tokens con piso 11px y contraste testeado (`src/design/tokens.ts`, tests en `__tests__/tokens.test.ts`), espejo sr-only (nunca remover), redundancia color+forma+texto (paleta IEC 60601-1-8 ya mapeada).
- **Skill Vercel React cargada**: sin dependencias pesadas nuevas, imports directos (nada de barrels), overlay memoizado con deps primitivas, listeners pasivos, estado del overlay a 10Hz no 60fps.
- **Honestidad**: la interfaz NUNCA muestra verde óptimo sin posición válida + señal cardíaca viva (trust calibration).

---

## FASE 1 — Honestidad conjuntiva + ventana de colocación (ARREGLA EL BUG)

### T1. Módulo puro de geometría de colocación — `src/lib/finger/fingerPlacementGeometry.ts` (NUEVO)
- Entrada: campo de scores por tile (`Float32Array(25)` = `combinedScore` de cada tile), rect del ROI en coords de frame (`roiX, roiY, roiW, roiH` de `computeRoiRect`), dimensiones de frame.
- Caja del lente FIJA: cuadrado centrado de lado `min(w,h) × ROI_SIZE_FRACTION` (0.82) — coincide con el recorte central que ve el usuario en la ventana.
- Mapeo tile→frame por el rect real (el ROI sigue al dedo; el campo se construye en espacio de frame; la caja del lente no se mueve → un dedo en el borde da cobertura baja, offset y fuga: honesto).
- Salidas (todas puras, testeables):
  - `lensCoverage` [0..1]: fracción pesada de la caja del lente con campo ≥ umbral (interpolación bilineal del campo real, NO metaball).
  - `tipOffset {x,y}` [−1..1]: centroide del campo dentro de la caja (0 = eje óptico).
  - `borderLeak` [0..1]: fracción del anillo fronterizo de la caja con campo < umbral (proxy de fuga de luz).
  - `stability` [0..1]: 1 − delta normalizado frame a frame (EMA que mantiene el llamador).
- Tests: `src/lib/finger/__tests__/fingerPlacementGeometry.test.ts` — pad centrada completa (coverage≈1, offset≈0), descentrada 50% (offset direccional), dedo en el borde (leak alto, coverage bajo), vacío (0), ROI clampado en borde de frame.

### T2. Cableado en el procesador — `src/modules/signal-processing/PPGSignalProcessor.ts`
- Tras la clasificación de tiles (donde ya existe `tileMetrics` + rect del ROI; verificar que la clasificación corre sin guarda — la guarda `MIN_FINGER_TILES_FOR_WEIGHTING` solo afecta el promedio ponderado), llamar a la geometría y guardar el campo EMA previo.
- `buildFingerDiagnostics` emite `placement: { lensCoverage, tipOffset, borderLeak, stability }`.
- `src/types/signal.d.ts`: añadir `placement?` a `diagnostics`.
- `src/config/vitalThresholds.ts`: bloque `PLACEMENT_GEOMETRY` con umbrales iniciales exportados (`LENS_COVERAGE_MIN: 0.80`, `BORDER_LEAK_MAX: 0.30`, `CENTER_TOLERANCE` reutilizando `RETICLE_TOLERANCE: 24`, `STABILITY_MIN: 0.55`) — valores a tuning empírico (T7).
- `estimateFingerPressure`: mantener la campana, pero atar `IDEAL` también a `PI` cuando coverage ≥ 0.88 (ya existe la guarda PI<0.0006) y NO devolver IDEAL si `borderLeak` excede el máximo (la presión no puede ser ideal si entra luz por el borde).

### T3. Autoridad única del cue — `src/lib/ui/previewWindow.ts`
- `FingerPlacementCueInput` gana `placement?` y `signalLive?: boolean` (derivado de `acquisitionStage === 'READY'` + calidad ≥ ADEQUATE).
- `resolveFingerPlacementCue` reescrito (conjuntivo, en orden de prioridad):
  1. Sin detección → `COVER` "APOYA LA YEMA COMPLETA".
  2. `lensCoverage < MIN` o `borderLeak > MAX` → `COVER_MORE` con causa concreta en el detalle.
  3. `|tipOffset| > tolerancia` → `CENTER` con dirección (↑↓←→) — reemplaza la rama muerta de landmarks; los landmarks MediaPipe quedan como refinamiento secundario cuando existan.
  4. Presión HEAVY → `RELEASE`, LIGHT → `PRESS` (copy existente + causa).
  5. `signalLive` falso → `STABILIZE`.
  6. **Solo si todo pasa** → `HOLD` (verde) — nunca antes.
- Histéresis: el cue no baja de tono por frames aislados (usar `stability`/EMA ya existente en el llamador).
- Tests `previewWindow.test.ts`: HOLD imposible con coverage/offset/leak malos o `signalLive` false; mapeo de dirección; tonos.

### T4. Badge honesto — `src/lib/ui/acquisitionStatus.ts`
- `resolveStatusBadge` consumiendo el MISMO cue (fuente única): nuevos estados intermedios `COLOCA EL DEDO` → `CUBRE EL LENTE` → `CENTRA LA YEMA` → `AJUSTA LA PRESIÓN` → `ESTABILIZANDO` → y solo entonces `PERFUSIÓN ÓPTIMA` (verde) cuando cue === HOLD && `signalLive` && quality ≥ `ADEQUATE_SQI` (12, no 30).
- Tests de invariantes: badge verde ⟺ cue HOLD.

### T5. Copia única — `src/lib/ui/monitorCopy.ts` (NUEVO, puro + test)
- Todos los strings en un solo módulo (consumido por canvas, DOM y sr-only). Borradores (visual-only, cálido, explicativo):
  - M1 início: "Apoya la yema sobre el lente y el flash" / detalle: "Sin presionar. La luz necesita atravesar tu piel."
  - Cobertura: "Cubre el lente completo" / "Tu pulso se lee donde la luz atraviesa la piel."
  - Centrado: "Mueve el dedo ↑" (direccional) / "Centra la yema en el anillo."
  - Fuga: "Sella los bordes" / "La luz se escapa por el borde."
  - Presión: "Apoya un poco más" / "Suelta un poco — el pulso se aplana si aprietas."
  - Estabilizando: "Quieto… estabilizando" + %.
  - Midiendo: "Midiendo" / "Mantén el dedo quieto."
  - Verde real: "Contacto perfecto — ya mido tu pulso."

### T6. Ventana de colocación rediseñada — `src/lib/ui/ppg3dProjection.ts`
- `drawVisionGuidance3D` reescrito sobre el nuevo cue:
  - **Silueta orgánica**: campo metaball (`score²·R²/(d²+ε)`) muestreado en rejilla de render 64×64 sobre la caja del lente → marching squares con interpolación (helper puro nuevo `src/lib/ui/marchingSquares.ts` + test) → 2-3 iso-bandas (0.35/0.55/0.75) como curvas de nivel topográficas + relleno suave. La animación ES el dato.
  - **Punto vivo + flecha**: centroide del campo y dirección de corrección, movidos por muelle críticamente amortiguado (`src/lib/ui/springPhysics.ts` + test; integración con substeps fijos).
  - **Partículas de fuga**: pool ≤60 partículas advocadas por el gradiente hacia los huecos (donde se escapa la luz); desactivadas con reduced-motion.
  - **Manómetro** con palabras (FLOJA/IDEAL/FUERTE), no solo color.
  - **Ruido decorativo fuera**: láser/partículas/reflejos se apagan o reducen mucho en M1 (compiten con la guía); pueden volver sutiles en M3.
- `drawFloorOpticalLens3D`/chasis: conservar identidad 3D (ventana dentro del monitor sobre la rejilla — decisión del usuario), ajustar paleta por estado.
- Paridad 2D: `src/lib/ui/ppgCanvasRenderer.ts` (`drawLiveFingerOpticalLens` + `drawPhaseGuidancePill`) con el mismo cue y silueta simplificada (solo contornos).
- **Jerarquía**: cablear `derivePhase` de `design/phaseModel.ts` (extendido con estados de colocación) como autoridad de héroe-por-fase; `phaseAdapter.ts` consume el cue.

### T7. Overlay DOM — `src/components/monitor/PlacementGuideOverlay.tsx` (NUEVO)
- Héroe por fase: instrucción principal grande (token `TITLE/HERO`), detalle explicativo, ilustración SVG del apoyo correcto (yema sobre lente+flash, presión neutra) animada con respiración sutil, banners de error prominentes (TORCH_UNAVAILABLE/SATURATED/LOW_FPS dejan de ser texto de 11px).
- Asentado en la misma perspectiva 3D que la elipse del canvas (CSS `perspective/rotateX`).
- Actualizado a ~10Hz desde el snapshot (nunca 60fps), `React.memo`, deps primitivas.
- `src/components/PPGSignalMeter.tsx`: montar el overlay; mantener y NO duplicar el sr-only live region existente.

---

## FASE 2 — Experiencia de medición

### T8. Onda con fosforo — `src/lib/ui/phosphorTrail.ts` (NUEVO) + integración
- Canvas de feedback: no limpiar, pintar negro a alpha bajo por frame (decaimiento exponencial ~1s, ~0.025×traza) + grosor de trazo modulado por velocidad (`base·(0.6+1.2/(1+speed·0.25))`) con strokes por lotes; bloom solo en el núcleo (`shadowBlur` es caro).
- Aplicado a la onda de la ventana 3D (`drawCardiacWave`) y al plot 2D (`drawMainPlotArea`).
- Toggle en `src/stores/feedbackSettings.ts`; auto-degradación si el presupuesto de fps cae; congelado con `prefers-reduced-motion`.

### T9. Canales de feedback (juice) — `src/lib/ui/` + hooks existentes
- Hit-stop 60-100ms al pasar a verde real; trauma-shake² suave al degradar (contacto perdido, saturación); anticipación/seguimiento en entradas del overlay; flash de confirmación.
- Háptico: firmas nuevas por transición de estado reutilizando `hapticLanguage.ts`/`hapticPolicy.ts` (existentes). Audio por latido existente intacto.

### T10. La ventana se retira — Layout M2/M3
- M2 (estabilizando): anillo de progreso + % héroe + "Quieto… estabilizando".
- M3 (midiendo): la ventana se reduce a PIP; héroe = BPM grande con morph spring; la onda late; aura de la ventana vinculada al pulso real (solo cuando `signalLive`).

---

## FASE 3 — Cuidado de extremo a extremo

### T11. Splash con tutorial — `src/pages/Index.tsx`
- Reemplazar las 4 tarjetas de jerga (Pipeline/Engine/Analytics/Security) por primer ilustrado de 3 pasos: (1) apoya yema sobre lente+flash, (2) sin presionar, (3) quieto 90s. Nota honesta de qué se mide y qué no (trust calibration). Tutorial interactivo > tonos de audio (EyeGuide).

### T12. Resultado con calidad visible — diálogo de resultados
- Panel "Calidad de esta medición": frames válidos, SQI medio, PI medio, veredicto de validación, qué se validó. El usuario ve el esfuerzo detrás del número.

### T13. Limpieza (cultura del repo)
- Eliminar código muerto descubierto: rama `hasLandmarks`/`tipOffset` de landmarks si queda sustituida, textos verdes duplicados, y cualquier helper huérfano tras el recableado (borrado proactivo, sin pedir permiso).

---

## Validación

1. **Unitarios** — `npx vitest run` (suite completa; config: jsdom, threads):
   - `fingerPlacementGeometry.test.ts` (5 escenarios de T1).
   - `previewWindow.test.ts` (conjunción: nunca HOLD con placement malo o signalLive false).
   - `acquisitionStatus.test.ts`, `phaseModel.test.ts`, `phaseGuidance.test.ts` (invariantes verde ⟺ HOLD).
   - `marchingSquares.test.ts`, `springPhysics.test.ts` (contorno conocido; muelle converge sin overshoot con substeps).
   - `PPGSignalProcessor.test.ts` (emite `diagnostics.placement`).
2. **Visual** — Playwright MCP (skill webapp-testing) con feed de diagnósticos mockeado: capturas de las 5 fases × colocación buena/mala (8 escenarios: centrada, borde, media cobertura, inclinada, muy suave, muy fuerte, flash tapado, movimiento) en `.playwright-mcp/`.
3. **En dispositivo** — checklist con los 8 escenarios reales: verificar que NUNCA aparece verde con posición incorrecta y que cada estado ofrece la acción correcta.
4. **Rendimiento** — verificar fps y presupuesto en dispositivo gama media; la persistencia de fosforo y las partículas se auto-degradan.

## Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Canvas2D feedback + partículas en CPU 1.2GHz | Presupuesto medido, auto-degradación, partículas solo en M1, reduced-motion apaga |
| Usuarios que antes veían verde ahora ven "ajusta" | Copy que guía y explica la causa (no regaña); testeado en checklist |
| Posición del flash varía por dispositivo | Guía verbal/ilustrada, sin marcador anclado al frame |
| Parpadeo al acercar el dedo | EMA + histéresis + `stability` en el cue |
| Cambio de estética de la onda | Toggle de fosforo; sutil por defecto |
| Metaball puede "mentir" si se dibuja como dato | Métrica honesta = bilineal del campo real; metaball SOLO render |

## Fuera de alcance (explícito)

- Migración del renderer a WebGPU/three.js (WebGPU no garantizado en WebView; acelerador opcional futuro).
- Guía por audio/voz (constraint del usuario).
- Cambios en los gates de BPM/señal (ya gobernados por `isLiveCardiacSignal`); este plan solo hace que la UI deje de prometer lo que la señal no sostiene.
- Rejilla de clasificación más fina que 5×5 (el campo escalar + render avanzado la hacen innecesaria).

## Preguntas abiertas menores (resolver en implementación)

1. Valores finales de `PLACEMENT_GEOMETRY` tras el checklist en dispositivo.
2. Peso secundario de landmarks MediaPipe cuando existen (refinamiento vs ignorar).
3. Revisión de copy con el usuario tras ver las capturas de Playwright.
