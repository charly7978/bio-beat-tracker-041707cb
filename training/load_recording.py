"""Lee grabaciones de sesión reales (.bbr / .bbr.gz) de Bio Beat Tracker.

Uso:
    python load_recording.py carpeta_o_archivo [...]

Como módulo:
    from load_recording import load_recording
    header, columns = load_recording("20261202010000-ab12cd34.bbr.gz")
    columns["pulse"], columns["clip_high"], columns["pressure_state"], ...

Las columnas de estado (contact_state, active_source, pressure_state,
motion_model_state) son índices dentro de header["enums"].

Versión 2 (header["version"] == 2): agrega published_stage y verified_state
(índices en header["enums"]["publishedStage"] / ["verifiedState"], 0 = sin
dato), verified_evidence, useful_ms, exposure_revision, y exposure_settling /
exposure_locked (índices en header["enums"]["flag"]: 0 = sin dato, 1 = no, 2 = sí). Desde la versión 2 `bpm` y
estas columnas corresponden al mismo cuadro; en la versión 1 `bpm` era el valor
publicado tras el cuadro anterior. Consultar las columnas por nombre: las
grabaciones de la versión 1 no traen las nuevas.

Versión 3: agrega cut_cause (índice en header["enums"]["cutCause"], 0 = sin
corte o sin dato): causa del último corte de señal. El cuadro donde
segment_breaks aumenta lleva la causa de ese corte. Desde esta versión la
cámara se fija para el dedo antes de buscar el pulso (ver exposure_locked).

Versión 4: agrega el brillo medio por zona de la imagen, zone_r0..zone_r8 y
zone_g0..zone_g8 (rejilla 3 x 3, fila por fila; 0 = zona sin dato en ese
cuadro), y un bloque de sensores de movimiento a su ritmo propio en
header["imuData"]: t_ms (misma base que la columna t_ms de los cuadros),
ax/ay/az (aceleración con gravedad, m/s²) y gx/gy/gz (giro, grados/s).

Versión 5: agrega bridged_steps (saltos de luz absorbidos sin cortar la señal,
acumulado) y header["session"]: resumen de estabilidad, cortes y calidad de la
medición (mismas cifras que el archivo biobeat-resumen-*.csv que exporta la app).

Versión 6: agrega la colocación del dedo medida en el cuadro completo: seal
(fracción de tejido en el área explorada), lens_tissue y lens_open (fracción del
cuadro con luz que pasó por el dedo / luz que no pasó por el dedo; el resto es
oscuro, penumbra o quemado), lens_open_x / lens_open_y (centro de esa luz ajena,
0..1, 0,5 si no hay) y lens_open_r/g/b (su color medio, 0..255; 0 si no hay).
"""
import gzip
import json
import struct
import sys
from pathlib import Path

import numpy as np


def load_recording(path):
    raw = Path(path).read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    if raw[:4] != b"BBR1":
        raise ValueError(f"{path}: no es una grabación de sesión")
    (header_len,) = struct.unpack_from("<I", raw, 4)
    header = json.loads(raw[8:8 + header_len].decode("utf-8"))
    rows = header["rows"]
    data = np.frombuffer(raw, dtype="<f4", offset=8 + header_len, count=rows * len(header["columns"]))
    table = data.reshape(len(header["columns"]), rows)
    imu = header.get("imu") or {}
    imu_rows, imu_cols = imu.get("rows", 0), imu.get("columns", [])
    imu_table = np.frombuffer(raw, dtype="<f4", offset=8 + header_len + data.nbytes,
                              count=imu_rows * len(imu_cols)).reshape(len(imu_cols), imu_rows)
    header["imuData"] = {name: imu_table[i] for i, name in enumerate(imu_cols)}
    return header, {name: table[i] for i, name in enumerate(header["columns"])}


def iter_recordings(*paths):
    for entry in paths:
        entry = Path(entry)
        files = sorted(entry.glob("**/*.bbr*")) if entry.is_dir() else [entry]
        for file in files:
            yield file, *load_recording(file)


if __name__ == "__main__":
    for file, header, columns in iter_recordings(*sys.argv[1:]):
        s = header["summary"]
        print(f"{file.name}: {s['rows']} cuadros, {s['durationMs'] / 1000:.1f} s, "
              f"{s['sampleRateHz']:.1f} Hz, canal {s['sourceFraction']}, "
              f"recorte alto {s['clipHighMean']:.3f}, presión {s['pressureFraction']}")
