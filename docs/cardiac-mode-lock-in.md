# Cardiac Mode Lock-In (CML)

Documentación del módulo canónico `src/lib/finger/cardiacModeLockIn.ts`, que sustituye al antiguo `pulseCoherenceField.ts`.

## Modelo físico

En densidad óptica, por tesela k y canal c:

    y_k,c(t) = a_k,c(t) + b_k,c · p(t) + n_k,c(t)

- `y = -ln(I)` — densidad óptica.
- `a` — estado fotométrico lento (AE, AGC, torch, ambiente, presión).
- `b` — sensibilidad pulsátil local (perfusión, presión, longitud de onda).
- `p` — pulso cardíaco común.
- `n` — ruido independiente por tesela.

El pulso verdadero es el único componente que cumple siete propiedades a la vez: coherencia de fase espacial, concentración de amplitud, consistencia cromática, avance de fase estable, pureza espectral, extensión de tejido y ausencia de artefacto. La evidencia es la media geométrica: un solo cero la anula (`E = 0` → sin lectura).

## Siete factores

1. `C_phase` — coherencia de fase tras ajustar un plano espacial (absorbe rolling shutter/propagación).
2. `C_amp` — concentración de amplitud (teselas en fase vs. difusas).
3. `C_chroma` — contraste de AC dependiente de longitud de onda + consistencia espacial.
4. `C_time` — avance de fase lineal entre mitades de la ventana.
5. `C_purity` — fracción de varianza explicada por la portadora.
6. `C_tissue` — extensión funcional de tejido (cobertura).
7. `C_artifact` — `1 - max(movimiento rítmico, modulación DC, veto de flicker)`.

## Estados

`SEEKING → COVERING → SETTLING → LOCKING → TRACKING → DEGRADED → RELEASED`. `proven = (state === 'TRACKING')`.

## Integración

- `PPGSignalProcessor` instancia `CardiacModeLockIn` y llama `observe(data, w, h, ts, stride, anchor)` con el centroide/máscara/movimiento/sellado del ROI canónico.
- `diagnostics.cardiacMode` expone el reading completo.
- El veredicto de presión sigue siendo el modelo transmural canónico (`transmuralPressureModel.ts`); el CML solo expone `pressureCoherence` diagnóstico.
- La guía espacial (`guidance.dx/dy/cover/confidence`) se expone para UI futura.

## Fuentes de verdad

- Umbrales: `VITAL_THRESHOLDS.CARDIAC_MODE` en `src/config/vitalThresholds.ts`.
- DSP/ventanas: `src/config/signalProcessing.ts`.
- Contrato: `src/types/signal.d.ts` (`diagnostics.cardiacMode`).

## Filosofía

"Priorizar 'no reading' sobre false reading": sin evidencia, `pulse = 0` y `proven = false`. Nunca un número inventado.