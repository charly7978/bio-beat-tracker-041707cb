# BioSpectral SAF offline

El motor ajusta una matriz efectiva de RGB sobre una base declarada e invierte capturas suministradas por el usuario. Usa NumPy y SciPy de `training/requirements.txt`. Los datos de prueba viven exclusivamente en `tests/`.

Desde la raíz del repositorio

```sh
python -m training.saf.spectral calibrate calibration.json --output profile.json
python -m training.saf.spectral unmix profile.json measurements.json --output result.json
python -m unittest discover -s training/saf/tests
```

## Entradas

Los tres formatos JSON comparten `calibration_id`, `capture_config` y `domain`. Identificá con `capture_config` la combinación de cámara, iluminación, exposición, balance, tratamiento radiométrico y geometría. La identidad declarada debe coincidir al invertir. Usá `linear_rgb` para RGB lineal no negativo y `linear_rgb_delta` para contrastes firmados. Prepará las muestras con la corrección radiométrica y de nivel oscuro apropiada para el dispositivo.

| Formato | Campos específicos |
| --- | --- |
| `bio-spectral-calibration@1` | `components`, `projection_source`, `samples` con `coordinates`, `rgb` y `split` igual a `fit` o `holdout`. La prueba reservada se evalúa por separado. |
| `bio-spectral-profile@1` | `components`, `projection_source`, `matrix` de tres filas en orden R, G, B. Se puede suministrar directamente si la matriz se conoce. |
| `bio-spectral-rgb@1` | `rgb_tolerance` con una tolerancia absoluta positiva por canal en las unidades de las muestras. `samples` con un vector `rgb` por observación. |

Cada componente incluye `name`, `source` y los límites `lower` y `upper` en las unidades de su base. Usá `null` para un extremo abierto y `kind: "chromophore"` solo cuando la fuente justifica esa identificación. En la calibración, `coordinates` y las columnas de la matriz siguen el mismo orden de `components`. Las coordenadas de calibración deben venir de referencias conocidas bajo esa configuración. El archivo reservado debe proceder de capturas independientes.

## Diagnóstico e interpretación

- La identificación requiere rango completo y una condición aceptable del diseño y del operador. La inversión aplica el límite sobre la matriz escalada por `rgb_tolerance`. El valor prudente de arranque para `--max-condition` es 1000 y se registra junto con el rango y los valores singulares. Tres canales permiten identificar como máximo tres coeficientes independientes por observación a partir de este modelo.
- Cada lectura entrega residuales RGB y, si existe solución, extremos factibles por componente dentro de sus límites y de la caja de tolerancia RGB. Los intervalos son marginales y están condicionados a la matriz fija. Su ancho expresa ambigüedad respecto de la tolerancia declarada. La incertidumbre de calibración, el error estructural y las correlaciones entre canales requieren tratamiento propio.
- Una lectura incompatible devuelve `INCONSISTENT_RGB`. Si hay rangos factibles y el punto de mínimos cuadrados queda fuera de la caja RGB, devuelve `BOUNDED_ONLY` con los rangos. Los comandos con insumos incompatibles o sin identificabilidad salen con código 2 y un diagnóstico JSON por stderr.
- El cierre RGB de ajuste y reserva evalúa reproducción de color. Las salidas son coeficientes condicionados a la base, con procedencia explícita. La calibración conjunta de iluminantes y sensibilidades desconocidos requeriría referencias independientes o restricciones adicionales. Los archivos reportan soporte óptico solamente. Las cifras de desempeño en PPG necesitan capturas y comparaciones downstream.
