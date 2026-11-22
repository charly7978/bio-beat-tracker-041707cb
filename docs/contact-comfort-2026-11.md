# Ajuste incremental de tolerancia a contacto — 21-11-2026

## Observación de campo (no dato clínico)
El usuario informa que la versión de reinicio `24c8cbb7` mejoró la consistencia entre sesiones, pero que **sin mover el dedo** la aplicación a veces deja de reconocer contacto y la onda pierde continuidad. Es un problema de usabilidad especialmente importante para personas mayores. Solicita un punto medio: más comodidad, sin aceptar movimientos bruscos ni simular mediciones.

## Auditoría de estados existente
`CameraView -> useFrameLoop -> PPGSignalProcessor -> useSignalRouter -> HeartBeatProcessor / PPGSignalMeter`.
- `updateContactState()` calcula identidad óptica del dedo por frame y tolera un `UNSTABLE_CONTACT`.
- `shouldPreserveFingerContinuity()` exige **contacto previamente confirmado**, sello de tejido actual, cobertura mínima, RGB compatible, poca saturación y un plazo fijo anterior de 320 ms.
- En `processFrame()`, cuando la observación espacial o ISP es inválida, se emite `continuity.valid=false` y `quality=0`. Sin embargo el payload publicado tenía `fingerDetected: opticallyRecoverable`: cuando el fallo era de ISP/tiempo (no de tejido), podía informar `fingerDetected=false` aun si el detector mantenía el dedo confirmado, obligando al router a buscar otra vez.
- El gate posterior de señal ya excluye `continuity.valid=false`. Se debe preservar esa seguridad.

## Estrategias evaluadas
1. **Aceptar valores PPG, latidos o PI durante un bache**: descartado porque inventaría muestras.
2. **Bajar umbrales de detección de pulso, SQI, STABLE_CONTACT o emisión de picos**: descartado; riesgo de falsos positivos.
3. **Conservar brevemente *sólo la identidad de contacto* si un dedo previamente confirmado sigue presente ópticamente**: elegido. Mantiene el gate de muestras y cae en NO_CONTACT cuando realmente desaparece el tejido o vence el plazo.

## Cambios mínimos
- Tolerancia `MICRO_MOTION_CONTACT_HOLD_MS`: de **320 a 650 ms**, exclusivamente si la escena sigue dando evidencia válida de tejido. No prolongar en flash abierto, tejido ausente, campos ópticos incompatibles o saturados.
- En un frame óptico invalidado por ISP/observación, calcular `positionRetained` con el mismo verificador canónico y publicar `fingerDetected=positionRetained` sin habilitar ningún PPG válido: `filteredValue=0`, `quality=0`, `continuity.valid=false`.
- No modificar filtros, morfología, picos, `CameraView`, motor de presión, huella, monitor, ni frecuencia de muestreo.
- El hueco más largo o la retirada real **pierden contacto** y reinician de acuerdo con las reglas preexistentes. No se conserva ni extrapola BPM como una lectura nueva.

## Fuentes externas (fundamento, no prueba de mejora)
- Estudio de cámara de smartphone sobre fuerza y colocación y cambios de ROI: https://pmc.ncbi.nlm.nih.gov/articles/PMC5677398/
- Revisión de 2024 sobre adquisición y validación PPG/ECG móvil: https://pmc.ncbi.nlm.nih.gov/articles/PMC10937558/
- Revisión de 2026 de presión de contacto, morfología y artefactos: https://mhealth.jmir.org/2026/1/e99333
- Roadmap PPG 2023, SQI y segmentación de artefactos: https://pmc.ncbi.nlm.nih.gov/articles/PMC10686289/

## Verificación
- Prueba pura: confirmar retención con escena previamente validada a 600–650 ms, fallo a 700 ms, fallo inmediato si no hay contacto previo o hay flash abierto / saturación / pérdida de sello.
- Prueba de integración: señal observada suficiente para confirmar dedo -> cambio ISP con `settling=true` -> `fingerDetected=true`, pero `continuity.valid=false`, `filteredValue=quality=0`. Retirar dedo de verdad -> NO_CONTACT sin retención indefinida.
- A/B móvil real: mismos luz, teléfono, presión aproximada, tiempo hasta primera señal y conteo de interrupciones falsas con dedo inmóvil; retirada 3 s debe desconectar sin falsos latidos. Comprobar Resetear -> Iniciar desde versión anterior para descartar regresión.
- No afirmar ganancia de sensibilidad ni exactitud clínica antes de medirla. Si aparece una señal fantasma, mayor latencia, o un monitor roto, revertir este cambio manteniendo la corrección de reinicio.
