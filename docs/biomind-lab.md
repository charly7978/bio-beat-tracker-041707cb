# BioMind Lab

El laboratorio compara el arranque de la medición de contacto. Se abre desde **Laboratorio** en el monitor. **Captura base** mantiene el seguimiento óptico habitual. **Con asistente** permite que el razonador de adquisición proponga un cambio de región. El DSP mantiene la misma autoridad de confirmación en ambos modos.

## Registrar un intento

1. Elegí un modo e iniciá una prueba. Apoyá el dedo como lo harías en una medición.
2. Terminá el intento, incluso si faltó señal. Podés exportar el último intento como JSON. Si la cámara no abre, el laboratorio conserva ese resultado.
3. Cambiá de modo entre intentos y exportá cada resultado que quieras conservar. El último informe queda en memoria hasta cerrar la página o reemplazarlo con el siguiente.

El JSON usa el formato `bio-beat-acquisition@1`. Incluye resúmenes de cuatro regiones, tiempos relativos, revisiones de captura, decisiones, reversiones y el momento en que el enrutador verifica la señal. Los cuadros procesados cuentan las confirmaciones del worker. Las pausas comparan marcas de captura disponibles, por lo que no representan todos los cuadros perdidos por el hardware. Las pruebas no se guardan como mediciones del historial.

## Comparar en PC

Desde la raíz del repositorio con las dependencias instaladas:

```sh
node scripts/biomind-lab.mjs intento-base.json intento-con-asistente.json > informe.json
```

El informe separa los resultados observados en cada modo y las decisiones calculadas de nuevo sobre los mismos resúmenes. Se usa el razonador de adquisición de la app con un estado inicial nuevo por intento. Para evaluar un modelo de lenguaje en sombra, iniciá un servidor local compatible con la API de chat y habilitá su soporte de herramientas:

```sh
node scripts/biomind-lab.mjs intento-base.json intento-con-asistente.json \
  --endpoint http://127.0.0.1:12797/v1 --model biomind-lab-qwen3-4b \
  --max-model-decisions 12 --request-timeout-ms 60000 > informe-sombra.json
```

El modelo puede inspeccionar un resumen regional y luego proponer una región o esperar. El informe conserva propuestas descartadas y errores del modelo. Las propuestas del PC se evalúan sobre el archivo y carecen de acceso a la sesión en vivo. El CLI acepta sólo servidores de loopback.

Para calificar casos revisados se puede pasar `--labels casos.json`. El identificador usa el orden de exportación del informe y el tiempo es el de la observación del JSON en milisegundos:

```json
{
  "schema": "bio-beat-acquisition-labels@1",
  "labels": [
    { "attemptId": "export-1-attempt-1", "timestamp": 840, "acceptableRegions": [1] },
    { "attemptId": "export-1-attempt-1", "timestamp": 920, "acceptableRegions": [null] }
  ]
}
```

Los cuadrantes 0 a 3 corresponden a superior izquierdo, superior derecho, inferior izquierdo e inferior derecho. `null` representa esperar.

## Piloto físico

- Compará los modos en orden alternado con el mismo equipo y anotá cuando el dedo queda centrado, lateral o sin contacto óptico suficiente. Conservá todos los intentos, incluidos los fallidos.
- Medí proporción de arranques confirmados, tiempo hasta confirmación, recolocaciones, pausas y cuadros perdidos. Registrá el comportamiento durante captura activa en el dispositivo objetivo.
- Usá una señal de referencia sincronizada independiente cuando necesites contar falsos «Capturando» o latidos falsos. La confirmación del enrutador es evidencia de software y el JSON actual no contiene esa referencia externa.
- Para comparar un cambio físico de exposición o de apoyo, repetí el cambio en la cámara. La reproducción de un archivo compara acciones propuestas sobre observaciones disponibles.
- La integración móvil de un modelo de lenguaje queda condicionada a mejora en casos reservados y costo medido en el equipo real. Camera2 es una opción para un ensayo Android si se identifica un problema de captura o sincronización que WebView no permite resolver.

El laboratorio evalúa adquisición PPG. La exactitud clínica de presión, oxígeno, glucosa y demás estimadores requiere su propia referencia y validación.

## Verificación de esta implementación

- Chromium recorrió el monitor en 320×568, 390×844, 844×390 y 1280×800. Se comprobó una sola guía visible, los controles de 2D y 3D y el cierre de una prueba local.
- Se exportaron desde la interfaz un intento con permiso de cámara denegado y dos intentos con video controlado de prueba. El CLI leyó esos tres archivos. Las pruebas verificaron el registro y la ausencia de escrituras de medición al historial. El video de prueba sirve para reproducir software y no mide el desempeño físico.
- Se ejecutó Qwen3-4B Q4 local en CPU sobre cuatro casos ópticos controlados. Tres respuestas no produjeron una llamada válida y un caso venció a los 60 segundos. El razonador compacto acertó los cuatro rótulos de esta prueba exploratoria. Los casos y los tiempos describen este ensayo de laboratorio, sin estimar desempeño clínico o generalizar a otro equipo.
- Falta validar con cámara física y referencia externa. La captura de uso habitual conserva el asistente probabilístico liviano. El modelo de lenguaje se evalúa desde el CLI en sombra.
