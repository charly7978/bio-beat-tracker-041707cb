# Diagnóstico de colisiones y arquitectura de continuidad — Bio Beat Tracker

**Base de inspección:** main `f2a02284b660e88f514edde8bd565be4a5ff3213`, 21 de noviembre de 2026.  
**Alcance:** estabilidad del PPG de contacto, no cambios visuales ni nuevos modelos de SpO₂/PA.  
**Método:** auditoría de código de producción, índice de líneas en `STABILITY_ARCHITECTURE_AUDIT.md`, lectura semántica de la cadena camera → ROI → análisis → Worker → router → HR/vitales, y revisión de las pruebas de adquisición. **No se han ejecutado pruebas del APK en esta etapa.**

## 1. Diagnóstico probado en el código (no hipótesis)

### Colisión R1: un frame malo puede reiniciar varias capas

`src/modules/signal-processing/PPGSignalProcessor.ts`:
- L331-348: si la brecha de timestamps supera `CAPTURE_TIMING_DEFAULTS.maxFrameGapMs`, se llama a `this.reset()` sobre el procesador completo.
- L371-382: `beginAnalysisEpoch()` ocurre si cambia la época espacial, cambia la revisión de cámara, aparece un salto fotométrico o **una sola observación pasa de válida a inválida** (`this.analysisValid && !observationValid`). No hay confirmación temporal en esta condición.
- L1393-1406: `beginAnalysisEpoch()` incrementa `analysisEpoch`, vacía buffers RGB y cardíacos, filtros, caches PI/SQI/periodicidad y estado de adquisición.
- L1268-1290: `buildFingerDiagnostics()` exporta `continuity.epoch` en todas las respuestas.
- `src/hooks/useSignalRouter.ts` L300-307: al detectar cambio de `continuity.epoch`, **llama a `resetFingerContactSession()`**, que a su vez (L228-269) reinicia HeartBeat, latches, estabilización, RR, signos vitales de presentación y el Canvas.
- `src/lib/signal/adaptivePixelRoi.ts` L254-267 mantiene su propia época espacial y borra historia cuando la brecha temporal excede otra cota.

**Conclusión comprobable:** hay una *cascada de reinicios* que puede propagarse desde una sola invalidación de ROI hasta el medidor. No se demostró aún cuántas veces ocurre en un teléfono específico; hay que instrumentar antes de cuantificar.

### Colisión R2: el contacto tiene varias políticas independientes

- `PPGSignalProcessor.ts` L955-1030: rachas de pérdida, `NO_CONTACT`, continuidad óptica, `setNoContact(true)` y transición NO_CONTACT→UNSTABLE. La salida de NO_CONTACT vuelve a `resetSignalTrackingBuffers()` y `resetBaselines()`.
- `PPGSignalProcessor.ts` L1528-1582: `resetSignalTrackingBuffers()` también pone `frameCount=0`; con L494-496, reactivar el warm-up cuando una pérdida fugaz se resuelve puede perjudicar continuidad.
- `useSignalRouter.ts` L326-346: reset por recuperación de contacto y por contador de NO_CONTACT.
- `useHeartBeatProcessor.ts`: resets suave/duro por contadores de frames sin contacto.
- `measurementSessionLatch.ts`: su propia gracia para conservar sesión si se verificaron picos reales.

**Conclusión:** las protecciones no son todas duplicados (contacto óptico y validez de RR son cosas distintas), pero sus reinicios pueden sumarse. Una única decisión de pérdida física debe coordinar las consecuencias de cada capa.

### Colisión R3: dos criterios distintos llamados READY

- `lib/acquisition/AcquisitionStabilizer.ts`: `SEARCHING → STABILIZING → READY` según contacto/PI/SQI/periodicidad/ROI/movimiento.
- `lib/measurement/signalStabilization.ts`: `SEARCHING → STABILIZING → READY` según BPM real, convergencia, calidad y RR.
- `PPGSignalProcessor.stepAcquisition()` alimenta el primero.
- `useSignalRouter.ts` L460-485 alimenta el segundo y sobreescribe `diagnostics.acquisitionStage` y `acquisitionProgress`.

**Conclusión:** estas fases corresponden a fenómenos distintos: **acoplamiento óptico** y **ritmo confirmado**. Se debe separar el nombre/contrato y dejar un único dueño del `READY` visible, no borrar la evidencia óptica.

### Colisión R4: continuidad visual que no es observación fisiológica

`PPGSignalProcessor.ts` L520-552 emite hasta tres muestras de `filteredValue` y `displayValue` obtenidas del **último valor previo multiplicado por una atenuación `0.88^n`**, cuando `observationValid=false`. Se rotula `WARMUP`; `diagnostics.continuity.valid=false` y el router normalmente no debería alimentar esas muestras al detector de latidos.

**Conclusión:** la ruta clínica ya distingue invalidez, pero el Canvas puede mostrar una *onda construida* durante el microcorte. Según el requisito de no simular, ese micro-bridging debe reemplazarse por un mecanismo explícito de “muestra ausente” y *último valor válido caducado*, sin presentar un punto nuevo como si se hubiese medido.

### Colisión R5: cálculo de mezcla cardíaca sin efecto sobre la amplitud

`PPGSignalProcessor.blendFieldPulse()` L859-868 actualiza `pulseFieldBlend` según la evidencia de `CardiacModeLockIn`, pero devuelve `observed` sin usar el peso ni la salida `field.pulse`.

**Conclusión:** existe bookkeeping para una mezcla que no se aplica; **NO** implica que CardiacModeLockIn esté inactivo. Este sí aporta `proven/evidence` a la confirmación fisiológica de contacto (L1060-1094). Se puede eliminar o reconvertir exclusivamente el bookkeeping no consumido tras revisar pruebas/diagnósticos.

## 2. Conservación, consolidación y retirada: matriz de decisión

| Componente | Decisión | Justificación |
|---|---|---|
| `CardiacModeLockIn` | **CONSERVAR, reutilizar memoria** | Prueba coherencia espacial real con múltiples teselas; evita falsos positivos |
| `AdaptivePixelRoi` | **CONSERVAR, coordinar épocas** | Mide el soporte óptico real, evita cambios espurios de máscara |
| `fingerSceneClassifier` y `fingerContactSignature` | **CONSERVAR como evidencia** | El color nunca debe ser suficiente para confirmar pulso, pero ayuda a detectar tejido |
| `fingerMotionContinuity` | **INTEGRAR como evidencia de continuidad**, no autoridad de reset | Puede reconocer el dedo durante un microdeslizamiento; no produce BPM |
| `FingerExposureRecovery` | **CONSERVAR** | Único controlador de hardware de exposición; requiere serialización de comandos |
| `SignalQualityIndex` | **CONSERVAR SQI crudo, separar SQI de pantalla** | Evaluar la validez y suavizar un indicador visual son funciones diferentes |
| `AcquisitionStabilizer` | **REENFOCAR a calidad óptica** | No debe disputar el `READY` de frecuencia cardíaca |
| `signalStabilization` | **CONSERVAR para convergencia del ritmo** | No sustituye la prueba física de dedo |
| `measurementSessionLatch` | **CONSERVAR para RR/vitales** | No debe emitir pulsos nuevos durante cortes |
| `PPGSignalProcessor` | **AUTORIDAD única del régimen óptico** | Las épocas deben tener causa física tipada y reglas uniformes |
| `useSignalRouter` | **ELIMINAR reset automático por cualquier cambio de época** (tras pruebas) | Debe distinguir cambio fotométrico recuperable de pérdida física |
| `useHeartBeatProcessor` | **CONSERVAR validación de picos; alinear reset al evento canónico** | No confiar únicamente en contadores de frames |
| `pulseFieldBlend` bookkeeping sin efecto | **CANDIDATO A RETIRAR** | Se escribe pero no participa en el pulso emitido |
| `micro-bridging` exponencial como onda nueva | **CANDIDATO A RETIRAR** | Dibuja muestras no observadas, aunque se marquen inválidas |
| `SpO2Calculator`, `BloodPressureProcessor` | **NO MODIFICAR EN ESTA FASE** | Consumidores; deben recibir sólo ventanas auténticas y verificables |

**Regla:** “candidato a retirar” no significa permiso para borrar hasta que haya pruebas de equivalencia y un reemplazo que preserve los contratos de importación.

## 3. Ingeniería original propuesta: Continuidad de Evidencia Óptica (CEO)

**No agregar un estabilizador paralelo.** Reorganizar las decisiones dentro del `PPGSignalProcessor` y propagar una política tipada al router. La innovación no consiste en inventar un latido, sino en **hacer que la memoria de calidad óptica existente tenga prioridad frente a un fallo puntual del frame**.

### Tres memorias con responsabilidades no intercambiables

1. **Memoria física:** ROI/máscara/registro y fotografía del régimen óptico (exposición, canal válido, sellado, cambios de presión), reutilizando `AdaptivePixelRoi`, `CardiacModeLockIn` y `FingerExposureRecovery`.
2. **Memoria de evidencia:** última evidencia `proven`, intervalo de tiempo verificable, coherencia entre teselas, historial de brechas y motivo de rechazo. Nunca se transforma en un nuevo punto de PPG.
3. **Memoria de medición:** muestras PPG válidas con timestamps de captura y procedencia. No completa huecos. RR solo de picos confirmados; SpO2/BP nunca usan ventanas atravesadas por condiciones no válidas.

### Contrato de continuidad para todos los consumidores

```ts
type OpticalRegimeTransition =
  | { kind: 'FRAME_REJECTED'; cause: 'MOTION' | 'SATURATION' | 'EXPOSURE' | 'ROI_UNCERTAIN' }
  | { kind: 'HOLD_CONTEXT'; reason: 'MICROMOVEMENT'; validSample: false }
  | { kind: 'REBASE_PHOTOMETRY'; source: 'CAMERA' | 'ILLUMINATION'; validSample: false }
  | { kind: 'CONFIRMED_NEW_REGIME'; cause: 'CONTACT_RELEASED' | 'CAMERA_CHANGED' | 'CLOCK_BROKEN' };

interface VerifiedOpticalSample {
  timestampMs: number;
  valid: boolean;          // frame físicamente observado y apto
  segmentId: number;       // continuidad del régimen óptico
  value?: number;          // solo si valid=true
  roiRegistration?: number;
  tissueSeal?: number;
  source: 'CAMERA_PPG';
}
```

El contrato es una hipótesis de interfaz, no API ya implementada.

### Política propuesta

```text
Capturar frame real y timestamp
  → extraer ROI y evidencia CML existentes
  → decidir tipo de evento óptico una sola vez
    · FRAME_REJECTED:
        descartar sólo esta muestra; no emitir latido; no resetear sesión
    · HOLD_CONTEXT:
        seguir capturando y conservando estados de sensor ya demostrados
        marcar la brecha y verificar en próximos frames si es el mismo régimen
    · REBASE_PHOTOMETRY:
        estabilizar controles de cámara y referencias DC,
        sin completar la señal durante el reajuste
    · CONFIRMED_NEW_REGIME:
        incrementar segmento y notificar una única invalidación coordinada
  → los estimadores consumen exclusivamente VerifiedOpticalSample.valid
  → la interfaz conoce explícitamente “muestra válida / brecha / dato anterior”
```

El factor nuevo consiste en condicionar la decisión de *reutilizar el contexto* a una combinación de **identidad espacial del régimen + estabilidad cromática relativa + historia de pulsatilidad coherente + duración real de la brecha**. Ni el color ni un valor de SQI aislado pueden restablecer una medición. La política debe ser conservadora cuando existan hipótesis igualmente plausibles (p. ej., objeto rojo inmóvil frente a dedo real).

### Recuperación sin falsas muestras

- Durante un hueco, `sampleValid=false`; no entra un `0` artificial al detector.
- Para retomar el PPG se exigen muestras nuevas. Se permite preservar el estado histórico de filtros o estimadores **solo si** hay evidencia de continuidad temporal y espacial suficiente; si no, nueva época.
- El reloj temporal no se rebobina ni se acorta para “unir” picos. La cadencia real y la incertidumbre de cada brecha se mantienen.
- Un valor BPM anterior puede permanecer en pantalla brevemente, **marcado como anterior/no actualizado**. Nunca representa un latido recién medido.
- Un cambio fuerte de exposición puede requerir reanclar el nivel DC, pero no debe destruir la evidencia de dedo si la misma región sigue físicamente presente; cada rebase necesita verificación independiente del comportamiento anti-falsos positivos.

## 4. Pruebas que deben bloquear la migración

| Ensayo | Aceptación |
|---|---|
| Un solo frame inválido con dedo confirmado | Sin reset de HeartBeat ni del historial óptico; no emite muestra falsa |
| 2–5 frames de desplazamiento muy leve | Conserva contexto, recupera señal usando únicamente muestras nuevas |
| Retirada auténtica del dedo | Invalida de forma coordinada; cero nuevos picos; no mezcla usuarios/escenas |
| Paso de exposición automática | Rebase documentado, nunca picos derivados del escalón de luminancia |
| Cambio de lente/revisión de cámara | Nueva época obligatoria, sin concatenar trazos |
| Timestamp invertido, duplicado o salto muy grande | Nueva época o rechazo explícito, nunca interpretar un hueco como muestreo continuo |
| Imagen roja estática / tela roja / luz reflejada | No llega a ritmo confirmado |
| Perfusión débil real con máscara válida | No se descarta por un solo criterio de apariencia; conserva valores observados |
| Dos canales o sub-ROIs discrepantes | No elegir el canal “más fuerte” sin evidencia de coherencia real |
| Onda de presentación durante corte | Etiqueta de hueco/stale, sin puntos artificiales |

Métricas comparativas en teléfono: mediana/p95 del tiempo a primer RR válido, porcentaje de segundos con muestras utilizables, interrupciones por minuto, microcortes recuperados sin reset, falsos latidos por minuto, tasa de cambios de época, porcentajes por razón de rechazo, latencia cámara→Worker→UI. Comparar versiones A/B en el mismo dispositivo.

## 5. Fuentes que sirven como punto de partida, no como diseño final

- Revisión 2026 sobre fuerza de contacto y morfología PPG: https://mhealth.jmir.org/2026/1/e99333
- Medición PPG/BP por cámara de smartphone, sensibilidad a posición/presión: https://www.nature.com/articles/s41746-022-00629-2
- Revisión sobre detección de artefactos sin señal de referencia: https://pmc.ncbi.nlm.nih.gov/articles/PMC11598458/
- Trabajo 2026 sobre señal combinada y eliminación de artefactos: https://pmc.ncbi.nlm.nih.gov/articles/PMC13709429/

**No se afirma originalidad científica mundial, precisión clínica ni efectividad probada.** La propuesta de CEO es una hipótesis de ingeniería formulada específicamente a partir del conflicto de épocas y memorias encontrado en este código.

## 6. Opciones consideradas y rechazadas (contraste de ingeniería)

| Alternativa | Qué parece resolver | Problema principal | Decisión |
|---|---|---|---|
| A. Suavizar todas las señales con EMA/Kalman y bajar SQI | Onda visual más continua | Borra variación fisiológica, acumula latencia y puede ocultar muestras inválidas | **RECHAZADA** |
| B. Agregar otro 'Stability Engine' separado de CML y AdaptivePixelRoi | Manejo de estado aparentemente nuevo | Más estados de READY y más reinicios; no hay autoridad única | **RECHAZADA** |
| C. Mejorar sólo ISP/torch/AE/AWB | Reduce saturación y deriva | No corrige pérdida de época causada por un solo frame, ni garantiza continuidad de picos | **COMPLEMENTARIA** |
| D. Gobernar continuidad por evidencia, aprovechando CML/ROI existentes y desacoplando 'muestra válida' de 'historia conservada' | Mantiene contexto sin inventar observaciones y permite recuperación de microcortes | Requiere controlar falso contacto y probar que no concatena sesiones distintas | **PREFERIDA PARA ENSAYO A/B**, no implantación definitiva aún |

**Criterio clave:** no se promete resolver físicamente saturación irreversible ni compresión vascular por el dedo. Se busca evitar que un evento recuperable se convierta en reinicio integral, con un costo computacional acotado, sin disminuir sensibilidad. Los parámetros temporales no se determinan por intuición: se obtienen de FPS observados y registros de recuperación del dispositivo.

### Objetivos de prueba cuantitativos (hipótesis, no resultados)

- **Resets por microcorte:** reducción frente al baseline sin elevar falsos pulsos, registrados por causa.
- **Porcentaje de segundos con datos genuinos:** aumento estadísticamente verificable; no contar estado retenido como medición.
- **Recuperación:** disminuir tiempo entre último frame válido y primer RR confirmado posterior, comparando mismo teléfono/colocación.
- **Calidad:** no deteriorar error BPM, concordancia de picos, SpO₂ de referencia ni estabilidad morfológica en segmentos válidos.
- **Falso positivo:** no admitir nuevos picos con imagen roja constante, con flash abierto o con saltos de exposición de una escena inerte.
- **Rendimiento:** no empeorar p95 del tiempo de procesado por frame, tasa de frames perdidos ni duración de la cola del Worker.

Los resultados decidirán si D supera a C en condiciones representativas. Si no supera, se revierte sin conservar código redundante.

## 7. Orden obligatorio de ejecución

1. **Auditoría** del repositorio, de importadores y consumidores, y prueba dinámica de las cascadas (en curso).
2. **Pruebas de regresión** que documenten el comportamiento de un solo frame inválido, dos frames inválidos, pulso real bajo y retirada física.
3. **Depuración** de `pulseFieldBlend` inerte y generación artificial del micro-bridging, una por vez, sin duplicar rutas.
4. **Unificación** de eventos ópticos del procesador y de la política de reset del router, con contratos tipados y comparación A/B.
5. **Recuperación por evidencia**, utilizando la memoria espacial/cardiaca ya presente y preservando calidad de muestreo.
6. **Validación** por batería de pruebas y dispositivo Android; sin ello, nunca promover el nuevo camino como definitivo.

No fusionar a `main` hasta validar regresiones y pruebas reales. No modificar los modelos de signos vitales como atajo a la estabilidad óptica.
