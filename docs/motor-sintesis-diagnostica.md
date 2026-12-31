# Motor de Síntesis Diagnóstica — el signo vital como conclusión clínica

## La epistemología que cambia todo

En medicina, un diagnóstico **no es una medición**. Es una conclusión que emerge de una **constelación de hallazgos**: cada hallazgo individual es débil, pero su convergencia es lo que produce certeza. Nadie diagnostica anemia con un hemograma aislado — diagnostica anemia cuando el paciente *se ve pálido*, *se fatiga*, *tiene palpitaciones*, *el pulso es débil y rápido*, *la piel está fría*, *los análisis lo confirman*. La suma de probabilidades ES la evidencia. Así se mastican las enfermedades — y así se estiman los signos vitales.

La arquitectura ortodoxa hace lo contrario: un algoritmo por signo, una fórmula por número, y el número "97" aparece como si nadie supiera de dónde salió. Eso es lo que hay que derribar.

**El nuevo paradigma**: cada signo vital es un **diagnóstico fisiológico** — una conclusión que se sostiene sobre una constelación de hallazgos independientes, cada uno con su propia evidencia y su propia forma de fallar. El número no se "calcula": se **converge**. Y cuando alguien pregunta "¿de dónde salió el 97?", la respuesta no es una fórmula — es la lista de hallazgos que apuntan ahí, como el médico que explica un diagnóstico.

```text
ORTODOXO:   sensor → fórmula → número → (nadie sabe por qué)

NUESTRO:    constelación de hallazgos → convergencia → valor
            + narrativa de por qué (los argumentos)
            + qué hallazgos faltan para estar seguro
```

## Por qué esto SÍ puede funcionar (y la ortodoxia no puede)

La ortodoxia exige que cada sensor sea preciso por sí solo — y por eso mata ideas: "el PPG de cámara no es preciso para SpO₂" → se descarta todo el enfoque. Pero **ningún médico es preciso por un solo hallazgo**. El diagnóstico funciona porque los hallazgos se corroboran y se contradicen entre sí, y la contradicción misma es información.

La clave matemática ya existe y está validada en medicina: el **razonamiento bayesiano**. Cada hallazgo tiene un *likelihood ratio* — cuánto ajusta la probabilidad de cada estado fisiológico. La prevalencia previa (prior) se actualiza con cada hallazgo → el posterior es el valor estimado. Esto no es inventado: es literalmente cómo los clínicos expertos razonan (JAMA Users' Guides, AHRQ diagnostic safety).

Lo que nunca se hizo: **aplicar razonamiento diagnóstico a la estimación de signos vitales**. Los papers optimizan estimadores aislados; nadie construye el "diagnóstico" del estado fisiológico del paciente.

## Los hallazgos: lo que un clínico evalúa vs lo que el teléfono puede sentir

Un clínico evalúa al paciente completo — no solo el dedo. Esta es la semiología real del examen físico (de los manuales de enfermería/clínica), mapeada a lo que el teléfono captura:

### A. Inspección general (el "visto bueno" del clínico)

| Lo que el clínico VE | Qué busca | Canal del teléfono |
| --- | --- | --- |
| Complexión, postura, sudoración, confusión | Estado general, shock, dolor | Cámara frontal (rostro, frente, ojos) + IMU (postura, movimiento) |
| Color de piel y mucosas | Palidez (anemia), cianosis (hipoxia), ictericia (hígado), rubor (fiebre/HTA) | Colorimetría calibrada con display + cámara |
| Respiración: profundidad, esfuerzo, simetría | Distrés, patrón de respiración, ortopnea | Pecho con modo auscultación + sonar + IMU |
| Expresión facial, sudor en frente | Dolor, fiebre, ansiedad | Cámara frontal + térmico estimado por colorimetría |

### B. Palpación (tocar)

| Lo que el clínico SIENTE | Canal del teléfono |
| --- | --- |
| Pulsos periféricos (radial, pedal, capilar) | PPG multi-sitio (dedo, oreja con frontal, muñeca?) |
| Relleno capilar (CRT) | Presión guiada + cámara mide retorno de color |
| Temperatura, humedad, turgor | Colorimetría + estimación térmica indirecta |
| Fuerza del pulso | Amplitud PPG + presión de contacto (VFE) |

### C. Auscultación (escuchar)

| Lo que el clínico ESCUCHA | Canal del teléfono |
| --- | --- |
| Sonidos cardíacos S1/S2, soplos, ritmo | Micrófono con teléfono en el pecho (fonocardiograma) |
| Sonidos respiratorios, crepitantes | Micrófono en modo pulmonar |
| Ruidos intestinales, vascular | Micrófono en abdomen |

### D. El pulso como diagnóstico (la tradición milenaria operacionalizada)

Aquí está lo que pediste de "medicina alternativa": las tradiciones de diagnóstico por pulso (ayurveda *nadi pariksha*, MTC *cun/guan/chi*) llevan milenios leyendo el pulso **a dedo** — profundidad, fuerza, ritmo, amplitud, suavidad, rigidez. La literatura muestra que cuando se operacionalizan, tienen fiabilidad medible (κ hasta 0.96 intra-evaluador; ~80% accuracy para hipertensión). **Todas esas cualidades son medibles desde la PPG**:

| Cualidad del pulso tradicional | Equivalente físico medible |
| --- | --- |
| Profundidad (flotante/hundido) | Amplitud AC/DC, perfusión, presión de contacto |
| Fuerza | Amplitud pulsátil, área bajo la curva |
| Ritmo | Intervalos RR, regularidad |
| Amplitud/ancho | Ancho de onda sistólica/diastólica |
| Suavidad | Rugosidad de la onda, armónicos |
| Rigidez | Pendiente de subida, stiffness index, PWV |
| Velocidad de subida | dp/dt de la onda (dP/dt) |

Esto NO es misticismo — es **semiología del pulso** que la medicina moderna también usa (análisis de forma de onda PPG para rigidez, PA, gasto cardíaco). La tradición ya sabía *qué mirar*; la física moderna sabe *cómo medirlo*. La combinación es la fuerza.

### E. Lo que el teléfono tiene y nadie usa para diagnóstico

| Sensor | Hallazgo diagnóstico |
| --- | --- |
| **Pupila** (cámara frontal + display) | Reflejo fotomotor → tono autonómico (los pupilómetros smartphone ya son dispositivos clínicos) |
| **Voz** (micrófono) | Biomarcadores de estrés/carga autonómica (correlación con cortisol validada) |
| **Sonar** (altavoz+micrófono) | Movimiento torácico/abdominal → respiración profunda, apnea, patrón |
| **BCG/GCG** (IMU en mano) | Latido mecánico → segundo reloj cardiaco, PTT |
| **Sonidos** (micrófono en pecho) | Fonocardiograma, pulmones |
| **Colorimetría** (display calibrado) | Palidez, ictericia, cianosis, rubor |
| **UWB radar** (si existe) | Movimiento torácico sin contacto |
| **Huella ultrasónica** (si existe) | Onda de pulso mecánica subdérmica + fuerza de contacto |
| **Barómetro** | Altitud/ambiente (contexto) |
| **Magnetómetro** | Orientación, campos (calibración, no diagnóstico directo) |
| **Proximidad** | Presencia de objeto, distancia (contexto) |

## El motor: razonamiento diagnóstico, no estimación

### Estructura del "diagnóstico" de cada signo vital

Cada signo vital se estima como un **estado fisiológico** que se infiere de una constelación de hallazgos:

```text
ESTADO FISIOLÓGICO (ej: SpO₂ ~97%)
  ├── PRUEBA PREVIA (prior): qué tan común es este valor en esta persona/contexto
  │     (historial del usuario, edad, condiciones, momento del día)
  ├── HALLAZGOS (cada uno ajusta la probabilidad):
  │     ├── Canal rojo/verde PPG → sugiere saturación X        [instrumento]
  │     ├── Canal azul → sugiere saturación Y                   [instrumento]
  │     ├── Colorimetría de lecho ungueal → rosado, no pálido   [inspección]
  │     ├── CRT 1.2s → perfusión normal                          [palpación]
  │     ├── Morfología de onda → consistente con buena oxigenación [inspección]
  │     ├── Coherencia HR-RR → sistema estable                   [cruzado]
  │     └── Autocalibración espectral → confianza del instrumento  [contexto]
  ├── POSTERIOR: el valor estimado (97%) con su intervalo
  └── NARRATIVA: "el 97 se sostiene porque: el canal rojo muestra
        absorción típica de HbO₂ alta, la piel del lecho ungueal es
        rosada (no pálida ni cianótica), el relleno capilar es rápido,
        la forma de onda es limpia, y el sistema cardiovascular está
        en reposo. La lectura es confiable porque 6 hallazgos
        independientes convergen."
```

### La diferencia crucial: la fórmula es UN hallazgo más

En la arquitectura ortodoxa, la fórmula ES el valor. Aquí, la fórmula (el ratio R/G calibrado) es **un hallazgo entre siete** — el "resultado de laboratorio" del diagnóstico. Los otros seis son los hallazgos clínicos: inspección, palpación, auscultación, contexto, historia, coherencia cruzada.

Esto significa:

- Si la fórmula falla (dedo mal puesto, saturación del sensor), los otros hallazgos **la contradicen** → el sistema detecta la discrepancia y baja la confianza o se abstiene.
- Si la fórmula está bien pero los hallazgos clínicos son raros (piel pálida + CRT lento + HR alta), el sistema **sospecha** aunque el número diga "normal" — como haría un buen médico.
- El valor final no es "lo que dice el algoritmo" — es **lo que converge toda la evidencia**.

### La red bayesiana de hallazgos

Cada hallazgo tiene un *likelihood ratio* por estado fisiológico:

- "Piel pálida" → aumenta probabilidad de anemia ×3.2, de hipovolemia ×2.1, de buena salud ×0.4
- "CRT >3s" → aumenta probabilidad de mala perfusión ×4.5
- "HR >100 lpm sostenida" → aumenta probabilidad de compensación ×3.0
- "Reflejo pupilar lento" → aumenta probabilidad de tono autonómico alterado ×2.5
- "Voz con jitter alto" → aumenta probabilidad de estrés ×2.0

La prevalencia previa viene del **historial del usuario** (su propia línea base longitudinal) + la población. Cada hallazgo nuevo actualiza el posterior. El resultado no es un número mágico — es **la conclusión que toda la evidencia sostiene**, con la posibilidad de decir "no hay suficiente evidencia" honestamente.

### La capa de patrones: de signos a cuadros clínicos

El nivel más alto no son signos vitales — son **patrones**. La medicina diagnostica enfermedades por constelaciones:

- **Anemia**: palidez + CRT lento + FC compensatoria alta + RR alta + debilidad referida + colorimetría alterada
- **Infección**: fiebre (colorimetría+temp estimada) + taquipnea + taquicardia + postración
- **Deshidratación**: palidez + mucosas secas + CRT muy lento + hipotensión ortostática + voz débil
- **Ansiedad/estrés agudo**: HR alta + HRV baja + pupila dilatada + voz con jitter + RR irregular
- **Problema cardiovascular**: PA elevada + rigidez alta + morfología de onda alterada + HRV baja

El sistema no diagnostica — **reconoce patrones** y los presenta como "hallazgos compatibles con X, descartados Y, indeterminados Z". Eso es lo que hace un clínico: no dice "tienes anemia" sin análisis, pero sí "este cuadro es compatible con anemia, falta confirmar".

## El producto: el Compendio Vital

La salida no es una pantalla de números — es un **informe diagnóstico legible**:

```text
═══ COMPENDIO VITAL — sesión 2026-12-05 14:32 ═══

ESTADO GENERAL: Estable, signos de compensación cardiovascular leve.

FRECUENCIA CARDÍACA: ~78 lpm (confianza alta)
  De dónde sale: el latido óptico coincide con el mecánico (IMU) y
  el sonoro (micrófono) — tres relojes independientes marcan el
  mismo ritmo. La variabilidad es baja para el contexto (posible
  tensión o posición). La frecuencia es un poco alta para reposo
  pero coherente con la edad y el estado.

OXÍGENO: ~97% (confianza media-alta)
  De dónde sale: el canal rojo muestra la firma típica de HbO₂ alta,
  el verde confirma, la piel del lecho ungueal es rosada (no pálida
  ni cianótica), el relleno capilar es rápido (1.1s), y el sistema
  está en reposo. No hay hallazgos contradictorios.

RESPIRACIÓN: ~14 rpm (confianza alta)
  De dónde sale: la amplitud PPG modula a 14 ciclos/min, la RSA
  en la variabilidad cardíaca confirma el mismo ritmo, y el patrón
  es regular. La respiración es un poco rápida para reposo pero
  dentro de lo normal.

PRESIÓN ARTERIAL: tendencia elevada ~135/88 (confianza media)
  De dónde sale: la rigidez arterial estimada es alta (PWV digital
  6.8 m/s), la morfología de onda es pezuñada, el relleno capilar
  es algo lento, y hay coherencia con la frecuencia cardíaca.
  La calibración con brazalete hace 12 días — la tendencia es
  confiable, el valor absoluto menos.

TONO AUTONÓMICO: equilibrado con leve activación simpática
  De dónde sale: la pupila responde normal al estímulo de luz,
  la variabilidad cardíaca tiene componente respiratorio presente
  pero modesto, y la voz no muestra marcadores de estrés agudo.

HALLAZGOS CLÍNICOS COMPATIBLES:
  • Cuadro cardiovascular con rigidez elevada — considerar
    monitoreo de presión arterial
  • Leve activación simpática — posible tensión situacional
  • Sin signos de anemia, hipoxia ni deshidratación

LO QUE FALTA PARA ESTAR SEGURO:
  • Calibración de presión con brazalete (hace 12 días)
  • Confirmación de SpO₂ con oxímetro de referencia
  • Evaluación de arritmias con más tiempo de registro
```

Esto es lo que pediste: **cada número con sus argumentos, la suma de probabilidades como evidencia, y la posibilidad de decir "esto es compatible con X" sin diagnosticar**.

## Por qué esto sobrevive al escrutinio (y la ortodoxia no)

1. **No depende de un solo sensor preciso** — depende de la convergencia. Si un canal falla, los otros seis lo cubren o lo delatan.
2. **Cada hallazgo es auditable** — se puede ver qué observación física produjo cada ajuste de probabilidad.
3. **La contradicción es información** — si el número dice "normal" pero los hallazgos clínicos son raros, el sistema sospecha. La ortodoxia no puede hacer eso porque solo tiene el número.
4. **La tradición milenaria se operacionaliza** — las cualidades del pulso que los médicos de pulso leen a dedo se miden con física real. No es brujería: es semiología.
5. **El diagnóstico es honesto** — "compatible con X" en vez de "tienes X". La incertidumbre se declara, no se esconde.
6. **Aprende del usuario** — la línea base longitudinal convierte cada sesión en contexto del diagnóstico siguiente.

## Lo que NO es (para que nadie lo confunda)

- No es diagnóstico médico — es **estimación con razonamiento diagnóstico**.
- No reemplaza al clínico — es la herramienta que le da al usuario (y al clínico) el panorama completo con argumentos.
- No promete lo que la física no da — pero tampoco se rinde antes de usar TODO lo que el teléfono puede sentir.

## Plan de implementación (etapas, no porcentajes)

### Etapa 1 — La espina dorsal del razonamiento

- Modelo de datos: cada hallazgo = {tipo, valor, likelihood_ratio, fuente, confianza}
- Motor bayesiano: prior del usuario → actualización por hallazgo → posterior
- Los 3 canales actuales (óptico, mecánico, acústico) como primeros hallazgos
- Salida: valor + narrativa de argumentos

### Etapa 2 — Los hallazgos clínicos

- Colorimetría (display calibrado): palidez, ictericia, cianosis
- CRT (relleno capilar): prueba de 10 s
- PLR (reflejo pupilar): test autonómico de 5 s
- Auscultación: modo teléfono-en-pecho
- Voz: biomarcadores de estrés

### Etapa 3 — Los patrones

- Reconocimiento de cuadros clínicos (anemia, deshidratación, estrés, cardiovascular)
- Línea base longitudinal del usuario
- Compendio longitudinal: evolución entre sesiones

### Etapa 4 — La convergencia profunda

- PTT/PWV + sonoelastografía → PA como diagnóstico completo
- Sonar torácico + GCG → respiración de precisión
- UWB/ultrasonic fingerprint donde exista
- Autocalibración espectral → SpO₂ por física, no por ratio

---

**La confianza**: este enfoque no promete que el teléfono reemplace al oxímetro o al tensiómetro — promete que **la suma de toda la evidencia disponible produce una estimación más robusta, mejor explicada y más honesta que cualquier fórmula aislada**. Y eso ya es más de lo que la ortodoxia ha logrado con décadas de papers.
