# Captación universal y previsualización bajo el piso

## Cambios y límites

La selección de muestras usa identidad de vídeo y tiempos de captura, sin eliminar cuadros nuevos porque coincidan sus píxeles. El detector calibra su cadencia desde la primera ventana disponible y descarta continuidad a través de pausas mayores de 250 ms. La recuperación posterior a movimiento dura 650 ms independientemente de los fps. El pasabanda mantiene su corte superior por debajo de Nyquist, también en el canal de morfología.

El recorte de rojo permanece rechazado para medición. La fotometría independiente permite intentar compensación EV negativa mientras AE sigue automático, antes de que exista contacto estable. No se presupone soporte en Safari/Firefox u otros navegadores: si faltan controles verificables, la recuperación no manda constraints. El ajuste final se serializa detrás de cualquier compensación pendiente y se invalida al cerrar la cámara.

Todas las marcas usan la política de contacto común; sólo FPS y jitter observados ajustan su tolerancia temporal. Los umbrales fisiológicos centrales no cambian.

Se conserva la composición de `main`: fondo → previsualización → líneas de grilla → onda, con el mismo proyector del piso. Se reducen tinte, velo de profundidad, reflejos y brillo del borde; la opacidad del vídeo se mantiene en 0.62.

## Evidencia reproducible

- `acquisitionRobustness.test.ts` recorre RGB → ROI → filtros → **salida real del procesador** → detector de latidos, sin insertar una onda entre etapas. Cubre 15/24/30/60 fps, pulso de referencia de 72 BPM, cambio de iluminación, imagen estática y recorte; además comprueba 48 y 120 BPM a 15/30 fps. Son entradas deterministas de software, no registros clínicos.
- El error admitido en las pruebas de 48/120 BPM está limitado a un cuadro en RR. A 15 fps un cuadro dura 66.7 ms; no se declara precisión temporal menor que esa resolución.
- La regresión de 72 BPM a 15 fps tras un escalón de iluminación daba mediana de 90 BPM al elegir POS; con R/G/R–G da aproximadamente 69.2 BPM. Esto demuestra corrección de ese caso, no precisión en todas las escenas.
- Pruebas adicionales: cuadros con píxeles idénticos, callbacks antiguos tras reiniciar, timestamps no válidos, pérdida de continuidad, filtro acotado, capacidades EV ausentes, constraints ignoradas, cooldown y carrera con el lock final.
- Chromium ejecutó el componente `PPGSignalMeter` con vídeo controlado: opacidad efectiva 0.62, trazos de grilla posteriores a las franjas de vídeo y ningún error de página. Las pruebas de geometría existentes mantienen el trapecio y el punto de fuga compartidos.

## Validación pendiente en dispositivos

Las pruebas anteriores no reemplazan capturas con dedo real. Falta comparar tiempo hasta señal útil, frecuencia de pérdidas, clipping y RR frente a referencia externa en Android de varias gamas e iOS/Safari. La recuperación EV sólo puede ayudar cuando el navegador expone el control y el sensor responde; Vercel no cambia esas capacidades del dispositivo.

## Fase 0 · Del inicio a la señal estable

El monitor y la pantalla de estabilización reciben la decisión del mismo cuadro de captura. El contacto estable describe la colocación del dedo. Para anunciar **Señal lista** también hacen falta continuidad, óptica vigente, calidad sostenida, frecuencia convergente y al menos dos intervalos entre latidos confirmados. Una frecuencia retenida durante un microcorte se identifica como `WARMUP`. La guía deja de presentar el 100 % cuando pierde verificación.

El detector recalcula frecuencia, mediana y variabilidad cuando cambia la serie de intervalos. Tras 4,2 s sin picos deja de utilizar la serie anterior. Una pausa de 5,2 s vence además la racha de sesión. El primer pico posterior puede iniciar una nueva serie con el dedo todavía apoyado. Ambos plazos ya existían y cumplen funciones distintas.

### Comparación reproducible

La prueba de `useSignalRouter` ejecuta 120 cuadros sin dedo a 30 Hz con reloj controlado en React y jsdom. Se cuentan las ejecuciones del componente de prueba y las llamadas a `Storage.getItem` después del montaje. La referencia es la revisión `417ebe6` con el mismo caso de prueba.

| Observación durante 4 s | Referencia | Fase 0 |
| --- | ---: | ---: |
| Renderizados del componente que usa el enrutador | 71 | 19 |
| Lecturas de almacenamiento durante los cuadros | 142 | 0 |

El enrutador contabilizó los 120 cuadros en la versión corregida. Los conteos describen este componente aislado. La reducción de renderizados no equivale a un porcentaje de ahorro de CPU, batería o tiempo de adquisición.

- **Pérdida de pulso con cámara activa.** Con seis segundos de supresión de picos por movimiento en una entrada controlada, el primer pico posterior volvía a publicar 75 lpm de la serie anterior. Ahora vuelve sin frecuencia ni intervalos, y el tercer pico ya aporta dos intervalos nuevos.
- **Registro Android.** En `darkGreenDeviceSession.json` se conservaron tiempos y medias RGB. La prueba reconstruye cuadros de 64 × 64 a partir de esas medias. El procesador detectó el primer contacto estable a los 4,593 s y lo mantuvo en 537 de 537 observaciones posteriores a los primeros 12 s. Es una regresión del clasificador de contacto en un registro, sin medición de tiempo a `READY` ni de exactitud clínica.

Para reproducir los casos en la raíz del proyecto con las dependencias instaladas, ejecutar

```sh
npx vitest run --reporter=verbose src/hooks/__tests__/useSignalRouter.test.ts src/modules/__tests__/HeartBeatProcessor.test.ts src/modules/signal-processing/__tests__/deviceSessionContact.test.ts src/lib/measurement/__tests__/measurementSessionLatch.test.ts
```

### Comprobación pendiente en teléfonos

Comparar ambas versiones en el mismo teléfono y alternar el orden de los intentos. Registrar por separado primer cuadro, contacto estable, primer intervalo válido y señal lista. Incluir los intentos sin lectura al informar la tasa de éxito y publicar mediana y percentil 95 de los tiempos de los intentos exitosos. Para evaluar precisión del pulso, comparar con ECG sincronizado e informar errores y latidos omitidos o añadidos. Desglosar por dispositivo, movimiento, perfusión y tono de piel.

La [bibliografía de adquisición del proyecto](FAST_FINGER_ACQUISITION_V2.md#evidencia-y-límites) describe los antecedentes sobre detección de picos y artefactos. Los resultados de esta sección proceden de las pruebas del repositorio. La exactitud de SpO₂ y presión arterial requiere validación independiente.

## Fase 1 · De la estabilización al cierre

La guía sigue observando la colocación desde el primer cuadro. Para sumar tiempo útil exige dos cuadros consecutivos que cumplan tanto los criterios propios del copiloto como la verificación `READY` del enrutador. La meta de cierre automático sigue siendo de 60 s útiles. El cierre manual muestra el tiempo acumulado. Si la señal nunca se estabilizó, el pulso queda provisional y la política de guardado puede registrar el intento sin aceptarlo como medición final.

### Evidencia y límites de las pruebas

| Caso controlado | Criterio de aceptación |
| --- | --- |
| Buena óptica durante más de un minuto sin convergencia | Cero segundos útiles, sin cierre automático ni pulso válido al cerrar manualmente |
| Misma serie de intervalos en 25 entregas con la misma marca de pico | Una ejecución del análisis de ritmo. La ventana vencida queda sin dictamen |
| Pico anterior al plazo de 4 s, futuro o ausente | Ninguna llamada al estimador de presión. Con una ventana vigente se comprueba que vuelve a ejecutarse |
| Dos canales simultáneos a 10 Hz con variación temporal y salida a 8 Hz | Igualdad muestra por muestra con ambos remuestreos independientes. Una muestra no finita invalida el par |
| Finalización pendiente durante un reinicio | El guardado antiguo no cierra la sesión nueva ni reabre sus resultados |

Las comprobaciones se encuentran en `useMeasurementSession.test.ts`, `arrhythmia-processor.test.ts`, `VitalSignsProcessor.test.ts` y `timedSamples.test.ts`. La comparación de remuestreo verifica equivalencia numérica. La prueba de presión verifica la admisión de datos al estimador. Ninguna establece exactitud fisiológica.

### Interpretación del resumen

El porcentaje indica la fracción de ventanas evaluadas sin alerta confirmada. Cada ventana se cuenta una sola vez por marca de pico y las ventanas consecutivas pueden compartir intervalos. El porcentaje no estima la proporción de latidos normales ni la probabilidad de una arritmia. Si no hay ventanas evaluables se muestra un guion. El pulso de cierre corresponde a la última lectura disponible con estado válido.

Para comprobar el efecto en dispositivos se necesita medir el tiempo hasta completar los 60 s útiles, incluidos los intentos que no llegan al objetivo. Para evaluar el ritmo se requieren registros simultáneos con ECG y anotación independiente de eventos. Para presión, SpO₂ y respiración se necesitan referencias propias de cada magnitud.

## Continuidad con el dedo apoyado

La aplicación busca el canal más aprovechable, recupera la exposición cuando cambia la iluminación y supervisa la entrega de cuadros. Estas decisiones quedan separadas de la validación de latidos y del reloj de tiempo útil.

| Observación | Respuesta automática |
| --- | --- |
| Un canal óptico supera de forma sostenida a la mezcla actual | El selector compara rojo, verde y mezcla con una ventana de hasta cuatro segundos. Conserva los criterios de calidad, la permanencia y la transición gradual. El movimiento interrumpe la candidatura y pausa la transición. |
| Saturación o subexposición sostenida tras fijar la exposición | Con cobertura suficiente y sin movimiento ni pulso verificado, la cámara recupera el control automático tras 600 ms de evidencia continua de la misma causa. La primera recuperación exige 1,5 s de señal lista antes de volver a fijar. Tras la segunda, mantiene el modo automático hasta una retirada sostenida. |
| El vídeo avanza sin avisos del navegador | A los 180 ms se consulta el contador de cuadros descontando los descartados. El respaldo comprueba cada 32 ms si hay un cuadro nuevo y cede al volver el aviso de vídeo. |
| El flujo publicado se detiene | El bucle solicita la reapertura tras 3 s sin cuadros en primer plano. Camera2 también puede iniciarla tras 1,5 s de inactividad detectada por su lector o ante un fallo de lectura. Sólo la fuente actual puede solicitarla. Se admiten hasta dos reaperturas en 30 s. |

### Regresiones de software

- En la prueba de canal rojo penalizado, a 120 Hz las 256 posiciones anteriores abarcaban 2,125 s entre extremos. El mínimo para puntuar era de 2,5 s. El caso falló antes del cambio y pasó con 481 posiciones. A 15, 30, 60 y 120 Hz, el selector eligió el verde entre 6,5 y 7,3 s y completó la transición durante los 10 s del ensayo.
- Con reloj controlado, el respaldo procesó 30 avances del contador y el siguiente cuadro por aviso de vídeo. El contador inmóvil y un aviso antiguo no generaron muestras adicionales. Dos peticiones de recuperación de la misma fuente produjeron una única reapertura.
- Los ensayos de exposición verifican por separado saturación y subexposición, interrupción por movimiento y recuperación con el dedo apoyado.

Para reproducir las comprobaciones específicas, ejecutar desde la raíz

```sh
npx vitest run src/modules/signal-processing/__tests__/PulseSourceRanker.test.ts src/lib/device/__tests__/exposureRecovery.test.ts src/hooks/__tests__/useFrameLoop.test.ts src/components/__tests__/CameraView.test.ts
```

En teléfonos físicos conviene registrar tiempo sin cuadros, tiempo hasta recuperar señal verificada, cantidad de reaperturas y recolocaciones solicitadas. La continuidad del vídeo y la del pulso verificable son mediciones distintas.
