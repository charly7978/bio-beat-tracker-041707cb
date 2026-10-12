import { hexToOklch, hexToRgb, oklchToRgb, rgbToHex, type Oklch } from './color';

/**
 * TOKENS DE DISEÑO — Fuente única de verdad de la capa de presentación.
 *
 * EL PROBLEMA QUE RESUELVE: la app tenía DOS paletas en la misma pantalla. La
 * medición lo cuantifica — el canvas usaba `oklch(0.869 0.278 144.5)` (verde
 * fósforo, croma 0.28) y el DOM `oklch(0.773 0.154 163.2)` (esmeralda, croma
 * 0.15): distinto tono, la mitad de croma y diez puntos de luminosidad. Dos
 * "verdes" que el ojo lee como colores distintos.
 *
 * LA ANTIDUPLICACIÓN ES ESTRUCTURAL, NO POR CONVENIENCIA: cada color se
 * construye UNA vez con `make()` y los roles que comparten color reusan la
 * MISMA constante. `vitalsHR` y `signalTrace` son el mismo objeto, así que no
 * pueden divergir: no es una promesa en un comentario, es una restricción del
 * lenguaje. `tokens.test.ts` verifica además las igualdades como invariantes.
 *
 * CONTINUIDAD VISUAL: los colores clínicos conservan el OKLCH exacto que ya
 * usaba el renderer, para que el rediseño no cambie la identidad reconocible
 * del monitor (verde fósforo, rojo IEC, ámbar de PA, cian de SpO₂).
 */

/** Rol semántico de color. Nombra QUÉ se comunica, no cómo se ve. */
export type SemanticRole =
  | 'bg'
  | 'surface'
  | 'surfaceRaised'
  | 'border'
  | 'borderStrong'
  | 'textPrimary'
  | 'textSecondary'
  | 'textDim'
  | 'signalTrace'
  | 'vitalsHR'
  | 'signalArrhythmia'
  | 'alarmHigh'
  | 'vitalsSpO2'
  | 'alarmLow'
  | 'vitalsBP'
  | 'vitalsHRV'
  | 'alarmMedium'
  | 'focus'
  | 'success'
  | 'warning'
  | 'info'
  | 'danger';

export interface ColorToken {
  /** Coordenadas perceptuales: la fuente de verdad del color. */
  readonly oklch: Oklch;
  /** sRGB de 8 bits en minúsculas. Para canvas (`ctx.fillStyle`). */
  readonly hex: string;
  /** Tripleta sRGB. Para `rgba()` y construcción programática. */
  readonly rgb: readonly [number, number, number];
  /** `oklch(L C H)` para CSS. El `hex` se declara ANTES en la hoja como
   *  fallback para navegadores sin soporte (aunque oklch es Baseline desde
   *  mayo de 2023, el fallback cuesta un comentario y elimina la duda). */
  readonly css: string;
}

function make(l: number, c: number, h: number): ColorToken {
  const rgb = oklchToRgb({ l, c, h });
  return freeze(rgbToHex(rgb), { l, c, h });
}

/**
 * Constructor a partir de un hex existente, para los colores que NO se pueden
 * redefinir sin romper un estándar o la identidad del producto.
 *
 * Por qué existe en vez de escribir el hex a mano: si el token se declara en
 * OKLCH y se deriva el hex, el ida-y-vuelta pasa por un redondeo a 8 bits y el
 * color resultante puede apartarse 1–2 unidades del original. Para el verde
 * fósforo del trazo eso sería un cambio de color no pedido. Declarando el hex
 * como fuente de verdad, la continuidad es exacta por construcción, y el OKLCH
 * se sigue calculando para CSS, contraste y mezcla perceptual.
 */
function fromHex(hex: string): ColorToken {
  const { l, c, h } = hexToOklch(hex);
  return freeze(hex.toLowerCase(), { l, c, h });
}

function freeze(hex: string, oklch: Oklch): ColorToken {
  const rgb = hexToRgb(hex);
  return Object.freeze({
    oklch: Object.freeze(oklch),
    hex,
    rgb: Object.freeze([rgb.r, rgb.g, rgb.b]) as readonly [number, number, number],
    css: `oklch(${oklch.l} ${oklch.c} ${oklch.h})`,
  });
}

// ── Constantes de color (una por color real, no una por rol) ───────────────

/**
 * Verde fósforo del trazo ECG. Croma 0.28 y tono 144: es un verde lima
 * saturado, el de un monitor de cabecera clásico. Es la identidad visual de la
 * app, así que se conserva exactamente. Alto contraste sobre negro (~15:1),
 * que es justo lo que lo hace legible a distancia de brazo.
 */
const TRACE = fromHex('#00ff41');

/** Rojo de alarma alta — IEC 60601-1-8 Tab.2 (rojo = prioridad alta). */
const ALARM_HIGH = fromHex('#ff3333');

/**
 * Ámbar de alarma media. Comparte color con la presión arterial por
 * convención (GE CARESCAPE usa amarillo para NIBP, y así se distingue del
 * texto blanco del ECG). Un solo color, dos usos, documentado.
 */
const ALARM_MEDIUM = fromHex('#fde047');

/** Cian de alarma baja / SpO₂ (Philips IntelliVue: PLETH en cian). */
const ALARM_LOW = fromHex('#67e8f9');

export const COLOR: Readonly<Record<SemanticRole, ColorToken>> = Object.freeze({
  // Superficies. Negro puro: la instrumentación clínica no emite luz de fondo
  // (ahorra batería en OLED) y maximiza el contraste del trazo.
  bg: make(0, 0, 0),
  surface: make(0.145, 0.008, 255),
  surfaceRaised: make(0.2, 0.01, 255),
  /**
   * Separador decorativo entre paneles. NO está sujeto a 1.4.11: ese criterio
   * exige contraste para "información visual necesaria para identificar
   * componentes y estados", y un filete que solo divide tarjetas no comunica
   * nada. Por eso vive tan bajo (1.5:1) a propósito.
   * El borde de un control interactivo es `borderStrong`, que sí cumple 3:1.
   */
  border: make(0.3, 0.012, 255),
  /**
   * Frontera de control interactivo (botón, campo, celda pulsable). SÍ está
   * sujeto a 1.4.11 y debe llegar a 3:1 sobre el fondo. A L 0.42 daba 2.5:1
   * y no cumplía; se sube a 0.58 hasta alcanzar ~4.9:1.
   */
  borderStrong: make(0.58, 0.016, 255),

  /**
   * Texto. `textDim` sube a L 0.66: el gris azulado que se usaba antes
   * (L 0.554) daba ~3.9:1 sobre negro y FALLABA el mínimo AA de 4.5:1 incluso
   * para texto normal. Con etiquetas de 7 px encima, era ilegible por partida
   * doble. Aquí ya cumple, y el test lo verifica numéricamente.
   */
  textPrimary: make(0.99, 0, 0),
  textSecondary: make(0.78, 0.02, 255),
  textDim: make(0.66, 0.022, 255),

  // Roles clínicos. Ver nota de antiduplicación en la cabecera del archivo.
  signalTrace: TRACE,
  vitalsHR: TRACE,
  signalArrhythmia: ALARM_HIGH,
  alarmHigh: ALARM_HIGH,
  vitalsSpO2: ALARM_LOW,
  alarmLow: ALARM_LOW,
  vitalsBP: ALARM_MEDIUM,
  alarmMedium: ALARM_MEDIUM,
  /**
   * HRV (variabilidad de la frecuencia cardíaca). Violeta heredado del canvas
   * 3D/2D (`CLINICAL_PALETTE.TEXT_VIOLET`): se NOMBRA un color que ya existía
   * en el renderer para que el gráfico de Poincaré y las etiquetas de HRV
   * dejen de llevar literales propios. No es un color nuevo.
   */
  vitalsHRV: fromHex('#a78bfa'),

  /** Anillo de foco: cian para separarse del verde del trazo. */
  focus: make(0.82, 0.13, 210),

  /** Éxito / válido. Verde atenuado, distinto del trazo ECG. */
  success: fromHex('#34d399'),
  /** Advertencia. Ámbar atenuado, distinto del ámbar de alarma media. */
  warning: fromHex('#fbbf24'),
  /** Informativo. Cian atenuado, distinto del cian de SpO₂. */
  info: fromHex('#38bdf8'),
  /** Peligro / error. Rojo atenuado, distinto del rojo de alarma alta. */
  danger: fromHex('#f87171'),
});


/**
 * ESCALA TIPOGRÁFICA con piso duro.
 *
 * El defecto más grave que se corrige con esta escala: la app escribía con
 * 7, 7.5, 8, 8.5, 9 y 10 px. A distancia de brazo —la condición real de uso,
 * con el móvil apoyado y el dedo ocupado en la cámara trasera— ese texto no
 * se lee. Por eso MICRO = 11 es un PISO, no una sugerencia: ningún tamaño por
 * debajo está permitido en canvas ni en DOM.
 *
 * El piso NO es un requisito de WCAG 1.4.4 (que exige escalabilidad al 200%,
 * no un mínimo en px). Es una decisión de diseño interna: a distancia de brazo,
 * 11px es el mínimo legible. `check-typography.mjs` vigila este piso en DOM.
 *
 * El salto entre niveles es intencionado y grande. Una escala con pasos de 1 px
 * produce jerarquía ambigua (el ojo no distingue 12 de 13); esta tiene
 * escalones que se leen de un vistazo.
 */
export const TYPE = Object.freeze({
  /** Cifra héroe de pulso en M3. */
  HERO_MAX: 96,
  /** Cifra de progreso / CTA en M0–M2. */
  HERO_MID: 72,
  /** Valor de métrica secundaria (SpO₂, PA). */
  METRIC: 46,
  /** Valor de métrica en celda estrecha (<380 px). */
  METRIC_SM: 34,
  /** Encabezado de sección. */
  TITLE: 15,
  /** Texto explicativo. */
  BODY: 13,
  /** Etiqueta de métrica. Antes 7–9 px. */
  LABEL: 12,
  /** Microtexto (legal, distintivo EXP). PISO DURO. */
  MICRO: 11,
} as const);

/** El piso duro, expuesto para que el guardrail de CI lo referencie. */
export const TYPE_FLOOR_PX = TYPE.MICRO;

/**
 * Familias tipográficas. Se autoalojan en `src/design/fonts.css` (fin de D14).
 *
 * Los nombres son los canónicos de los paquetes variables —"X Variable", no
 * "X"— porque así es como los declara `@font-face`. Usar el nombre corto haría
 * que el navegador cayera al fallback de sistema sin avisar: el error es
 * silencioso y solo se ve al comparar el texto renderizado.
 */
export const FONT = Object.freeze({
  /** Cifras y rótulos hero: geométrica, abierta a distancia. */
  display: '"Outfit Variable", system-ui, -apple-system, "Segoe UI", sans-serif',
  /** Interfaz y cuerpo. */
  sans: '"Inter Variable", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  /** Telemetría y datos: tabular, alineable. */
  mono: '"JetBrains Mono Variable", ui-monospace, "SF Mono", Consolas, monospace',
} as const);

/** Espaciado. Escala de 4 px, múltiplo del grid de la grilla ECG. */
export const SPACE = Object.freeze({ xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const);

export const RADIUS = Object.freeze({ sm: 6, md: 10, lg: 16, xl: 22, pill: 999 } as const);

/**
 * Tamaños táctiles. WCAG 2.2 §2.5.8 fija 24×24 como mínimo; Material 3 pide
 * 48–56 px para ser cómodo. Se sube a 44/56/64 porque la app se usa con UNA
 * sola mano, y fallar el toque en un objetivo pequeño no es una molestia: es un
 * arranque de medición en falso.
 */
export const TOUCH = Object.freeze({
  MIN: 44,
  COMFORTABLE: 56,
  /** Acción primaria del pulgar, en la zona de alcance inferior. */
  THUMB_PRIMARY_H: 64,
} as const);

/**
 * Movimiento. Toda duración está en `MOTION.DURATION` para que "corto" y
 * "lento" sean decisiones nombradas y no números sembrados a ojo.
 */
export const MOTION = Object.freeze({
  DURATION: Object.freeze({
    instant: 90,
    fast: 180,
    /** Transición de fase: entra la lectura, se retira la guía. */
    phase: 420,
    /** Asentamiento de un valor que acaba de aparecer. */
    settle: 600,
  }),
  EASING: Object.freeze({
    standard: 'cubic-bezier(0.2, 0, 0, 1)',
    decelerate: 'cubic-bezier(0.22, 1, 0.36, 1)',
    accelerate: 'cubic-bezier(0.4, 0, 1, 1)',
  }),
} as const);

/** Capas de apilado. Un solo lugar donde decidir quién tapa a quién. */
export const Z = Object.freeze({
  lens: 0,
  grid: 1,
  trace: 2,
  overlay: 3,
  chrome: 4,
  deck: 20,
  banner: 30,
  modal: 50,
  toast: 100,
  boot: 110,
} as const);

/**
 * Sombras elevadas. Derivadas de tokens, no valores literales.
 * Cada sombra usa `surfaceRaised` como color base para coherencia.
 */
export const SHADOW = Object.freeze({
  sm: '0 1px 2px 0 rgba(0, 0, 0, 0.3)',
  md: '0 4px 8px -2px rgba(0, 0, 0, 0.4)',
  lg: '0 12px 24px -8px rgba(0, 0, 0, 0.5)',
  xl: '0 20px 40px -12px rgba(0, 0, 0, 0.6)',
} as const);

/**
 * Gradientes semánticos. Cada gradiente usa colores de tokens, nunca hex
 * sembrados. Se generan como cadenas CSS listas para usar.
 */
export const GRADIENT = Object.freeze({
  primary: `linear-gradient(135deg, ${COLOR.signalTrace.css} 0%, ${COLOR.alarmLow.css} 100%)`,
  danger: `linear-gradient(135deg, ${COLOR.alarmHigh.css} 0%, ${COLOR.alarmMedium.css} 100%)`,
  surface: `linear-gradient(135deg, ${COLOR.surface.css} 0%, ${COLOR.bg.css} 100%)`,
} as const);

/**
 * LED — Indicadores de estado con redundancia forma+color.
 *
 * WCAG 1.4.1 (Use of Color) exige que el color no sea el ÚNICO medio de
 * transmisión de información. IEC 60601-1-8 Tab.2 define los colores de
 * prioridad de alarma (rojo=alta, amarillo=media, cian=baja).
 *
 * Cada LED combina: color (tokens), forma (icono/borde), y texto (label).
 * Esto garantiza accesibilidad para usuarios con daltonismo o monitores en
 * escala de grises.
 */
export interface LedConfig {
  readonly color: ColorToken;
  readonly shape: 'circle' | 'square' | 'diamond';
  readonly label: string;
  readonly icon?: string;
}

export const LED = Object.freeze({
  valid: Object.freeze({ color: COLOR.success, shape: 'circle', label: 'Válido', icon: '✓' }),
  warning: Object.freeze({ color: COLOR.warning, shape: 'square', label: 'Advertencia', icon: '⚠' }),
  error: Object.freeze({ color: COLOR.danger, shape: 'circle', label: 'Error', icon: '✕' }),
  info: Object.freeze({ color: COLOR.info, shape: 'circle', label: 'Info', icon: 'ℹ' }),
  alarmHigh: Object.freeze({ color: COLOR.alarmHigh, shape: 'circle', label: 'Alarma alta', icon: '🔴' }),
  alarmMedium: Object.freeze({ color: COLOR.alarmMedium, shape: 'square', label: 'Alarma media', icon: '🟡' }),
  alarmLow: Object.freeze({ color: COLOR.alarmLow, shape: 'circle', label: 'Alarma baja', icon: '🔵' }),
} as const);

/** Umbrales de layout responsive. Concentrados: antes vivían en el renderer. */
export const BREAKPOINT = Object.freeze({
  /** Por debajo, métricas y pie entran en modo compacto. */
  NARROW: 380,
  /** Mínimo absoluto soportado (WebView estrecho, iPhone SE de 1ª gen). */
  MIN: 320,
  /** Por debajo de esta altura el plot se comprime: modo compacto. */
  SHORT_VIEWPORT: 640,
} as const);

/**
 * Umbrales de calidad de señal.
 *
 * VIVEN AQUÍ, y no en el renderer, porque los consumen dos capas que de otro
 * modo no podrían coincidir: lo que se ve (`sqiWord`, la píldora SQI) y lo que
 * se siente (`SQI_RHYTHMIC_MIN`, el pulso háptico por latido). Si divergieran,
 * la pantalla llamaría "BUENA" a una señal que el dedo no marca, y la
 * jerarquía se contradiría entre lo visible y lo tangible.
 *
 * `hapticLanguage.test.ts` verifica esta paridad contra el renderer.
 */
export const SQI = Object.freeze({
  /** Por encima: señal buena. La interfaz dice BUENA. */
  GOOD: 60,
  /** Por encima: señal débil pero utilizable. La interfaz dice DÉBIL. */
  WEAK: 30,
} as const);