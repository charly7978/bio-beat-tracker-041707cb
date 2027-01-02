# Plan de depuración: de la cámara a la señal estabilizada (Fases 0 a 2)

## Alcance

Entra: apertura de cámara y flash, captura de cuadros, envío al hilo de procesamiento, detección de dedo, extracción de la onda, calidad y estabilización. Además, por pedido expreso: retirar la cámara frontal y el modelo de IA instalable (BioMind).

No entra en esta etapa: latidos, SpO2, presión arterial, respiración, arritmias, pantalla de resultados, guardado e historial. Solo se tocan donde dejan de compilar por un retiro.

## Criterio de borrado

Se elimina únicamente lo que cumple una de tres condiciones comprobadas: no se ejecuta nunca, está repetido, o dos partes deciden lo mismo y se pisan. El código novedoso se conserva aunque no siga la literatura clásica (campo cardíaco coherente, modelo transmural de presión, etiología de señal, cancelador de movimiento, relevo regional, razonador de adquisición). Ningún cambio altera umbrales ni resultados numéricos salvo que el paso lo diga; cada paso se verifica con las grabaciones reales del teléfono antes de seguir.

## Lo que encontré (evidencia de la revisión)

1. Modelo BioMind: descarga de unos 2,3 GB, complemento nativo Android de 355 líneas, biblioteca nativa que agrega unos 50 MB al APK, panel propio en el monitor y director que le envía capturas de pantalla.
2. Cámara frontal: canal facial completo (captura, ajustes, lectura en el monitor) que abre una segunda cámara.
3. Perfil de cámara con una condición fija en "verdadero": todas las ramas alternativas del procesador de señal que dependen de ella no corren nunca (retiro de contacto por racha, guardia de parpadeo de exposición, umbrales alternos de subexposición).
4. Dos máquinas de "buscando / estabilizando / listo" con los mismos nombres: una en el procesador y otra en el enrutador, que sobrescribe la primera antes de mostrarla. La primera sigue decidiendo cosas internas.
5. El estado de contacto se modifica desde cuatro lugares distintos y usa ocho contadores de cuadros; dos de ellos se escriben y nunca se leen. Al contar cuadros y no tiempo, un teléfono a 15 cuadros/s espera el doble que uno a 30.
6. Cada cuadro se recorre completo tres veces (región del dedo, campo cardíaco, y una copia en grises solo para un histograma), y el histograma reserva memoria nueva en cada cuadro.
7. Por cuadro se crean unos diez objetos pequeños repetidos, la misma prueba de "flash sin dedo" se evalúa seis veces o más, y la colocación se clasifica dos veces.
8. Por cuadro se arma texto de diagnóstico con números formateados y un paquete de diagnóstico grande que se copia entero entre hilos, con dos mensajes por cuadro.
9. Calidad de señal: la "potencia relativa" es una copia de la periodicidad (cuenta doble) y lo que se llama relación señal/ruido es en realidad la amplitud del pulso.
10. El limitador de pendiente está escrito tres veces idéntico; el paquete de métricas de calidad se arma dos veces; el envío de cuadros al hilo está duplicado.
11. La calibración de negro inicial vive como estado global compartido y casi nunca se activa.
12. Configuración: 35 umbrales sin uso en el archivo de umbrales y 19 en el de procesamiento (incluido todo el bloque del copiloto, cuyo código ya no existe). Hay umbrales sueltos dentro del procesador y del perfil de cámara, fuera de la fuente única.
13. Textos con acentos corruptos en 67 líneas de dos archivos.
14. Un validador de ventana de medición que nunca se instancia; funciones exportadas sin uso en utilidades de señal; 14 copias locales de la misma función de acotado.
15. La estimación de respiración por acelerómetro vive dentro del procesador de señal y reserva memoria en cada muestra.
16. La lectura de píxeles se hace en el hilo de la pantalla, a 320x240.

## Pasos, en orden

### Paso 0. Línea de base
Correr la verificación completa y guardar, para cada grabación real, el porcentaje de contacto estable, cortes, calidad media y tiempo por cuadro. Todo paso posterior se compara contra estos números.

### Paso 1. Retirar BioMind
Quitar el asistente, el director, el cliente nativo y sus pruebas; el complemento Android, su registro, la biblioteca nativa y los permisos que solo usaba; el script y el documento del laboratorio BioMind; las menciones en el monitor. El razonador de adquisición regional (determinista, no es el modelo) y su panel de laboratorio se conservan, renombrando la variante para que no diga BioMind. Actualizar la memoria de arquitectura de IA.

### Paso 2. Retirar la cámara frontal
Quitar el canal facial, sus ajustes en la pantalla de Ajustes, la lectura "CARA" del monitor, el dato facial en el dibujado, sus pruebas y sus umbrales. Actualizar los documentos que lo citan.

### Paso 3. Entrada de señal (Fase 0), línea por línea
Archivos: vista de cámara, bucle de cuadros, reloj y cadencia de cuadros, selección de lente, registro de ajustes, recuperación de exposición, co-ubicación lente-flash, perfil de cámara, puente con el hilo y el hilo mismo.
- Unificar el envío de cuadros duplicado.
- Un solo mensaje por cuadro entre hilos; el diagnóstico pesado viaja a 5 veces por segundo y solo si alguien lo mira.
- Mover la lectura de píxeles al hilo de procesamiento cuando el teléfono lo permita, con el camino actual como respaldo; medir antes de adoptarlo.
- Eliminar la condición fija del perfil y las ramas que nunca corren; pasar sus números a la fuente única de umbrales.
- Sacar del hilo de señal lo que no es señal y se recalcula por cuadro.

### Paso 4. Detección de dedo (Fase 1), línea por línea
Archivos: procesador de señal (parte de contacto), región adaptativa, campo cardíaco, firma de contacto, clasificador de escena, perfil de colocación, continuidad de micromovimiento, evidencia de colocación, modelo transmural, etiología.
- Un único dueño del estado de contacto: una sola función lo decide, con las mismas reglas de hoy, y el resto solo la consulta.
- Contadores de cuadros convertidos a tiempo real, con los valores equivalentes a 30 cuadros/s para no cambiar el comportamiento en teléfonos normales.
- Un solo recorrido del cuadro que alimente región, campo e histograma; histograma sin reservar memoria.
- Una sola evaluación por cuadro de cada prueba de escena; sin objetos temporales.
- Calibración de negro: o se conecta de verdad al momento previo al flash, o se retira; se decide con las grabaciones.
- Retirar los contadores que nadie lee.

### Paso 5. Extracción y estabilización (Fase 2), línea por línea
Archivos: procesador de señal (parte de onda), pasabanda, competencia de fuentes, cancelador de movimiento, divisor por signo vital, utilidades de señal, índice de calidad, los dos estabilizadores, preparación de medición, enganche de sesión, política de microcortes.
- Dividir la función principal de 670 líneas en etapas con nombre (tiempo, región, contacto, onda, calidad, salida) sin cambiar el orden de las operaciones.
- Limitador de pendiente único; métricas de calidad armadas una vez.
- Calidad: quitar la cuenta doble de periodicidad y calcular una relación señal/ruido real en la banda cardíaca. Este es el único punto que cambia números: se recalibra contra las grabaciones y se muestra el antes y el después.
- Una sola máquina de estabilización visible. La del procesador queda como confianza interna con otro nombre, o se fusiona, según lo que muestren las grabaciones.
- Mover la respiración por acelerómetro a su propio módulo sin reservar memoria por muestra.
- Texto de diagnóstico solo cuando se registra, no por cuadro.

### Paso 6. Configuración y utilidades
Borrar los 54 umbrales sin uso y el bloque del copiloto; llevar los números sueltos a la fuente única; una sola función de acotado; quitar exportaciones sin uso; reparar los acentos corruptos; retirar el validador que no se instancia si en el paso 5 se confirma que nada lo necesita.

### Paso 7. Segunda y tercera pasada
Repetir la búsqueda automática de código sin uso y de reservas de memoria por cuadro sobre el resultado; releer cada archivo del alcance completo; comparar contra la línea de base; correr la verificación completa; probar una medición en tamaño teléfono. Actualizar el documento de arquitectura y las reglas del proyecto.

## Cómo se comprueba cada paso
- Verificación completa del proyecto en verde.
- Las pruebas con sesiones reales de teléfono mantienen o mejoran el contacto estable.
- Tiempo por cuadro y memoria reservada por cuadro iguales o menores que la línea de base.
- Cada paso queda guardado por separado, para poder volver atrás uno solo.

## Detalles técnicos
- BioMind: `src/lib/biomind/*`, `BioMindAssistant.tsx`, `BioMindPlugin.kt`, `MainActivity.java`, `AndroidManifest.xml`, `android/app/build.gradle` (litertlm), `scripts/biomind-lab*.mjs`, `docs/biomind-lab.md`, prop de captura en `PPGSignalMeter.tsx`, variante `'biomind'` en `acquisitionTrace.ts`/`acquisitionLabEvents.ts`.
- Frontal: `src/lib/face/*`, `useFacePulseChannel`, `useFacePulseEnabled`, `FacePulseSettings.tsx`, uso en `Index.tsx` y `SettingsModal.tsx`, `facePulse` en `ppgCanvasRenderer.ts`, `ROUTER.FACE_PUSH_THROTTLE_MS`.
- `cameraDeviceProfile.ts`: `const constrained = true` vuelve muertas las ramas `!cameraHints.constrained` de `PPGSignalProcessor`.
- `useSignalRouter.ts:604` sobrescribe `diagnostics.acquisitionStage` de `AcquisitionStabilizer` con `signalStabilization`.
- `PPGSignalProcessor.processFrame` (líneas 469-1130): `grayBuffer` a cuadro completo, `computeHistogramStats` con `new Uint32Array(256)`, tres bloques de limitador, `metrics` y `sqm` duplicados, `cachedRelativePower = cachedPeriodicity`, `snr: pulseSource.strength`, `frameCount < 28`, mensajes con `toFixed` por cuadro, `motionReferences` como arreglo nuevo.
- Contadores sin lectura: `consecutiveNoContactFrames`, `fingerLostCount`; `stateSinceMs` en `cardiacModeLockIn.ts`.
- Estado global: `resetZlo/calibrateZlo/getZlo` en `fingerContactSignature.ts`.
- Sin uso: `MEASUREMENT_COPILOT`, `DSP_CONSTANTS.SOURCE_BUFFER_SIZE`, claves `FINGER.*` reemplazadas por el perfil, `PIXEL_ROI.OD_EMA_ALPHA`, `CARDIAC_MODE.ENTER_MS`; `robustPercentile`, `derivativeCentral`, `movingWindowIntegration`, `bpmFromAutocorr` en `dsp.ts`; clase `MeasurementWindowValidator`.
- `useSignalProcessor.ts`: `postFrame` y `processFrame` repiten el mismo `postMessage`.
- Acentos corruptos: `PPGSignalProcessor.ts` (58 líneas), `signal.d.ts` (9).
- Guardarraíles vigentes: `check:architecture`, `check:no-sim`, `check:orphans`; no se crean módulos paralelos, se reemplaza el canónico.
