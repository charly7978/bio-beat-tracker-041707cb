# Fase cero: que la app siga al corazón aunque la persona se mueva

## Qué pasó con las mediciones nuevas

No llegó ninguna. La última grabación en la nube es del 31 de diciembre y el último inicio de sesión registrado es del 13 de diciembre. El teléfono graba siempre, pero solo sube las grabaciones con la sesión iniciada; al instalar el APK nuevo la sesión se pierde. Por eso la causa exacta de cada corte todavía no se puede leer. Trabajé con las 61 grabaciones reales de diciembre y les hice tres estudios nuevos.

## Lo que muestran los datos

- En 2865 s con el dedo apoyado hubo 1159 cortes de señal que dejaron 788 s sin pulso (27 %).
- En el 83 % de las ventanas de 4 s que contienen un corte, el latido sigue visible en la luz que recibe la cámara, al mismo ritmo que antes del corte. La app lo tiene delante y lo descarta alrededor de 1,1 s cada vez, porque al cortar borra lo que había aprendido y empieza de nuevo.
- 227 cortes (178 s) ocurrieron sin que la luz cambiara: la app cortó por su propia contabilidad de zonas de la imagen, no por algo que hiciera la persona.
- 620 cortes (362 s) son cambios de luz que duran 4 cuadros o más, y el 73 % coincide con movimiento del teléfono. Es el dedo rodando o deslizándose sobre la lente.
- 10 de 58 sesiones corrieron a menos de 18 cuadros por segundo y 17 entre 18 y 24. Con tan pocos cuadros el latido se dibuja con 8 a 15 puntos.

Ese es el diagnóstico de "tengo que estar inmóvil para que la app no se enoje": la app trata cada movimiento como si el corazón se hubiera detenido.

## La teoría

Un solo principio: **el corazón no se detiene cuando el dedo se mueve, así que la app tampoco debe soltarlo.** De ahí salen cuatro leyes. Cada perturbación posible queda cubierta por una de ellas, y cuando ninguna alcanza la app calla en vez de inventar.

**Ley 1. Continuidad del corazón.** El corazón es un oscilador continuo: conocido el ritmo reciente, el próximo latido solo puede caer dentro de una ventana estrecha. Una perturbación suspende la acreditación, no el conocimiento. Durante la perturbación la app no muestra ni cuenta nada como medido; cuando la luz vuelve, el primer latido real que cae en la ventana esperada y tiene la forma propia de esa persona reanuda la medición en un latido, sin volver a estabilizar. Si no coincide, se sigue el camino largo de hoy. Nunca es peor que hoy y nunca acredita un latido que no se vio.

**Ley 2. El latido está en toda la imagen; el movimiento no.** La yema del dedo ocupa toda la imagen. Cuando llega un latido, todas las zonas se oscurecen juntas. Cuando el dedo rueda o se desliza, unas zonas se aclaran y otras se oscurecen, siguiendo un patrón que la propia imagen permite calcular en cada cuadro (hacia dónde cambia el brillo en cada zona). La app combina las zonas con pesos elegidos para que ese patrón se anule y el latido común quede entero. Es el principio de una antena que se vuelve sorda en la dirección del ruido. El acelerómetro y el giróscopo avisan cuándo hay movimiento para aprender el patrón propio de cada mano. Resultado buscado: el deslizamiento deja de ser un corte y pasa a ser invisible.

**Ley 3. Dos testigos.** Cada latido empuja la mano: el teléfono lo registra como un retroceso mínimo en sus sensores de movimiento. Es un segundo testigo del latido, independiente de la luz. Cuando la luz se corta, el testigo mecánico mantiene la cuenta del ritmo; cuando los dos coinciden, la verificación es inmediata. Ninguno publica un valor por sí solo.

**Ley 4. La cámara al servicio del pulso.** Al fijar la cámara se le exige una exposición corta que garantice 30 cuadros por segundo, y el límite de "cambio de luz" se evalúa solo sobre un color con nivel suficiente, nunca sobre uno casi en negro.

Lo que queda fuera de las cuatro leyes es un cambio brusco de presión que altera de verdad la sangre bajo la piel en todas las zonas a la vez. Eso no es ruido: es la sangre. La app lo marca como tramo no válido, lo atraviesa con la Ley 1 y no lo corrige.

## Alternativas estudiadas y descartadas con los datos

- Borrar el salto de luz y coser la señal: no mejora (81 % frente a 83 %), porque la mayoría de los saltos dura más de 4 cuadros.
- Separar latido y movimiento por el color del promedio de la imagen: las dos direcciones de color difieren solo 18 grados; no quita ningún salto (562 frente a 563).
- Restar el movimiento usando el desplazamiento, la cobertura o el acelerómetro que hoy se graban: no explican los saltos y agregan ruido.

Conclusión: con el promedio de la imagen no alcanza. La información que separa latido de movimiento está en las zonas de la imagen, y hoy no se graba.

## Orden de construcción

Cada paso entra solo si mejora sobre grabaciones reales; lo que se muestra en pantalla no cambia hasta validarlo.

1. **Continuidad (Ley 1).** Se puede validar ya con las 61 grabaciones. Un corte deja de borrar el ritmo aprendido, la forma del latido y el estado de los filtros; la reanudación se acredita por latido en ventana y con forma propia. Meta: bajar los 788 s perdidos sin un solo latido acreditado que el camino actual no confirme después.
2. **Cámara (Ley 4).** Exposición corta y 30 cuadros al fijar; límite de salto de luz sobre el color con nivel. Se valida en el teléfono.
3. **Grabador ampliado.** Guardar por cuadro el brillo de cada zona de la imagen y los sensores de movimiento a su ritmo propio (más rápido que la cámara). Es lo que permite probar las leyes 2 y 3 antes de encenderlas.
4. **Zonas ciegas al movimiento (Ley 2).** Se diseña y se prueba sobre esas grabaciones; se enciende solo si reduce los cortes por movimiento sin perder latidos.
5. **Testigo mecánico (Ley 3).** Con los sensores grabados a ritmo propio se mide si el retroceso del latido se ve en la mano. En las grabaciones actuales aparece en el 16 % de las ventanas contra 10 % por azar: insuficiente para afirmarlo, porque están muestreados al ritmo de la cámara.
6. **Los 227 cortes sin cambio de luz.** Con la causa real registrada se corrige la regla que los produce.

Para los pasos 2 a 6 hacen falta mediciones con el APK nuevo y la sesión iniciada.

## Lo que no cambia

Los criterios de señal real, la verificación por latido, el control de que hay tejido vivo y la regla de no mostrar un número sin señal. La Ley 1 no rellena: suspende y reanuda.

## Detalles técnicos

- Regla de corte actual: `PPGSignalProcessor.processFrame` (líneas 545–590). `photometricStep` compara rojo y verde contra `OPTICAL_ANALYSIS_DEFAULTS.maxLogStep` (0,08); un cambio de `observation.epoch`, de cámara, de asentamiento o un hueco óptico de más de `MICRO_MOTION_CONTACT_HOLD_MS` (320 ms) llama a `beginAnalysisEpoch()`, que descarta ancla, último pulso crudo y segmentos del selector de fuente y del cancelador de movimiento.
- Paso 1: módulo nuevo `src/lib/signal/cardiacContinuity.ts` (oscilador de fase con periodo y dispersión tomados de los intervalos confirmados; ventana de reentrada derivada de esa dispersión, con tope fisiológico de `vitalThresholds`). `beginAnalysisEpoch` se divide en "suspender" (reancla el nivel en logaritmo para que la señal sea continua en valor y congela la entrada de los filtros) y "reiniciar" (lo de hoy, solo para cambio de cámara, pausa larga o reentrada fallida). La plantilla de forma existente decide la segunda condición. `beatVerifiedReadiness` pasa de HOLD a VERIFIED con ese latido. Validación: reproducción de las 61 sesiones comparando contra el camino actual como verdad; pruebas de propiedades (nunca acredita sin latido observado; fallo de fase o de forma cae al camino actual; independiente de los cuadros por segundo).
- Paso 2: en `optimizeForFinger`, tras el modo manual y en llamada aparte, `exposureTime` con tope de un cuadro a 30 c/s y `frameRate` mínimo, verificado con `getSettings()` y registrado en `ConstraintLedger`. `photometricStep` ignora el canal cuyo nivel no supera el piso de cuantización.
- Paso 3: formato 4 del grabador: logaritmo del brillo por zona en rojo y verde (rejilla de `SPATIAL_OBSERVATION_DEFAULTS`, ampliable), y un bloque aparte con aceleración y giro a ritmo nativo con su propia marca de tiempo. `training/load_recording.py` actualizado.
- Paso 4: pesos por zona con ganancia uno hacia el vector común y anulación de los modos de traslación y escala calculados del gradiente espacial del logaritmo del brillo, más los modos aprendidos durante movimiento señalado por los sensores; solución de mínimos cuadrados con restricciones sobre memoria reutilizada, en el Worker. Reemplaza el promedio dentro de la extracción existente, sin procesador paralelo.
- Paso 5: el testigo mecánico alimenta solo la fase del oscilador del paso 1.
- Memoria: el estudio y las alternativas descartadas quedan registrados en `fase-cero/exposicion-y-senal-lista.md`.
