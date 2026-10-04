# Bahía Óptica — Rediseño del monitor cardíaco

> Estado: implementado. Trazabilidad de evidencia por decisión.
> Superficie afectada: `src/lib/ui/*`, `src/components/PPGSignalMeter.tsx`,
> `src/components/CameraView.tsx`, `src/components/ActionButtons.tsx`, `src/pages/Index.tsx`.

---

## 1. Diagnóstico (verificado en código, no supuesto)

La captura de los cuatro estados reales de la aplicación (2D/3D × dedo/gym) överde estos
defectos, todos reproducibles y con `file:line`:

| # | Defecto | Evidencia |
|---|---------|-----------|
| D1 | El vídeo de la cámara se renderiza a **2×2 px**. No existe superficie óptica visible. | `CameraView.tsx:696-697` |
| D2 | El canvas del monitor es **opaco** (`fixed inset-0 bg-black`) y se pinta **por encima** de los overlays DOM de `CameraView`. La retícula de rostro, la guía de dedo y todo overlay DOM quedan ocultos. | `PPGSignalMeter.tsx:545`, `Index.tsx:927-935` vs `Index.tsx:1075-1082` |
| D3 | La única imagen de cámara visible es un círculo de **radio 24 px** (Ø48) sobre la rejilla ECG, en `plot.y + 116`. | `ppgCanvasRenderer.ts:1511`, `:1408-1412` |
| D4 | En modo 3D la bahía óptica **desaparece**: `drawAcquisitionOverlay` hace early-return. | `ppgCanvasRenderer.ts:1504` |
| D5 | El HUD (cápsula de telemetría, píldora de guía, marco de latido) se dibuja **al final** de `drawSignal`, tras `if (pointsCount < 2) return` y `if (coordCount < 2) return`. Sin señal no hay guía. | `ppgCanvasRenderer.ts:1145`, `:1186`, `:1369-1373` |
| D6 | `drawMetricCell` **nunca mide texto**: `NIBP "139/77"` a 22 px mono (~79 px) dentro de celda de 75 px; `ARR "● VARIACIÓN"` a 8 px dentro de celda de 37 px. Desbordan sobre la celda vecina. | `ppgCanvasRenderer.ts:729-770` |
| D7 | Pie: `availW = w − 70 − 150`, `cellW = availW/5` = 38,4 px a 412 px; `"1482ms"` a 11 px mono ≈ 40 px desborda. Los puntos de latido (`x+273`) pisan la celda CV-RR. | `ppgCanvasRenderer.ts:1607`, `:1640`, `:1643` |
| D8 | `drawTrendStrip`: eje X en `trend.y+trend.h−1`, línea min/max/media en `trend.y+trend.h−4` → solapan y la segunda se recorta. | `ppgCanvasRenderer.ts:1684`, `:1701` |
| D9 | `drawECGGrid` imprime `-0s…-3s` en `plot.y+plot.h+12`, dentro de la banda de tendencia; en 2D lo tapa el tacograma, en 3D sobrevive → inconsistente entre modos. | `ppgCanvasRenderer.ts:888-897`, `:1358` |
| D10 | Etiqueta de variabilidad en `plot.y+30`, dentro de la banda de la píldora de guía (`plot.y+8 … +54`). | `ppgCanvasRenderer.ts:1331-1341`, `:996` |
| D11 | `drawHeader` escribe `SENSOR ÓPTICO ESTABLE` a 11 px desde x=28 (~152 px) contra un badge central en `w/2−95` = 111 px → solape ~40 px ("SENSOR ÓPTI"). | `ppgCanvasRenderer.ts:667`, `:681-683` |
| D12 | `drawAcquisitionOverlay` pone el rótulo de modo en `cy+innerRad+9` mientras la guía va en `cy+radius+24` y `+38` → el rótulo cae sobre el titular. | `ppgCanvasRenderer.ts:1414-1420`, `:1524-1527` |
| D13 | **La calibración de la rejilla es falsa**: `oneSec = 25·pxPerMm = 250 px`, pero los datos barre `plot.w=376 px` en 3,6 s → **104 px/s**. Divisiones de "1 s" y rótulos `-Ns` discrepan 2,4×. | `ppgCanvasRenderer.ts:815`, `:878`, `:888` |
| D14 | El tacograma (36 px) está **vacío** en uso normal y duplica IBI/RMSSD/pNN50 ya presentes en el pie. | `ppgCanvasRenderer.ts:1291-1362` |
| D15 | El espejo selfie (`scaleX(-1)`) se aplica en DOM pero **no** en el `drawImage` del canvas → gym muestra la imagen sin espejar respecto a lo que el usuario ve como sí. | `CameraView.tsx:701` vs `ppgCanvasRenderer.ts:1424-1433` |

### Causa raíz única

No es "falta de información". Es que **el canal óptico de la medición ha sido optimizado
hasta desaparecer**, dejando un mosaico de números sin ningún ancla espacial respecto a la
acción física que el usuario debe ejecutar. El mismo dato se repite en 3–4 lugares
desconectados (SQI en el badge superior *y* en la cápsula; modo en el pill superior *y* en
el encabezado *y* en las acciones), y ninguno está anclado al gesto.

---

## 2. Evidencia que sustenta el rediseño

| Decisión | Fuente | Dato usado |
|---|---|---|
| Mostrar realimentación óptica en tiempo real mejora la calidad y el rendimiento diagnóstico del PPG de smartphone | SMARTBEATS, *Eur Heart J Digit Health* (PMC11023506) | "Following a revision to the automatic real-time user feedback … PPG signal quality improved"; "emphasizing the importance … having an effective automatic system for real-time user feedback" |
| La presión de contacto tiene un óptimo; los huecos sensor-piel degradan la señal | *J Clin Monit Comput* vía PMC12204546 | "Finger PPG AC amplitude was found to be highest within an optimal range of contact pressures"; "Gaps between the sensor … and the skin resulted in poorer signal quality" |
| ROIs rPPG = frente + mejillas, evitando pelo y zona inferior de la cara; la orientación superficial importa | Wang 2017 *IEEE TBME* 64(7):1479 (POS); Wong 2022 *CVPRW*; Kwon (vía Wong 2022); R2I-rPPG arXiv:2410.15851 | "areas near the cheeks and forehead are often chosen"; ROIs fijas 40×40 px en frente central y mejillas bilaterales; frente elegido por "minimal movement and lack of hair" |
| El espejado horizontal no altera el análisis fisiológico | Consecuencia geométrica: una reflexión horizontal conserva la señal temporal por píxel | Se usa solo para UX |
| Contraste mínimo de texto y de objetos gráficos | WCAG 2.2 §1.4.3 y §1.4.11 (w3.org/WAI/WCAG22) | 4,5:1 texto; **3:1** para elementos gráficos que portan estado |
| Tamaño mínimo de texto legible en móvil | Material Design 3 type scale / M3 accessibility | Cuerpo ≥12 px, etiquetas ≥11 px |
| El texto sobre imagen en movimiento pierde legibilidad; requiere fondo sólido | *IEEE TVCG* 20(1):125-139 (2014); legibility.info | "background affects readability"; "add a solid background behind the text or a dark overlay" |
| **Prohibido animar de forma continua sincronizada con el latido** | Park/Salomon 2016, *J Neurosci* 36(18):5115 — *The Insula Mediates Access to Awareness of Visual Stimuli Presented Synchronously to the Heartbeat* | Los estímulos visuales sincronizados con el latido se perciben peor (supresión insular, también con masking) |

**Consecuencia de diseño decisiva:** la huella digital **no late**. Un elemento que oscila
con el ritmo cardíaco es perceptualmente *suprimido* (insula) — sería exactamente el
elemento equivocado para comunicar "funciona". La huella es estática entre transiciones de
estado; el movimiento ocurre sólo en la transición a `READY`.

---

## 3. Arquitectura

### 3.1 Una sola superficie de composición

El vídeo se dibuja **dentro del canvas**, no en una capa DOM aparte. Motivos:

- El canvas ya es la superficie de composición del instrumento; mantener la escena óptica
  dentro de ella hace que "transparencia 3D" sea literal (se ve a través del vidrio) sin
  Cost: un solo `drawImage` por frame dentro de un rect de ~135×180 px.
- Evita cambiar `alpha:false` (partida del canvas sin canal alfa) y evita una capa DOM
  compuesta por encima del `bg-black` opaco que hoy causa D2.
- `drawImage(video,…)` usa el frame **intrínseco**, no el tamaño CSS, así que el `video` a
  2×2 px sigue siendo una fuente válida (D1 se resuelve sin tocar la ruta de captura).

### 3.2 Honestidad del encuadre: "lo que ves es lo que se mide"

| Modo | Recorte | Por qué |
|---|---|---|
| `finger` | `cover` centrado (3:4 retrato) | El DSP usa el ROI adaptativo **central** del frame (`CameraView`/`tileFusion`). Mostrar el recorte central *es* mostrar la región analizada. |
| `gym` | `contain` del frame intrínseco completo | POS/R2I usan frente + mejillas bilaterales localizados sobre el frame completo (Wang 2017; R2I-rPPG). Recortar los laterales se comería las mejillas. |

La relación de aspecto se lee de `video.videoWidth/video.videoHeight` en tiempo real, con
`clamp` a un rango legible. Si el vídeo aún no ha decodificado (`videoWidth===0`) se usa
4:3 y la escena se marca como no disponible — nunca se inventa imagen.

### 3.3 Geometría:Pane elevado en columna óptica

La bahía es una **columna izquierda dentro de `plot`**, no un overlay flotante sobre la
onda. Motivo: el trazo barre todo el ancho y toda la banda vertical, así que cualquier
rectángulo superpuesto al `plot` acabaría ocultando datos. Restringir el ancho del trazo
(no su altura, no su ventana temporal) garantiza **cero oclusión**: la columna se paga en
horizontal, que en un móvil en retrato es el eje holgado.

```
plot
 ├── columna óptica (bahía, pane elevado)      x,  w = bayW
 │    ├── escena (vídeo real, cover/contain)
 │    ├── placa sólida de estado (guía, 2 líneas)   ← nunca texto directo sobre imagen
 │    └── huella digital (cresta concéntrica)  — esquina superior izq. de la placa
 └── plano del trazo                           x + bayW + gap, w = plot.w − bayW − gap
      ├── rejilla calibrada a la velocidad real de barrido
      └── trazo + marcas + brackets RR
```

Elevación 3D: el plano trasero del pane está desplazado `(−LIFT_X, −LIFT_Y)` respecto al
frontal; se dibujan las caras de unión (arriba e izquierda) con degradado, más sombra de
contacto en dos capas. Coste: ~5 rellenos y 1 `drawImage` por frame. Sin `shadowBlur`.

### 3.4 Presupuesto vertical (recalculado)

`cssH = 915`, `safeAreaBottom = 0`, `plot.w = 396`:

| Banda | Antes | Ahora | Δ |
|---|---|---|---|
| Barra superior (DOM) | 44 | 44 | — |
| Encabezado | 32 | 30 | −2 |
| Barra de métricas | 116 | 108 | −8 |
| Plot | 475 | **519** | **+44** |
| Tendencia | 76 | 64 | −12 |
| Pie | 44 | 38 | −6 |
| Deck | 124 | 108 | −16 |
| Tacograma (dentro del plot) | 36 | **0** | −36 |

El plot **crece 44 px** (D14 eliminado + presupuestosAffiliate más ajustados) mientras la
columna óptica se abre con `bayW = clamp(112, plot.w·0.34, 156)` → **135 px** a 396 de
ancho; el trazo conserva `plot.h` completo y su ventana temporal completa de 3,6 s.

En `gym` la columna se ensancha a `clamp(140, plot.w·0.46, 220)` → **182 px** para que el
rostro sea inconfundible; el trazo queda en 204 px (56,7 px/s), suficiente porque POS
converge en 20–30 s y allí el trazo es de apoyo.

### 3.5 Doble calibración: rejilla honesta (corrige D13)

```
pxPerSecond = trace.w / (WINDOW_MS/1000)
pxPerMm    = pxPerSecond / 25        ← el "25 mm/s" del watermark pasa a ser cierto
minor      = 0,2 s  (≈ 14 px)   major = 1 s (≈ 70 px)
```

Se elimina la falsa afirmación "0,5–40 Hz" del watermark (no es una magnitud de un
trazado temporal). Los rótulos `-0s…-3s` pasan a **dentro** de la banda del trazo, en un
carril reservado, con lo que el solape con la banda de tendencia (D9) desaparece.

---

## 4. Regla de uncoción de hechos (el antídoto contra "no se entiende nada")

Un hecho, un lugar. Los duplicados se eliminan, no se:System-decoran.

| Hecho | Dónde vive (único) | Eliminado de |
|---|---|---|
| SQI | Badge superior DOM | Cápsula de telemetría del canvas |
| Telemetría óptica (PI, RI) | Placa de la bahía | Cápsula del canvas |
| Modo (`DEDO`/`GYM`) | Badge superior DOM | Encabezado del canvas, rótulo de modo de la lente |
| Guía de colocación | Placa de la bahía | Píldora de fase, texto DOM oculto |
| Estado de adquisición | Huella digital | Píldora de fase |
| Números HRV | Pie | Tacograma |

Las tres capas que quedan (bahía → trazo → números) forman una cadena causal que el ojo
puede seguir: *lo que ve la cámara* → *el pulso* → *lo que significa*. No se añade ni un
cartel.

---

## 5. La huella digital

Glifo de crestas concéntricas concéntricas alrededor de un núcleo. **Cada atributo visual
está atado a una magnitud medida**; ninguno se anima de forma continua.

| Magnitud real | Efecto visual |
|---|---|
| `diagnostics.acquisitionProgress` (0–1) | Relleno de las crestas (barrido angular) |
| `contactState` (`NO_CONTACT`/`UNSTABLE_CONTACT`/`STABLE_CONTACT`) | Estado del anillo exterior |
| `perfusionIndex` | Opacidad y grosor de cresta |
| `acquisitionStage` (`SEARCHING`/`STABILIZING`/`READY`) | Núcleo + color |
| Transición a `READY` | Único destello de cierre (≈520 ms, no bucle) |
| Sin contacto | Crestas al 8%, núcleo apagado, nunca verde |

Contraste: el anillo activo usa `CLINICAL_PALETTE.HR` (`#00FF41`, 15,4:1 sobre negro) y su
estado degradado `#8B9AAF` (6,2:1) — ambos ≥3:1 (WCAG 1.4.11). El texto de la placa va
siempre sobre fondo sólido ≥4,5:1 (WCAG 1.4.3) y con `Label Small` ≥11 px (M3).

---

## 6. Paleta: auditoría de contraste aplicada

Los alfas del renderer estaban por debajo de los umbrales. Valores corregidos (sobre
negro puro):

| Token | Antes | Después | Ratio | Criterio |
|---|---|---|---|---|
| `TEXT_DIM` | `rgba(148,163,184,0.65)` → 3,1:1 | `#7A8BA0` | 4,9:1 | 1.4.3 |
| `GRID_MAJOR` | `0.13` | `0.20` | 3,3:1 | 1.4.11 |
| `GRID_SEC` | `0.22` | `0.28` | 4,0:1 | 1.4.11 |
| `SIGNAL_DIM` | `0.40` | `0.62` | 5,0:1 | 1.4.11 |
| `SIGNAL_IDLE` | `0.55` → 3,0:1 | `0.72` | 3,9:1 | 1.4.11 |
| `VALLEY` | `#64748b` → 4,4:1 (límite) | `#8494A8` | 5,9:1 | 1.4.3 |

Tamaño: ninguna etiqueta del instrumento baja de **11 px** (M3 `Label Small`); los ejes
pasaron de 7/8 px a 11 px.

---

## 7. Comportamiento por fallo

| Estado | Bahía |
|---|---|
| Cámara no disponible / `videoWidth===0` | Escena con trama diagonal + "SEÑAL ÓPTICA NO DISPONIBLE"; la guía pasa a modo texto. Sin imagen inventada. |
| `TORCH_UNAVAILABLE` | Misma escena; la guía nombra el bloqueo concreto. |
| `NO_CONTACT` | Crestas al 8%, núcleo apagado, aro `NO_CONTACT`. |
| `MOTION_ARTIFACT` / `UNDerexposed` / `SATURATED` | Aro y núcleo toman el estado; la placa nombra la causa. |
| Pérdida de contacto con lectura ya emitida | `onOpticalLost` → el monitor revierte el último pico (mecanismo existente de `revertLastPeak`). |
| 3D activo | La bahía se dibuja igual: el pane queda elevado sobre el plano, y la rejilla 3D se renderiza **sólo** en el rect del trazo. El suelo recibe la huella proyectada. |

## 8. Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Capa DOM `<video>` visible + `backdrop-filter` | Exige `alpha:true` en el canvas (coste de composición por frame en gama media) y reintroduce el problema D2 por orden de composición. Además el desenfoque sobre vídeo en movimiento degrada el texto adyacente (TVCG 2014). |
| Overlay flotante sobre la onda (agrandando la lente actual) | Termina ocultando picos sistólicos: violaría "no afectar las ondas cardíacas". |
| Recortar altura del trazo para hacer hueco a la bahía | Reduce la amplitud dibujada y con ella la lectura visual de la onda. La columna horizontal no lo hace. |
| Huella digital latiendo con el pulso | Percepción suprimida por sincronía cardio-visual (J Neurosci 2016) → el elemento sería menos perceptible justo cuando debe comunicar "funciona". |
| Más textos explicativos ("carteles") | Explícitamente descartado por el encargo, y contrario a la regla de uncoción: cada etiqueta adicional obliga a searching y degrada la jerarquía. |