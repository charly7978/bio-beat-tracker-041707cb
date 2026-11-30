# Continuidad PPG en la aplicación completa

## Decisión

La versión completa usa `AdaptivePixelRoi` para observar el mismo tejido en
cuadros consecutivos. Cuando la región global falla, cuatro zonas superpuestas
pueden mantener la lectura si ya fueron verificadas mientras la señal era válida.
El modelo `TransferQualityModel` aprende en el Worker cuál de esas zonas suele
conservar evidencia unos 200 ms después. El modelo **ordena candidatos**, pero
no puede declarar contacto, validar un pulso ni rellenar cuadros por sí mismo.

## Opciones evaluadas

| Diseño | Ventaja | Riesgo y decisión |
| --- | --- | --- |
| Sólo región global | Menor costo | Un deslizamiento pequeño invalida la región completa. Se conserva como referencia. |
| Mejor zona por cuadro | Respuesta rápida | Cambiar de zona sin historia compartida puede introducir un salto que parece latido. Se exige verificación previa y acuerdo óptico. |
| Modelo que reconstruye la onda | Curva visualmente continua | Puede inventar fase o latidos sin observación. No se usa para mediciones. |
| Modelo causal de calidad y transferencia | Aprende preferencias durante la sesión sin alterar valores medidos | Requiere capturas físicas para demostrar mejora. Es la opción implementada. |

## Contrato del modelo

- Cinco pesos, cuatro historiales de candidato y aritmética escalar. Sin red,
  servicio externo ni asignaciones grandes por cuadro.
- Entradas por zona: solapamiento de tejido, número de regiones observables,
  desacuerdo respecto de la señal global y píxeles coincidentes. Las entradas
  se calculan únicamente desde cuadros presentes.
- Aprendizaje supervisado diferido: un candidato observado cuando la región
  global es válida recibe etiqueta sólo tras 150–350 ms de nueva evidencia
  óptica. Una predicción anterior nunca sirve como etiqueta.
- El score cambia el orden entre candidatos que ya superaron cantidad de
  píxeles, solapamiento, acuerdo, memoria temporal y coherencia regional.
  Si ninguno supera esas pruebas, no hay transferencia ni muestra fabricada.
- Al reiniciar la sesión se borran pesos aprendidos; un hueco de captura borra
  historiales pendientes. El score no es probabilidad clínica ni calidad de
  SpO₂.
- El diagnóstico expone pares aprendidos y score seleccionado. En pantalla
  sólo se muestra un mensaje breve cuando la medición sigue válida y la
  transferencia está activa.
- Una transferencia conserva la onda de pulso R/G sólo mientras continúa la
  evidencia óptica. No combina sus RGB con la ventana cromática global: pausa
  los estimadores de signos vitales que dependen de esos canales y exige una
  nueva ventana observada al volver a la región global.
- Un cuadro sin muestra corta el trazo 2D/3D, las derivadas y los intervalos RR
  que atravesarían el hueco. La sesión puede seguir abierta sin inventar pulso.
- El movimiento del teléfono sigue rechazando el cuadro. Un desplazamiento de
  la imagen global no bloquea una transferencia regional ya verificada.
- El relevo admite la confirmación auxiliar de `CardiacMode` o una salida
  global válida, con contacto confirmado, adquisición `READY` y pulsatilidad,
  emitida hace como máximo 250 ms. Antes se exigía siempre `CardiacMode.proven`,
  aunque la vía global ya aceptara pulso: ese veto descartaba regiones útiles.
  Las muestras regionales no renuevan la referencia global; un cambio de
  régimen óptico o reinicio la borra. Los controles de la región siguen vigentes.

## Regresión verificada en software

Un replay determinista de cuadros RGB recorre `PPGSignalProcessor` y
`AdaptivePixelRoi` sin sustituir sus resultados. Tras adquirir señal, una
pérdida parcial de cobertura deja una región concordante disponible mientras
`CardiacMode` no confirma. Antes se emitía `TRANSIENT_OPTICAL_GAP`; ahora se
emite la muestra observada como `SPATIAL_TRANSFER`. Esta prueba comprueba el
enrutamiento y los rechazos, no la mejora de captura en un teléfono real.

## Qué falta demostrar en teléfono

Comparar capturas idénticas con selector original y modelo activo; informar
microcortes, tiempo sin muestras, latidos falsos, intervalos entre latidos,
tiempo de recuperación, cuadros por segundo y tiempo del Worker. Repetir con
mano quieta, temblor leve, giro, presión variable, saturación y retiro real del
dedo, en varios modelos de teléfono. El PPG de referencia debe ser independiente.
No se atribuye precisión clínica a los otros signos vitales por esta mejora.

## Evidencia para la hipótesis

- Nam y Nam midieron diferencias por zona, movimiento y presión en PPG de dedo
  con smartphone: https://pubmed.ncbi.nlm.nih.gov/29048394/
- Un estudio de PPG reflectiva identificó fuerza y movimiento relativo como
  factores de artefacto: https://pubmed.ncbi.nlm.nih.gov/30051881/
- CameraX puede descartar cuadros con `KEEP_ONLY_LATEST`, por lo que los
  timestamps y huecos importan: https://developer.android.com/reference/androidx/camera/core/ImageAnalysis

Estas fuentes motivan el experimento. Ninguna valida este modelo particular ni
demuestra continuidad en todos los teléfonos.
