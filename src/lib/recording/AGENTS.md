# src/lib/recording

- Grabador de sesiones (`src/lib/recording/`): solo copia campos ya medidos de `ProcessedSignal` en refs, nunca deriva ni rellena; formato versionado leído por `training/load_recording.py` — cambiar columnas exige subir `RECORDING_FORMAT_VERSION`.
