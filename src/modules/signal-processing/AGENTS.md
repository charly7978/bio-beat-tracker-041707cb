# src/modules/signal-processing

- **Cancelador de movimiento**: `MotionArtifactCanceller` (RLS) resta del pulso principal solo lo predicho por referencias de movimiento NO ópticas de intensidad (centroide, cobertura, IMU), con el mismo pasabanda que el pulso; aprende/actúa solo sobre el piso de reposo aprendido y con beneficio medido — una referencia de intensidad o un gate menos estricto cancelaría el latido. Un corte de segmento conserva los pesos; perder el dedo los borra. No toca morfología ni canales del splitter.
