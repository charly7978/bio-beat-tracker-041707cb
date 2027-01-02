# src/lib/recording

- Grabador de sesiones (`src/lib/recording/`): solo copia campos ya medidos de `ProcessedSignal` en refs, nunca deriva ni rellena; formato versionado leído por `training/load_recording.py` — cambiar columnas exige subir `RECORDING_FORMAT_VERSION`.
- Formato 4: columnas `zone_r0..8`/`zone_g0..8` (brillo por zona de `AdaptivePixelRoi.readZoneLevels`, 0 = sin dato) y bloque aparte de sensores de movimiento a ritmo nativo (`recordMotion`, tiempo en la base de `t_ms`). El grabador tiene su propia escucha de `devicemotion`: no reutilizar la del pipeline ni al revés.
- Las últimas `MAX_KEPT_RECORDINGS` mediciones quedan en el teléfono (base `ppg-recordings-kept`) aunque se hayan subido; `saveKeptRecordingsToDevice` las escribe en Documentos/BioBeat (app instalada) o las descarga (navegador). El resultado se muestra dentro del panel: los avisos flotantes quedan detrás de Ajustes.
