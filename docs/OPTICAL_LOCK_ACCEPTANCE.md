# Optical Lock — adquisición y continuidad

## Cambio acotado
- Conservar STABLE_CONTACT cuando la confirmación óptica se repite; la reconciliación de evidencia pulsátil sigue siendo obligatoria.
- La previsualización usa una copia reducida del mismo cuadro PPG, antes de transferir los píxeles al Worker. No repite getImageData, no guarda imágenes de sesión ni afecta estimadores.
- Caducidad visual a 520 ms; borrar copia al cambiar stream o detener captura.
- Mantener ROI adaptativa, fusión RGB, control ISP, cancelación de movimiento y todos los estimadores existentes. No sustituir por módulos duplicados.

## Verificación
Ejecutar npm run check:all. Repetir fixtures de contacto real y movimiento, anti falso positivo y pruebas de silueta. En Android, medir con referencia independiente, mismo dispositivo y condiciones, antes/después:
- Contacto físico p95 <= 300 ms; reconexión óptica p95 <= 500 ms.
- Captura 30–60 fps cuando el hardware lo permita; registrar cadencia real y pérdidas.
- 120 s continuos, objetivo >=99% tiempo válido con dedo quieto; cero latidos sin evidencia.
- Probar objeto rojo, flash abierto, saturación, dedo retirado, micromovimiento, reinicio de cámara y presión variable.
- Confirmar onda 3D, posición centrada, todas las mediciones y ausencia de falsos pulsos.
- No confundir recuperación óptica con confirmación de BPM, que necesita RR reales.

## Pendiente de evidencia
Migración CameraX/Camera2 y comparación MSPTD/qppg requieren pruebas separadas en dispositivo. No alterar umbrales, filtros o modelos clínicos a ciegas. El resultado de CI y la validación física son independientes. Estas metas no constituyen validación clínica.

## Refuerzo de cadencia
- La guía admite cada cuadro de una cámara a 30 fps; se elimina el mínimo de 36 ms que omitía alternadamente cuadros en una cadencia de 33,3 ms.
- Los ticks RAF y watchdog no pueden emitir una observación sin identidad de vídeo verificable. El callback real de cámara puede hacerlo porque acredita la llegada de un cuadro nuevo.
- CI anterior y del primer PR terminaron antes de asignar runner (runner_id=0, steps=[]). No se han ejecutado las pruebas integrales ni la validación física.

## Evidencia visual y continuidad
- Unificar los criterios de mantenimiento del contacto, conservar el estado óptico durante el microdeslizamiento con evidencia de tejido y excluir los cuadros inválidos.
- Contorno procedente de máscara real. Sin borde fiable, se muestra todo el campo óptico; la diana es referencia, no lectura biométrica. El centroide observado sustituye la segunda huella predefinida. No pedir desplazamiento con sello completo.
- La cámara PPG no garantiza resolución ni foco de crestas dactilares; no se afirma identificación biométrica. El registro espacial y correlación de tejido existentes son el soporte óptico.

## Revisión integral de reinicios y coste del cuadro
- AE/AWB permanece bloqueado durante microcortes; se rearma al detectar lente descubierta sostenida durante la política de sesión existente (2500 ms). Bloqueo inicial con 250 ms de observación estable válida.
- El retorno automático a mayor densidad espacial se aplaza hasta estar sin contacto; cada cambio de densidad necesita su propio intervalo de contrapresión. No reconstruir el ROI por una recuperación de FPS durante la lectura.
- El histograma de luminancia se calcula directamente en RGBA con un buffer de 256 contadores; resultado aritméticamente equivalente al anterior, sin imagen gris intermedia.
- No resetear DSP durante búsqueda sin historia; no repetir resets del detector por cada cuadro sin dedo. Calidad y estimadores quedan sujetos a validez instantánea.
- Compilación y pruebas físicas son controles separados. Ninguna optimización acredita sensibilidad clínica ni continuidad perfecta sin sesiones comparativas reales.

## Registro visual fijo
- Proyección de cámara anclada al mismo plano durante la medición, sin zoom por SQI, fase o pulso.
- La previsualización reutiliza el canvas de la captura PPG y la máscara deriva de los mismos píxeles. El contorno ignora la incertidumbre de aproximadamente una celda y renueva el trazado sólo con un cambio geométrico observado.
- Crestas de guía finas, fijas y diferenciadas del contorno observado. No se modifica ninguna fórmula fisiológica ni se identifica una huella biométrica.

## Auditoría de conexiones
- Identidad de sesión en inicio/parada/cuadro/resultado/ACK del Worker; cola única, recuperación de hints y aislamiento de callbacks tardíos.
- Generación de stream separada de revisión ISP; el DSP no mezcla tejido de dos cámaras. Timestamps no crecientes rechazados, watchdog activo también sin vídeo o con identidad repetida; limpieza al desmontar.
- Inicio de cámara bajo la sesión vigente, sin listener canplay que sobreviva al cierre. Los datos rechazados no alimentan estimadores.

- El panel experimental de alertas y su hook, previamente desconectados, se conservan sin activarlos en la medición ni añadir llamadas a servicios; se prueban como unidad integrada y se impide que respuestas asíncronas de otra sesión reaparezcan.

### Validación aislada
La primera corrida integral ejecutó 1092 tests (1082 OK, 10 fallos). Se conservaron los contratos de proyección y se verificó la posición real del marcador, sin reinstalar una huella decorativa duplicada. Para el test de layout de escritorio se verifica intersección en ambos ejes, no apilamiento de columnas. Las suites de almacenamiento se ejecutan con Storage de JSDOM aislado por origen y WebCrypto real de Node; sin cambios en el cifrado ni en la lógica de guardado de producción.

## Ajuste fino de estabilidad y visor
La presencia óptica confirmada se conserva sólo con evidencia actual y memoria acotada; una pausa no renueva esa evidencia. El cuadro inválido continúa excluido de estimadores. Contorno con respuesta adaptativa según movimiento coherente de filas (inspirado en 1€ filter, Casiez et al., DOI 10.1145/2207676.2208639), retención visual explícita de hasta 180 ms sin corregir posición ni recortar vídeo con datos antiguos. Huella guía +8% fija, gradiente de iluminación compartido, velos más ligeros; sin nueva captura ni desenfoque costoso. Los cambios no acreditan la lectura biométrica de crestas reales.

## Auditoría: coordenadas, textura y verificación actual
- El centroide de colocación se obtiene del barrido existente del cuadro completo, con centros de celdas. El ROI adaptativo conserva sus coordenadas independientes. El visor no sobrescribe el vector del worker con otro frame ni recupera un offset obsoleto.
- El registro de tejido conserva la correlación medida también con desplazamiento cero; una textura uniforme no acredita correspondencia. No es identificación de crestas biométricas.
- Confirmación actual exige ventana de calidad sostenida, RR confirmados, latido reciente, observación válida, no transferencia y antigüedad máxima 250 ms. Un segmento nuevo reinicia la convergencia, no borra lecturas históricas. La guía no confirma si hay lente equivocada, movimiento, presión excesiva o captura degradada.
- Referencias: OptROIS, Sensors 2017;17:2385 (https://doi.org/10.3390/s17102385); OpenPPG (https://pmc.ncbi.nlm.nih.gov/articles/PMC12795118/); NIST SP 500-305 (https://www.nist.gov/publications/guidance-evaluating-contactless-fingerprint-acquisition-devices). Captura de huella requiere resolución y foco físico demostrados; no se presume que la captura PPG de 320×240 resuelva crestas.

## Registro geométrico de la ventana
- Bandas adaptativas disjuntas, proyección horizontal en el centro de cada banda con projectWellUV y mapa vertical inverso compartido. Evita deformación sistemática por ancho del extremo cercano y doble transparencia de costuras. Máximo 48 bandas.
- Marcador y vector calculados desde el contorno actual sólo si concuerda con el centroide del worker (distancia <=0.12 normalizada, captura y evidencia separadas como máximo 100 ms). Sin borde, sello completo o desacuerdo no se ordena desplazamiento. La confirmación fisiológica sigue siendo del router.
- Punta de flecha en destino; cardinales proyectados uno por uno; cobertura de cuadrantes proporcional, progreso de convergencia real sin color verde anticipado. Campo completo visible sin ocultar fugas de luz tras una máscara suavizada.
- Cámara y DSP comparten timestamp de captura, evidencia expira a 250 ms, cambio de fuente invalida guía anterior. Referencias: https://developer.android.com/media/camera/camerax/transform-output y https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas. No implica calibración metrológica de distancia ni lectura biométrica de crestas.

## Textura observada y continuidad multicanal
- Capa local de contraste calculada a partir del mismo ImageData PPG: tensor de estructura, coherencia de orientación, contraste periódico en perfiles perpendiculares y rechazo de campo uniforme/borde aislado. Sólo se dibujan diferencias de intensidad observadas, en las mismas coordenadas del vídeo. Es una evaluación de textura compatible con crestas, no una lectura biométrica certificada; no se guardan plantillas ni se hace otra captura. La diana gráfica permanece como guía atenuada.
- Cada corte de segmento invalida la historia espectral y reinicia la ventana AC/DC del estimador de oxígeno. RGB inválido ya no conserva valores anteriores. Sin cambios en fórmulas de signos vitales ni en calibraciones guardadas.
- Base científica: NIST SP 500-305 https://www.nist.gov/publications/guidance-evaluating-contactless-fingerprint-acquisition-devices ; calibración cPPG por modelo de teléfono https://doi.org/10.3389/fdgth.2023.1301019. Se necesita foco óptico/resolución real y referencia física; no se acredita precisión clínica ni medición de glucosa/colesterol.

## Optimización del visor — presupuesto de presentación
- La imagen proyectada se compone una vez por cuadro capturado y geometría, sobre superficie local limitada; los repintados posteriores reutilizan el resultado. Sin lecturas GPU adicionales. Fallback directo en vistas grandes o sin contexto.
- Crestas guía en Path2D reutilizable y dos pasadas de trazo, reflexión suave sin desplazar la referencia ni indicar pulso durante búsqueda. Movimiento reducido respetado.
- Render adaptativo 60/30 Hz según coste medido en dispositivo móvil, histéresis y reloj independiente del DSP. No reducir frecuencia de adquisición por decisión de presentación. Textura opcional con presupuesto de 18 regiones por cuadro a 320×240, sin usar contraste de un cuadro anterior.
- No es un benchmark en Android. Verificar p95 de render, cadencia real de cámara, cuadros descartados y continuidad de RGB antes/después. MDN https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API/Tutorial/Optimizing_canvas ; CameraX https://developer.android.com/media/camera/camerax/analyze .

- El contraste observado se compone a resolución de captura en la superficie visual antes de proyectarla; ya no duplica las franjas de vídeo. La cache se invalida al cambiar el stream, incluso si coincide el timestamp. La luz de confirmación necesita también un cuadro reciente (150 ms). Las órdenes textuales de dirección cambian junto a la flecha.

## Presencia física durante movimiento
La presencia ya confirmada puede conservarse con soporte óptico fuerte de cada cuadro actual, aunque la memoria de 320 ms expire. No renueva lastOpticalContactMs ni amplía la ventana de transferencia regional, no confirma STABLE_CONTACT y no autoriza muestras. Rechazo de NaN, flash abierto, cobertura insuficiente, saturación y cromaticidad incompatible. Los límites son conservadores de ingeniería, pendientes de contraste con capturas físicas de Android.

## Camera2 nativo: primera calificación de hardware
El plugin NativeOptical expone inventario público real (incluidas combinaciones concurrentes declaradas), y una prueba opt-in del laboratorio de tres segundos por cámara mediante ImageReader YUV. Registra medias Y/U/V observadas, extremos de luminancia, timestamps de cámara, coincidencia exacta con metadatos de CaptureResult, ISO/exposición/enfoque, confirmación de AE/AWB lock tras convergencia, cadencia y huecos. SensorManager obtiene presencia y actividad de acelerómetro, giroscopio, proximidad y luz en su reloj nativo; no se supone sincronía cámara/IMU cuando el timestamp es UNKNOWN. No se conservan imágenes ni se exponen plantillas dactilares. Se cancela al pausar y si ya se está midiendo; se limita a una sola sesión, con bloqueo térmico y flash opt-in. No conecta estos datos a los estimadores fisiológicos todavía. Requiere compilación APK y prueba física antes de ampliar a la ruta principal.

## Integración IMU nativa — candidato, no validación física
NativeOptical alimenta el único contrato MotionObservation y el DSP existente mediante una cola acotada de acelerómetro/giroscopio, con reloj elapsedRealtime convertido por ida/vuelta medida al reloj de página. No duplica el listener DeviceMotionEvent: ese camino sólo queda como alternativa si falla la fuente nativa, con ruptura explícita del segmento. Luz y proximidad quedan como contexto sin atribución fisiológica. No se asume sincronización directa con la cámara Camera2 de timestamp UNKNOWN. La prueba Camera2 conserva propiedad hasta onClosed; el visor espera liberación antes de abrir WebView. No se activa exposición manual sin ISO y tiempo observados. El flujo óptico de medición sigue siendo WebView; se necesita calificar Camera2 nativo antes de reemplazarlo. Lector biométrico sólo inventariado, no leído. Pruebas físicas y compilación Android pendientes.

## Registro causal de IMU y cámara
- El DSP selecciona la última muestra IMU anterior a cada timestamp de cámara, con edad máxima de 250 ms. No se emplea el movimiento futuro ni se mantiene un veto por movimiento antiguo. El historial de 64 muestras es acotado; las transiciones de disponibilidad reinician sólo los filtros de referencia del cancelador.
- Los mensajes de movimiento se etiquetan con el identificador de la medición y el worker descarta mensajes de otras sesiones. Una sola fuente IMU por sesión; no se introducen estimadores nuevos.
- La prueba Camera2 prioriza un tamaño YUV que declare duración mínima compatible con 30 Hz. No acredita FPS efectivos; se miden durante la prueba. Camera2 sigue siendo diagnóstico aislado, no el proveedor de cuadros de la medición. Luz y proximidad son contexto, no evidencia de contacto posterior. El lector de desbloqueo permanece sin extracción de datos protegidos.

## Calificación individual de lentes físicas
El selector nativo distingue cámaras públicas y lentes miembros de la cámara lógica. Si la lente está expuesta por Camera2, se solicita mediante OutputConfiguration con su ID físico, sin abrir otra cámara independiente. Se contabilizan metadatos exactos por timestamp y se informa si el HAL devuelve la identidad física solicitada. Se espera la liberación de Camera2 antes de probar otra lente. La combinación simultánea no se activa sin una calificación de sincronía, geometría y coste. No se utiliza una lente auxiliar como evidencia fisiológica sin validación. El build APK se traslada a ejecución local por petición del propietario; no se dispara por push.

## APK compilado en el propio TCL
`scripts/build-android-termux.sh` comprueba ARM64, herramientas, SDK 36, árbol versionado limpio y AAPT2; ejecuta los controles y la compilación local, verifica la firma y calcula SHA-256. La opción `--install` sólo actualiza el T803E autorizado mediante `adb install -r`; nunca desinstala ni elimina datos ante diferencias de firma. No se garantiza que el AAPT2 local sea compatible con AGP 8.13.0: sólo un build exitoso lo demuestra. No se ejecuta ningún APK automáticamente en GitHub.

## Calificación simultánea de lentes
Una única sesión Camera2 puede solicitar 2–3 salidas físicas YUV del mismo dispositivo lógico (cuando las expone el HAL). No se abren cámaras adicionales independientes; el driver debe aceptar la configuración y cada lente debe entregar sus propios cuadros y metadatos. La misma clase procesa lente única y grupos; los buffers y las métricas se conservan separados. La prueba no certifica sincronía por el mero hecho de abrir una sesión y no mezcla señales fisiológicas. Continúa limitada a tres segundos, cancelación y protección térmica. La captura continua y la integración con el DSP todavía necesitan validación en Android. El lector biométrico no proporciona datos crudos accesibles por la API pública.

## Fase 1 · Seguimiento de la yema y tiempo útil

Esta revisión actualiza las secciones históricas sobre Camera2. La ruta nativa de Android usa Camera2 para obtener cuadros durante la sesión. La huella que aparece en el visor es una referencia de colocación. El sistema analiza cambios de luz en tejido, sin identificar a la persona por sus crestas.

### Qué puede confirmar la pantalla

- La guía muestra la acción concreta incluso con el copiloto activo. Cuando la cobertura y la pulsatilidad bastan, un centroide desplazado no exige mover la mano. La indicación de señal estable requiere evidencia reciente del visor y del router, convergencia del pulso, al menos dos intervalos RR y calidad sostenida. La detección de una yema por sí sola no habilita esa indicación.
- El tiempo útil tiene requisitos adicionales. El contador exige que el campo pulsátil esté confirmado y que el modelo de calidad acepte la señal. Suma la diferencia entre dos instantes consecutivos aceptados de la misma época. Un salto mayor de 250 ms, una transferencia regional o una muestra inválida impiden sumar ese intervalo. Se conserva el tiempo útil anterior. Los 60 s son de señal aceptada y pueden requerir más tiempo de reloj.
- La caducidad del pulso se respeta aunque queden intervalos antiguos en memoria. Después de una pausa, un nuevo pico puede iniciar otra racha sin reiniciar la sesión. Al finalizar sin evidencia suficiente se omiten el guardado y el informe de normalidad.

### Movimiento, cámaras y límites

La malla de la región de interés compara textura por correlación de Pearson. Prueba primero el paso grueso y después desplazamientos de uno y dos píxeles cuando la coincidencia no es concluyente. Conserva la fase de la malla y lee los píxeles actuales. Una escena uniforme, el recorte o dos soluciones ambiguas no autorizan desplazar la historia. La técnica requiere textura visible y no reconstruye muestras ausentes.

Camera2 distingue salidas físicas del mismo dispositivo lógico y dispositivos independientes declarados concurrentes. Se priorizan grupos grandes. Se admiten hasta cuatro intentos múltiples, sin iniciar otro después de 2,5 s de búsqueda. Una operación en curso puede durar más. Se conserva la opción de una cámara trasera con flash. Los flujos auxiliares requieren cuadros nuevos y las salidas físicas requieren una coincidencia reciente de sello temporal con sus propios metadatos. La confirmación del flash exige modo antorcha y estado de disparo recientes. La pérdida de una cámara independiente ya iniciada descarta su aporte. Si el controlador detiene también la cámara principal, la sesión puede interrumpirse.

### Prueba física pendiente

En cada modelo, registrar versión de Android, identificadores solicitados y observados, FPS, antigüedad, recorte y temperatura. Comparar la revisión y su versión anterior en orden alternado, con consentimiento y referencia ECG sincronizada para los intervalos. Separar el tiempo hasta el contacto, el primer pulso verificado y los 60 s útiles. Incluir intentos fallidos en el denominador y reportar mediana, p95, fracción válida, interrupciones y error frente a referencia por modelo y condición.

Probar apoyo suave, desplazamiento natural, retirada, falta de luz, objeto rojo, saturación, permiso denegado, pausa de la aplicación y pérdida de auxiliar. Interrumpir si se nota calor o molestia. Exigir cero confirmaciones y cero tiempo útil sobre controles negativos. No extrapolar las pruebas de software a precisión clínica, identificación biométrica ni a otras modalidades.

### Fuentes y alcance

- [Nam y Nam, 2017](https://doi.org/10.3390/s17102385). Regiones de interés, color, movimiento y presión en fotopletismografía móvil.
- [Matsumura et al., 2014](https://doi.org/10.1371/journal.pone.0091205). Sensibilidad al movimiento según el canal de color.
- [Bae et al., 2022](https://doi.org/10.1038/s43856-022-00102-x). Evaluación de pulso óptico y abstención por calidad. Sus resultados no miden la precisión de Bio Beat.
- [Xuan et al., 2023](https://doi.org/10.3389/fdgth.2023.1301019). Efectos del procesado de imagen y calibración por dispositivo.
- [CameraManager](https://developer.android.com/reference/android/hardware/camera2/CameraManager#getConcurrentCameraIds()) y [CaptureResult](https://developer.android.com/reference/android/hardware/camera2/CaptureResult#FLASH_STATE). Concurrencia declarada y observación del estado del flash.
