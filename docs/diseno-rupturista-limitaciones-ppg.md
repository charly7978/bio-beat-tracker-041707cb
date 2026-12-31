# Diseño rupturista: derribo de las limitaciones de la arquitectura PPG móvil

**Base**: síntesis Undermind (174 papers) + estado real de esta app + literatura 2019–2026 en modalidades no ópticas (acústica, mecánica, radar, térmica, espectral programable).

**Principio rector nuevo**: hasta ahora el teléfono fue usado como *una* cámara con flash. La ruptura es tratarlo como **un laboratorio multimodal de bolsillo**: cada limitación se ataca con un dominio de sensores que la literatura ya validó por separado pero que **nadie ha combinado en un solo flujo de dedo** — y la coherencia cruzada entre signos vitales (que son complementarios) se convierte en el verificador último, no en un extra.

---

## L1 — Detección de contacto: "no hay contacto que detectar"

**Limitación del estudio**: ningún método integral mide detección instantánea + confort + tasa de éxito; el clasificador espectral no prueba señal útil; la "huella óptica" no está validada.

**Solución nueva — Modo Sandwich (display + cámara frontal, cbPPG sin contacto)**:
El display emite luz programable y la cámara frontal filma el dedo **sin tocar nada**. La cobertura deja de ser una clasificación: es una *sombra proyectada* medible a 60–120 Hz con latencia de un frame. El dedo se coloca "en el haz", no "sobre la lente".

- **Iluminación estructurada**: el display proyecta franjas senoidales (SFDI — *spatial frequency domain imaging*, técnica de investigación biomédica) → el patrón deformado por el dedo revela **topografía y relieve** → la guía de colocación pasa de "mueve a la izquierda" a "el dedo está 3 mm alto, baja" — instrucción métrica, no direccional.
- **Espectro programable**: conmutación R/G/B a la tasa de refresco (60–120 Hz) + PWM de brillo → bandas espectrales codificadas por tiempo (ver L9).
- **Resultado**: la "guía de dedo" se convierte en un **alineador de haz** — el usuario busca maximizar la señal proyectada, igual que buscaría señal en un osciloscopio. La curva de aprendizaje es intuitiva y no hay presión que optimizar.
- **Fallback**: el modo contacto actual (cámara trasera+flash) permanece para máxima SNR; el modo sandwich es el modo "cero esfuerzo".

**Por qué rompe el límite**: elimina la variable que genera la mayoría de los fallos (presión/contacto) en lugar de detectarla y corregirla. La literatura (Raposo et al., EMBC 2021; two-tone cbPPG 2023) ya demostró viabilidad de display+front-cam con correlación fuerte vs referencia.

---

## L2 — Control de cámara por modelo / linealidad y offset

**Limitación**: cada modelo de teléfono necesita caracterización; iOS no permite controles manuales; la calibración de Xuan et al. solo se probó en banco.

**Solución nueva — Autocalibración espectral de 5 segundos con el propio display**:
La app muestra una **batería de parches de color conocidos** alrededor del área del dedo; la cámara los filma en el mismo frame. Como el espectro de emisión del display es conocido por diseño (curvas R/G/B del panel) y la tabla de absorción Hb/HbO₂ ya está en el código (`beerLambertOptics` — espectros Prahl), el sistema resuelve en ~5 s:

1. La **función de respuesta espectral** cámara+display+ambiente del dispositivo concreto (por canal, por píxel de la ROI).
2. La **linealidad y el offset de negro** por canal (parches de intensidad escalonada).
3. La **matriz de crosstalk** entre canales (cada parche excita los 3 canales del sensor).

Con esa matriz se invierte el problema óptico por **mínimos cuadrados en espacio de absorción** en vez de ratios empíricos R/G — la SpO₂ deja de ser "calibración por población" y pasa a ser **óptica computacional por dispositivo**.

- En Android se suma el control Camera2 manual (exposición/ISO/curva) ya implementado.
- En iOS (sin controles ISP) el camino display+front-cam **no necesita ISP manual**: la fuente es el display (brillo por software) y el muestreo es por frame — la limitación de AVFoundation desaparece por cambio de geometría, no por workaround.

**Por qué rompe el límite**: convierte la variabilidad entre teléfonos de "problema de calibración externa" en "parámetros que el propio teléfono se mide a sí mismo". Ningún estudio lo hizo con fines de inversión espectral absoluta.

---

## L3 — "Mejor amplitud ≠ mejor estimación" / ROI estrecha frágil

**Limitación**: la ROI única por SNR no garantiza la mejor estimación; ROI estrecha = sensible a movimiento; saturación entre teléfonos.

**Solución nueva — Campo multi-ROI con selección por tarea ("cada signo vital tiene su propia imagen")**:
En vez de una ROI: la imagen del dedo se divide en una **matriz virtual de micro-ROIs** (p.ej. 6×6). Cada estimador tiene su propio selector:

- **HR**: micro-ROI con máxima periodicidad estable (no máxima amplitud).
- **RR**: micro-ROI con máxima potencia en banda respiratoria (0.1–0.6 Hz).
- **SpO₂**: par de micro-ROIs con RoR más estable entre canales.
- **BP/PTT**: micro-ROI con onset más nítido.

La "mejor región" deja de ser una decisión global y pasa a ser **una decisión por estimador** — la respuesta literal a "ningún estudio demuestra que una única señal filtrada sirva para todos". La infraestructura `adaptivePixelRoi` ya procesa por píxel: la extensión es mantener N campos de evidencia y entregar a cada estimador su combinación ótima (fusión tardía por tarea).

**Por qué rompe el límite**: la fragilidad de la ROI estrecha se diluye porque cada tarea elige entre 36 candidatos; la saturación entre teléfonos se absorbe porque el selector por tarea puede preferir sub-regiones no saturadas aunque la global esté clipping.

---

## L4 — Perturbaciones de iluminación (two-tone, TDM)

**Limitación**: los patrones de dos tonos y multiplexado temporal son iniciales; no demuestran mejora robusta con flash de dedo.

**Solución nueva — Iluminación codificada por correlación (CDMA óptico)**:
El display puede conmutar color e intensidad a la tasa de refresco. En vez de "rojo luego verde" (TDM simple), se emiten **secuencias pseudoaleatorias por canal** (R, G, B y brillo) a 60–120 Hz. La cámara integra todo en un frame, pero el PPG de cada canal queda codificado en la secuencia de iluminación:

- Demodulación por **correlación con la secuencia conocida** → separación limpia de las bandas con rechazo de crosstalk y de luz ambiente (la luz ambiente no conoce el código → se anula en la correlación).
- Más bandas efectivas: combinaciones R+G, R+B, G+B, RGB, parches de intensidad → **6–10 bandas espectrales** donde antes había 3 canales fijos.
- Si el teléfono tiene **flash dual-tone** (warm/cool, detectable en runtime por Camera2), se multiplexa también → banda NIR adicional con separación temporal.

**Por qué rompe el límite**: la luz ambiente deja de ser interferencia y pasa a ser una señal que el código rechaza por construcción; el crosstalk entre canales (el enemigo de la SpO₂) se elimina por codificación, no por filtrado.

---

## L5 — La presión no es ruido aditivo / DC no mide presión

**Limitación**: la presión cambia amplitud, forma y tiempos; no se puede interpretar DC como presión de contacto sin validación.

**Solución nueva — triple ataque**:

**(a) Eliminación**: el modo Sandwich (L1) no tiene presión — problema disuelto.

**(b) Medición física, no compensación**: la presión de contacto altera la **impedancia mecánica** del conjunto dedo-lente-telefono. El motor háptico vibra a su resonancia; la respuesta medida por el IMU cambia con la fuerza aplicada (VFE — vibrometric force estimation, ya publicado con MAE ~9 mmHg en oscilometría). Lo nuevo: usar VFE **no para oscilometría sino como observable continuo de presión** dentro del bucle de control de colocación → el sistema sabe *cuánta* fuerza hay, no solo "mucha/poca". Complementado por la **firma óptica de presión** (colapso AC/DC, blanqueo, cambio de ratio R/G por profundidad vascular — física de la literatura de profundidad dependiente de λ).

**(c) Presión como variable del modelo, no como ruido**: con la matriz espectral de L2, la presión se estima **invirtiendo el modelo de difusión** — la presión cambia el path length efectivo y la mezcla arterial/venosa; dos λ distintas ven capas vasculares distintas (literatura: *depth-dependent PPG under contact force*, Sensors 2024). La presión se convierte en un **parámetro estimado del sistema**, no en un artefacto a rechazar.

**Por qué rompe el límite**: en vez de "sufrir" la presión como ruido o "adivinarla" por umbrales, se mide mecánicamente (VFE+IMU), ópticamente (firma espectral) y se integra en el modelo físico.

---

## L6 — Un solo SQI no sirve para todos / causas no separables

**Limitación**: ningún índice de calidad es universal; separar movimiento/presión/perfusión/tono causalmente no está demostrado en cámara de dedo.

**Solución nueva — Separación causal por tres referencias independientes**:

1. **Movimiento del dedo (no del teléfono)**: el IMU mide el teléfono; el **flujo óptico del propio vídeo** (textura de piel: arrugas, poros, vello — Lucas-Kanade sub-píxel sobre la imagen del dedo) mide el movimiento *relativo dedo↔lente*, que es la verdadera fuente del artefacto. Es un canal de referencia que no existía: la cámara como sensor de movimiento de sí misma.
2. **Luz ambiente**: el display puede **parpadear su patrón a 0 y a potencia** en frames alternos → frame con flash+display vs frame solo-ambiente → sustracción → canal de referencia de luz ambiente puro, por frame (el ALC de los oxímetros, implementado por software).
3. **Presión**: VFE (L5b).

Con tres referencias independientes (movimiento óptico, fondo de luz, fuerza mecánica) + el PPG multicanal, un **observador de causas** (el `AcquisitionBroker` actual extendido) puede atribuir cada degradación a una causa concreta con evidencia — la separación causal que el estudio declara no demostrada, aquí se construye instrumentando las causas en vez de esperarlas.

**Plus — el juez semántico**: BioMind (VLM on-device, ya implementado) evalúa el frame: dedo centrado, presión visible como blanqueo, desenfoque, ángulo — un canal de calidad **semántico** que ningún SQI numérico da. La calidad final es la fusión de evidencia numérica + semántica.

**Por qué rompe el límite**: la causa deja de inferirse de la señal degradada (imposible) y pasa a **medirse directamente** con sensores dedicados por causa.

---

## L7 — HR: errores extremos y HRV imposible por timing

**Limitación**: 1.63% MAPE pero con errores extremos; BeliefPPG no transfiere a fingertip; HRV exige timing que la cámara a 30 fps no da.

**Solución nueva — dos palancas que la literatura ya validó y esta app no usa**:

**(a) Modo slow-motion 240 fps**: gran parte de gama media graba 720p@240fps. La literatura (PMC5832098, iPhone 6 a 240 Hz) demostró **PRV comparable a ECG**: desviaciones RR de 0.01–0.06 ms, SDNN/RMSSD dentro del rango entre canales ECG. Con fs=240 Hz la limitación "la cámara no captura los instantes" desaparece → **HRV/PRV real, no interpolado**. Es un modo de adquisición distinto: menos píxeles por frame (más SNR por píxel si la exposición se ajusta), mismo dedo, misma lente. El rolling shutter a 240 fps da resolución temporal de ~4 ms.

**(b) BCG de extremidad como referencia de fase**: el teléfono está en la mano que sostiene el dedo → el **IMU registra la balistocardiografía de la propia mano** (micro-vibración ósea transmitida por el pulso sanguíneo, HandRate y literatura GCG/SCG lo validan con MAE ~1.4–1.9 bpm). El BCG llega por la vía mecánica, el PPG por la óptica — **dos relojes cardiacos independientes en el mismo dispositivo**. El instante del latido se confirma por coincidencia BCG↔PPG → los errores extremos de detección de pico (el talón de Aquiles del 1.63% MAPE) se eliminan por verificación cruzada, y el BCG da timing de eventos que la óptica pierde.

**Por qué rompe el límite**: HRV era "imposible por física del sensor" → con 240 fps se vuelve rutinario; los errores extremos se atacan con una segunda modalidad de timing que no comparte sus fallos.

---

## L8 — RR: ventanas largas, degrada >20 rpm, no ambulatorio

**Limitación**: fusión mejora pero RMSE ~6 rpm y 39% de descartes; ventanas de 16–64 s; degrada con taquipnea.

**Solución nueva — el canal RSA + modo torácico**:

**(a) Respiración como moduladora de la HRV**: la arritmia sinusal respiratoria (RSA) es el canal respiratorio **más robusto que existe** — la respiración modula el intervalo RR vía sistema nervioso parasimpático. Con el PRV de alta fs de L7(a), el espectro de HRV en banda HF (0.15–0.4 Hz) da la frecuencia respiratoria **sin depender de la amplitud PPG** — un canal que no se degrada con taquipnea ni con la calidad de la onda. Triple estimador RR: amplitud PPG + PWV/PRV + RSA-HRV → fusión con abstención (la infraestructura `respiratorySmartFusion` ya existe y espera más entradas).

**(b) GCG torácico opcional**: la literatura (PMC11859794) demostró que el giroscopio del smartphone apoyado en el pecho mide IBrI con LoA ±0.75 s y sensibilidad 95.7%. Modo secundario "apoya el teléfono en el pecho 30 s" para RR de referencia — no es el flujo principal pero resuelve el caso ambulatorio donde el dedo falla.

**Por qué rompe el límite**: RR deja de ser "una modulante débil de la amplitud" y pasa a tener **dos canales independientes** (óptico + neural-vía-HRV) + uno mecánico de respaldo.

---

## L9 — SpO₂: la rama más dependiente de calibración

**Limitación**: RGB+flash ≠ par rojo/IR del oxímetro; Hoffman RMSE 5.55 falla el criterio; la evidencia humana es insuficiente.

**Solución nueva — espectroscopia absoluta en vez de ratio empírico**:

**(a) Bandas espectrales programables** (L1+L4): el display conmutado da 6–10 bandas efectivas vs 3 canales fijos; el flash añade la banda NIR (~850–940 nm, donde el sensor sí es sensible). Combinación display-multiplexado + flash multiplexado = **muestreo espectral real**, no un cociente.

**(b) Inversión física**: con la matriz de respuesta medida (L2) + espectros de emisión conocidos + tabla Prahl Hb/HbO₂ (ya en `beerLambertOptics.ts`), el sistema resuelve SaO₂ por **mínimos cuadrados en espacio de absorción**: cada banda da una ecuación ε_HbO₂·c₁ + ε_Hb·c₂ = Aλ; con N bandas sobre-determinadas → solución robusta con residual como SQI intrínseco. Es pasar de "SpO₂ = f(ratio empírico calibrado)" a "SpO₂ = solución del problema inverso de transporte de luz" — el mismo salto que separó a la tomografía óptica de la oximetría de dos longitudes de onda.

**(c) PTT multi-λ** (paper 20 del catálogo): el retraso entre canales a distintas λ codifica profundidad vascular → información adicional independiente del cociente de amplitudes; con 240 fps (L7) el timing mejora 8×.

**(d) Honestidad mantenida**: la salida SpO₂ sigue condicionada a no-saturación + RoR estable + residual del inverso bajo; si no, abstención — el estudio tiene razón en que la validez clínica no está probada; lo que cambia es que la *medida* es físicamente fundamentada, no empírica.

**Por qué rompe el límite**: el problema nunca fue "el teléfono no puede" sino "se usaron 2 longitudes de onda con un cociente empírico". Con espectro programable + modelo físico invertido, el límite de calibración se convierte en un problema de álgebra lineal por dispositivo.

---

## L10 — PA: pasivo no valida, oscilométrico exige presión

**Limitación**: la PPG pasiva no estima PA; los métodos validados requieren presión activa o calibración.

**Solución nueva — la PA como resultado de la coherencia de tres medidas**:

**(a) PTT local digital (nuevo)**: en vez de PTT aórtico→dedo (requiere SCG torácico), medir el **PTT entre dos sitios de la misma mano**: secuencia guiada "índice → meñique" (distancia vascular ~3–4 cm conocida por antropometría). Con 240 fps + onset sub-frame por interpolación de fase (PTA algorithm, literatura TIM 2025, PCC 0.81–0.89), el PWV digital da rigidez → correlato de PA. La mano no se mueve entre medidas (misma sesión, mismo agarre).

**(b) BCG-PPG PTT en la misma extremidad (nuevo)**: el IMU del teléfono —sostenido por la mano que mide— registra la **ballistocardiografía de la mano**: el instante de eyección mecánica llega por hueso/tejido blando a la mano y el pulso óptico llega por la arteria → **PTT = tiempo mecánico→óptico dentro de la misma extremidad**. Es Seismo (CHI 2018) pero sin apoyar el teléfono en el pecho: teléfono en mano, dedo en cámara, dos eventos cardiacos medidos por dos sensores del mismo aparato. La literatura de PTT sugiere correlación inversa con PA; la calibración individual periódica (una vez por semana con brazalete) ancla la recta.

**(c) Sonoelastografía de bolsillo**: el motor háptico excita el conjunto dedo-tela a barrido de frecuencia; la respuesta (IMU) depende de la compliance tisular/vascular → índice de rigidez arterial **activo** — un canal que no existía en la literatura de smartphone.

**(d) Oscilométrico VFE** (publicado, MAE ~8–9 mmHg): se mantiene como **modo explícito "medición de presión"** — no como salida pasiva. El sistema pregunta "¿quieres medir PA?" y guía la maniobra; nunca infiere PA de la lectura rutinaria.

**Por qué rompe el límite**: la PA deja de ser "PPG→número" (imposible) y pasa a ser **PWV/PTT→rigidez→PA calibrada** con dos medidas de timing independientes + una medida activa de compliance — el mismo principio que usan los dispositivos de rigidez arterial validados, miniaturizado a los sensores del teléfono.

---

## L11 — Validación: falta protocolo y verdad de referencia

**Limitación**: se necesitan referencias independientes y protocolos por signo vital.

**Solución nueva — maniobras de calibración fisiológica guiadas**:
El sistema no puede traer un ECG, pero **puede pedirle al cuerpo que se calibre solo**:

- **M-Secuencia RSA** (30 s): respiración profunda guiada a ritmo fijo → RSA limpia → valida el canal RR y mide la ganancia HRV→respiración del individuo.
- **Maniobra de Valsalva suave / apnea breve** (10 s): cambios hemodinámicos conocidos → prueba la respuesta de todos los canales a una perturbación controlada → detecta canales muertos.
- **Cambio de postura** (sentado→de pie 20 s): respuesta ortostática de PA/rFC conocida → valida la coherencia del estimador de PA.
- **Dedo contralateral**: medir índice de ambas manos en secuencia → simetría como control de calidad.

Cada maniobra es una **experiencia de calibración de 60 s una vez por semana** que genera datos de verdad interna sin hardware externo — un "test de esfuerzo" fisiológico en miniatura.

---

## Arquitectura meta resultante

```text
                    ┌─────────────────────────────────────┐
   CAPA SENSORIAL   │ Display programable (espectro+SFDI) │
   (lo NO usado)    │ Flash multiplexado · 240fps · rolling│
                    │ shutter · IMU (BCG/VFE/resonancia)   │
                    │ Altavoz+mic (sonar) · ALS · Barómetro │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────▼──────────────────────┐
   CAPA ADQUISICIÓN │ Matriz multi-ROI · autocalibración  │
   (existente+)    │ espectral · referencias por causa    │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────▼──────────────────────┐
   CAPA ESTIMACIÓN │ HR(+HRV@240fps) · RR(3 canales)      │
                    │ SpO₂(inverso espectral) · PA(PWV/PTT)│
                    │ Arterial stiffness · Arritmias      │
                    └──────────────┬──────────────────────┘
                                   │
                    ┌──────────────▼──────────────────────┐
   CAPA VERIFICACIÓN│ Consistencia cruzada: ningún valor  │
   (NUEVA)          │ sale sin coherencia ≥2 modalidades  │
                    │ BioMind VLM = juez semántico        │
                    │ Maniobras de autocalibración       │
                    └─────────────────────────────────────┘
```

**El concepto unificador que el estudio no contempla**: los signos vitales no son salidas independientes — **se verifican mutuamente**. La RSA valida RR y HRV a la vez; la coherencia SpO₂↔amplitud pulsátil↔perfusión detecta canal muerto; el PTT valida la morfología que alimenta a la PA. El "divisor de señal" del estudio se convierte en una **red de consistencia**: cada estimador tiene veto sobre los demás cuando la fisiología dice que no pueden ser ciertos a la vez.

## Plan de validación por etapas (derivado del estudio)

1. **Banco**: display+front-cam con Phantom/LEDs de referencia → validar autocalibración espectral y SNR del modo Sandwich vs modo contacto.
2. **N=20 factorial**: teléfono×dedo×presión×luz×movimiento → medir las 4 modalidades (óptica contacto, óptica sandwich, mecánica IMU, acústica) por separado → tabla de qué modalidad gana en qué condición.
3. **Ablandamiento cruzado**: HR vs referencia PPG clínica; RR vs cinturón; SpO₂ vs oxímetro en protocolo de desaturación controlada; PA vs brazalete en maniobras.
4. **Despliegue honesto**: publicar disponibilidad por signo vital y condición — la abstención es una feature, no un fallo.

## Fuentes clave consultadas

- cbPPG display+front-camera: Raposo et al., EMBC 2021; two-tone display SpO₂, ENBENG 2023.
- Ultrasonic fingerprint sensor HR/RR/BP: Qualcomm US11651610; IEEE IUS 2025 (A-line + fuerza + área de contacto).
- UWB radar consumer devices: Google Research; arXiv 2507.14195 (transfer learning FMCW→IR-UWB, MAE 4.1 bpm).
- PRV a 240 fps: PMC5832098 (desviaciones RR comparables a ECG).
- SCG/GCG smartphone: PMC11859794 (IBrI LoA ±0.75 s), HandRate (PerCom 2021), Nayak & Bolic IEEE OJIM 2024.
- Acústica: ACG (INFOCOM 2018, error mediano 0.6 bpm), SonarBeat (TCH 2021), AcousAF (arXiv 2024).
- PTT/PWV: Seismo (CHI 2018), Ubicon-BP (IEEE TMC 2025, SBP σ 6.36 mmHg), TIM 2025 finger+face PTT (PCC 0.81–0.89).
- VFE oscilométrico: Barry et al., Sci Rep 2024 (MAE ~8–9 mmHg).
- Motion reference por flujo óptico: EMBC 2020; ALC por referencia de luz ambiente: scitepress 2020.
