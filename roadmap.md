# APK local: cámaras y calibración de presión
- [x] Compilar y verificar un APK debug con el cierre de cámaras y la calibración específica de presión (firma, integridad, 1.208 pruebas web y pruebas nativas).
- [x] Entregar el APK con instrucciones de instalación y comprobación en Files (21 de diciembre de 2026).
- [ ] Validar dos mediciones consecutivas y la calibración con tensiómetro en el teléfono del usuario (requiere instalación y prueba del usuario).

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

# Microcortes (dedo "perdido", números que desaparecen, medición que reinicia)
- [x] Una pausa breve de la cámara o un corte de segmento no debe borrar el contacto ni los valores ya medidos.
- [x] Registro de causas de cada corte, para leerlo tras una medición en el teléfono.
- [ ] Leer el registro de cortes de una medición real para saber qué causa domina en el teléfono.
- [ ] Estabilizador que aprende en vivo en el teléfono (resta el micromovimiento en vez de descartar la imagen).
- [ ] Grabador de sesiones para entrenar después una red con grabaciones reales.

# Reparación de acceso
- [x] Evitar llamadas Auth dentro del listener de sesión y refrescar el historial fuera de él.
- [x] Registro con retorno al sitio, reenvío de confirmación y recuperación de contraseña; conservar perfil existente.
- [x] Pruebas de acceso y navegador: rechazo de credenciales, recuperación y cuenta real reconocida; confirmación de correo conservada.
- [ ] Completar acceso con la contraseña del usuario y abrir enlace de correo (requiere acción del usuario; no se solicita su contraseña).

# Flujo completo de cuentas
- [x] Restablecer creación automática del perfil y completar perfiles faltantes, sin sobrescribir datos; comprobado con cuenta temporal nueva.
- [x] Confirmación visible al volver desde el correo, con validación de la cuenta.
- [x] Recuperación robusta al abrir y recargar el enlace, sin perder el formulario ni pedir la contraseña anterior.
- [x] Registro habilitado, remitente predeterminado y enlaces permitidos comprobados.
- [x] 13 pruebas de regresión; navegador comprobó cuenta confirmada, enlaces vencidos y retorno sin bucles.
- [x] Solicitud de recuperación del correo elegido aceptada desde la vista previa (HTTP 200), sin cambiar su contraseña.
- [ ] Abrir el enlace y completar recuperación: requiere que el usuario abra su correo.
- [ ] Entrega y confirmación de un registro nuevo: el correo elegido ya existe y está confirmado; requiere otro correo del usuario.

# Copiloto en medición real
- [ ] Recuperar el observador y conectarlo a cada cuadro real, sin modificar DSP ni cámara.
- [ ] Mostrar inferencia, evidencia y segundos útiles restantes en la franja del monitor.
- [ ] Cerrar con 60 segundos útiles; conservar resultados, guardado y cierre de cámara.
- [ ] Pruebas de conteo, interrupciones, cierre único y revisión en tamaño teléfono.

# Alertas IA en el panel de medición
- [ ] Detectar valores anormales solo con estado válido y calidad suficiente, usando la política clínica existente.
- [ ] Exigir persistencia temporal y limitar las consultas para no llamar a la IA por cuadro.
- [ ] Mostrar valores exactos, nivel de alerta y consejos de IA en el panel; nunca completar datos ausentes.
- [ ] Probar umbrales, ausencia de datos, persistencia, fallo de IA y presentación en tamaño teléfono.
