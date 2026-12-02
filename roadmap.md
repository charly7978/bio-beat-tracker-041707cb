# Fase 1: adquisición (cámara, reloj por frame, ROI)
- [x] Cadencia real en el Worker: fps, jitter y frames perdidos desde los timestamps de muestra (hoy el Worker lee un contador que solo se alimenta en el hilo principal).
- [x] Retune de filtros sin reinicio ante cambios pequeños de sample rate.
- [x] SQI: fracción real de píxeles recortados (hoy siempre 0).
- [x] Cámara: registro por fase de constraints pedidas/confirmadas, flags de soporte y selección de lente con torch.
- [x] Tests de cada regla + check:all.
- [ ] Validación en dispositivo físico (requiere teléfono real; no verificable en el sandbox).

# Pendiente (fuera de Fase 1)
- [ ] Telemetría `perf_snapshots.stages`: los tiempos por etapa se miden en el Worker y el flush lee el hilo principal.
- [ ] Panel técnico en vivo (fuente activa, puntaje por fuente, recorte, presión): los datos ya salen en `diagnostics`, falta mostrarlos.

# Fase 2: presión, ranking de fuentes y recorte graduado
- [x] Presión del modelo transmural dentro del SQI (graduada; excesiva con tope bajo el umbral clínico).
- [x] Ranking de fuentes de pulso (rojo, verde, mezcla) con histéresis y fundido.
- [x] Penalización graduada del recorte alto y bajo en el SQI.
- [ ] Validación en dispositivo físico de los umbrales nuevos.
