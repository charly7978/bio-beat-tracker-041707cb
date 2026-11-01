# SISTEMA AURORA — Anti-fragilidad ante el micro-movimiento del dedo (2026)

**El problema real:** no es el hardware. Es que el sistema exige perfección a un ser humano nervioso. Cuando el usuario apoya el dedo, aparece el temblor fisiológico (8–12 Hz, amplificado por estrés), la presión varía al respirar, la mano se cansa — y la app entra en el ciclo destructivo: `STABLE → UNSTABLE → corte → reset → empezar de nuevo`. Cada corte **destruye el trabajo acumulado** y aumenta la ansiedad, que a su vez **aumenta el temblor**. Un bucle de retroalimentación negativa perfecto.

**La tesis AURORA:** invertir la filosofía. Hoy el sistema *puede romperse* ante el movimiento. AURORA hace que el movimiento **sea información adicional** y que la sesión **nunca se destruya**: se degrada, se pausa, se recupera — pero lo ya ganado nunca se tira.

---

## 1. Base científica verificada (fuentes)

| Hallazgo | Implicación técnica | Fuente |
|---|---|---|
| Temblor fisiológico: 8–12 Hz, amplificado por estrés/nervios (catecolaminas); temblor esencial: 4–8 Hz postural; ambos presentes en sujetos sanos bajo tensión | La banda de contaminación por temblor es **conocida y estrecha**: 3.5–12 Hz. Puede modelarse, no solo filtrarse | [Physiologic and essential tremor, PubMed 3945394](https://pubmed.ncbi.nlm.nih.gov/3945394/) |
| El temblor fisiológico de la mano es un **proceso AR(3)** identificable en tiempo real con algoritmos adaptativos simples → permite *predecirlo* y *cancelarlo* | Cancelación predictiva (como ANC de audio) es viable en el teléfono | [Real-time modeling of physiological hand tremor, ICASSP 2005](https://ieeexplore.ieee.org/document/1416386) |
| El **Kalman smoother de intervalo fijo con acelerometría simultánea** supera a LMS/RLS/Kalman clásico en remoción de artefactos de movimiento en PPG | El IMU del teléfono es la referencia gratuita del movimiento: usarla como entrada del filtro, no solo como detector | [Kalman smoother + accelerometry, Physiol Meas 2010](https://iopscience.iop.org/article/10.1088/0967-3334/31/12/003) |
| Detección de artefacto por **estadística de orden superior** (HOS) + reducción por ICA restringida por periodicidad (cICA) + filtro adaptivo | La periodicidad del pulso ES la llave: lo aperiódico es artefacto. Distinción matemática limpia | [Two-stage MA detection, IEEE 2010](https://ieeexplore.ieee.org/document/5415601/) / [cICA-LMS, BioMedEng 2014](https://biomedical-engineering-online.biomedcentral.com/articles/10.1186/1475-925X-13-50) |
| La frecuencia del temblor postural es 4–12 Hz y se mide bien con acelerómetro; el temblor **no desaparece con voluntad** — el usuario no puede "dejarse de nerviar" | No pedir calma al usuario: absorbernos su temblor nosotros | [Tremor classification, IEEE 2012](https://ieeexplore.ieee.org/document/6121951/) |

---

## 2. Empatía: la secuencia destructiva que hoy vivimos

```
USUARIO NERVIOSO → temblor 8–12 Hz + micro-press → SQI cae
  → UNSTABLE_CONTACT → latch se rompe → sesión reseteada
  → "¿otra vez?" → más nervios → más temblor → peor SQI → LOOP
```

AURORA rompe el bucle en sus 3 eslabones: (a) no castiga el temblor — lo absorbe; (b) nunca tira lo acumulado — memoria elástica; (c) guía al usuario — reduce la incertidumbre que causa los nervios.

---

## 3. Las 5 capas AURORA

### A. TREMOR-CANCEL: cancelación activa predictiva (AR3 del IMU)
- El acelerómetro del teléfono (el mismo dispositivo, gratis) captura el temblor de la mano completa.
- **Modelo AR(3)** del temblor identificado en línea (Yule-Walker sobre ventana rodante de 2 s, banda 3.5–14 Hz del IMU).
- **Predicción a 1 muestra** del temblor → proyección del PPG sobre el subespacio ortogonal al temblor predicho (Gram-Schmidt en línea sobre 3 canales RGB): lo que en el PPG se mueve *sincronizado y en fase* con el temblor predicho se resta; lo que sobra es pulso.
- Referencia: el esquema fue validado como superior (smoother+accel) frente a filtros adaptativos clásicos ([Physiol Meas 2010](https://iopscience.iop.org/article/10.1088/0967-3334/31/12/003)).
- **Guard rail honesto:** si el IMU no existe o está saturado, AURORA-TREMOR se apaga y reporta el motivo técnico (nunca "absorbe" sin evidencia — regla `waveHonesty` del repo).

### B. MEMORIA ELÁSTICA DE SESIÓN: el corte ya no destruye nada
- Lo acumulado (baseline DSP, latch, calibración en curso, pies de onda del ensemble) vive en un **estado persistente con vida útil** (TTL 120 s): una interrupción corta NO resetea; **reanuda**.
- Al recuperar contacto dentro del TTL: el sistema entra en `RESUMING` (10 s de alta exigencia de coherencia para verificar que el sujeto/fisiología es el mismo: HR dentro de ±8 bpm del último válido, firma espectral del pulso similar) y re-ancla el baseline con 3 latidos buenos.
- Recién fuera del TTL se hace un reset real. El usuario ya no vive el "todo otra vez desde cero".
- Los 3 eslabones del bucle quedan rotos: sin destrucción → sin frustración → menos nervios → menos temblor.

### C. CÁMARA DE PRESIÓN ACTIVA (press guidance cerrada)
La presión del dedo sobre la lente/flash es la causa #1 de corrupción (venoclusión del dedo → el pulso desaparece). Hoy solo se detecta; AURORA la **controla**:
- Estimador de presión óptico: la relación DC/brillo + el PI de alta frecuencia llevan a un estimador de presión relativa continuo (sin hardware extra: óptica pura).
- **Guía en vivo por audio/háptica:** vibración corta cuando la presión sube a la zona de oclusión ("¿me aprietas?"), tono ascendente al entrar en la ventana óptima, confirmación al estabilizarse. El usuario nunca adivina.
- Ventana óptima *ancha* y personalizada: se aprende en las primeras 3 mediciones el rango DC/PI donde ese usuario genera mejor SNR (memoria en `CalibrationManager`).

### D. RESPIRO-GATE: respiración como aliada, no como enemiga
La variación de presión al respirar (banda 0.15–0.5 Hz) hoy se cuela como "inestabilidad". Pero es *fisiología conocida y periódica*:
- El ya-existente `respiratorySmartFusion` entrega fase respiratoria → el gate de contacto **no penaliza** lo que ocurre sincronizado con la respiración; lo etiqueta y lo excluye del latch (en vez de romperlo).
- Resultado: el contacto "respira" con el usuario en vez de romperse cada ciclo respiratorio.

### E. CONTRATO UX DE TOLERANCIA: estados que guían, no que culpan
- Estados nuevos de UI honestos: `ABSORBIENDO TEMBLOR` (cuando TREMOR-CANCEL está trabajando), `REANUDANDO…` (memoria elástica activa), `PRESIÓN ÓPTIMA ✓` (cámara de presión en ventana), `RESPIRA TRANQUILO ✓` (respiro-gate activo).
- Progreso **no destructivo**: la barra de sesión nunca vuelve a 0 por un micro-corte; al máximo baja un escalón y re-suben los ganados. El esfuerzo del usuario siempre suma.
- Las métricas se congelan (no se borran) durante un pausa — la lectura final usa solo segmentos validados, con trazabilidad de cuáles.

---

## 4. Matemática de núcleo (resumen ejecutable)

1. **Identificación AR3:** `a1..a3` por Yule-Walker sobre el IMU filtrado 3.5–14 Hz (ventana 2 s, actualización 100 ms); predicción `x̂(t+1) = Σ aᵢ·x(t+1−i)`.
2. **Proyección ortogonal:** por canal c ∈ {R,G,B}: `p_c = ⟨ppg_c, x̂⟩/‖x̂‖²`; `ppg_c' = ppg_c − p_c·x̂` (cancelación del componente coherente con el temblor, deja pasar el pulso — diferente banda y no coherente).
3. **Coherencia espectral parcial:** validez = coherencia(PPG', IMU_residual) < umbral → si tras cancelar aún hay coherencia, el artefacto supera el modelo → marcar `ABSORBIENDO` con confianza baja, no falsear.
4. **Memoria elástica:** estado {baseline, latch, features} con `ttl = 120 s`; revalidación por firma (HR ±8 bpm + forma de onda correlación >0.7).
5. **Presión óptima:** `P̂ ∝ f(DC, PI_hf)`; ventana personal `[P̃−kσ, P̃+kσ]` aprendida con EMA de las mediciones con mejor SNR.

## 5. Integración con el repositorio (sin duplicar nada)

| Capa AURORA | Módulo existente que usa | Archivo nuevo propuesto |
|---|---|---|
| A. TREMOR-CANCEL | IMU ya leído en `respiratorySmartFusion` (ACC) + filtros del banco | `src/lib/tremor/tremorCancel.ts` + tests |
| B. Memoria elástica | `measurementSessionLatch` (ya tiene streak/ttl) | extensión de `measurementSessionLatch` (no nuevo módulo) |
| C. Presión activa | `fingerContactSignature` + `SpO2Calculator` DC/PI + háptica existente (`triggerArrhythmiaHaptic`) | `src/lib/finger/pressureGuide.ts` + tests |
| D. Respiro-gate | `respiratorySmartFusion` fase respiratoria | modificación mínima en latch de contacto |
| E. UX | estados técnicos existentes (`resolveAcquisitionStatus`) | estados nuevos + textos en `ppgMonitorClinical.ts` |

**Reglas no negociables respetadas:** `check:no-sim` (todo con señal real; la "predicción AR3" es DSP de referencia física, no simulación de resultado), procedencia de pesos no aplica (no hay ML entrenado aquí — puro DSP adaptativo), degradación elegante documentada, y "sin lectura honesta" cuando la evidencia no alcanza.

## 6. Plan por fases (cada una termina en `check:all` verde)

| Fase | Entrega | Criterio |
|---|---|---|
| AU-1 | AR3 del IMU + proyección ortogonal en 3 canales, modo observación (no toca señal clínica) | Tests con señales sintéticas de temblor físico 4–12 Hz + pulso: recuperación de BPM < 2% de error, sin NaN |
| AU-2 | Memoria elástica (TTL + revalidación por firma) | Tests: corte 5 s → reanuda sin reset; corte > TTL → reset honesto |
| AU-3 | Cámara de presión + guía háptica/audio | Tests de estados y umbrales; HIL manual |
| AU-4 | Respiro-gate + UX de tolerancia | Tests de estados UI + textos |
| AU-5 | Promoción de TREMOR-CANCEL a señal clínica (detrás de flag) solo tras AU-1..4 verdes | Bland-Altman sin regresión; comparación SQI con/without en dataset propio |

## 7. Por qué esto no falló antes

Las soluciones de la web (filtros adaptativos, ICA, umbrales más flexibles) atacan *el señal*. Pero el problema es un **sistema humano**: el bucle nervioso↔temblor↔reset. Ningún filtro rompe ese bucle. AURORA sí: absorbe física (A), no destruye (B), guía (C), comprende respiración (D) y habla al usuario con honestidad y sin culpas (E). Cada capa solo reduce la probabilidad de que la siguiente se necesite — y juntas, el usuario simplemente mide, respira, y obtiene su resultado.
