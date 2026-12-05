# De dónde sale cada cosa — fuentes, mecanismos y derivaciones

Este documento muestra el trabajo real: qué páginas/papers se estudiaron, qué conclusión se extrajo de cada una, y cómo esa conclusión se convierte en un mecanismo concreto del sistema. Nada de esto repite lo que el usuario describió — son derivaciones técnicas nuevas.

---

## 1. La física de la penetración luminosa — QUÉ VE REALMENTE CADA CANAL

**Fuente**: Nature Scientific Reports 2018 (s41598-018-26068-2) + Biomedical Optics Express 2016 (boe.7.004718) + Nature Biomedical Engineering 2023 (s41551-023-01098-y).

**Conclusión de la literatura**:

- Verde (~525 nm): penetración **0.3–0.9 mm** → solo llega al plexo vascular subepidérmico y arteriolas dérmicas.
- Rojo (~660–700 nm): penetración ~1–2.3 mm → alcanza dermis profunda y hipodermis.
- IR/NIR (~800–840 nm): penetración ~1.5–2.5 mm → llega a grandes vasos.
- El paper de multispectral sincronizado (Nat BME 2023) usó **6 longitudes de onda a 100 Hz** y demostró que cada λ integra contribuciones de profundidades características distintas — es decir, **cada canal de color del teléfono está mirando un "piso" vascular diferente**.
- La compresión del dedo reduce el ratio verde/rojo **×4** (Sci Rep 2018) — la presión no es ruido: **cambia qué piso vascular está viendo cada canal**.

**Derivación propia — el "tomógrafo de 3 pisos"**:
El flash blanco del teléfono no es "una luz" — es un **tomógrafo de tres pisos**: el canal verde ve el plexo dérmico (capilares superficiales), el rojo ve la dermis profunda, y el sensor completo es sensible a NIR donde el flash también emite. La app actual promedia esto en un solo número. La versión nueva:

- **No promediar los canales** — tratarlos como 3 sensores de profundidad distinta.
- La **divergencia entre pisos** es un hallazgo diagnóstico: si el verde dice "mucho pulso" pero el rojo dice "poco", el problema está en el piso profundo (vasoconstricción, presión excesiva) — no en "la señal".
- La presión de contacto se estima **por la firma de la compresión en el espacio λ**: la compresión superficial (presión leve) colapsa primero el verde; la compresión profunda (presión fuerte) colapsa también el rojo. El patrón de colapso por canal **mide la presión** — la física ya lo demostró (×4 en GoR), nadie lo usó como sensor de fuerza.

## 2. El pulso como semiología — operacionalizar la tradición milenaria

**Fuentes**: PMC5481710 (fiabilidad ayurveda, κ=0.963 intra-evaluador), PMC3057659 (algoritmo flotante/hundido, 72% concordancia con médicos), PMC3171770 (ANN TCM→hipertensión, ~80% accuracy), IEEE Access 2021 (GCG smartphone).

**Conclusión**: las tradiciones de pulso (ayurveda *nadi pariksha*, MTC *cun/guan/chi*) describen cualidades — profundidad, fuerza, ritmo, amplitud, suavidad, rigidez, velocidad de subida — que **los clínicos expertos sí distinguen a dedo** y que tienen fiabilidad medible cuando se operacionalizan.

**Derivación propia — el "dedo entrenado digital"**:
Cada cualidad tradicional tiene un correlato físico exacto en la PPG:

| Cualidad tradicional | Señal física | Cómo se mide |
| --- | --- | --- |
| Flotante vs hundido | Ratio AC/DC + profundidad de penetración | Verde (superficial) vs rojo (profundo): pulso "flotante" = verde domina; "hundido" = rojo domina |
| Fuerza | Área bajo la curva sistólica | Integral de la onda |
| Suavidad | Rugosidad, armónicos | Energía en armónicos >3 / fundamental |
| Rigidez | Stiffness index, pendiente de subida | Tiempo de subida 10-90% |
| Velocidad | dP/dt máximo | Derivada primera máxima |
| Ancho | Duración sistólica/diastólica | Ancho a mitad de altura |
| Ritmo | Intervalos RR | Peak detection |

Esto **no es brujería**: es semiología del pulso que la medicina moderna también usa (análisis de forma de onda). La tradición aporta el *vocabulario clínico* (qué cualidades importan); la física aporta la *medición*. El sistema reporta ambas: "pulso de fuerza media, rigidez elevada, flotante superficial" — el lenguaje que un médico de pulso entendería.

## 3. El diagnóstico como convergencia — la matemática que ya existe

**Fuentes**: JAMA Users' Guides (razonamiento diagnóstico probabilístico), AHRQ Issue Brief (probabilistic thinking), CEUR-WS 4083 (DAISY rule-based → Bayesian networks), PMC3427763 (Bayes + examen físico).

**Conclusión**: el razonamiento diagnóstico médico **es** bayesiano — cada hallazgo ajusta la probabilidad vía likelihood ratio. Los sistemas de decisión clínica (DAISY) ya traducen reglas a redes bayesianas con ~200 patologías.

**Derivación propia — la "ficha del paciente" como red bayesiana**:
En vez de "HR = 78, SpO₂ = 97", el sistema mantiene un **vector de estados fisiológicos** (homeostasis, compensación, reserva) donde cada observación actualiza la creencia:

- "Piel pálida" → evidencia a favor de anemia/hipovolemia
- "CRT 2.8s" → evidencia de mala perfusión periférica
- "HR 95 + RR 18" → evidencia de compensación
- "Pulso hundido" → evidencia de vasoconstricción
- "Reflejo pupilar normal" → evidencia de tono autonómico OK
- "Voz estable" → evidencia de no-estrés agudo

El **posterior** no es un número — es el estado del paciente. El signo vital (HR, SpO₂) se deriva del estado, no al revés. Esto es exactamente cómo el médico piensa: primero el cuadro, después los números que lo confirman.

## 4. Lo que el teléfono tiene y la medicina ya usa

**Fuentes**: PMC7380897 (diagnóstico de lengua por smartphone, fiabilidad evaluada), doi:10.1016/j.cmpb.2017.12.029 (ATDS smartphone), PMC12391761 (pupilos smartphone), J Biophotonics 2023 (CRT smartphone), HICSS 2025 (auscultación smartphone 89%), Frontiers 2021 (voz→cortisol ρ=0.77).

**Conclusión**: cada "canal nuevo" que propuse **ya tiene validación parcial en literatura** — no es ciencia ficción:

- **Lengua**: diagnóstico TCM por smartphone ya tiene sistemas automáticos (97% accuracy en control de calidad de imagen). La lengua es un indicador de salud en TCM (humedad, color, capa) — medible con cámara frontal.
- **Pupila**: pupilómetros smartphone existen como dispositivos clínicos (Reflex, PupiLUX) — el reflejo fotomotor es un test autonómico real.
- **Relleno capilar**: método smartphone validado (80% dentro de 20% del valor).
- **Auscultación**: 89% detección de estenosis aórtica, 87-90% clasificación de sonidos cardíacos.
- **Voz**: correlación ρ=0.77 con cortisol, mejora 12-33% en predicción de HR/RR.

**Derivación propia — la "consulta completa" del teléfono**:
El teléfono puede hacer lo que un médico hace en una consulta de 5 minutos:

1. **Mira** (cámara): color de piel, lengua, ojos, expresión
2. **Palpa** (dedo en cámara): pulso, relleno capilar, temperatura estimada
3. **Escucha** (micrófono): corazón, pulmones, voz
4. **Pregunta** (la app): síntomas, contexto, historia
5. **Mide** (sensores): todo lo anterior cuantificado

La diferencia: el médico usa experiencia; el sistema usa **el grafo de evidencia + el historial longitudinal del usuario**.

## 5. El plan integral — cómo se aplica TODO junto

```text
ENTRADA (todo lo que el teléfono puede capturar):
  ├── Cámara trasera + flash: PPG multicanal (3 pisos vasculares)
  ├── Cámara frontal + display: rostro, lengua, pupila, colorimetría
  ├── Micrófono: corazón, pulmones, voz
  ├── IMU: BCG/GCG, movimiento, postura
  ├── Altavoz+mic: sonar torácico
  ├── Motor háptico+IMU: fuerza de contacto (VFE)
  ├── Display programable: espectro, patrones, estímulo pupilar
  ├── UWB/huella ultrasónica (si existe): radar, onda mecánica
  └── Historial: línea base del usuario, calibraciones previas

PROCESAMIENTO (el motor de síntesis):
  ├── Capa 1 — Hallazgos: cada canal produce observaciones
  │     (pulso flotante, piel pálida, CRT lento, pupila normal...)
  ├── Capa 2 — Red bayesiana: cada hallazgo actualiza el estado
  │     fisiológico (homeostasis/compensación/reserva)
  ├── Capa 3 — Signos vitales: derivados del estado, no aislados
  │     (HR del estado cardíaco, SpO₂ del estado de oxigenación...)
  ├── Capa 4 — Patrones: constelaciones de hallazgos → cuadros
  │     clínicos compatibles (anemia, deshidratación, estrés...)
  └── Capa 5 — Compendio: narrativa + valores + confianza + qué falta

SALIDA:
  ├── Valores (HR, SpO₂, RR, PA...) — cada uno con su cadena
  ├── Estado fisiológico general (estable/compensado/decompensado)
  ├── Patrones clínicos compatibles (con nivel de evidencia)
  ├── Recomendaciones (qué medir, cuándo, con qué referencia)
  └── Línea base longitudinal (evolución entre sesiones)
```

## 6. La confianza — por qué esto puede funcionar

No es una promesa — es una **convergencia de evidencias ya validadas por separado**:

- La física de penetración por λ está medida (Nature, BOE)
- La presión como fenómeno multi-λ está medida (×4 en GoR)
- La semiología del pulso tiene fiabilidad documentada (κ=0.96)
- El razonamiento bayesiano es la base de la medicina diagnóstica
- Cada canal nuevo tiene validación parcial en literatura
- La combinación nunca se hizo — pero cada pieza sí

**Lo que hace que funcione**: no depende de que UN sensor sea perfecto — depende de que MUCHOS sensores imperfectos se contradigan o se confirmen. La imprecisión de uno la cubre la evidencia de los otros. Es exactamente por eso que la medicina funciona sin sensores perfectos.

**Lo que NO promete**: diagnóstico médico, reemplazo del clínico, ni valores "exactos" — promete **estimaciones más robustas, mejor explicadas y con más honestidad que cualquier fórmula aislada**, que es lo que la ortodoxia no logró en décadas.
