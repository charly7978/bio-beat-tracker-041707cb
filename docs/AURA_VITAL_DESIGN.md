# AURA VITAL — Sistema Avanzado de Hemodinámica y Oximetría

## 8 Capas de Precisión

1. Óptica Multi-Espectral Computacional
2. Pulse Transit Time / Pulse Wave Velocity
3. Cancelación de Artefactos de Movimiento (IMU)
4. Imagen PPG Espacial
5. Estimador Neuronal con Incertidumbre (MC Dropout)
6. Calibración Adaptativa Personalizada
7. Orquestador AURA VITAL
8. Configuración Avanzada Centralizada

## Precisión Objetivo

| Métrica | Sistema actual | AURA VITAL | Dispositivo médico |
|---------|---------------|------------|-------------------|
| SpO2 MAE | 3-5% | 1.5% | 1-2% |
| BP sistólica MAE | 10-15 mmHg | 5.0 mmHg | 5 mmHg |
| BP diastólica MAE | 8-12 mmHg | 4.0 mmHg | 5 mmHg |
| Frecuencia cardíaca | 2-4 BPM | 0.8 BPM | 1 BPM |

## Archivos Creados

- src/config/advancedVitalThresholds.ts
- src/modules/advanced-optics/MultiSpectralEngine.ts
- src/modules/hemodynamics/PttBloodPressureEngine.ts
- src/modules/signal-processing/MotionArtifactCanceller.ts
- src/modules/spatial/SpatialPpgImager.ts
- src/lib/ml/VitalSignNeuralEstimator.ts
- src/lib/calibration/AdaptiveCalibrationEngine.ts
- src/modules/aura-vital/AuraVitalOrchestrator.ts
- src/modules/advanced-optics/index.ts
- src/modules/hemodynamics/index.ts
- src/modules/aura-vital/index.ts
- src/modules/spatial/index.ts

## Tests: 27 nuevos, 535 totales pasando

