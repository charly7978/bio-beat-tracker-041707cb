# Bio Beat Tracker — ADN de ingeniería fisiológica integral

Fecha de decisión: 21 de noviembre de 2026. Rama de desarrollo: `main`.

## Objetivo innegociable

Convertir una cámara de teléfono, el flash y los sensores disponibles en un sistema
de observación fisiológica útil, rápido, inteligible y adaptable al teléfono real.
No copiar instrumentos de manera literal cuando existen otras combinaciones de
evidencia posibles. Cada limitación debe producir una hipótesis de ingeniería,
un procedimiento implementable y un criterio verificable de resultado.

**La creatividad no consiste en inventar lecturas.** Consiste en extraer nueva
información de observaciones auténticas, integrar dominios y distinguir
medición, estimación, calibración y falta de información.

## Principios de arquitectura

1. **Cuerpo como sistema conectado.** Analizar juntos la onda PPG, RR, HRV,
   respiración, perfusión, posición/presión de dedo, tiempo, colorimetría, IMU
   y parámetros fisiológicos cuando existan. Una correlación aporta contexto,
   no determina por sí sola una variable: una FC de 145 BPM puede coexistir
   con SpO2 de 98%.
2. **Tres niveles de evidencia.** (A) señal realmente observada;
   (B) característica derivada matemáticamente de esa señal;
   (C) variable inferida mediante modelo/calibración. No convertir un nivel
   en otro sin identificarlo, ni completar faltantes con valores normales.
3. **El movimiento es una mezcla, no una orden de reinicio.** Separar movimiento
   global de cámara, deslizamiento local del dedo, presión de contacto,
   saltos de exposición/ISP y pulsación. Recuperar continuidad cuando hay
   soporte óptico medido; en cuadros no confiables no generar latidos ni
   interpolar RR como si fueran observaciones.
4. **Sensibilidad con especificidad.** Un canal extremadamente sensible es
   valioso solo cuando el sistema diferencia pulso microvascular de cambios
   mecánicos, sombras y exposición. Priorizar evidencia temporal y espacial
   antes de aplicar umbrales cromáticos.
5. **Una aplicación para teléfonos distintos.** Normalización de captura según
   características físicas del dispositivo (flash, tasa real, espectro
   aproximado, saturación, AWB/AE, resolución) y calibración personalizada.
6. **Velocidad perceptible, veracidad mantenida.** Mostrar de inmediato
   captación y onda óptica observada; publicar BPM cuando los picos alcanzan
   coherencia temporal. No exigir a toda la interfaz la misma latencia que una
   evaluación de calidad más exigente.
7. **Cada mejora tiene una prueba de regresión.** Casos de dedo real,
   superficie roja, flash libre, dedo retirado, flash saturado, microslip,
   cambio de presión, cambio de móvil, bajo FPS y pausa de captura.
   Las pruebas deterministas del repositorio no sustituyen datos de hardware.
8. **Despliegue independiente de Actions.** Código y pruebas se guardan en
   `main`; la verificación puede ejecutarse localmente o en CI alternativo.
   No confundir éxito de Vercel con precisión de una medición.

## I. Motor de continuidad y compensación de micro-movimiento

### Estado de implementación (21/11/2026)

- La ROI por píxel ya mide brillo RGB, varianza OD, cambios locales,
  máscara de tejido, solapamiento, desplazamiento, centroide y acuerdo de
  regiones. El CardiacModeLockIn aporta evidencia de pulso por campo.
- `fingerMotionContinuity.ts` retiene por un máximo de 320 ms la
  adquisición previamente confirmada si el dedo sigue cubriendo el sensor
  ópticamente; no genera muestras ni emite latidos por esa retención.
- `PPGSignalProcessor.ts` usa esa retención para evitar `NO_CONTACT`
  y vaciado de buffers por interrupciones breves con sellado demostrado.
  La pérdida franca de dedo, flash abierto o clipping terminan el contacto.
- Pruebas puras: contacto reciente, dedo retirado, escena roja, saturación,
  caducidad de la retención, reloj inválido.

### Registro óptico de tejido integrado en main (21/11/2026)

La rutina de emparejamiento exclusivamente por píxel fijo en
`adaptivePixelRoi.ts` fue **reemplazada en el mismo archivo**, no duplicada:

- Construye una sola máscara de tejido por fotograma y la reutiliza en el DSP.
- Busca, sobre esa máscara, una traslación pequeña de hasta dos celdas de
  la cuadrícula en cada eje, usando correlación normalizada de textura RGB.
  La correlación elimina desplazamientos de brillo global en la comparación.
- Sólo transporta la historia medida de cada sitio óptico si hay textura
  suficiente, continuidad temporal y una coincidencia inequívocamente mejor
  que quedarse en la posición original.
- Reutiliza in situ los arreglos preexistentes de RGB, medias de densidad
  óptica, varianzas, DC, máscaras y timestamps. No genera un segundo
  procesador de pulso ni una copia de todos los buffers.
- Si el dedo permanece estable y la correlación supera el umbral de
  coincidencia fija, termina la búsqueda de inmediato en lugar de recorrer
  otras 24 traslaciones.
- Cuando no hay desplazamiento verificable, sigue la ruta original de
  observación sin inventar píxeles ni pulsaciones.
- El diagnóstico `continuity.registration` publica desplazamiento en
  píxeles, correlación y si se aplicó la corrección.
- Las pruebas se agregaron al archivo de pruebas existente
  `adaptivePixelRoi.test.ts`: traslación directa/inversa, escena
  sin textura, cambios de brillo sin movimiento y pausas de captura.
  Son pruebas automatizadas escritas; su ejecución y el desempeño
  real dependen de una verificación independiente de GitHub Actions.

**No se eliminó CardiacModeLockIn:** comprueba coherencia fisiológica
de la onda en un campo de teselas, no realiza este emparejamiento
geométrico de historias de píxeles. Las responsabilidades son distintas.

### Próxima mejora, sin crear procesadores paralelos

Validar en capturas reales la robustez ante movimiento subpíxel,
presión de contacto cambiante y cambios de ISP. Sólo entonces incorporar
estimación subpíxel o un registro no rígido dentro de la misma rutina,
retirando el cálculo que quede sustituido y evitando dobles filtros.

Criterios de aceptación: menos reinicios de adquisición por 60 s,
menor tiempo entre último y siguiente latido confirmado tras un microslip,
ningún incremento de latidos detectados sobre escenas rojas/no vivas,
sin degradación del error de frecuencia en reposo y sin crear muestras
cuando el sensor no vio datos.

## II. SpO2 por inferencia óptico-fisiológica

La limitación de no contar con un LED infrarrojo dedicado es un
**desafío de identificabilidad y calibración**. Varios canales RGB no
representan automáticamente el par espectral de un oxímetro.

Diseño: extraer cambios de densidad óptica espectral efectiva por canal,
múltiples relaciones AC/DC, morfología pulsátil, presión de contacto,
calidad de perfusión, características del flash/ISP y comportamiento
multirregional. Entrenar un modelo jerárquico con etiquetas de oxímetro
de referencia sincronizadas, estratificado por equipo, exposición,
pigmentación, perfusión y estado de oxigenación. Integrar respiración
y pulso como contexto de plausibilidad y para reconocer inconsistencias,
**no como sustitutos obligatorios de la cifra de saturación**.

Devolver estimación, intervalo de confianza y estado de calibración;
si la información no distingue valores posibles, mantener la ambigüedad
y solicitar nueva captura o una referencia. Evaluar frente a referencias
independientes por segmentos de saturación y por dispositivo, sin
mezclar sujetos de entrenamiento con sujetos de validación.

Evidencia para esta línea:
- https://www.nature.com/articles/s41746-022-00665-y
- https://pmc.ncbi.nlm.nih.gov/articles/PMC5677398/

## III. Presión arterial por señales hemodinámicas y anclaje real

Usar forma sistólica y diastólica PPG, tiempo de subida, reflexiones,
curvatura APG, variaciones de presión de contacto, respiración, HRV,
perfiles personales y medidas repetidas. En caso de existir calibración
manual real con tensiómetro, usarla como **ancla supervisada**, modelando
cuándo envejece o pierde validez.

Los pesos entrenados con valores sintéticos son útiles para comprobar
que el software funciona, pero **no permiten medir su precisión sobre
personas**. La mejora del estimador debe gobernarse por conjuntos
emparejados con tensiómetros de referencia, separación por persona y
pruebas de recalibración/drift.

Evidencia para esta línea:
- https://www.nature.com/articles/s41746-022-00629-2
- https://mhealth.jmir.org/2026/1/e99333

## IV. Motor integral y memoria fisiológica personalizada

Diseñar un grafo de observaciones: nodos = señales, estimadores,
calibraciones, fiabilidad temporal y contexto de actividad. Aristas =
dependencias documentadas, sin reglas absolutas no verificadas.
Usar entrenamiento multimodal con máscaras de valores ausentes y
regularización física. Probar generalización a teléfonos no vistos.

Memoria local opcional del propio usuario para registrar calibraciones,
comportamiento óptico habitual, condiciones habituales de captura y
variabilidad individual. Cifrar y mantener control sobre los datos.

Las señales de riesgo no deben asumir que lo no observado está normal.
La capa `physiologicalEvidence.ts` ya distingue datos disponibles y
ausentes; `riskAnalyzer.ts` no sustituye faltantes por constantes
como 72 BPM, 98 % o 120/80.

## V. Criterios prácticos de avance

1. Obtener onda en vivo con usuario y teléfonos reales sin congelamientos.
2. Mejorar captación y recaptación de latidos tras micromovimiento, medir
   latencia y continuidad contra la versión anterior.
3. Validar que los canales separados RGB/ROI recuperan pulsación y no
   solo cambios de brillo/exposición.
4. Construir dataset pareado de video/IMU con oxímetro y tensiómetro reales.
5. Ajustar estimadores de SpO2 y presión contra mediciones que el modelo
   no haya visto; reportar error absoluto, sesgo, dispersión y subgrupos.
6. Mostrar en el producto el valor, su fuente, su estado y la fiabilidad.
7. Repetir la validación después de cambios de cámara/ISP/dispositivo.

No declarar resultados clínicos a partir de pruebas sintéticas, del
despliegue o de la apariencia de la onda. El objetivo es producir una
herramienta útil con capacidad comprobable, no limitar la ambición.
