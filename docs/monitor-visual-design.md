# Monitor inmersivo y visualización híbrida

Actualizado el 14 de noviembre de 2026.

## Experiencia implementada

El instrumento ocupa la pantalla completa. En escritorio las cuatro métricas se agrupan en una columna derecha; el área de señal recibe el espacio central. En móvil las métricas forman una banda compacta y se eliminan los paneles inferiores que reducían el gráfico. La ampliación aumenta también el área disponible en el teléfono. En horizontal la guía de captura dispone de una columna propia para conservar su legibilidad junto a los canales.

La presentación combina superficies azul profundo, iluminación fija discreta, acentos jade/cian, controles translúcidos y cinta óptica en perspectiva. La nueva instalación abre en 3D; se conserva la elección guardada de usuarios existentes. Los eventos de latido proceden de los detectores existentes. No se añadieron latidos decorativos ni ondas prediseñadas.

El canvas adapta su densidad hasta 3 píxeles físicos por píxel CSS, con presupuesto aproximado de ocho millones de píxeles. La captura conserva su resolución de procesamiento y su reloj: aumentar la resolución del gráfico no se presenta como una mejora de la exactitud del sensor. La cadencia de presentación y el procesamiento en Worker permanecen separados.

## Canales reales y salida aprendida

La vista HÍBRIDO ofrece dos bandas secundarias alternables:

- **VPG/APG**, opción inicial: primera y segunda derivadas temporales de la PPG lineal filtrada, anteriores al AGC y a la ganancia visual. Diferencias divididas de tres observaciones respetan los tiempos irregulares; los huecos, muestras inválidas y retrocesos de reloj cortan los segmentos. Las unidades son relativas por segundo y por segundo cuadrado, sin atribuir velocidades sanguíneas ni actividad eléctrica a esas curvas.
- **ECG IA**, selección explícita: salida de un modelo realmente entrenado con PPG y ECG pareados de BIDMC. Su banda indica **concordancia baja**, carácter experimental, unidades relativas y retardo. Un botón de información abre las métricas y la procedencia del modelo.

El modelo final es una red `60 → 32 tanh → 15 lineal`. Se compararon ocho candidatos mediante pacientes de validación separados. La prueba final en ocho identidades fuente dio Pearson 0,173 y RMSE 0,979; la mejora de RMSE frente a predecir la media fue 1,32 %. Es insuficiente para interpretar el ECG individual. El entrenamiento hospitalario no valida su transferencia a la cámara. Informe, metodología, hashes y límites: [modelo PPG→ECG](ppg-to-ecg-model.md).

La inferencia reside en el Worker canónico y utiliza una ruta cuyo filtro y red se comprueban contra Python. No alimenta frecuencia cardíaca, intervalos de pulso, arritmias, presión, SpO₂, respiración ni resúmenes médicos. Los valores eléctricos PR/QRS/QT no se calculan.

La amplitud de la salida aprendida se representa tal como la produce la regresión. No se ajusta su posición temporal para aparentar una coincidencia mayor. Las últimas predicciones corresponden a un segmento histórico; el retardo mínimo de su muestra más reciente es aproximadamente 0,77 s y el del inicio de cada lote aproximadamente 1,23 s. Se necesitan aproximadamente siete segundos de contacto estable para disponer del primer segmento.

## Previsualización operativa

La ventana permanece dentro del monitor en 2D y 3D, apoyada **sobre** la grilla (nunca debajo): la imagen llega de abajo/atrás y queda recostada en el piso en perspectiva. Orden de pintado: fondo → grilla → pozo → onda. Su vídeo se dibuja completo, sin recorte, anclado al piso con un muestreo acotado a 12 franjas por frame (`drawFloorWarpedVideoToFinger`), con transparencia gobernada por `WELL_VEIL` como fuente única (vídeo, cuerpo anatómico, transiluminación, viñeta y zócalo leen sus alphas de ahí): la grilla se transparenta a través y la sangre roja sigue viéndose. La diana es el CENTRO ÓPTICO FIJO de la lente; el fantasma sí usa el centroide medido por el procesador y las dimensiones reales del frame de análisis. No se inventa una diana a partir del ROI.

La ventana arranca muy chiquita al iniciar la medición (`expansion` 0.16) y se adelanta/amplía hasta la morfología anatómica completa del dedo (`expansion` 1) al confirmar contacto. La silueta anatómica —cúpula apical, pulpejo ancho y fuste hacia la falange— se dibuja sobre la cavidad; la opacidad de las paredes, del anillo de lente, del destello, del bisel y de las marcas sigue `frameAlpha`, así que el estado compacto no dibuja un marco rectangular oscuro ni un contorno luminoso (el relleno anatómico y la transiluminación no son marco: conservan su alpha para que la yema siga viéndose). La guía es visual y sutil: diana fija, fantasma en la posición MEDIDA, haz de corrección y retículas que se colapsan al confirmar; no hay carteles direccionales.

La guía prioriza el mensaje del modelo canónico de colocación. Expone cobertura, quietud, pulsación y fracción de imagen sin recorte/subexposición, además de FPS efectivos. Los indicadores no equivalen a fuerza de contacto ni a diagnósticos. La falta de imagen o evidencia se representa con ausencia de datos. Al detener captura se retiran el vídeo y los indicadores anteriores.

En el estado compacto no se pinta texto: la guía es puramente gráfica. Al abrirse aparece a 12 px nominales (11 px en el detalle) y nunca baja de 11 px; si aun así no cabe se omite antes que convertirse en cartel flotante (el recorte al trapecio lo impide). La escena se calcula **una sola vez** por frame (`buildPreviewWellScene`): el pozo pinta vídeo, guía y relleno de contraste **antes** de la onda, y sólo las dos líneas de texto se repintan **después** (`drawPreviewWellText`). Así la onda nunca es teñida por un degradado y la instrucción nunca queda cubierta por la cresta. Se retiraron el barrido decorativo y la apertura por calidad; la deformación del vídeo se limita al anclaje en perspectiva (≤12 franjas).

## Interacciones y accesibilidad

Se conservan zoom temporal, pellizco, inspección por copia congelada, navegación por flechas y retorno en vivo. La copia incluye la fuente lineal necesaria para derivadas y una copia independiente de la salida del modelo y sus metadatos. La captura continúa durante la inspección.

Los botones tienen nombres accesibles y foco visible; existe alternativa de teclado a los gestos. La guía conserva un anuncio accesible fuera del canvas. El informe del modelo utiliza un diálogo nativo con cierre mediante Escape y recuperación de foco. Se respeta movimiento reducido. En alturas que no permiten una banda secundaria legible, la interfaz indica PPG y desactiva el cambio a HÍBRIDO con una explicación.

## Fuentes consultadas

- [AHA — Electrocardiogram](https://www.heart.org/en/health-topics/heart-attack/diagnosing-a-heart-attack/electrocardiogram): diferencia entre actividad eléctrica y señal óptica.
- [AHA — Echocardiogram](https://www.heart.org/en/health-topics/heart-attack/diagnosing-a-heart-attack/echocardiogram): una imagen cardíaca diagnóstica requiere una modalidad que mida anatomía y función; la perspectiva de este monitor es una visualización de datos.
- [Suboh et al., 2022](https://www.frontiersin.org/journals/public-health/articles/10.3389/fpubh.2022.920946/full): derivadas VPG/APG de PPG filtrada.
- [Slapničar et al., 2024](https://www.mdpi.com/1424-8220/24/7/2100) y [Tang et al., 2023](https://www.mdpi.com/2306-5354/10/6/630): reconstrucción aprendida PPG→ECG y dificultades de tiempo/generalización.
- [PhysioNet — BIDMC 1.0.0](https://physionet.org/content/bidmc/1.0.0/): datos pareados utilizados en el entrenamiento realizado para este cambio.
- [MDN — Optimizing canvas](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas): densidad y coste de renderizado.

## Verificación y límites pendientes

Se ejecuta `npm run check:all`: lint, tipos, higiene de imports, arquitectura, guardas contra datos inventados, pruebas, compilación y comprobación del bundle. Las pruebas incluyen derivadas con tiempos irregulares, ausencia de señal, continuidad, layouts, ROI, lectura de métricas, inferencia con pesos reales y paridad numérica Python/TypeScript.

La automatización visual del navegador no pudo iniciarse: el entorno devuelve `the gaas-browser node_repl sandbox cannot be disabled`. No se presentan capturas ni una prueba física como realizadas. Falta evaluar legibilidad y fluidez en dispositivos reales, Safari/iOS y una captura pareada cámara/ECG. Los tests de software no acreditan exactitud clínica.
