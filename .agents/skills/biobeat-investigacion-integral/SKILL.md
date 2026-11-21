---
name: biobeat-investigacion-integral
description: Investigación previa obligatoria para todos los cambios de Bio Beat Tracker. Medicina PPG, óptica, DSP, Android, renderizado, ergonomía, seguridad y regresiones, con comparación crítica antes de editar código.
---

# Investigación primero — Bio Beat Tracker / Pulse Vector

## Activación
Leer esta guía desde AGENTS.md en **toda** tarea de investigación, arquitectura, programación, corrección, refactor, UX, renderizado o algoritmo de medición. No equivale a ejecutar tareas automáticamente en segundo plano: es un procedimiento que el agente debe ejecutar ANTES de cambiar código.

## 0. Definición y mapa de la verdad
1. Traducir la intención del usuario a observaciones comprobables y criterios de aceptación/rechazo. Separar geometría observada, guía anatómica ilustrativa y medidas reales.
2. Leer AGENTS.md, docs/ARCHITECTURE.md y los módulos canónicos afectados. Dibujar la ruta: CameraView -> useFrameLoop -> PPGSignalProcessor (worker) -> router -> validación/estabilización -> PPGSignalMeter / Canvas 3D.
3. Identificar quién es propietario de cada variable y cada gate. Si el dato ya existe, reutilizarlo; no crear clasificador, worker, umbral fisiológico o interfaz paralela.

## 1. Revisión científica deliberada y abierta
1. Buscar en PubMed/PMC, IEEE, ACM, NIST, organismos de estándares, artículos clínicos, revisiones sistemáticas y documentación de API primaria. No elegir la primera publicación: buscar contraejemplos, condiciones experimentales, antigüedad, calidad metodológica y hardware utilizado.
2. Priorizar estudios con validación humana y un comparador independiente. Distinguir reflectancia, transmitancia e híbridos; cámara RGB convencional no equivale a oxímetro multiespectral ni mide presión mecánica en Newton.
3. Investigar fisiología (AC/DC, perfusión, presión, movimiento, saturación, iluminación, diversidad de tonos de piel), fotometría, señales (picos validados, SQI, timestamps), anatomía (dedo y crestas), interacción hombre-computadora, accesibilidad y rendimiento móvil.
4. Consultar técnicas nuevas y experimentales con una mente abierta; exigir hipótesis falsable, costo operacional y criterio de fallo. Una investigación novedosa no autoriza presentar como clínicamente válido algo no validado.
5. Documentar evidencia a favor/en contra, URLs, fechas, las limitaciones de cada fuente y una matriz comparativa de al menos tres enfoques cuando haya decisiones relevantes.

## 2. Política de verdad y diseño
- Una colocación de punta, yema o dedo inclinado puede ser válida. No imponer cubrir toda la lente ni centrar el dedo si el diagnóstico canónico ya observa señal válida.
- La máscara de cámara permite estimar el **tejido visible**, no inferir el dedo completo, una huella dactilar personal, el ángulo físico 3D exacto o la fuerza cardíaca.
- La huella interna es **guía anatómica vectorial**. Nunca afirmar que es la huella digital del usuario. No usar su dibujo para diagnosticar calidad: el sistema diagnostica, el dibujo responde.
- Toda animación que aparente un latido procede exclusivamente de picos aceptados y de su tiempo real; sin evento, no pulsa. Una animación de búsqueda puede indicar orientación, pero no simular circulación.
- Priorizar ausencia de lectura cuando falta evidencia; SpO2, PA y otras métricas requieren validación clínica externa. No fabricar valores o calibraciones.

## 3. Comparar ingeniería y elegir
- Evaluar Canvas 2D / Path2D con clip y caché, frente a GPU/WebGL y segmentación ML. Favorecer costo predecible, disponibilidad WebView Android, baja latencia y ausencia de efectos de GC en el bucle.
- Para recortes temporales, evaluar exactitud/retención del contorno y fallo por oclusión/saturación. Fallback anatómico explícito y decaimiento al perder contacto, nunca un contorno personal inventado.
- La calidad visual controla apertura, opacidad y detalle, no el gate de medición. La guía de presión/ubicación se basa sólo en los estados ya calculados.
- Respeto a prefers-reduced-motion; evitar destellos intensos, osciladores visuales autónomos y elementos que tapen onda o métricas.

## 4. Procedimiento de cambio seguro
1. Guardar SHA de main y copia lógica de los archivos afectados. Formular plan de difusión y reversión.
2. Modificar **in place** módulos canónicos; eliminar código sustituido solo cuando su remoción sea comprobable. No crear variantes V2, bypass ni implementaciones duplicadas.
3. Añadir pruebas de invariantes, de contacto parcial, alta/baja calidad, READY y sin señal, contorno medido vs plantilla, pico validado vs ausente, clipping y render con recursos ausentes.
4. Ejecutar `npm run check:all` (lint, types, architecture, no-sim, tests, build y dist audit). Si no se dispone de entorno, decirlo. No usar GitHub Actions pago sin autorización.
5. Inspeccionar despliegue y comprobar el control Iniciar en un dispositivo real: **nunca debe desaparecer el monitor**. Despliegue exitoso no significa que el comportamiento fue comprobado en Android.
6. Si hay regresión, restaurar el último commit estable sin reescritura de historia. No insistir añadiendo más efectos en un monitor roto.

## 5. Fuentes de referencia inicial (revalidarlas al trabajar)
- JMIR 2026, scoping review sobre presión de contacto: https://mhealth.jmir.org/2026/1/e99333
- Sensors 2017, ROI y presión en smartphone PPG: https://pmc.ncbi.nlm.nih.gov/articles/PMC5677398/
- Sensors 2020, índice de calidad PPG en smartphone: https://pmc.ncbi.nlm.nih.gov/articles/PMC7181214/
- Scientific Reports 2026, problemas de generalización SQI: https://www.nature.com/articles/s41598-026-58783-6
- NIST NFIQ2 (sólo para huellas realmente adquiridas): https://www.nist.gov/services-resources/software/nfiq-2
- MDN Path2D/clip y Web APIs: https://developer.mozilla.org/en-US/docs/Web/API/Path2D
- WCAG 2.2 motion reduction: https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions

Toda solución nueva comienza **repitiendo el estudio apropiado al problema real**. Esta lista no es suficiente por sí sola.
