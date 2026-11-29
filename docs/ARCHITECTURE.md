# Bio Beat nativo · adquisición PPG

**29 de noviembre de 2026.** Versión 1.3. Kotlin, CameraX y un monitor Android inmersivo. La frecuencia de pulso se muestra como valor referencial.

## Recorrido de una muestra

1. `PpgCamera` abre la cámara trasera con flash, liga el analizador al ciclo de vida de la actividad y pide un flujo YUV cercano a 320 × 240. Analiza el último cuadro disponible en un hilo de trabajo. Lee el timestamp del sensor y asocia ISO, obturación, convergencia de exposición y balance de blancos cuando Camera2 aporta el resultado exacto de ese cuadro.
2. `PpgOptics` lee sólo 1.225 posiciones del YUV. En sus 25 regiones calcula el cambio relativo entre posiciones que veían tejido en ambos cuadros. Descarta sitios subexpuestos o recortados por canal y agrega regiones con residuo compatible. El peso de cada región sigue su evidencia reciente, de modo que una zona vecina ya observada puede sostener la lectura durante un desplazamiento corto. El verde puede seguir aportando cuando se recorta el rojo. La matriz de color y los criterios de tejido son aproximaciones para cámara RGB.
3. `PpgAcquisition` separa falta de contacto, adquisición, pulso vigente y recuperación. Usa tiempos observados para el filtro y estima el instante del pico entre muestras adyacentes. Un salto incompatible de exposición, un hueco prolongado o un retiro confirmado abren un tramo nuevo y vacían los intervalos. Al perder tejido, la cámara queda abierta para reapoyar. Las capas reciben un único evento de adquisición para la muestra, el estado, la frecuencia y la huella ilustrativa.
4. El monitor dibuja la onda PPG nítida sobre un plano en perspectiva. El reloj gráfico desplaza el eje temporal, y la escala de dibujo se ajusta sólo en la presentación. Los tramos independientes quedan separados. Al detener la medición o salir de primer plano se apagan el flash y la captura.

## Decisiones de ingeniería

| Alternativa | Comportamiento considerado |
| --- | --- |
| CameraX con puente a WebView | El APK 1.2 empacaba y enviaba RGBA, sujeto a un crédito por cuadro y a la entrega al hilo de interfaz. Esas etapas podían descartar cuadros bajo carga. El tiempo real de cada etapa en el teléfono sigue pendiente. |
| Camera2 directo con exposición manual fija | Ofrece control detallado, con variación de capacidades entre teléfonos. Asentar la exposición con el dedo presente evita congelar una exposición elegida para la escena vacía. |
| CameraX YUV con controles Camera2 acotados | Se eligió por la combinación de ciclo de vida, acceso a luminancia y crominancia sin copia RGBA y control opcional de exposición. El bloqueo solicita convergencia y contacto previo, y se libera si el dedo se retira. Si persiste recorte útil en ambos canales, se intenta reducir EV dentro del rango del equipo. |
| Región central o promedio de toda la imagen | Captura sencilla. Al inclinar el dedo se pueden mezclar zonas de tejido y fondo, cambiando el promedio aunque el pulso no haya cambiado. |
| Regiones con soporte común y acuerdo espacial | Se eligió para permitir apoyo parcial con costo fijo. Un cuadro uniforme, recortado o con artefacto común a todas las zonas puede quedar indeterminado. |

La PPG reflectiva observa variaciones ópticas asociadas al volumen sanguíneo periférico. La presión de apoyo altera el acoplamiento y la perfusión. Nam y Nam observan diferencias por región, canal y presión en modelos de teléfono concretos. Charlton y colaboradores describen cómo el movimiento y el contacto degradan la medición e impiden asumir una forma universal. El estudio de Cardiio valida frecuencia con dedo en un protocolo específico que pide limitar el movimiento. Estas fuentes apoyan el uso de varias regiones y el apoyo suave, con evaluación por equipo.

- [Nam y Nam, región de interés, presión y canales en teléfonos](https://doi.org/10.3390/s17102385)
- [Charlton y colaboradores, adquisición y procesamiento PPG](https://doi.org/10.1088/1361-6579/ac6cc6)
- [Yan y colaboradores, frecuencia de pulso mediante cámara en reposo y tras ejercicio](https://mhealth.jmir.org/2017/3/e33/)
- [Android, ImageAnalysis](https://developer.android.com/reference/androidx/camera/core/ImageAnalysis) y [Camera2 CaptureResult](https://developer.android.com/reference/android/hardware/camera2/CaptureResult)

## Comprobaciones

Los tests de JVM ejercitan YUV con relleno y strides, recorte del rojo, desplazamiento lateral, pulso débil, huecos, cambios de exposición y retirada/reapoyo. Se ejecutan con `./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug`.

Como prueba retrospectiva del detector, se reprodujeron las doce trazas RGB promediadas del conjunto de Hoffman y colaboradores, dos cámaras Nexus 6P para seis participantes. Se alimentó el detector con cambios relativos de rojo y verde a 30 cuadros por segundo. Se comparó cada segundo con la mediana de las columnas de pulso con al menos dos lecturas entre 40 y 200 lpm. Hubo lectura en 10.928 de 12.104 segundos comparables (90,3 %), con error absoluto medio aproximado de 2,31 lpm en esos segundos. La primera lectura tardó entre 1,77 y 9,67 s, con mediana de 3,07 s. Esta reproducción empieza después de la extracción óptica y no evalúa la estabilidad de la cámara del usuario, micromovimiento ni exactitud clínica del APK.

- [Artículo y conjunto de datos de Hoffman y colaboradores](https://doi.org/10.1038/s41746-022-00665-y)
- [Trazas y referencia por participante](https://github.com/ubicomplab/oximetry-phone-cam-data)

Verificación pendiente en Android físico: comparar la APK 1.2 y la 1.3 alternando apoyo fijo, punta inclinada, micromovimiento y cinco retiros/reapoyos por sesión. Medir tiempo al primer pico, proporción de muestras válidas, huecos mayores a 100/250 ms, tiempo de recuperación y falsos pulsos sin dedo. Confirmar arranque, liberación de flash, regreso desde segundo plano y legibilidad de la onda en la mano.
