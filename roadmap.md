# Roadmap — depuración Fases 0 a 2
Plan: `.lovable/plan/plan-de-depuración-de-la-cámara-a-la-señal-estabilizada-fase-2027-01-02.md`

Hecho (enero 2027): línea de base (1046 pruebas); retiro de BioMind y cámara frontal; ramas muertas de `constrained`; contadores sin lectura; limitador de pendiente único; métricas de calidad armadas una vez; histograma y vistas de escena sin reservar memoria; envío de cuadros único; 31 umbrales sin uso y bloque del copiloto; funciones DSP sin uso; acentos corruptos.

Segunda pasada, cámara y estabilización (enero 2027): `clamp01`/`finiteClamp01` únicas en `utils/math` (8 copias fuera); `prefersReducedMotion` y `formatAcquisitionStatus` sin llamadas, fuera; la pantalla de estabilización muestra la etapa publicada por el router (antes la del procesador: dos pantallas podían discrepar); guía de colocación de una sola vez (`placementGuide.ts`). Cámara (`CameraView`, `useFrameLoop`, `lib/device`): sin bloques duplicados ni exportaciones muertas.

Decisión del dueño: conservar la calibración de negro (`calibrateZlo`) tal como está, sin conectarla a nuevos cálculos. `MeasurementWindowValidator` queda fuera del tramo cámara→estabilización.

Revisión del estado de contacto: escritura limitada al procesador canónico; detección óptica, continuidad viva, reconciliación fisiológica y pérdida/reset tienen responsabilidades distintas. Se unificó solo la asignación idéntica a UNSTABLE de las dos ramas de continuidad. Tres pruebas caracterizan estas rutas antes y después; no cambian umbrales, contadores ni puertas de pulso.

Pendiente (cambian comportamiento: cada uno se valida contra las sesiones reales `deviceSession*.test.ts`):
- [x] Paso 3a: señal, estadísticas y confirmación de cuadro en una sola entrega entre hilos (antes dos mensajes por cuadro con señal). Se conserva el orden señal→liberación y la liberación en `finally`, también sin señal o ante errores; laboratorio conserva token y número de cuadro. Pruebas de caracterización previas y posteriores; DSP y contacto sin cambios. Validación: 1057 pruebas en 109 archivos; grabación real 537/537 cuadros estables, primera estabilidad a 4592,9 ms (igual que antes); compilación, lint y guardas correctos; monitor y Ajustes comprobados en navegador. Falta medir fluidez con cámara y dedo en teléfono físico.
- [x] Paso 3b — evaluación inicial de lectura fuera de pantalla: comparados 120 cuadros de 320×240 en Chromium del sandbox, mismos bytes en ambas rutas (0 diferencias). Dibujo+lectura local: media 0,133 ms, p95 0,200 ms. Creación/envío de ImageBitmap: media 0,037 ms; dibujo+lectura en Worker: 0,211 ms; ida/vuelta total: media 0,828 ms, p95 0,500 ms, máximo 30,7 ms (incluye arranque). Es una prueba controlada de canvas, no cámara real ni teléfono; la ida/vuelta incluye devolver los píxeles para compararlos y no representa el futuro DSP integrado. No se activa la ruta Worker: falta evidencia de beneficio en hardware real y de equivalencia de color al capturar video. `useFrameLoop` registra `captureDraw`/`captureRead` en el `ppgPerf` del hilo principal, sin cierres por cuadro, para medir el camino existente sin alterar muestras. Validación antes: 14 pruebas de captura/rendimiento/contacto; después: 1060 pruebas en 109 archivos. Grabación real idéntica: 537/537 cuadros estables, primera estabilidad a 4592,9 ms; compilación, lint, guardas y apertura de monitor/Ajustes correctos.
- [ ] Paso 3c: medir lectura local frente a Worker en teléfono físico con cámara real, incluyendo coste de captura, cola acotada, liberación de ImageBitmap, cambios de stream, recuperación y compatibilidad sin OffscreenCanvas. Activar solo si mejora la carga de pantalla sin degradar señal/cadencia.
- [x] Paso 3d — revisión mínima del registro pesado: `ppgPerf.snapshot()` y el texto informativo se preparaban cada 2 s incluso con nivel warn/error/silent, aunque luego se descartaban. Ahora se consulta el nivel antes de prepararlos; el registro habilitado conserva su cadencia. La grabación real caracteriza antes y después la igualdad de timestamp, pulso crudo/filtrado, calidad, contacto, presión, ranking y cancelador con y sin registro; una prueba posterior exige cero snapshots de rendimiento al estar desactivado. Los diagnósticos de medición NO se ralentizan: el grabador consume ranking, presión y modelo por cuadro; continuidad y pulsatilidad deciden aceptación. Validación previa: 8 pruebas; posterior: 1062 pruebas en 109 archivos; grabación real mantiene 537/537 cuadros estables y 4592,9 ms hasta primera estabilidad. Compilación, lint, guardas y apertura de monitor/Ajustes correctos; falta medir impacto en teléfono físico.
- [ ] Paso 3e: evaluar por consumidor si hay telemetría solo visual que admita 5 Hz sin afectar grabaciones ni gates. El mensaje restante es principalmente una etiqueta de estado; el rechazo añade un prefijo corto, no estadísticas numéricas. No aplicar un throttle global a diagnostics.
- [ ] Paso 4: evaluar cambios de comportamiento de las etapas de `contactState` solo con evidencia de conflicto (las escrituras actuales son secuenciales dentro del mismo procesador); contadores de cuadros → tiempo; un solo recorrido del cuadro (ROI + campo cardíaco + grises). Calibración de negro conservada por decisión del dueño.
- [ ] Paso 5: partir `processFrame` en etapas; SNR real y quitar la cuenta doble `relativePower = periodicity` (recalibrar SQI); una sola máquina SEARCHING/STABILIZING/READY (`AcquisitionStabilizer` vs `signalStabilization`); respiración por acelerómetro a módulo propio sin asignaciones.
- [ ] Paso 6: umbrales sueltos restantes en `PPGSignalProcessor` y `cameraDeviceProfile` a `vitalThresholds`; `clamp` de 3 argumentos (5 copias locales: difieren de `utils/math` si lo > hi, verificar llamadas antes de unir); `MeasurementWindowValidator` (clase sin instanciar); umbrales sin uso fuera de alcance (SPO2/BP/ARRHYTHMIA/CALIBRATION_CONFIG).
- [ ] Paso 7: segunda y tercera pasada completas; prueba en teléfono real.

## Integración de la rama reciente (`lovable-before-restore-9a33e09a…`, 11 cambios del 31 dic y 1 ene)

La rama parte de una versión anterior a la restauración de la principal: se apoya en piezas que la principal ya no tiene (captura nativa Camera2, bucle de captura y enrutador anteriores). Por eso no se une entera; cada parte útil se trae por separado, con pruebas antes y después. Línea de base: 1062 pruebas; grabación real 537/537 cuadros estables, primera estabilidad a 4592,9 ms.

- [x] Tanda 1 — sin cambio de resultado en la grabación real (537/537, 4592,9 ms): memoria reutilizada en el lock-in cardíaco y en la ROI adaptativa; selector de canal que refresca por tiempo (no por cuadros), conserva 4 s completos hasta 120 Hz y pausa el fundido con movimiento; el detector de latidos descarta la serie de intervalos vencida tras 4,2 s sin picos (antes el primer pico posterior volvía a publicar el pulso viejo) y calcula mediana/variabilidad una vez por latido. Pruebas de la rama incorporadas: 1067 en total.
- [x] Tanda 2 — cámara trabada: tras 3 s sin cuadros nuevos con la app visible, el bucle pide reabrir el stream publicado; máximo 2 reaperturas cada 30 s, también para pista caída (agotado el tope se informa el error en vez de insistir). Reescrito sobre el bucle actual, no copiado. Cuatro pruebas nuevas. Sin probar en teléfono físico.
- [x] Ya equivalente en la principal: señal y confirmación de cuadro en un solo mensaje; medición de etapas de captura.
- [ ] No aplicable hoy: conversión YUV nativa y sondeo Camera2 (la principal no tiene captura nativa).
- [ ] Pendiente, cambia lo que se informa al usuario (requiere decisión y validación con sesiones reales): ritmo evaluado una vez por latido y estado «ritmo no evaluable»; resumen por ventanas evaluadas y «último pulso» en vez de promedio; remuestreo pareado de respiración.
- [ ] Pendiente, cambia la regla de exposición (hoy: fijar una sola vez en contacto estable): devolver la exposición a automático si queda saturada u oscura después de fijar, y volver a fijar con señal lista.
- [ ] Pendiente, depende del enrutador anterior (11 a 14 choques por archivo): «Señal lista» exigiendo dos intervalos confirmados, tiempo útil contado solo con verificación, menos renderizados del enrutador (71 → 19 en su prueba).
- [ ] Pendiente menor: respaldo de captura a los 180 ms siguiendo el contador de cuadros decodificados (hoy el respaldo entra a 1,5 s).

## Fase cero: exposición recuperable y señal lista por latido (plan aprobado el 2 de enero de 2027)

- [x] Estudio de exposición sobre 61 grabaciones reales. La compuerta no se cumplió: 0 episodios sostenidos de imagen quemada u oscura después del primer contacto estable (umbral 0,5); con umbral 0,2, 9,8 s en 4 sesiones sobre 2959 s de contacto. No se escribió la recuperación. La saturación aparece antes del primer contacto estable (66 s de 691 s); tiempo hasta contacto estable: mediana 9 s, percentil 90 25 s.
- [x] Grabador en formato 2: etapa publicada, estado verificado, evidencia, tiempo útil, revisión de exposición, asentando y fijada; el cuadro se graba después de enrutarlo.
- [x] Verificación de señal lista por latido, en sombra (`beatVerifiedReadiness.ts`, 11 pruebas de propiedades). Se agregó la regla de latido calificado tras encontrar 11 % de tiempo verificado sobre ruido; quedó en 1,8 %.
- [x] Comparación sobre las grabaciones (reproducción aproximada): actual 916 s lista con 69 s sin latido vigente, 40 sesiones, mediana 31 s; nueva 1002 s verificada con 0 s sin latido vigente, 43 sesiones, mediana 23 s. Tiempo útil verificado por sesión: mediana 6 s; 3 de 61 sesiones llegan a 60 s.
- [x] Validación: 1083 pruebas; grabación real 537/537 cuadros estables, 4592,9 ms; verificación completa en verde; medición con cámara de prueba en navegador sin errores.
- [x] Llegada al contacto estable (estudio cuadro por cuadro de las 61 grabaciones; no llegaron mediciones nuevas): la cámara se fijaba al encontrar el pulso y lo destruía 0,1 s después (60 de 60 sesiones). Ahora se fija antes de buscarlo, con el dedo cubriendo y la escena quieta 1,5 s (`fingerLockPolicy.ts`); si la imagen queda oscura y sin pulso tras fijar, se sube la exposición por pasos acotados (`trimLocked`). Grabador en formato 3 con la causa de cada corte. Sin validar en teléfono.
- [ ] Validar con sesiones formato 3 del teléfono: dedo → fijado, dedo → pulso sostenido 3 s, sesiones oscuras tras fijar.
- [ ] Siguiente (fase cero): sostener el pulso. 1240 cortes tras fijar en 59 sesiones (739 con el teléfono moviéndose, 354 saltos de luz con el teléfono quieto, 31 pausas de cuadros); la mitad de las sesiones corre a ~15 cuadros por segundo. Estudiar con `cut_cause` antes de cambiar. Estudio por causa inferida (sin grabaciones formato 3 todavía): 863 s sin pulso por cortes (29 % del contacto): teléfono movido 445 s, salto de luz con teléfono quieto 207 s, imagen oscura 67 s, sin causa visible 74 s, pausas de cuadros 50 s. La espera tras un corte (~1,1 s) ya es por tiempo. Propuestas registradas en memoria; ninguna implementada hasta leer la causa real.
- [ ] Después: reemplazar la etapa actual por la verificada y el cierre por tiempo útil, solo con esa evidencia.

## Regla de oro y archivo de datos del teléfono (pedido del 2 de enero de 2027)

- [x] Regla de oro del dueño en memoria (la app mide todos los signos con argumentos, integral, todos los sensores, sin "no se puede", estudiar medicina y memoria antes de tocar).
- [x] Divisor de señal revisado canal por canal: corregidos morfología inestable bajo 24 c/s, banda de respiración, escalón de arranque tras cada reinicio y ventanas en muestras; azul de SpO2 con el mismo tratamiento. 5 pruebas nuevas. Pendiente: decidir el filtro de picos con la entrada real grabada; conectar el divisor a los sensores de movimiento.
- [x] Archivo de datos formato 4 (zonas de la imagen + sensores de movimiento a ritmo propio) y exportación desde Ajustes → Historial sin iniciar sesión. Comprobado en navegador; falta probar la escritura en Documentos/BioBeat en el teléfono.
- [ ] Teoría de continuidad (plan del 2 de enero): pendiente de aprobación/validación.

## Estabilización: cortes reproducidos y puente de salto de luz (2 de enero de 2027)

- [x] Reproducción de las 58 mediciones reales por el procesador actual: 81 % de los cortes eran saltos de luz de un cuadro (el dedo acomodándose); 44 % de los cuadros con dedo quedaban sin evidencia de pulso por zonas.
- [x] Puente de salto de luz y pureza robusta. Antes → después en las 58 sesiones: cortes 1568 → 819, contacto estable 1594 → 1776 s, pulso con contacto estable 1408 → 1577 s; ninguna sesión peor. Prueba permanente con sesión real (`deviceSessionStepBridge.test.ts`).
- [x] Resumen por sesión (estable, cortes, pulso, calidad), comparación con la medición anterior y exportación CSV desde Ajustes → Historial; grabador formato 5.
- [x] Decisión del dueño: no conectar acelerómetro/giróscopo al divisor hasta que resuelvan algo medido de la fase cero (no se escribió).
- [ ] Validar en teléfono con el APK nuevo: comparar `cuts_per_min`, `stable_pct` y `bridged_steps` contra las sesiones de diciembre.
- [ ] Siguiente freno medido: 985 s con señal válida sin contacto estable (factores de la evidencia por zonas) y 488 saltos fuera de los límites del puente. Los factores espaciales necesitan archivos formato 4/5 del teléfono.

## Espera de cámara (2 de enero de 2027)

- [x] Reducidos reinicios de la espera fotométrica: mantiene 1,5 s, cobertura, movimiento, recorte y todos los gates de señal; permite solo oscilación verde acotada con rojo útil y retorno, sin saltos. Se conserva la ventana original como garantía de no retrasar el fijado tras una deriva. Dos trazas reales aisladas: 12089,5 → 3139,3 ms y 17982,2 → 17814,7 ms; no representa hardware ni tiempo hasta pulso. Regresiones de cadencia, límites, gates y comparación anterior/nueva; monitor abre sin errores.
- [ ] Verificación de hardware: medir dedo → fijado y dedo → pulso con archivos formato 5 del teléfono; las trazas fotométricas no reproducen la respuesta de exposición al fijar.

## Dedo "corrido" en la ventana: campo de cobertura de la lente (2 de enero de 2027)

- [x] Estudio sobre las 61 grabaciones: el centro del rojo queda siempre del mismo lado (geometría flash–lente) y no se relaciona con la calidad; la app leía "descentrado" en 48 % del contacto estable.
- [x] `lensCoverField.ts` (tejido / luz ajena / sin información) como fuente única; evidencia de colocación sin centro ni alineación; causa `LIGHT_LEAK`; ventana con cobertura pareja y forma fija (`lensCoverView.ts` reemplaza al seguidor de silueta). Señal, contacto y compuertas de pulso sin cambios.
- [x] Comprobado en navegador con cámara de prueba (dedo iluminado de un lado; luz de ambiente por un borde).
- [ ] Validar en teléfono: ventana llena con el dedo apoyado, sin pedido de mover; franja descubierta visible al destapar un borde.
- [ ] Ajustar `OPEN_MIN` con cuadros reales (hoy de criterio) y estudiar en teléfono el costo de componer el lienzo del monitor.

## Corrimiento restante y guía por luz ajena (2 de enero de 2027)

- [x] Penumbra del lado lejano al flash ya no cuenta como luz ajena (`OPEN_LIGHT_MIN`, medido en las 61 grabaciones); antes la guía podía mandar el dedo hacia el lado oscuro.
- [x] La guía acepta y pide cubrir sólo con luz ajena (no con cantidad de imagen roja), y sólo si se sostiene 700 ms; dirección en ocho rumbos; anillo de cobertura por luz ajena.
- [x] Grabador formato 6: sellado y campo de cobertura del cuadro (fracciones, centro y color de la luz ajena).
- [x] Comprobado en navegador con cámara de prueba: penumbra, cubierto y franja de luz de ambiente.
- [ ] Validar en teléfono con archivos formato 6: `lens_open` ≈ 0 con el dedo bien apoyado; revisar `OPEN_LIGHT_MIN`, `OPEN_MIN` y el plazo de 4 s con esos datos.
