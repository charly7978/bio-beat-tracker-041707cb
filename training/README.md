# Entrenamiento y análisis de señales

Los modelos y análisis de este directorio son experimentales; no constituyen validación clínica. El modelo BP se entrena con fórmulas fisiológicas sintéticas y no debe interpretarse como una lectura clínica validada.

## Requisitos

```bash
pip install -r requirements.txt
```

## Herramientas

| Herramienta | Datos/salida |
|---|---|
| `train_bp_mlp.py` | Genera pesos para `src/lib/vitals/mlpWeights.ts` usando objetivos sintéticos. |
| `train_ppg_to_ecg.py` | Entrena el modelo accesorio PPG→ECG con BIDMC 1.0.0 y escribe `src/lib/models/ppgToEcg.weights.json` más su ficha. Descarga datos públicos al ejecutarse; está entrenado con PPG de pulsioxímetro, no cámara de teléfono, y no tiene validación clínica externa. |
| `load_recording.py` | Lee grabaciones de sesión `.bbr` / `.bbr.gz` para análisis. |
| `saf/` | Utilidades de análisis espectral y sus pruebas. |

Ejecutá desde este directorio:

```bash
python train_bp_mlp.py
python train_ppg_to_ecg.py --help
```

Las pruebas de plausibilidad/rangos del modelo BP no miden exactitud contra un tensiómetro de referencia. El modelo PPG→ECG es accesorio y su salida no representa actividad eléctrica medida ni un diagnóstico. Consultá `docs/dependency-audit.md` y `docs/ARCHITECTURE.md` antes de interpretar resultados.
