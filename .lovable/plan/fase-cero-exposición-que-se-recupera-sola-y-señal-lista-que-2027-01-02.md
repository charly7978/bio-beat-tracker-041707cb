# Fase cero: exposición que se recupera sola y "señal lista" que no puede mentir

## Objetivo

El usuario apoya el dedo y nada más. La app debe (A) no quedarse ciega si la imagen queda quemada u oscura después de fijar la cámara y (B) decir "señal lista" y contar tiempo de medición solo mientras hay latidos reales verificados. Nada de lo que hoy ve el usuario cambia hasta que los datos reales lo validen.

## Lo que comprobé hoy en el código y en los datos

- La exposición se fija una sola vez al llegar a contacto estable. Desde ese momento la recuperación por saturación deja de observar; solo se libera si el dedo se retira. Si la imagen queda quemada u oscura con el dedo apoyado, no hay salida.
- "Señal lista" queda enganchada: una vez alcanzada no se pierde mientras haya contacto, aunque el pulso desaparezca.
- Sus esperas se cuentan en cuadros (18 y 20 cuadros), no en tiempo: a 15 cuadros por segundo tarda el doble que a 30, y a 120 casi no espera.
- La convergencia del pulso se mide con una muestra por cuadro, no por latido: muchas muestras repetidas del mismo latido cuentan como evidencia nueva.
- La medición termina a los 90 segundos de reloj, con o sin señal. No existe hoy un contador de tiempo útil.
- Hay 61 grabaciones reales (2 al 31 de diciembre, 62 s en promedio). En promedio solo el 34 % del tiempo quedó en contacto estable; la saturación media es baja (4 %) y una sola sesión estuvo muy saturada.

## Parte A — Recuperación automática de exposición

### Alternativas estudiadas

1. Soltar la cámara a automático y volver a fijar (lo que hacía la rama vieja). Funciona en más teléfonos, pero el automático "caza": produce un salto de brillo y un corte de señal largo.
2. Quedarse en manual y corregir en pasos cortos y medidos (tiempo de exposición o sensibilidad), comprobando cada paso en la imagen. Sin cacería y sin tocar el balance de color; solo existe donde el teléfono expone esos controles.
3. No tocar la cámara y cambiar de canal de color. Ya existe (el selector pasa a verde cuando el rojo se quema) y no alcanza cuando se queman los dos o la imagen queda oscura.
4. Bajar la potencia del flash. La web solo permite encender o apagar: descartada.

### Camino elegido: una escalera, no una opción

Primero el canal (ya está). Si no alcanza, corrección en manual por pasos medidos. Solo donde el teléfono no permite corregir en manual, soltar a automático y volver a fijar. Donde no hay ningún control (iPhone, Firefox), no se envía nada.

### Compuerta: solo entra si los datos lo demuestran

Paso previo obligatorio, sin tocar la app: recorrer las 61 grabaciones y medir, después del primer contacto estable, los episodios de imagen quemada u oscura sostenidos 600 ms o más con el dedo cubriendo y sin pulso verificado.

- Entra si esos episodios aparecen en al menos 3 sesiones y cuestan al menos el 5 % del tiempo de contacto de esas sesiones, y no se resuelven solos.
- Si no se cumple, no se escribe la recuperación. Solo se agregan al grabador las columnas de estado de exposición para juntar evidencia con tus próximas mediciones.

### Límites, si entra

- Nunca actúa mientras hay latidos verificados ni durante movimiento.
- Exige 600 ms continuos de la misma causa (quemada u oscura no se suman entre sí).
- Máximo 2 recuperaciones por colocación del dedo, con 1,5 s de espera entre pasos.
- Cada paso se verifica leyendo lo que la cámara aplicó y el cambio real en la imagen; sin progreso en 2 pasos, se detiene.
- Cada paso abre un tramo nuevo de señal: ningún latido se mide a través de un salto de brillo.

### Pruebas

- Antes: las pruebas actuales de cámara y exposición, y la grabación real (537 de 537 cuadros estables, 4,59 s).
- Después: cada límite con su prueba; las trazas reales de los episodios encontrados reproducidas contra la nueva lógica; carrera con el fijado inicial; teléfono sin controles. La grabación real debe dar lo mismo.
- En teléfono: el grabador guarda el estado de exposición y cada recuperación, para comparar sesiones con y sin episodios.

## Parte B — "Señal lista" y tiempo útil verificado

### Alternativas estudiadas

1. Mantener el enganche y agregarle un vencimiento. Es un parche: sigue contando cuadros y muestras repetidas.
2. Máquina de estados con esperas en milisegundos. Corrige la dependencia de la cámara, pero sigue sumando evidencia por cuadro.
3. Verificación por latido: la evidencia sube con cada intervalo entre latidos confirmado y baja con cada latido esperado que no llegó. Un latido es una observación independiente; un cuadro no.

### Camino elegido: verificación por latido

- Un intervalo suma solo si es fisiológico, la óptica fue válida durante todo el intervalo y no hubo movimiento.
- Un período esperado (la mediana de los intervalos recientes) que pasa sin latido resta. Óptica inválida resta de inmediato.
- "Lista" se alcanza con al menos dos intervalos buenos y el pulso asentado. Se pierde cuando la evidencia se agota.
- Un microcorte breve no la borra: queda en retención (no suma tiempo útil, no pide nada al usuario) y se retoma con el siguiente latido.
- Tiempo útil: suma solo entre cuadros consecutivos, con "lista" vigente y un latido reciente. No suma a través de cortes de tramo ni pausas de cámara.

Propiedades que deben cumplirse por construcción, cada una con su prueba:

- Nunca hay "lista" sin dos intervalos confirmados.
- Si los latidos se detienen, "lista" se pierde en un tiempo acotado y conocido.
- El resultado es el mismo a 15, 30, 60 y 120 cuadros por segundo.
- El tiempo útil nunca supera el tiempo con latidos verificados.
- Un ritmo irregular pero real no queda bloqueado.

### En sombra hasta validar

La nueva verificación corre al lado de la actual. Se publica solo en el diagnóstico y en el grabador (lista verificada, tiempo útil, evidencia). La pantalla, el estado del pulso, el cierre a los 90 s y lo que se guarda en el historial no cambian.

### Validación para dar el paso

Sobre las 61 grabaciones, comparando la actual contra la nueva:

- Segundos de "lista" sin latido reciente (tiempo de mentira): la nueva debe quedar dentro de su cota teórica.
- Tiempo hasta "lista" y tiempo útil por sesión.
- Sesiones con ritmo irregular: no debe perder "lista" donde hay latidos reales.

Con esos números a la vista se reemplaza la actual; ese cambio es un paso aparte.

## Orden de trabajo

1. Línea de base: suite completa y grabación real.
2. Estudio de exposición sobre las 61 grabaciones (decide la Parte A).
3. Parte B en sombra: módulo nuevo, pruebas de propiedades, columnas del grabador.
4. Comparación actual contra nueva sobre las 61 grabaciones; informe con números.
5. Parte A, solo si pasó la compuerta; si no, solo las columnas de evidencia.
6. Verificación completa, memoria y hoja de ruta actualizadas.

## Detalles técnicos

- Parte B: módulo puro nuevo en `src/lib/measurement/` (sin React, sin asignaciones por cuadro, reloj = timestamp de muestra). Lo alimenta `useSignalRouter` con los mismos datos que hoy pasa a `updateStabilization`, más `rrData.lastPeakTime`, `diagnostics.continuity` y el epoch de tramo. `signalStabilization.ts` no se toca en esta etapa: no se crea una segunda máquina que decida; la nueva solo observa.
- Umbrales nuevos en `VITAL_THRESHOLDS` (una sola fuente), todos en milisegundos o en latidos.
- Grabador: columnas nuevas y subida de `RECORDING_FORMAT_VERSION`; `training/load_recording.py` actualizado.
- Parte A: la decisión se mueve del efecto de React en `Index.tsx` a una política pura por cuadro dentro de `src/lib/device/exposureRecovery.ts`, con la cola de hardware existente. Orden de constraints: modo primero, valor después, verificación con `getSettings()`; todo va al `ConstraintLedger`.
- Si la Parte A entra, se actualiza la regla "fijar una sola vez" de `AGENTS.md`.
- El estudio y la comparación corren fuera de la app (lectura de grabaciones con `training/load_recording.py`); no agregan código de producto.

## Límites

- Sin un dedo real sobre la cámara, lo que se puede demostrar acá es corrección lógica y comportamiento sobre grabaciones reales. El grabador deja la evidencia para confirmarlo en el teléfono.
- Las grabaciones no guardan el estado de exposición; por eso el estudio de la Parte A mide los episodios y su costo, no el resultado de corregirlos. Las columnas nuevas cierran ese hueco.
