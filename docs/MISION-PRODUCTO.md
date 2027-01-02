# Misión de producto — Bio Beat Tracker

> Documento de intención permanente. Lee esto antes de proponer cambios de
> producto/UX. Definido por el dueño del proyecto (no programador, ~2 años de
> trabajo, ~250 000 mediciones registradas).

## Qué es esto

NO es "una app de salud más". Es un **monitor cardíaco óptico de máxima
fidelidad** que debe funcionar en el teléfono más común del mercado
(gama media/baja, Android). La vara no es "funciona" — es que el usuario
(una madre de 70 años en su casa, asustada, sin conocimientos técnicos)
obtenga una lectura **clínicamente defendible** con mínima fricción.

## Requisitos no negociables del dueño

1. **Máxima resolución y fidelidad de la onda cardíaca** — cada detalle del
   latido, completamente sensible y reactiva. Como un monitor de hospital,
   no una línea decorativa.
2. **Fluidez total** — la app debe "ir como una seda". Nada de trabas,
   congelamientos, esperas. Si el teléfono se calienta en minutos, está mal.
3. **Máximo rendimiento en gama media** — pensar el problema de punta a
   punta: permisos, cierre de apps/procesos de Android, cámara, DSP,
   render. La optimización no es solo "el código es rápido": es integral.
4. **UI con jerarquía y calma** — mucha información a la vez pero
   CLASIFICADA: qué es importante (pulso), qué es experimental
   (SpO₂/PA), qué es secundario (respiración). Animaciones y apariciones
   progresivas, no paredes de números. Nada de "relojes" ni telemetría
   que no se entienda.
5. **Honestidad clínica por encima de todo** — si la señal no alcanza,
   `—` / INSUFFICIENT. Nunca inventar. La presión absoluta no se mide
   por cámara. SpO₂/PA son experimentales y deben presentarse como tal.
6. **Innovación real, no cosmética** — el objetivo es hacer lo que otros
   no lograron en años (divisor de señal por modalidad, calibración de
   monitoreo, eventualmente un modelo de IA embebido). Nada de
   "reentrenar el modelito" ni mejoras que el usuario no pueda VER
   o SENTIR en el teléfono.
7. **No duplicar** — antes de crear nada, verificar que no exista ya
   (el repo tiene años de iteraciones; hubo procesadores V2/duplicados
   antes). `check:architecture`/`check:orphans` son ley.
8. **No decir "no se puede" hasta agotar ~300 intentos** — la inventiva
   está en buscar la vuelta a lo que parece imposible, no en explicarlo.

## Estado del pipeline (verificado en auditoría)

- Cámara trasera → `useFrameLoop` (rVFC) → canvas 320×240 → Worker
  `PPGSignalProcessor` (DSP completo: bandpass, motionCanceller,
  pulseAgc, splitter de modalidades) → `useSignalRouter` →
  `HeartBeatProcessor` (main, por frame) + `VitalSignsProcessor`
  (main, cada 3 frames ≈10 Hz) → `PPGSignalMeter` (canvas 2D/3D,
  tope 30 fps en móvil).
- Onda: buffer circular, ventana 1–8 s (default 4 s), amplitud honesta
  (`waveHonesty.ts`: producto perfusión×periodicidad — protegido por
  tests; objeto inerte SIN periodicidad → plano, es a propósito).
- Cámara frontal (pulso facial): RETIRADA (enero 2027) junto con el modelo
  instalable BioMind. No reintroducir sin pedido explícito del dueño.
- ISP lock diferido, torch por co-ubicación, microcortes por época de
  ROI — reglas duras en AGENTS.md.

## Lo que el dueño reportó como roto (historial)

- APK anterior: congelamiento total → causa: canal facial + EMA de
  subexposición envenenado en NO_CONTACT (ambos corregidos).
- Colocación de dedo "caótica": el EMA bajo contacto hace que la guía
  llegue a READY; si persiste, capturar el mensaje exacto de la guía.
- Onda "robotica/lenta": pendientes de fidelidad DSP y render.
- Teléfono caliente en minutos: carga térmica del pipeline completo.

## Cómo trabajar con este dueño

- **Implementar, no explicar.** Si pide una cosa, se implementa. Las
  explicaciones técnicas solo cuando él las pide o cuando hay un
  bloqueo real después de agotar opciones.
- **Verificación visible**: él juzga por lo que VE y SIENTE en el APK,
  no por tests. `check:all` verde es requisito, no resultado.
- **No quitar visualización** sin avisar; máximo nivel de calidad
  visual ES el requisito. Optimizar sin degradar.
- **Sacar lo que no sirve**: sí, pero proponer primero qué y por qué
  (espacio/recursos/duplicación real).
