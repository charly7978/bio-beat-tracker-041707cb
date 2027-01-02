# Monitor inmersivo y visualización híbrida

Actualizado el 21 de noviembre de 2026.

## Experiencia implementada

El **monitor es el elemento principal**: en vertical el área de señal ocupa **≥85 % de la altura** de la pantalla incluso con *safe-area* real (778/844 px con *home-indicator* de 34 px; 502/568 px en 320×568 con inset de 24 px). Los botones y las lecturas se superponen como HUD translúcido, no sustraen altura. Las lecturas, el carril de captura y el pie de estadísticas ya no roban altura: quedan **absorbidos como HUD dentro del propio monitor**, sobre el papel milimetrado. En escritorio se conserva la columna lateral de instrumentos y en horizontal el visor junto a la onda, porque allí sí hay espacio periférico.

La paleta se rediseñó para abandonar la monotonía azulada: superficies de **grafito cálido**, grilla de **papel milimetrado ámbar**, retroiluminación de dorso y el **verde como canal propio de la señal** (ámbar y rojo quedan para alertas). El color nunca es el único soporte del significado: cada estado lleva texto/forma además de tono.

La nueva instalación abre en 3D; se conserva la elección guardada de usuarios existentes. Los eventos de latido proceden de los detectores existentes. No se añadieron latidos decorativos ni ondas prediseñadas.

El canvas adapta su densidad hasta 3 píxeles físicos por píxel CSS, con presupuesto aproximado de ocho millones de píxeles. La captura conserva su resolución de procesamiento y su reloj: aumentar la resolución del gráfico no se presenta como una mejora de la exactitud del sensor. La cadencia de presentación y el procesamiento en Worker permanecen separados.

## Canales reales y salida aprendida

La vista HÍBRIDO ofrece dos bandas secundarias alternables:

- **VPG/APG**, opción inicial: primera y segunda derivadas temporales de la PPG lineal filtrada, anteriores al AGC y a la ganancia visual. Diferencias divididas de tres observaciones respetan los tiempos irregulares; los huecos, muestras inválidas y retrocesos de reloj cortan los segmentos. Las unidades son relativas por segundo y por segundo cuadrado, sin atribuir velocidades sanguíneas ni actividad eléctrica a esas curvas.
- **ECG IA**, selección explícita: salida de un modelo realmente entrenado con PPG y ECG pareados de BIDMC. Su banda indica **concordancia baja**, carácter experimental, unidades relativas y retardo. Un botón de información abre las métricas y la procedencia del modelo.

El modelo final es una red `60 → 32 tanh → 15 lineal`. Se compararon ocho candidatos mediante pacientes de validación separados. La prueba final en ocho identidades fuente dio Pearson 0,173 y RMSE 0,979; la mejora de RMSE frente a predecir la media fue 1,32 %. Es insuficiente para interpretar el ECG individual. El entrenamiento hospitalario no valida su transferencia a la cámara. Informe, metodología, hashes y límites: [modelo PPG→ECG](ppg-to-ecg-model.md).

La inferencia reside en el Worker canónico y utiliza una ruta cuyo filtro y red se comprueban contra Python. No alimenta frecuencia cardíaca, intervalos de pulso, arritmias, presión, SpO₂, respiración ni resúmenes médicos. Los valores eléctricos PR/QRS/QT no se calculan.

La amplitud de la salida aprendida se representa tal como la produce la regresión. No se ajusta su posición temporal para aparentar una coincidencia mayor. Las últimas predicciones corresponden a un segmento histórico; el retardo mínimo de su muestra más reciente es aproximadamente 0,77 s y el del inicio de cada lote aproximadamente 1,23 s. Se necesitan aproximadamente siete segundos de contacto estable para disponer del primer segmento.

## Previsualización operativa: detrás de la grilla

> **2027-01 — cobertura, no silueta.** La ventana ya no adopta un contorno medido del dedo: en contacto la cámara ve luz (el lado brillante es el del flash), no la forma ni la posición del dedo. Su forma es fija y `lensCoverView.ts` pinta parejo lo cubierto con el color medio real de la luz de tejido; por donde entra luz ajena se ve el vídeo. Lo que sigue describe el resto del dibujo; las menciones a un contorno o perfil medido quedaron sin efecto.

La ventana permanece **dentro del monitor y DETRÁS del papel milimetrado**. El orden de pintado es fondo → pozo → grilla → HUD → onda → glifos → gauge. La grilla es semitransparente y se dibuja **después** del pozo: sus líneas cruzan la yema y la hacen leer como una imagen que llega **desde el dorso del teléfono**, no como una lámina apoyada encima. La retroiluminación cálida (`WELL_VEIL.BACKLIGHT_MAX`) nace aún antes y se revela con `smoothstep` al abrirse, reforzando la procedencia. Ningún degradado del pozo se repinta después de la onda; la única capa posterior es el overlay de adquisición (`drawAcquisitionOverlay`), que aporta el estado de la captura sin teñir la cresta. Ninguna tarjeta del HUD puede tapar la cresta: el HUD se pinta antes de la señal. La barra de acciones DOM (`fixed bottom-0`, 64 px + *safe-area*) se respeta con `contentBottom`: footer, gauge y banda morfológica se dibujan por encima de ella.

El vídeo se dibuja completo, sin recorte, anclado al piso con un muestreo acotado a 12 franjas por frame (`drawFloorWarpedVideoToFinger`) y **coordenadas de destino enteras** con solape de 1 px (MDN *Optimizing canvas*). La transparencia es un **producto**, gobernado por `WELL_VEIL` como fuente única (vídeo, cuerpo anatómico, transiluminación, viñeta, zócalo y retroiluminación); el velo de profundidad usa interpolación C¹ para no tener pliegues de pendiente. La diana es el CENTRO ÓPTICO FIJO de la lente; el fantasma sí usa el centroide medido por el procesador y las dimensiones reales del frame de análisis. No se inventa una diana a partir del ROI.

La ventana arranca muy chiquita al iniciar la medición (`expansion` 0.16) y se adelanta/amplía hasta la morfología anatómica completa del dedo (`expansion` 1) al confirmar contacto. La luz del dorso **adelanta** a la silueta (`backlightDepth().lead` satura en `expansion≈0.62`) y su foco recorre la profundidad de 0,74 a 0,40 del trapecio: no es un escalado sincrónico, es una llegada desde detrás del dispositivo con parallax 1/z, sin tocar la homografía anclada de la grilla. La silueta —cúpula apical, pulpejo ancho y fuste hacia la falange— se cachea como `Path2D` por geometría (LRU de 4, MDN *Path2D*) en vez de retrazarse ~92 segmentos × 4 por frame. La opacidad de paredes, anillo, destello, bisel y marcas sigue `frameAlpha`, así que el estado compacto no dibuja marco rectangular ni contorno luminoso.

**Corazón al captar óptimo.** Cuando la captura es óptima (basta con que haya dedo Y la señal esté confirmada por el estabilizador de adquisición en READY, O la colocación en READY, O una calidad de señal alta) la silueta MÓRFIA de forma continua del contorno del dedo a un CORAZÓN ajustado al tamaño real de la yema (bbox del perfil medido) mediante la curva paramétrica canónica `x=16sin³t, y=13cos t−5cos2t−2cos3t−cos4t` (`computeHeartWindowPolygon` + `morphFingerToHeart`, que remuestrea por longitud de arco y alinea el arranque para no retorcer la forma; el corazón se escala de forma UNIFORME para conservar su proporción). No se ata a `silhouette.exact`: cuando la yema llena la lente el tracker no da contorno y sin embargo la señal es óptima — la señal manda, no la forma del contorno. La cavidad rectangular se desvanece (∝ 1−heartMorph) y el corazón pasa a ser el contorno de la ventana; las marcas fiduciales y la guía de huella se desvanecen igual (el zócalo de contraste del texto se conserva). Es PRESENTACIÓN pura: no mide ni decide. El corazón se ILUMINA por dentro (relleno cálido recortado a su silueta) y LATE (escala sutil) con cada latido REAL — el bucle de render mantiene una envolvente de latido disparada por el flanco de subida del marcador de pico (`isPeak`), con decaimiento exponencial garantizado por frame (no puede quedarse congelado ni en meseta) y modulada por la fuerza de señal real (señal débil → latido más leve). Sin latido no hay destello (honestidad: nunca se inventa pulso); con movimiento reducido no late. Al dejar de ser óptima el corazón se retira (~380 ms) y vuelve el dedo. El mórfico y su `Path2D` se cachean por firma (incluida la proyección) para no asignar por frame en reposo, y en reposo (corazón pleno) se omite el mórfico O(n²).

La guía prioriza el mensaje del modelo canónico de colocación. Expone cobertura, quietud, pulsación y fracción de imagen sin recorte/subexposición, además de FPS efectivos. La pista secundaria y la ambigüedad declarada («También encaja X (Y %)») —antes limitadas al anuncio `sr-only` del `PressureCoach`— se pintan ahora **dentro del cristal**, derivadas de la misma evidencia canónica y con letra nunca menor de 11 px; el componente accesible anuncia ese mismo contenido. Los indicadores no equivalen a fuerza de contacto ni a diagnósticos. La falta de imagen o evidencia se representa con ausencia de datos. Al detener captura se retiran el vídeo y los indicadores anteriores.

**Presencia de la onda sobre el pozo.** La cresta se protege con un subtrazo oscuro y un halo por capas pintados sobre la **misma trayectoria medida**: ni suaviza, retrasa ni inventa muestras. La intensidad depende de `wellPresence`, que es 0 cuando no hay vídeo —no se oscurece una señal contra un fondo que no existe— y crece con la apertura real del pozo. En 2D y 3D el núcleo conserva su color y grosor; el contraste se logra con trazos, no con `shadowBlur` en el bucle (MDN *Optimizing canvas*). El carril de captura se sitúa tras el toolbar DOM para que la tarjeta «Sin imagen» no quede debajo de los controles.

En el estado compacto no se pinta texto: la guía es puramente gráfica. Al abrirse aparece a 12 px nominales (11 px en el detalle) y nunca baja de 11 px; si aun así no cabe se omite antes que convertirse en cartel flotante (el recorte al trapecio lo impide). La escena se calcula **una sola vez** por frame (`buildPreviewWellScene`): pozo y grilla se pintan antes de la onda, y las líneas de texto de la guía —hasta cuatro: rival, pista secundaria, instrucción y detalle— se repintan **después** (`drawPreviewWellText`). Así la onda nunca es teñida y la instrucción nunca queda cubierta por la cresta.

## Fundamento fisiológico y óptico

**Por qué se ve sangre roja y por qué cambia con la presión.** La PPG es una medida óptica del volumen sanguíneo arterial: una línea base **DC** (absorción de masa tisular) y una porción pulsátil **AC** (variación de volumen con cada latido), con contribución venosa (Charlton 2022). El dedo contiene un lecho microcirculatorio real —arteriolas de 10–50 μm, capilares de 5–8 μm, vénulas de 10–200 μm— cuya luz se deforma con la presión mecánica (microcirculación; Starling). La presión de contacto altera la morfología y el *timing* de la onda, y el índice de perfusión es AC/DC: ése es exactamente el modelo canónico de presión del repositorio (`HEAVY`: DC sube, AC colapsa, varianza plana). Por eso la guía no inventa capilares: modula textura, tinte y anillo con `pulsatility`, `perfusedFraction`, `seal` y `pressureScore` **medidos**.

**Por qué "no reading" antes que un número inventado.** El artefacto de movimiento ocupa 0,1–10 Hz y se solapa con la PPG de 0,5–4 Hz; filtrar no basta. Hay que evaluar calidad y no publicar cuando no la hay (Charlton 2022). El diseño del sensor —sitio, fijación, longitud de onda— determina la morfología y no existe consenso sobre los orígenes fisiológicos exactos de cada componente (Charlton 2023): dibujar una "verdad capilar" sería falso. La transiluminación roja del visor es coherente con el modo transmisivo, pero **no es imagen diagnóstica**.

**Por qué la proyección es una homografía y no un escalado.** Un plano visto en perspectiva se mapea con una matriz 3×3 en coordenadas homogéneas; la razón cruzada es invariante (Homografía). La grilla-piso y el vídeo acostado comparten ese mismo mapa: `floorPoint` y `sourceVAt` son la ley única que mantiene anclada la imagen al papel milimetrado. El horizonte anclado y el borde cercano que se abre son los que producen la ilusión de profundidad 1/z.

**Por qué el color y el contraste son así.** WCAG 2.2 SC 1.4.3 exige 4,5:1 para texto normal y 3:1 para texto grande; el tono no cuenta, sólo la luminancia, y el rojo sobre negro es problemático por protanopía. El ámbar y el verde se usan como canales secundarios, nunca como único soporte del significado. El rendimiento puede diferir según el tipo de piel (Charlton 2023): el algoritmo canónico decide, la UI sólo lo muestra.

## Interacciones y accesibilidad

Se conservan zoom temporal, pellizco, inspección por copia congelada, navegación por flechas y retorno en vivo. La copia incluye la fuente lineal necesaria para derivadas y una copia independiente de la salida del modelo y sus metadatos. La captura continúa durante la inspección.

Los botones tienen nombres accesibles y foco visible; existe alternativa de teclado a los gestos. La guía conserva un anuncio accesible fuera del canvas. El informe del modelo utiliza un diálogo nativo con cierre mediante Escape y recuperación de foco. Se respeta movimiento reducido. En alturas que no permiten una banda secundaria legible, la interfaz indica PPG y desactiva el cambio a HÍBRIDO con una explicación.

## Fuentes consultadas

**Medicina / fisiología**

- Charlton et al., 2022, *Wearable Photoplethysmography for Cardiovascular Monitoring*, Proc. IEEE 110(3):355-381 — https://pmc.ncbi.nlm.nih.gov/articles/PMC7612541/ (DOI 10.1109/JPROC.2022.3149785). DC/AC, presión de contacto, artefacto de movimiento, índice de perfusión, SpO₂ por ratio de ratios, PA no validada.
- Charlton et al., 2023, *The 2023 wearable PPG roadmap*, Physiol. Meas. 44(11):111001 — https://pmc.ncbi.nlm.nih.gov/articles/PMC10686289/ (DOI 10.1088/1361-6579/acead2). "Convenience alone is insufficient", diseño del sensor, equidad de tipo de piel.
- Wikipedia — *Photoplethysmogram* (rev. 1383033981) — https://en.wikipedia.org/wiki/Photoplethysmogram. Componentes DC/AC, pico venoso, dependencia de la colocación.
- Wikipedia — *Microcirculation* (rev. 1383923901) — https://en.wikipedia.org/wiki/Microcirculation. Calibres capilares, pericitos, mecanotransducción, leyes de Starling.

**Render / 3D / CSS / accesibilidad**

- MDN — *Optimizing canvas* — https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas. Coords enteras, pre-render, capas, minimizar estado y texto.
- MDN — *Path2D* — https://developer.mozilla.org/en-US/docs/Web/API/Path2D. "Retain and replay" del trazado.
- MDN — *devicePixelRatio* — https://developer.mozilla.org/en-US/docs/Web/API/Window/devicePixelRatio. DPR y `matchMedia('(resolution: Xdppx)')`: `PPGSignalMeter` se re-suscribe a la query al cambiar de monitor, además de `ResizeObserver` y `orientationchange`.
- MDN — *clip-path* — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/clip-path. **Evaluado y descartado**: la ventana se compone dentro de un único canvas y CSS no puede recortar una región interna suya. El equivalente aplicado es `ctx.clip()` sobre el trapecio proyectado y una silueta anatómica `Path2D` cacheada (ver abajo).
- MDN — *will-change* — https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/will-change. **Evaluado y descartado**: el pozo no sufre transformaciones CSS (se repinta en canvas), así que declarar `will-change` sería una promesa vacía que sólo consumiría memoria. La optimización real medida es la caché LRU de la silueta y el dibujo con coordenadas enteras.
- Wikipedia — *Homography* (rev. 1351211114) — https://en.wikipedia.org/wiki/Homography. Proyección central y razón cruzada invariante.
- W3C — WCAG 2.2 SC 1.4.3 — https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html. 4,5:1 / 3:1, luminancia, protanopía.
- AHA — Electrocardiogram / Echocardiogram; Suboh 2022; Slapničar 2024; Tang 2023; PhysioNet BIDMC — véanse las secciones de canales.

## Revisión bibliográfica y rendimiento (diciembre de 2026)

- Charlton et al., *Wearable Photoplethysmography for Cardiovascular Monitoring* (2022): la PPG mide una onda óptica de volumen arterial influida por movimiento, perfusión y colocación. La onda debe presentarse como pulso óptico, no como ECG ni como diagnóstico. [Proc. IEEE / PubMed Central](https://pmc.ncbi.nlm.nih.gov/articles/PMC7612541/).
- Charlton et al., *The 2023 wearable photoplethysmography roadmap* (2023): identifica calidad de señal, diseño, artefactos y validación clínica como desafíos centrales; la conveniencia no sustituye evidencia de rendimiento. [Physiological Measurement / PubMed Central](https://pmc.ncbi.nlm.nih.gov/articles/PMC10686289/).
- Park et al., *Photoplethysmogram Analysis and Applications: An Integrative Review* (2022): respalda el uso de SQI y la necesidad de distinguir segmentos analizables de los afectados por movimiento o hipoperfusión. [Frontiers in Physiology](https://www.frontiersin.org/journals/physiology/articles/10.3389/fphys.2021.808451/full).
- FDA, borrador de guía para oxímetros de pulso (enero de 2025): la exactitud puede variar, entre otros factores, con la pigmentación; es una guía preliminar para equipos médicos, no una certificación de esta app. [FDA](https://www.fda.gov/regulatory-information/search-fda-guidance-documents/pulse-oximeters-medical-purposes-non-clinical-and-clinical-performance-testing-labeling-and).
- MDN, *Optimizing canvas*: recomienda cachear elementos repetidos, limitar el trabajo de cada frame y ajustar la resolución física a DPR con un presupuesto. Aquí el gradiente de fondo y la retícula 2D se rasterizan en canvases fuera de pantalla reutilizables; el trazado, las medidas y la retícula 3D siguen siendo dinámicos. El repintado se pausa cuando el documento está oculto, sin detener el ciclo de adquisición. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas).

Las mejoras de presentación no recalculan señales, cambian filtros, remuestrean ni fabrican muestras; SQI y amplitud mostrados proceden de medidas ya existentes. SpO₂ y presión permanecen explícitamente experimentales y sin validación clínica; una onda óptica no equivale a ECG. No se declara exactitud clínica ni se cambia la frecuencia de captura.

## Verificación y límites pendientes

`npm run check:all` en verde: lint, tipos, higiene de imports, arquitectura, guardas contra datos inventados, **803 pruebas**, compilación y comprobación del bundle.

Verificación visual real mediante automatización de navegador (Chromium headless, 390×844): pantalla de bienvenida, entrada al monitor y estado "Buscando señal" sin errores de consola ni peticiones fallidas. Se confirma el monitor ampliado, la paleta cálida, la tarjeta "Sin imagen" **debajo** del toolbar (antes solapada) y los controles de vista **dentro del viewport** como HUD (antes quedaban a 852 px, fuera de una pantalla de 844 px).

Además se renderizó el módulo de producción en un canvas de QA con coordenadas deterministas —no señal fisiológica— para comprobar que la cresta verde con subtrazo y halo por capas se distingue sobre la grilla ámbar y el halo cálido del pozo. Es una comprobación de presentación, **no** de exactitud clínica.

**No se presenta como verificada** la transición a contacto con vídeo real: el navegador de pruebas no tiene cámara (`permission_denied`). Falta validar en dispositivo físico, Safari/iOS y con captura pareada cámara/ECG.

**`docs/medical-validation.md` no existe en este repositorio**: cualquier protocolo que lo cite es aspiracional, no una fuente real. SpO₂ y presión son estimaciones **sin validación clínica**; ningún estado `VALID` debe leerse como exactitud diagnóstica.


### Actualización de la implementación — diciembre de 2026
La retícula métrica en modo 2D se conserva en un canvas offscreen con clave por tamaño, parcela y ventana temporal; se vuelve a rasterizar tras resize, zoom o cambio de vista. El gradiente de fondo también se rasteriza una sola vez en una capa con límite de 2 MP. La escala numérica de amplitud se pinta nítida y dinámica por encima de esa retícula. Si cambia la amplitud automáticamente, sólo se actualiza esa escala, no toda la cuadrícula.

El renderer pausa RAF mientras el documento está oculto y se reanuda al volver visible; esto afecta al render, no al ciclo del DSP/adquisición. El límite global previo del canvas visible (8 MP) permanece intacto. El SQI del HUD cambió a semántica de estado compartida con umbrales canónicos (`MIN_FOR_HR` y `MIN_FOR_CLINICAL`): color más número, accesible mediante etiqueta, sin alterar gates ni mediciones.

Validación local: `npm run lint`, `npm run typecheck`, arquitectura, higiene, build, guardia anti-simulación del bundle y las 934 pruebas pasan; `npm run check:all` queda bloqueado por un `Math.random` preexistente en `src/integrations/supabase/previewAuthStorage.ts:84` (fuera del alcance de esta mejora). La batería completa se ejecutó separadamente y resultó en 97 archivos / 934 pruebas aprobados. La pasada completa informó el mismo guardarraíl preexistente, no una infracción nueva.
