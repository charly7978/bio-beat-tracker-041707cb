# Auditoría de IA y plan técnico de adquisición PPG

## Conclusión ejecutiva

**Sí: Bio Beat Tracker incluye IA/ML y Gemma 4 E2B está integrado en Android.** No obstante, la app no delega la medición fisiológica al modelo generativo. Gemma funciona como supervisor visual opcional de adquisición: observa una captura del preview y evidencia óptica reciente, puede sugerir guía/corrección de región y el DSP vuelve a validar esa sugerencia antes de mover el ROI. No calibra por sí mismo la cámara, no ajusta filtros, no decide que hay contacto estable y no publica BPM, SpO₂ o presión. La adquisición tampoco usa un modelo de razonamiento probabilístico propio: la búsqueda, la reubicación autorizada y la confirmación siguen en el pipeline determinista.

La extracción PPG en tiempo real es principalmente un pipeline determinista y especializado: cámara, marcas temporales, ROI, fotometría, procesamiento en Worker, filtros, control de movimiento/calidad y gates de aceptación. También hay modelos aprendidos no generativos para tareas concretas, algunos experimentales. Complejidad algorítmica no equivale por sí sola a IA.

En esta iteración se cerró una brecha concreta de integración: el pulso espacial del `CardiacModeLockIn` ahora se mezcla progresivamente en la señal cuando la evidencia espacial está demostrada y el filtro no está asentándose. Se añadieron pruebas deterministas. Esto no demuestra mejora clínica ni rendimiento en todos los teléfonos; requiere ensayo físico y datos de referencia.

## Qué IA/ML existe y qué hace

| Sistema | Dónde participa | Qué puede hacer | Qué no demuestra |
| --- | --- | --- | --- |
| **Gemma 4 E2B Instruct, LiteRT-LM** | Android nativo; análisis visual durante la adquisición cuando el modelo está preparado y el backend tiene visión | Analizar preview + estado óptico y devolver `guidance`, `pressure` o `wait`; una guía con cuadrante puede proponer una sonda de ROI | No gobierna el DSP, no cambia parámetros de cámara/filtros ni valida signos vitales o exactitud clínica |
| **TransferQualityModel** | ROI adaptativo | Predictor logístico pequeño, causal, con cinco características y actualización a partir de acuerdo óptico retardado; solo clasifica grupos que ya pasaron gates ópticos | No es deep learning ni identifica tejido por semántica; no reemplaza los gates ni los estimadores |
| **MLP de presión arterial** | Estimación morfológica de PA | Forward pass de una red neuronal combinada con un modelo Windkessel y calibración | El entrenamiento del repositorio genera etiquetas mediante fórmulas fisiológicas, no referencias clínicas medidas. No acredita exactitud de PA |
| **PPG→ECG experimental** | Estimación accesoria en el Worker | Red densa entrenada con segmentos pareados PPG/ECG de BIDMC, no con la cámara de esta app | Evaluación pequeña por personas, con baja correlación de prueba reportada; no mide actividad eléctrica y no debe interpretarse como ECG |
| **Gemini 3 Flash remoto** | Análisis solicitado desde resultados, después de la adquisición | Redactar un análisis contextual a partir de vitales disponibles | No corre en el bucle de cámara/DSP y no adquiere señal |
| **HealthRiskAnalyzer** | Análisis local de resultados | Reglas ponderadas y heurísticas deterministas | Aunque está bajo `lib/ml`, no es una inferencia de red neuronal |

### Gemma: instalación, ciclo y autoridad efectiva

- El plugin Android busca `gemma-4-E2B-it-gpu.litertlm`, verifica longitud y SHA-256 y descarga el archivo bajo acción explícita del usuario. El modelo no está incluido en el repositorio ni se necesita para que corra el pipeline PPG determinista.
- La configuración declarada pide GPU con visión; si no está disponible, cae a CPU para texto y marca la visión como no disponible. Por tanto, el director visual activo requiere que el modelo esté listo y que el dispositivo soporte esa ruta.
- Con monitoreo activo, señal reciente y adquisición sin verificar, `BioMindDirector` intenta evaluar la escena con un intervalo adaptativo (inicial 12 s; sujeto a duración, backoff y TTL). Es una cadencia de supervisión, no de frame: no interviene en cada muestra.
- La directiva se valida por esquema, confianza mínima, edad y región. Solo `guidance` con región se envía al Worker. El `AcquisitionBroker` vuelve a consultar el snapshot actual y rechaza propuestas sin soporte, caducadas, futuras fuera del margen, sobre la región ancla, con movimiento, cámara enmascarante o contacto ya verificado. Las sondas BioMind tienen máximo de tres por sesión y cooldown de 15 s.
- Una acción autorizada únicamente intenta una sonda de región/ROI. El procesador determinista decide el resultado; la aceptación de señal y los gates fisiológicos permanecen intactos. Una sugerencia rechazada no bloquea la búsqueda ordinaria del rastreador.
- La inferencia se ejecuta en el motor nativo fuera del bucle de captura. Su latencia, memoria y coste térmico dependen del teléfono. La documentación de LiteRT-LM advierte que inicializar puede tardar varios segundos y recomienda hacerlo en un hilo de fondo.

**Respuesta directa:** Gemma ya tiene una función viva dentro de adquisición, pero su autonomía es limitada e intencional: interpreta evidencia y propone; no controla el instrumento. Puede ayudar a corregir colocación mediante sondas autorizadas por el DSP. No es un estabilizador directo de la forma de onda ni ejecuta una calibración fisiológica autónoma.

## Ruta de señal y cambio realizado

La ruta principal documentada es cámara → `useFrameLoop`/rVFC → `useSignalProcessor` → Worker `ppgSignal.worker.ts` → `PPGSignalProcessor` → `ProcessedSignal` → router y procesadores de vitales. El campo `CardiacModeLockIn` busca evidencia espacial coherente y en fase en teselas fijas, independiente del simple color. Antes de este cambio, la documentación decía que su salida proyectada no alimentaba la cadena.

Ahora `blendFieldPulse` mezcla la observación regional con el pulso del campo usando un peso de fundido. El peso solo aumenta si el campo está `proven`, no está `settling` y su pulso es finito; si no, decrece y la ruta regresa gradualmente a la observación regional. La prueba comprueba transición/convergencia bajo evidencia sostenida. No se ha establecido que este método sea superior en general: falta comparación con PPG de referencia y dispositivos reales.

## Límites y riesgos que permanecen

1. **Dominio y sensor:** una propuesta visual de región no prueba perfusión; la cámara y el flash dependen de ISP, lente, piel, presión, luz y hardware. El DSP debe conservar siempre la decisión final.
2. **Tiempo:** el timestamp que acompaña una directiva está anclado al inicio de inferencia; el Broker compara la edad contra el snapshot monotónico más reciente y exige evidencia fresca. No es una sincronización exacta con el instante de exposición del frame. Una futura mejora debe emparejar la imagen con metadatos de captura sin mezclar bases temporales.
3. **Recursos:** un modelo de más de 2 GB en disco y su runtime pueden ser incompatibles con algunos equipos de gama media por memoria, GPU, temperatura o presión de batería. La ruta de texto CPU no equivale al director con visión.
4. **Modelos clínicos:** el MLP de PA utiliza ejemplos/etiquetas sintéticos del script de entrenamiento. La red PPG→ECG tiene evidencia experimental limitada y desajuste de dominio. No deben presentarse como mediciones clínicas.
5. **No invención:** preservar `INSUFFICIENT` / `—` ante señal insuficiente. Una directiva LLM nunca crea muestras, contact state, presión absoluta ni resultados fisiológicos.
6. **Validación externa:** los tests de software prueban invariantes y contratos; no validan fisiología, equidad, exactitud clínica ni beneficios en población.

## Plan técnico de mejora

Las metas siguientes son **criterios propuestos para experimentación**, no resultados ya alcanzados ni umbrales clínicos. Se deben comparar contra una línea base versionada y conservar todos los resultados negativos.

### Fase A — Telemetría de adquisición causal y segura

- Añadir un registro estructurado, sin imagen ni identificadores personales por defecto, de cada intento: timestamp monótono de snapshot, región candidata, edad de la directiva, soporte de tejido, movimiento, estado de lock-in, decisión del árbitro y resultado observado.
- Identificar por versión de app, modelo, cámara/capacidades e ISP disponible. La telemetría persistente debe ser opt-in, minimizada y con retención definida.
- Medir p50/p95 de tiempo a contacto verificado, cantidad de sondas, tasa de acciones rechazadas, pérdidas de frames, estabilidad de timestamps y coste de inferencia. Mantener por separado fallos de modelo, falta de hardware y rechazo del DSP.
- Criterio de aceptación: cada acción reconstruible desde evidencia; ninguna métrica ausente se serializa como cero; los fallos de Gemma dejan funcionando la ruta sin modelo.

### Fase B — Bucle cerrado de ROI con autoridad determinista

- Mantener una sola autoridad geométrica y fisiológica en los módulos existentes. Gemma produce hipótesis semánticas; el `AcquisitionBroker` y el DSP evalúan soporte actual, continuidad, movimiento, región ancla, cooldown y presupuesto de acciones.
- Mejorar la correspondencia temporal imagen↔snapshot. Capturar juntos el frame y la evidencia con su timestamp de presentación/monótono; descartar el par si excede TTL o cruza un cambio de régimen/epoch. En Android nativo, investigar si `CaptureResult` aporta datos útiles; no bloquear AE/AWB antes de contacto y no asumir que la exposición reportada equivale al timestamp del frame web.
- Explorar selección contextual de cuadrante limitada a propuestas del modelo y a la evidencia óptica actual; no persistir rasgos biométricos crudos ni aprendizaje automático de preferencias. Reiniciar o aislar el estado ante cambios de cámara/epoch.
- Criterio de aceptación: en pruebas pareadas frente al modo sin BioMind, menor tiempo mediano a contacto verificado y no peor tasa de falsas adquisiciones/contacto perdido; registrar intervalos de confianza por dispositivo y estratos de condiciones. Si no mejora, no activar automáticamente.

### Fase C — Integración espacial y estabilidad de onda

- Evaluar la mezcla del `CardiacModeLockIn` con pruebas A/B de segmentos de cámara y una referencia PPG sincronizada. Comparar continuidad, jitter, SNR/PSD, error de tiempo entre latidos aceptados, latencia de transición y recuperación tras cambios de exposición/movimiento.
- Revisar por separado entrada/salida del blend, reinicio de epoch, pérdida breve de evidencia, saturación, movimiento y canales R/G. Los umbrales fisiológicos deben seguir en `vitalThresholds.ts`; DSP/ventanas en `signalProcessing.ts`.
- No aumentar el peso espacial solo porque una forma “parece más limpia”: exigir evidencia `PROVEN`, coherencia en fase, robustez a destellos/AE y ausencia de degradación de RR. Mantener gates y la autoridad del DSP.
- Criterio de aceptación: calidad no inferior en los estratos evaluados y mejora reproducible en un subconjunto predefinido, sin elevar lecturas publicadas cuando la señal es insuficiente.

### Fase D — Robustez de yema, lente y presión de contacto

- Separar cuatro decisiones que a menudo se confunden: presencia de tejido, cobertura del lente, acoplamiento/presión y perfusión pulsátil. Fusionarlas solo en el clasificador/gates canónicos ya existentes.
- Construir un corpus de pruebas consentido y diverso por teléfono/lente, tono de piel, tamaño de dedo, temperatura, presión, ángulo, flash, luz ambiental y movimiento. Etiquetar regiones de contacto y calidad con protocolo definido; usar evaluadores ciegos cuando sea viable.
- Medir precisión/recall/F1 de detección de yema, falsos positivos de contacto, error de centroide, repetibilidad y tiempo de recuperación. Reportar intervalos y matrices por dispositivo/estrato, no solo el promedio global.
- Investigar señales adicionales que no consuman batería en bucle: geometría del ROI, clipping/subexposición, centroide y evolución temporal. No usar labels de cámara como proxy de lente principal; `torch` y la co-ubicación siguen siendo diagnóstico, nunca gate de lectura.

### Fase E — Gama media y despliegue responsable de Gemma

- Perfilar descarga, hash, inicialización, primera inferencia, p95 de inferencia, RSS/memoria disponible, temperatura, energía y frames perdidos antes/durante/después de activar el modelo.
- Aplicar política de recursos: no inicializar visión durante la captura si la memoria/temperatura o la cadencia cruzan límites; suspender director, no DSP, ante sobrecarga; dar al usuario opción explícita para activar/descargar y explicar almacenamiento/requisitos.
- Validar tipos y regiones, salida JSON adversarial/malformada, inferencia tardía, cancelación, pérdida de cámara y fallback sin visión. Ninguna salida del modelo debe ejecutar texto como código o controlar exposición.
- Criterio de aceptación: presupuesto de latencia/recursos medido en una matriz de dispositivos representativa y sin regresión del frame loop; usar degradación segura cuando no se cumpla.

### Fase F — Evaluación clínica y límites de claims

- Para HR/RR/SpO₂/PA, fijar por adelantado protocolo, población, comparador de referencia, sincronización, exclusiones, análisis por tono de piel/perfusión/hardware y tratamiento de señal no disponible. Separar desarrollo y validación externa por persona.
- No declarar “precisión clínica”, “ECG” ni “presión medida por cámara” a partir de tests de software, del MLP sintético o del modelo PPG→ECG actual. Cualquier uso médico requiere evaluación regulatoria aplicable y revisión especializada.
- Registrar versión de datos, pesos, preprocesamiento, métricas, fallos y cambios de protocolo; conservar datos fuera del bundle de app y con consentimiento/base legal adecuados.

## Alternativas evaluadas

1. **LLM controla directamente señal y filtros:** descartada. Sus salidas son lentas/no deterministas y no tienen garantías de estabilidad ni fisiología. Aumenta el riesgo de modificar lecturas y compite con captura.
2. **Supervisor híbrido (elegido):** Gemma propone guía/región; el DSP sincrónico, bounded y determinista autoriza o rechaza. Si falla el LLM, continúa la adquisición usual. Permite aportar visión sin ceder gates de medición.
3. **Solo heurísticas/DSP:** opción de fallback válida y baseline indispensable. Es más ligera, explicable y ya resuelve la señal temporal; puede perder contexto visual útil de colocación. La mejora se conservará únicamente si el enfoque híbrido gana en pruebas controladas sin sacrificar seguridad ni fluidez.

## Verificación de software de esta iteración

- `npm run check:all`: completado en el orden configurado: lint, typecheck, orphan imports, architecture, no-simulation, tests, build y no-simulation de `dist`.
- Resultado: **111 archivos de test, 1051 pruebas aprobadas**; chequeos de arquitectura/orphans/no-simulation aprobados; build y guard de distribución aprobados.
- Se eliminó `AcquisitionReasoner` y su worker; la revalidación de propuestas BioMind quedó en `acquisitionProbe.ts` y el `AcquisitionBroker` solo arbitra sugerencias explícitas del modelo.
- Lint dejó un warning previo de función vacía en `src/integrations/supabase/previewAuthStorage.ts`; no pertenece a esta tarea. Build mostró warnings de configuración Vite/esbuild y tamaño de chunk ya existente.
- No se construyó APK ni se validó en un teléfono físico. Esto no acredita una mejora fisiológica o clínica.

## Fuentes

- Google AI Edge, [LiteRT-LM para Android](https://ai.google.dev/edge/litert-lm/android): inicialización del Engine, backends, conversación y recomendación de ejecutar la inicialización en hilo de fondo.
- Hugging Face LiteRT Community, [Gemma 4 E2B IT en formato LiteRT-LM](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm): identidad y distribución móvil del artefacto compatible.
- FDA, [Pulse Oximeters](https://www.fda.gov/medical-devices/products-and-medical-procedures/pulse-oximeters): límites de interpretación y borrador de guía de pruebas clínicas/no clínicas publicado en enero de 2025. La guía es borrador, no una validación de esta app.
- NIST, [AI Risk Management Framework](https://www.nist.gov/itl/ai-risk-management-framework): marco voluntario para gestionar riesgos de sistemas de IA.
- Tabei et al., *A Novel Personalized Motion and Noise Artifact (MNA) Detection Method for Smartphone Photoplethysmograph (PPG) Signals*, IEEE Access (2018), [doi:10.1109/ACCESS.2018.2875873](https://doi.org/10.1109/ACCESS.2018.2875873): detección de artefactos de movimiento y ruido en PPG de smartphone.
- Nam & Nam, *Photoplethysmography Signal Analysis for Optimal Region-of-Interest Determination in Video Imaging on a Built-In Smartphone under Different Conditions*, Sensors (2017), [doi:10.3390/s17102385](https://doi.org/10.3390/s17102385): selección espacial de ROI, comparada bajo condiciones de captura distintas.
- PhysioNet, [BIDMC PPG and Respiration Dataset v1.0.0](https://physionet.org/content/bidmc/1.0.0/): fuente de PPG de pulsioxímetro usada por el experimento PPG→ECG del repositorio; no es PPG de cámara de este producto.
