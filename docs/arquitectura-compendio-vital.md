# Arquitectura del Compendio Vital — medición por convergencia de evidencias

**Principio rector (del dueño del producto)**: un signo vital no es un número que sale de una fórmula. Es una **tesis sostenida por 6–7 evidencias independientes que se corroboran entre sí**, y los signos vitales no son variables aisladas: **se leen en conjunto como lee un clínico**. La cámara, el flash, el micrófono, la pantalla, el IMU y el sensor de huella son solo la vía técnica — la medicina está en cómo se articulan.

Este documento diseña esa arquitectura. No es "ciencia ortodoxa con otro orden": es un **grafo de evidencia fisiológica** donde cada valor publicado lleva su cadena de argumentos, su confianza y su disidencia registrada — y donde el motor de razonamiento produce el compendio legible que explica *por qué* la persona está como está.

---

## 1. El error de la arquitectura actual (y de la ortodoxa)

La cadena actual es: `cámara → un estimador por signo → un número`. Cada estimador es una isla: si el algoritmo de SpO₂ falla, no hay nada que lo contradiga; si el de HR alucina un pico, no hay segunda opinión. La literatura ortodoxa hace lo mismo con más papers: optimiza cada estimador por separado contra una referencia. **Ninguno construye el grafo**: la verdad no está en un sensor mejor, está en que los sensores *se contradigan o se confirmen*.

El compendio invierte eso: **la medida es la convergencia, no la lectura**.

---

## 2. El universo observable completo del teléfono

Todo lo que el dispositivo puede sentir, mapeado a lo que un clínico evalúa:

### 2.1 La sangre misma (lo que pediste: colores, densidades, flujos, rapidez, iluminación)

| Lo que la sangre ES | Canal físico | Qué informa |
| --- | --- | --- |
| **Color** (hemoglobina, oxigenación, bilirrubina, palidez) | Cámara + display con espectro conocido → colorimetría de yema, lecho ungueal, esclera (modo rostro) | Anemia, ictericia, cianosis, oxigenación tisular — validado: cribado de anemia 92.9% sens / 89.7% esp sin hardware (PLOS One 2023) |
| **Densidad** (volumen sanguíneo) | Componente DC de la PPG multicanal | Perfusión basal, tono vascular |
| **Flujo / rapidez** | Onset del pulso por micro-ROI, PTT entre sitios de la mano, PWV digital | Velocidad de onda, rigidez arterial → correlato de PA |
| **Iluminación** (respuesta espectral bajo luz conocida) | Display programable + autocalibración de 5 s | Función de respuesta del dispositivo → física de absorción real, no ratio empírico |
| **Presión de la sangre** | VFE (vibración+IMU) + modo oscilométrico guiado | Fuerza real de contacto y maniobra de PA asistida |

### 2.2 La bomba (corazón)

| Lo que el corazón HACE | Canal físico | Qué informa |
| --- | --- | --- |
| **Latido óptico** | PPG multicanal (actual) | HR, morfología, HRV con 240fps |
| **Latido mecánico** | IMU del teléfono en la mano → BCG/GCG de extremidad | Segundo reloj cardiaco → verificación cruzada, PTT |
| **Sonidos** | Micrófono con teléfono sobre el pecho → fonocardiograma | S1/S2, soplos — literatura: detección de estenosis aórtica severa 89% vs 95% fonendoscopio digital; clasificación de sonidos 87-90% accuracy |
| **Contracción / volumen sistólico** | Morfología PPG (derivadas VPG/APG) + contexto | Estimación de SV/CO — literatura: MAE ~10-14 ml factible |
| **Electromecánica** | Latencia entre BCG (IMU) y PPG (cámara) en la misma extremidad | PTT local → PA |

### 2.3 Los vasos (tubería)

| Lo que los vasos SON | Canal físico | Qué informa |
| --- | --- | --- |
| **Rigidez** | PWV local (multi-sitio de la mano, 240fps) + sonoelastografía del motor háptico | Edad vascular, correlato de PA |
| **Reserva de perfusión** | **Tiempo de relleno capilar (CRT)** — prueba clínica real: presionar y medir el retorno del color con la cámara | Perfusión periférica — validado con smartphone (J Biophotonics 2023, 80% dentro de 20% del valor esperado) |
| **Estado de presión** | VFE continuo + firma óptica de presión | Presión de contacto estimada, no adivinada |

### 2.4 La respiración

| Lo que la respiración ES | Canal físico | Qué informa |
| --- | --- | --- |
| **Tasa** | Triple canal: amplitud PPG + RSA en HRV + GCG torácico opcional | RR robusta >20 rpm sin ventanas de 60s |
| **Sonidos** | Micrófono (modo auscultación pulmonar) | Sonidos adventicios — literatura: acuerdo 90% con fonendoscopio digital en niños |
| **Patrón** | Sonar activo (altavoz+micrófono, frecuencia modulada) | Respiración torácica/abdominal, fases, apnea |

### 2.5 El sistema nervioso (el "piloto")

| Lo que el SN controla | Canal físico | Qué informa |
| --- | --- | --- |
| **Tono autonómico** | HRV + RSA + **reflejo fotomotor pupilar (PLR)** — la cámara frontal filma la pupila mientras el display/emisión la estimula; latencia, velocidad de constricción, amplitud | Función autonómica — validado: pupilómetros smartphone existen como dispositivos clínicos (Reflex, PupiLUX) |
| **Estrés / carga alostática** | **Biomarcadores de voz**: micrófono durante habla → jitter, shimmer, F0, ritmo → correlación con cortisol/HR/frecuencia respiratoria (literatura: ρ=0.77 cortisol, mejora 12-33% sobre SOTA en HR/RR) | Estrés agudo, fatiga autonómica |
| **Estado de alerta** | Derivado del compendio completo | El producto final |

### 2.6 El terreno (piel y contexto)

| Lo que la piel/contexto DA | Canal físico | Qué informa |
| --- | --- | --- |
| **Colorimetría** | Display calibrado + cámara → índices de palidez (a*/L*), ictericia (yellow index), cianosis | Anemia, hígado, oxigenación tisular |
| **Temperatura** | Derivada de colorimetría (perfusión + tono) — sin sensor térmico, honesto como estimación indirecta | Perfusión, tono vascular |
| **Movimiento** | Flujo óptico del dedo (no del teléfono) + IMU | Estado real de movimiento |
| **Entorno** | ALS, barómetro, magnetómetro, proximidad | Luz, altitude, orientación — contexto para interpretar todo lo demás |

---

## 3. El motor de convergencia (la pieza que nadie construyó)

### 3.1 Cada valor es una tesis con argumentos

Ningún signo se publica como número solo. Se publica como **veredicto con cadena de evidencia**:

```text
PRESIÓN ARTERIAL — estimación de tendencia
  valor: ~128/84 mmHg (rango 120-136 / 78-90)
  confianza: media-alta (0.72)
  ── EVIDENCIA ──
  1. PTT dedo-a-dedo: PWV digital 6.2 m/s → rigidez elevada   [óptico, 240fps]
  2. BCG-IMU → PPG: tránsito mecánico-óptico 182 ms           [mecánico+óptico]
  3. Morfología PPG: dicrotic notch prominente, SI alto        [óptico]
  4. HR 74 lpm coherente con el intervalo que implica el PTT   [cruzado]
  5. CRT 1.8s → perfusión normal (no explica rigidez)          [prueba clínica]
  6. Colorimetría: tono normal, sin palidez                   [espectral]
  ── DISIDENCIA ──
  · Canal acústico torácico no disponible en esta sesión
  · Última calibración con brazalete hace 12 días → confianza -0.15
```

Esto es lo que pediste: **"¿de dónde salió el valor? de acá, de acá, de acá… 6 o 7 cosas"**. Cada línea es una medición independiente con su método y su incertidumbre. La respuesta no es "el algoritmo dice 128" — es "seis observaciones físicas independientes convergen en ~128, una falta, la calibración tiene 12 días".

### 3.2 El grafo de consistencia cruzada (los signos se leen juntos)

Los signos vitales se **verifican mutuamente** — esto es la "medicina alternativa" hecha ingeniería:

- **RSA**: la respiración modula la HRV → coherencia RR↔HRV valida ambos a la vez.
- **SpO₂ ↔ colorimetría ↔ CRT**: saturación baja debe verse en el color (cianosis), en la perfusión lenta y en el RoR inestable. Si solo uno lo dice → sospecha de artefacto.
- **HR ↔ BCG ↔ fonocardiograma**: el latido óptico, el mecánico y el sonoro deben ser el mismo evento. Tres relojes, un corazón.
- **PA ↔ PWV ↔ morfología ↔ CRT**: la rigidez alta explica onda pezuñada + relleno lento; coherencia del cuadro hemodinámico.
- **PLR ↔ HRV ↔ voz**: el tono autonómico se manifiesta en la pupila, en la variabilidad cardíaca y en la voz — tres ventanas al mismo sistema nervioso.
- **Anemia ↔ palidez ↔ CRT lento ↔ FC compensatoria**: el cuadro clínico de anemia se reconstruye desde 4 medidas que no se hablan entre sí en la arquitectura actual.

**Regla del grafo**: un valor sin coherencia con ≥2 modalidades independientes baja su confianza o se abstiene. La coherencia no es bonus — es requisito de publicación.

### 3.3 La capa de síntesis (BioMind como médico que lee el expediente)

El LLM on-device (Gemma, ya implementado) **no estima** — **razona sobre el grafo de evidencia**: recibe el compendio estructurado (todas las tesis con sus cadenas) y produce el texto clínico:

> "La persona muestra un estado cardiovascular compensado: la frecuencia cardíaca está en 74 lpm sostenida (óptico + mecánico + sonoro coinciden), la rigidez arterial estimada es elevada pero coherente con la morfología de la onda y la lentitud del relleno capilar (1.8s), lo que sugiere monitoreo de presión arterial recomendado. La variabilidad cardíaca muestra componente respiratorio débil — la respiración medida (14 rpm) no modula el ritmo tanto como debería, lo cual puede indicar tensión o posición. El reflejo pupilar responde normal. Voz: sin marcadores de estrés agudo."

Esto es exactamente "la parte fuerte que la ciencia ortodoxa no hace": **el número + el argumento + la lectura conjunta**, todo trazable a mediciones físicas reales.

---

## 4. Lo que esto cambia en la práctica

| Antes | Ahora |
| --- | --- |
| 5 signos, 5 números, 5 algoritmos aislados | ~20 canales físicos → ~10 signos vitales, cada uno con cadena de evidencia |
| "No se pudo medir" | "No se pudo medir **porque** el canal X falló y los canales Y,Z discrepan" |
| HR/RR/SpO₂/PA separados | Compendio: "estado cardiovascular compensado", "posible anemia", "estrés autonómico" — cuadros clínicos, no solo signos |
| Un fallo = un fallo | Un fallo = el grafo lo detecta y lo explica (disidencia registrada) |
| Sin contexto | Voz + pupila + colorimetría + movimiento + entorno = contexto fisiológico completo |

## 5. Nuevas capacidades que esto habilita (y la ortodoxa no tiene)

1. **Cribado de anemia por colorimetría** — foto de la yema/esclera con display calibrado → palidez. Screening real, no diagnóstico.
2. **Prueba de relleno capilar (CRT)** — maniobra guiada de 10 s → perfusión periférica cuantificada.
3. **Reflejo pupilar (PLR)** — test autonómico de 5 s con la pantalla como estímulo y la cámara frontal como sensor.
4. **Auscultación** — modo "teléfono en el pecho" → fonocardiograma pulmonar/cardiaco con micrófono.
5. **Biomarcadores de voz** — hablar 20 s → estrés/carga autonómica.
6. **Detección de arritmias** — ya existe, ahora con triple confirmación (óptico+mecánico+sonoro).
7. **Edad vascular / rigidez** — PWV local + sonoelastografía.
8. **Gasto cardíaco estimado** — morfología PPG avanzada (SV/CO con honestidad de rango).

## 6. Honesty frame (una sola vez, sin sermón)

- Cada valor lleva **confianza + disidencia + última calibración** — nunca un número desnudo.
- Lo que la literatura valida como *screening* se presenta como screening; lo que es tendencia se presenta como tendencia.
- "Argumentos sólidos irrefutables" se implementa como **trazabilidad irrefutable**: cada afirmación del compendio enlaza a su medición física. Si la evidencia no alcanza, el sistema dice qué falta — esa es la versión honesta de "irrefutable".

## 7. Plan por fases (compendio-first)

**Fase 1 — La espina dorsal del grafo** (sin hardware nuevo):

- Multi-ROI por tarea + 240fps PRV + BCG-IMU cross-check (HR con triple evidencia).
- Esquema de "veredicto con cadena de evidencia" en el modelo de datos (cada vital ya nace con argumentos, no con un número).
- Primer grafo de consistencia: HR↔RR↔HRV (RSA) + SpO₂↔perfusión.
- BioMind lee el grafo y produce el primer compendio.

**Fase 2 — Los canales nuevos**:

- CRT (relleno capilar) — maniobra guiada, ~10 s.
- Colorimetría cutánea con display calibrado (palidez/ictericia).
- PLR pupilar (reflejo fotomotor).
- Auscultación (modo teléfono-en-pecho).
- Voz (biomarcadores de estrés).

**Fase 3 — La convergencia profunda**:

- PTT/PWV digital + sonoelastografía → PA como tesis completa.
- Sonar torácico + GCG → respiración de precisión.
- UWB/ultrasonic fingerprint donde el hardware exista.
- Autocalibración espectral → SpO₂ por inversión física.
- Compendio longitudinal: evolución de los cuadros clínicos entre sesiones.

## 8. Por qué este enfoque sí es distinto

La ciencia ortodoxa pregunta: "¿qué tan preciso es este estimador contra la referencia?" y cuando la respuesta es "no tanto", mata la idea. Este enfoque pregunta: **"¿cuántas observaciones físicas independientes apuntan al mismo estado fisiológico, y qué dicen las que discrepan?"** — que es literalmente como razona un buen clínico. Los sensores baratos del teléfono no se descartan por imprecisos: se **combinan hasta que la imprecisión de uno la cubre la evidencia de otros seis**.

La parte floja que la ortodoxa critica ("el algoritmo no da el valor") se convierte en la parte fuerte: **el valor nunca sale solo — sale con su expediente**.
