import { traceMeasuredPath } from './measuredTrace';
import { CircularBuffer } from '../../utils/CircularBuffer';
import { isPhysiologicalRR } from '../../utils/physio';
import { buildRhythmPanel } from './ppgMonitorClinical';
import { drawInspectionCursor3D, drawWaveRibbon3D } from './ppg3dProjection';

export const FONT_MONO = '"SF Mono", Consolas, "Roboto Mono", monospace';

export const COLORS = {
  // Paleta de MONITOR CLÍNICO: negro azulado profundo + fósforo verde para la
  // señal (HR), cian para SpO₂, ámbar para PA y rojo reservado a alarma.
  // Convención de canales de los monitores de paciente (APSF / literatura de
  // diseño de displays vitales): el color identifica la magnitud antes que la
  // etiqueta. El papel milimetrado pasa a retícula fría de baja luminancia.
  BG_TOP: '#080d10',
  BG_BOTTOM: '#020406',
  PANEL_BG: 'rgba(12, 19, 23, 0.88)',
  PANEL_BORDER: 'rgba(140, 175, 185, 0.22)',
  PANEL_BORDER_DIM: 'rgba(140, 175, 185, 0.12)',
  GRID_MINOR: 'rgba(150, 185, 198, 0.10)',
  GRID_MAJOR: 'rgba(175, 210, 218, 0.20)',
  GRID_SEC: 'rgba(120, 225, 205, 0.22)',
  SCANLINE: 'rgba(230, 245, 240, 0.012)',
  BASELINE: 'rgba(215, 240, 232, 0.22)',
  SIGNAL: '#7ee0b4',
  SIGNAL_GLOW: 'rgba(126, 224, 180, 0.22)',
  SIGNAL_ARR: '#ef4444',
  SIGNAL_ARR_GLOW: 'rgba(239, 68, 68, 0.45)',
  PEAK_NORMAL: '#8fd3e8',
  PEAK_ARR: '#ef4444',
  VALLEY: '#5f7d86',
  TEXT_PRIMARY: '#8fe3b8',
  TEXT_SECONDARY: '#9fb8ae',
  TEXT_DIM: 'rgba(215, 240, 230, 0.55)',
  TEXT_WARN: '#f0b15c',
  TEXT_DANGER: '#ef5c48',
  TEXT_INFO: '#8fd3e8',
  TEXT_VIOLET: '#c3a6e8',
  SPO2: '#6fd3e8',
  BP: '#f0a868',
};

/**
 * TABLA DE CONSTANTES CONFIGURABLES PARA LAS ONDAS CARDÍACAS (PPG MONITOR)
 * 
 * Modifica estos valores para calibrar detalladamente la visualización de la onda
 * y ajustar el comportamiento de los trazos, brillo, auto-escala y marcadores fiduciales.
 */
export const CARDIAC_WAVE_CONFIG = {
  // === Ventana de Tiempo e Historial ===
  /**
   * Ventana de tiempo visualizada en pantalla en milisegundos.
   * - ¿Qué significa?: El lapso de tiempo físico de señal representado de izquierda a derecha.
   * - Si se sube (ej. 2500 - 3500): La onda se comprime horizontalmente (se ven más ciclos en pantalla, dando un aspecto veloz o de "látigo").
   * - Si se baja (ej. 1500 - 2000): La onda se estira horizontalmente (se ven menos ciclos, dibujo lento y detallado).
   */
  WINDOW_MS: 2200,

  /**
   * Capacidad del buffer circular de almacenamiento de señal.
   * - ¿Qué significa?: Cantidad de muestras históricas máximas guardadas para dibujar en el Canvas.
   * - Si se sube: Retiene más muestras históricas de la señal (evita cortes visuales si la tasa de muestreo sube).
   * - Si se baja: Reduce el uso de memoria RAM, pero si se baja demasiado la onda podría truncarse.
   */
  BUFFER_SIZE: 2500,

  /**
   * Retraso visual de renderizado en milisegundos.
   * - ¿Qué significa?: Tiempo de espera artificial antes de graficar la señal entrante.
   * - Si se sube: La onda tarda más en aparecer en el gráfico, desfasándola hacia el pasado.
   * - Si se baja: La onda se dibuja de forma más instantánea y reactiva en tiempo real.
   */
  VISUAL_DELAY_MS: 0,

  // === Auto-escala de Amplitud (Ajuste dinámico Y) ===
  /**
   * Coeficiente de ataque (crecimiento) del escalado automático de amplitud.
   * - ¿Qué significa?: Qué tan rápido se expande la escala vertical cuando la señal de entrada aumenta de tamaño.
   * - Si se sube: La onda se adapta instantáneamente a picos de gran amplitud (evita que se corte por arriba/abajo).
   * - Si se baja: La onda cambia su tamaño vertical más despacio, suavizando transiciones bruscas.
   */
  AMP_ATTACK: 0.50,

  /**
   * Coeficiente de relajación (decrecimiento) del escalado automático de amplitud.
   * - ¿Qué significa?: Qué tan rápido se contrae la escala vertical cuando la amplitud de la señal decae.
   * - Si se sube: La onda recupera tamaño visual de forma veloz cuando la señal de entrada se debilita.
   * - Si se baja: Mantiene la escala amplia por más tiempo, evitando vibraciones molestas si la amplitud fluctúa.
   */
  AMP_RELEASE: 0.30,

  // === Estética y Grosor de Línea (Canvas Rendering) ===
  /**
   * Grosor de la línea principal de la onda.
   * - ¿Qué significa?: El ancho en píxeles del trazo base de la señal.
   * - Si se sube: Onda más gruesa, densa y visible en pantallas de alta densidad de píxeles.
   * - Si se baja: Onda más fina, nítida y con un look clínico o médico de alta precisión (efecto "eléctrico").
   */
  BASE_STROKE_WIDTH: 2.0,

  /**
   * Grosor de la línea de brillo secundaria.
   */
  GLOW_STROKE_WIDTH: 1.6,

  /**
   * Grosor de la punta o cabeza de la onda de barrido.
   */
  LEADING_STROKE_WIDTH: 1.5,

  /**
   * Desenfoque de sombra del cuerpo de la señal (Glow).
   */
  SHADOW_BLUR_BASE: 3,

  /**
   * Desenfoque de sombra de la punta o cabeza conductora de la señal.
   */
  SHADOW_BLUR_LEADING: 5,

  // === Marcadores Fisiológicos (Fiduciales) ===
  /**
   * Radio del punto indicador del Pico Sistólico (SYS).
   * - ¿Qué significa?: Tamaño del círculo ámbar en el punto máximo de cada latido.
   * - Si se sube: Círculos marcadores sistólicos más grandes y fáciles de identificar.
   * - Si se baja: Círculos más pequeños y discretos en los picos.
   */
  SYS_PEAK_RADIUS: 3.5,

  /**
   * Radio del indicador del Valle Diastólico (DIA).
   * - ¿Qué significa?: Diámetro del anillo gris de marcación en el punto mínimo del latido.
   * - Si se sube: Marcador diastólico más grande y visible.
   * - Si se baja: Marcador diastólico más diminuto.
   */
  DIA_VALLEY_RADIUS: 2.4,

  /**
   * Radio del indicador de la Muesca Dícrota (DIC).
   * - ¿Qué significa?: Tamaño del punto ámbar que resalta el rebote elástico aórtico.
   * - Si se sube: Marcador de muesca dícrota más grande y notorio.
   * - Si se baja: Marcador más imperceptible y minimalista.
   */
  DIC_NOTCH_RADIUS: 2.4,

  /**
   * Radio del anillo de alarma rojo para latidos con arritmia (ARR).
   * - ¿Qué significa?: El diámetro del círculo exterior rojo que envuelve los picos anómalos.
   * - Si se sube: El anillo se expande más lejos de la coordenada del pico.
   * - Si se baja: El anillo abraza estrechamente y de cerca el pico con arritmia.
   */
  ARR_WARNING_RADIUS: 10.0,

  /**
   * Grosor de la línea del anillo de advertencia de arritmia.
   * - ¿Qué significa?: Ancho del trazo circular de alerta roja.
   * - Si se sube: Anillo más grueso, visible y alarmante.
   * - Si se baja: Anillo rojo más fino y discreto.
   */
  ARR_WARNING_WIDTH: 1.5,

  // === Cursor Conductor (Punta de Barrido) ===
  /**
   * Radio base del halo pulsátil que sigue a la punta del barrido.
   * - ¿Qué significa?: El tamaño base del círculo que late al ritmo del pulso al frente del barrido.
   * - Si se sube: Aura de barrido de mayor tamaño y dinamismo.
   * - Si se baja: Aura pequeña y compacta en el extremo del trazado.
   */
  HEAD_PULSE_BASE_RADIUS: 6.0,

  /**
   * Radio del núcleo central blanco en la punta conductora del barrido.
   */
  HEAD_PULSE_INNER_RADIUS: 3.0,

  // === Márgenes y Límites de Dibujo ===
  /**
   * Margen superior de la onda en el gráfico.
   * - ¿Qué significa?: Espacio vacío superior en píxeles para que la onda no solape los textos superiores del monitor.
   * - Si se sube: Desplaza la onda hacia abajo, comprimiendo el área útil de dibujo.
   * - Si se baja: Permite que la onda se desplace más arriba en pantalla.
   */
  WAVE_PAD_TOP: 14,

  /**
   * Margen inferior de la onda en el gráfico.
   * - ¿Qué significa?: Espacio vacío inferior en píxeles para que los valles no pisen el eje de tiempo.
   * - Si se sube: Comprime la onda hacia arriba, alejándola del eje de tiempo.
   * - Si se baja: Permite que los valles bajen más cerca de las etiquetas de tiempo.
   */
  WAVE_PAD_BOTTOM: 26,

  // === Tiempos de Reacción y Velocidades Dinámicas ===
  /**
   * Velocidad de amortiguación (desvanecimiento) de la punta conductora tras cada latido.
   * - ¿Qué significa?: Factor multiplicador por cuadro que reduce el tamaño del halo del cursor (sweepPulse).
   * - Si se sube: El halo brillante de la punta se apaga más lentamente, dejando un rastro luminoso más largo.
   * - Si se baja: El halo se apaga de forma abrupta y veloz.
   */
  SWEEP_PULSE_DECAY: 0.90,

  /**
   * Tiempo de rebote (debounce) mínimo entre picos registrados en milisegundos.
   * - ¿Qué significa?: El tiempo de espera mínimo necesario para procesar visualmente el siguiente latido y evitar falsas detecciones duplicadas.
   * - Si se sube: Evita falsos picos por ruido, pero puede ignorar latidos reales si la frecuencia cardíaca es extremadamente alta (taquicardia).
   * - Si se baja: Aumenta la sensibilidad ante frecuencias altas, pero puede duplicar marcas visuales en un solo latido.
   */
  PEAK_DEBOUNCE_MS: 250,

  /**
   * Intervalo RR (IBI) por defecto utilizado cuando no hay mediciones previas.
   * - ¿Qué significa?: El valor base de intervalo entre latidos en milisegundos para inicializar cálculos de ritmo.
   * - Si se sube: La duración de la ventana de análisis inicial es mayor.
   * - Si se baja: La duración de la ventana inicial es menor.
   */
  DEFAULT_RR_INTERVAL_MS: 800,

  /**
   * Límite de duración fisiológica mínimo para el cálculo de alineación de arritmias en milisegundos.
   * - ¿Qué significa?: El intervalo RR mínimo aceptado en el mapeo visual de la alerta.
   * - Si se sube: Agranda el intervalo mínimo a marcar.
   * - Si se baja: Permite marcar anomalías extremadamente rápidas.
   */
  MIN_ARR_DURATION_MS: 400,

  /**
   * Límite de duración fisiológica máximo para el cálculo de alineación de arritmias en milisegundos.
   * - ¿Qué significa?: El intervalo RR máximo aceptado en el mapeo visual de la alerta.
   * - Si se sube: Permite que las marcas de arritmia persistan en el tiempo de manera prolongada.
   * - Si se baja: Acorta el tiempo máximo en pantalla que dura el trazo rojo.
   */
  MAX_ARR_DURATION_MS: 1500,

  /**
   * Factor de alineación retrógrada para el marcado de arritmias.
   * - ¿Qué significa?: La proporción del intervalo RR que se pinta de rojo hacia atrás en el tiempo a partir del pico detectado.
   * - Si se sube: La alerta roja abarca una porción mayor del trazado de la onda antes del pico.
   * - Si se baja: La alerta se concentra solo sobre el pico o ligeramente después.
   */
  ARR_RETRO_ALIGN_FACTOR: 0.35,

  /**
   * Factor de alineación anterógrada para el marcado de arritmias.
   * - ¿Qué significa?: La proporción del intervalo RR que la alerta roja se mantiene activa hacia adelante en el tiempo a partir del pico.
   * - Si se sube: El color rojo de la alerta persiste durante más tiempo en el barrido que se desplaza.
   * - Si se baja: El color rojo desaparece rápidamente después de que pasa el pico.
   */
  ARR_ANTERO_ALIGN_FACTOR: 1.65,

  /**
   * Exponente de agudeza visual para controlar la velocidad de subida y bajada de la onda.
   * - ¿Qué significa?: Distorsión no-lineal matemática aplicada exclusivamente al trazado del Canvas.
   * - Si se sube (ej. 1.3 - 1.7): Hace que la subida al pico sistólico y la caída posterior sean visualmente mucho más rápidas y agudas (efecto "látigo" o "relámpago").
   * - Si se baja (ej. 1.0): La onda se grafica de forma 100% lineal y fiel a la fisiología pura sin distorsión.
   * - ¡ATENCIÓN!: Esta constante es 100% visual y estética. No afecta la lógica interna de captación de latidos ni las matemáticas médicas del procesador, por lo que es totalmente seguro calibrarla sin alterar la detección de pulso.
   */
  WAVE_SHARPNESS_EXPONENT: 1,
};

// Exportaciones individuales para mantener compatibilidad total con componentes importadores externos (como PPGSignalMeter.tsx)
export const TARGET_FPS = 60;
export const WINDOW_MS = CARDIAC_WAVE_CONFIG.WINDOW_MS;
export const BUFFER_SIZE = CARDIAC_WAVE_CONFIG.BUFFER_SIZE;
export const TREND_WINDOW_MS = 60_000;
export const TREND_MAX_POINTS = 240;
export const BEAT_HISTORY_MAX = 30;
export const VISUAL_DELAY_MS = CARDIAC_WAVE_CONFIG.VISUAL_DELAY_MS;
export const AMP_ATTACK = CARDIAC_WAVE_CONFIG.AMP_ATTACK;
export const AMP_RELEASE = CARDIAC_WAVE_CONFIG.AMP_RELEASE;

export interface PpgLayout {
  /** En horizontal, la captura tiene su propio espacio junto a los canales. */
  capturePreview?: { x: number; y: number; w: number; h: number };
  /**
   * En vertical, carril reservado entre la barra de métricas y la onda. La guía
   * se pinta aquí, así nunca se superpone a los canales cardíacos.
   */
  captureLane?: { x: number; y: number; w: number; h: number };
  feedback?: { x: number; y: number; w: number; h: number };
  /** Fila DOM de canal/calidad/modos, con banda propia en vertical. */
  toolbar?: { x: number; y: number; w: number; h: number };
  /** Fila DOM de zoom/análisis/inspección, con banda propia bajo la onda. */
  viewControls?: { x: number; y: number; w: number; h: number };
  width: number;
  height: number;
  header: { x: number; y: number; w: number; h: number };
  metrics: { x: number; y: number; w: number; h: number };
  plot: { x: number; y: number; w: number; h: number; centerY: number };
  /** Límite inferior de la zona de ondas: nada del plot se pinta por debajo. */
  contentBottom?: number;
  trend: { x: number; y: number; w: number; h: number };
  footer: { x: number; y: number; w: number; h: number };
}

export interface HrvDisplay {
  sdnn: number;
  rmssd: number;
  pnn50: number;
  cv: number;
}

export interface BpmStats {
  min: number;
  max: number;
  sum: number;
  n: number;
}

export interface TrendPoint {
  t: number;
  bpm: number;
  isArr: boolean;
}

export interface BeatEntry {
  isArrhythmia: boolean;
  time: number;
  rr: number;
}

export interface AmplitudeStats {
  min: number;
  max: number;
  range: number;
}

export interface PpgRenderProps {
  value: number;
  quality: number;
  isFingerDetected: boolean;
  isMonitoring: boolean;
  isPeak: boolean;
  preserveResults: boolean;
  bpm: number | null;
  spo2: number;
  respirationRate?: number;
  respirationStatus?: string;
  rrIntervals: number[];
  elapsedTime: number;
  perfusionIndex: number;
  pressure?: { systolic: number; diastolic: number; confidence?: string; featureQuality?: number };
  bpStatus?: string;
  arrhythmiaStatus?: string;
  arrhythmiaCount: number;
  contactState?: string;
  acquisitionStatus?: string;
  diagnostics?: {
    status?: string;
    message?: string;
    placementHint?: string;
    continuity?: { valid?: boolean; transferActive?: boolean; opticalSource?: string;
      model?: { learnedPairs: number; selectedScore: number | null } };
    /** Modelo único de presión (presión transmural): gauge, guía y hápticos. */
    placementEvidence?: import('../finger/fingerPlacementEvidence').FingerPlacementEvidence;
    hasPulsatility?: boolean;
    acquisitionStage?: 'SEARCHING' | 'STABILIZING' | 'READY';
    acquisitionProgress?: number;
    /** Región observada en las coordenadas reales del cuadro de procesamiento. */
    roi?: { x: number; y: number; width: number; height: number };
    frameSize?: { width: number; height: number };
    sqm?: { fpsEffective?: number; timestampJitterMs?: number; underexposureRatio?: number; saturationRatio?: number; motionScore?: number; frameDropRatio?: number };
    peakDetection?: {
      confidence?: number;
      agreement?: { elgendi?: number };
      fusedPeakTimes?: number[];
      elgendiPeakTimes?: number[];
      fusedPeakCount?: number;
      rejectedPeaks?: Array<{ index: number; reason: string; detector: string }>;
    };
  };
}

/**
 * Caché por frame-loop de objetos costosos del contexto (gradientes). Las
 * claves incluyen la geometría del plot, así un resize invalida solo lo
 * necesario. Los tests pueden omitir `fx` y cada dibujo crea lo suyo.
 */
export interface FrameFxCache {
  gradients: Map<string, CanvasGradient>;
}

/** Resuelve un CanvasGradient desde la caché del frame o lo crea (sin fx). */
export function cachedGradient(
  fx: FrameFxCache | undefined,
  key: string,
  make: () => CanvasGradient,
): CanvasGradient {
  if (!fx) return make();
  let g = fx.gradients.get(key);
  if (!g) {
    g = make();
    if (fx.gradients.size > 48) fx.gradients.clear();
    fx.gradients.set(key, g);
  }
  return g;
}

export interface PpgRenderState {
  layout: PpgLayout;
  props: PpgRenderProps;
  now: number;
  windowMs?: number;
  reducedMotion?: boolean;
  showAnnotations?: boolean;
  inspection?: { buffer: CircularBuffer; endMs: number; cursorFraction?: number; stats: AmplitudeStats; strength: number; traceRevealed: boolean };
  displayBpm: number;
  displaySpo2: number;
  displaySys: number;
  displayDia: number;
  hrv: HrvDisplay;
  bpmStats: BpmStats;
  bpmTrend: TrendPoint[];
  beatHistory: BeatEntry[];
  amplitudeStats: AmplitudeStats;
  waveGain: number;
  sweepPulse: number;
  ibiDisplay: number;
  buffer: CircularBuffer | null;
  lastArrhythmiaCount: number;
  pendingTrendArr: boolean;
  lastPeakProcessedTime: number;
  arrActiveUntil: number;
  /** Latch: la onda solo se revela cuando la señal se ESTABILIZÓ (adquisición READY). */
  traceRevealed: boolean;
  /** Fuerza pulsátil real [0..1]: comprime la altura de la onda (objeto inerte → plana). */
  signalStrength: number;
  /**
   * Presencia del pozo previsualizador [0..1]. No altera la señal: sólo gradúa
   * el contraste de presentación de la onda cuando la imagen del dedo ocupa el
   * monitor, para que la cresta no se pierda sobre el fondo cálido y ocupado.
   */
  wellPresence?: number;
  /**
   * Capa de presentación 3D (perspectiva pura en canvas 2D). Si `enabled`, la grilla
   * se dibuja como piso en perspectiva y la onda como cinta extruida. La onda reusa
   * las MISMAS coords honestas → misma forma/amplitud/tiempo que el modo 2D.
   */
  threeD?: { enabled: boolean; intensity?: number };
  /** Caché persistente de gradientes entre frames (la crea el componente). */
  fx?: FrameFxCache;
}

/** Reduce sólo el tamaño tipográfico: nunca recorta una lectura ni sus unidades. */
function fitLabel(ctx: CanvasRenderingContext2D, text: string, width: number, size: number, weight = '500'): void {
  ctx.font = `${weight} ${size}px ${FONT_MONO}`;
  const measured = ctx.measureText(text).width;
  if (measured > width && measured > 0) ctx.font = `${weight} ${size * width / measured}px ${FONT_MONO}`;
}

export function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number): void {
  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, '#0a1114');
  background.addColorStop(0.45, '#060b0d');
  background.addColorStop(1, '#020406');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);
  // Iluminación estática de la superficie: no introduce actividad fisiológica.
  // Fósforo verdoso muy tenue: el instrumento respira sin teñir la señal.
  const light = ctx.createRadialGradient(W * .28, H * .35, 0, W * .28, H * .35, Math.max(W, H) * .7);
  light.addColorStop(0, 'rgba(70, 160, 140, 0.10)');
  light.addColorStop(1, 'rgba(50, 120, 105, 0)');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, W, H);
  // Luz de borde fría desde arriba a la derecha: separa el instrumento del fondo.
  const rim = ctx.createRadialGradient(W * .92, -H * .05, 0, W * .92, -H * .05, Math.max(W, H) * .6);
  rim.addColorStop(0, 'rgba(110, 190, 220, 0.11)');
  rim.addColorStop(1, 'rgba(110, 190, 220, 0)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, 0, W, H);
  // Viñeta: lleva la mirada al trazado y da profundidad a los bordes.
  const cx = W / 2, cy = H * .48, far = Math.hypot(W, H) * .62;
  const vignette = ctx.createRadialGradient(cx, cy, Math.min(W, H) * .35, cx, cy, far);
  vignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, 'rgba(0, 0, 0, 0.5)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}

export function drawHeader(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { header } = state.layout;
  const wide = header.w >= 1024;
  const brandY = wide ? 29 : header.h >= 50 ? 26 : 23;
  ctx.save();
  ctx.fillStyle = 'rgba(4, 8, 10, 0.85)';
  ctx.fillRect(0, 0, header.w, header.h);
  ctx.strokeStyle = 'rgba(140, 180, 190, 0.14)';
  ctx.beginPath(); ctx.moveTo(16, header.h - .5); ctx.lineTo(header.w - 16, header.h - .5); ctx.stroke();
  ctx.fillStyle = COLORS.TEXT_PRIMARY;
  for (let i = 0; i < 4; i++) {
    const h = [8, 20, 13, 8][i];
    ctx.fillRect(18 + i * 5, brandY - h + 2, 2, h);
  }
  ctx.textAlign = 'left';
  ctx.font = `600 ${wide ? 17 : 14}px system-ui, sans-serif`;
  ctx.fillStyle = '#eaf6f0';
  ctx.fillText('BIO / BEAT', 46, brandY);
  ctx.font = `10px ${FONT_MONO}`;
  ctx.fillStyle = '#a9c2b6';
  ctx.fillText('MONITOR ÓPTICO', 46, brandY + 16);
  if (state.layout.metrics.h > 0) {
    const t = Math.max(0, Math.floor(state.props.elapsedTime || 0));
    const time = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
    const status = state.props.isMonitoring ? time : state.props.preserveResults ? 'REGISTRO' : 'LISTO';
    const x = Math.min(header.w - 112, wide ? header.w * .5 : header.w * .57);
    ctx.textAlign = 'center';
    ctx.fillStyle = state.props.isMonitoring ? COLORS.TEXT_PRIMARY : '#a9c2b6';
    ctx.font = `500 ${wide ? 14 : 11}px ${FONT_MONO}`;
    ctx.fillText(status, x, wide ? 30 : Math.round(header.h / 2) + 4);
    if (wide) {
      ctx.font = `10px ${FONT_MONO}`;
      ctx.fillStyle = '#8fb0a2';
      ctx.fillText(state.props.isMonitoring ? 'SESIÓN EN CURSO' : 'CAPTURA POR CÁMARA', x, 48);
    }
  }
  ctx.restore();
}

export function drawMetricsBar(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { metrics } = state.layout;
  const stacked = metrics.w <= 244 && metrics.h >= 232;
  const rr = state.props.respirationRate ?? 0;
  // Código de canal del monitor clínico: cada magnitud tiene color propio y
  // persistente (verde=HR, cian=SpO₂, ámbar=PA, hielo=respiración). El color
  // identifica la lectura antes que la etiqueta.
  const readings = [
    { label: 'PULSO', short: 'PULSO', value: state.displayBpm > 0 ? String(state.displayBpm) : '—', unit: 'BPM', color: COLORS.TEXT_PRIMARY, chip: COLORS.SIGNAL, note: 'Frecuencia del pulso' },
    { label: 'SpO₂ · EXPERIMENTAL', short: 'SpO₂ EXP.', value: state.displaySpo2 > 0 ? String(state.displaySpo2) : '—', unit: '%', color: COLORS.SPO2, chip: COLORS.SPO2, note: 'Sin validación clínica' },
    { label: 'PRESIÓN · EXPERIMENTAL', short: 'PA EXP.', value: state.displaySys > 0 && state.displayDia > 0 ? `${state.displaySys}/${state.displayDia}` : '—/—', unit: 'mmHg', color: COLORS.BP, chip: COLORS.BP, note: state.props.bpStatus === 'REQUIRES_CALIBRATION' || state.props.bpStatus === 'CALIBRATION_EXPIRED' ? 'Requiere calibración' : 'Sin validación clínica' },
    { label: 'RESPIRACIÓN', short: 'RESP.', value: rr > 0 ? String(Math.round(rr)) : '—', unit: 'rpm', color: '#cfe8f2', chip: '#cfe8f2', note: rr > 0 ? 'Estimación desde PPG' : state.props.isMonitoring ? 'Adquiriendo señal' : 'En espera' },
  ];
  ctx.save();
  ctx.textAlign = 'left';
  if (metrics.h === 0) {
    // En horizontal bajo, las lecturas comparten cabecera con marca y acciones.
    const start = 190;
    const available = Math.max(240, metrics.w - start - 108);
    const width = available / 4;
    readings.forEach((r, i) => {
      const x = start + i * width;
      ctx.fillStyle = r.chip;
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x, 6, 3, 26);
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#a9c2b6';
      fitLabel(ctx, r.short, width - 8, 10);
      ctx.fillText(r.short, x + 8, 17);
      ctx.fillStyle = r.value.startsWith('—') ? '#6d857c' : r.color;
      fitLabel(ctx, `${r.value} ${r.unit}`, width - 8, i === 2 ? 15 : 17);
      ctx.fillText(`${r.value} ${r.unit}`, x + 8, 39);
    });
    ctx.restore();
    return;
  }
  const gap = stacked ? 10 : 5;
  const xInset = 0;
  const cardW = stacked ? metrics.w : (metrics.w - xInset * 2 - gap * 3) / 4;
  const cardH = stacked ? (metrics.h - gap * 3) / 4 : metrics.h - 8;
  readings.forEach((r, i) => {
    const x = metrics.x + xInset + (stacked ? 0 : i * (cardW + gap));
    const y = metrics.y + (stacked ? i * (cardH + gap) : 4);
    const pad = stacked ? 14 : 5;
    const mkey = `met|${i}|${x}|${y}|${cardW}|${cardH}`;
    const glass = cachedGradient(state.fx, `${mkey}|glass`, () => {
      const g = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
      g.addColorStop(0, i === 0 ? 'rgba(28, 58, 70, 0.72)' : 'rgba(22, 38, 46, 0.66)');
      g.addColorStop(1, 'rgba(6, 12, 15, 0.7)');
      return g;
    });
    const live = !r.value.startsWith('—');
    // Vidrio translúcido: deja pasar la luz del fondo en vez de taparla.
    ctx.fillStyle = glass;
    ctx.beginPath();
    ctx.roundRect(x, y, cardW, cardH, 10);
    ctx.fill();
    ctx.save();
    ctx.clip();
    // Brillo superior del vidrio.
    const sheen = cachedGradient(state.fx, `${mkey}|sheen`, () => {
      const g = ctx.createLinearGradient(0, y, 0, y + cardH * .5);
      g.addColorStop(0, 'rgba(200, 240, 255, 0.11)');
      g.addColorStop(1, 'rgba(200, 240, 255, 0)');
      return g;
    });
    ctx.fillStyle = sheen;
    ctx.fillRect(x, y, cardW, cardH * .5);
    if (live) {
      // Resplandor del color del canal solo cuando hay un valor medido.
      const glow = cachedGradient(state.fx, `${mkey}|glow|${r.chip}`, () => {
        const g = ctx.createRadialGradient(x + cardW / 2, y + cardH, 0, x + cardW / 2, y + cardH, cardW * .75);
        g.addColorStop(0, r.chip);
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        return g;
      });
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = glow;
      ctx.fillRect(x, y, cardW, cardH);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    ctx.strokeStyle = live && i === 0 ? 'rgba(126, 224, 180, 0.55)' : i === 0 ? 'rgba(126, 224, 180, 0.4)' : 'rgba(150, 200, 215, 0.24)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(210, 245, 255, 0.2)';
    ctx.beginPath(); ctx.moveTo(x + 10, y + .5); ctx.lineTo(x + cardW - 10, y + .5); ctx.stroke();
    // Marca de canal: el color persiste en toda la sesión del monitor.
    ctx.fillStyle = r.chip;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x + pad - 2, y + pad - 1, 3, cardH - pad * 2 + 2);
    ctx.globalAlpha = 1;

    const center = x + cardW / 2;
    const label = stacked ? r.label : r.short;
    const maxWidth = cardW - pad * 2 - 6;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#e4f2ea';
    fitLabel(ctx, label, maxWidth, stacked ? 12 : 11, '600');
    ctx.fillText(label, center, y + (stacked ? 17 : 13));

    const valueSize = stacked ? Math.min(i === 2 ? 29 : 36, cardH * .44) : Math.min(i === 2 ? 23 : 29, cardH * .42);
    fitLabel(ctx, r.value, maxWidth, valueSize, '600');
    ctx.fillStyle = r.value.startsWith('—') ? '#6d857c' : r.color;
    ctx.fillText(r.value, center, y + cardH * .72);

    ctx.font = `10px ${FONT_MONO}`;
    ctx.fillStyle = '#a9c2b6';
    ctx.fillText(r.unit, center, y + cardH - 6);
  });
  ctx.restore();
}

/**
 * ARCO DE ZONA DE PULSO (estilo monitor de paciente).
 *
 * Se dibuja sobre la esquina superior derecha del trazado cuando hay lectura
 * revelada: zonas bradi/normal/taqui según `VITAL_THRESHOLDS.HR`, aguja en el
 * BPM publicado y destello por latido con `sweepPulse`. Sólo presentación:
 * no decide ni filtra nada. En inspección congelada se omite.
 */
export function drawPulseZoneGauge(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  const revealed = state.inspection?.traceRevealed ?? state.traceRevealed;
  const bpm = state.displayBpm;
  if (!revealed || bpm <= 0 || state.inspection) return;
  if (plot.w < 200 || plot.h < 140) return;

  const radius = Math.min(34, Math.max(24, plot.h * 0.09));
  const cx = plot.x + plot.w - radius - 16;
  const cy = plot.y + radius + 18;
  const minBpm = 40;
  const maxBpm = 180;
  const startAngle = Math.PI * 0.75;
  const sweep = Math.PI * 1.5;
  const angleFor = (value: number) =>
    startAngle + Math.max(0, Math.min(1, (value - minBpm) / (maxBpm - minBpm))) * sweep;

  ctx.save();
  ctx.lineCap = 'round';
  // Zonas fisiológicas compartidas con la UI clínica (VITAL_THRESHOLDS.HR).
  // Zonas de referencia clínica clásicas (bradi < 60, normal 60–100, taqui > 100);
  // el etiquetado de zona vive en ppgMonitorClinical, aquí sólo se pintan límites.
  const zones: { from: number; to: number; color: string }[] = [
    { from: minBpm, to: 60, color: 'rgba(240, 177, 92, 0.75)' },
    { from: 60, to: 100, color: 'rgba(126, 224, 180, 0.75)' },
    { from: 100, to: maxBpm, color: 'rgba(239, 92, 72, 0.7)' },
  ];
  for (const zone of zones) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, angleFor(zone.from), angleFor(zone.to));
    ctx.strokeStyle = zone.color;
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }
  // Marcas de referencia en 60 y 100 lpm.
  ctx.lineWidth = 1.5;
  for (const ref of [60, 100]) {
    const a = angleFor(ref);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (radius - 4), cy + Math.sin(a) * (radius - 4));
    ctx.lineTo(cx + Math.cos(a) * (radius + 4), cy + Math.sin(a) * (radius + 4));
    ctx.strokeStyle = 'rgba(190, 215, 205, 0.55)';
    ctx.stroke();
  }

  // Aguja en el BPM publicado + destello sincronizado con el latido real.
  const needle = angleFor(bpm);
  const beatPulse = state.reducedMotion ? 0 : Math.max(0, Math.min(1, state.sweepPulse));
  const haloRadius = radius * 0.34 + beatPulse * radius * 0.22;
  ctx.beginPath();
  ctx.arc(cx + Math.cos(needle) * radius * 0.52, cy + Math.sin(needle) * radius * 0.52,
    haloRadius, 0, Math.PI * 2);
  ctx.fillStyle = `rgba(126, 224, 180, ${(0.16 + 0.3 * beatPulse).toFixed(3)})`;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(needle) * (radius - 6), cy + Math.sin(needle) * (radius - 6));
  ctx.lineTo(cx + Math.cos(needle) * (radius + 1), cy + Math.sin(needle) * (radius + 1));
  ctx.strokeStyle = '#eaf6ef';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#eaf6ef';
  ctx.font = `600 ${Math.max(12, radius * 0.42).toFixed(0)}px ${FONT_MONO}`;
  ctx.fillText(String(bpm), cx, cy + 3);
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(190, 215, 205, 0.85)';
  ctx.fillText('LPM', cx, cy + radius * 0.62);
  ctx.restore();
}

export function drawECGGrid(ctx: CanvasRenderingContext2D, state: PpgRenderState, drawAmplitudeLabels = true): void {
  const { plot } = state.layout;
  // SIN relleno opaco: `drawBackground` ya aporta la superficie. El pozo se
  // pinta ANTES de esta grilla, así que cualquier relleno aquí lo borraría y
  // rompería la ilusión de que la imagen viene desde el dorso del teléfono.
  ctx.strokeStyle = '#33454f';
  ctx.strokeRect(plot.x + .5, plot.y + .5, plot.w - 1, plot.h - 1);

  const pxPerMm = Math.max(5, Math.min(10, plot.h / 25));
  const minor = pxPerMm;
  const major = pxPerMm * 5;

  // Líneas alineadas al medio píxel: quedan nítidas en cualquier densidad.
  const crisp = (v: number) => Math.round(v) + 0.5;
  ctx.strokeStyle = COLORS.GRID_MINOR;
  ctx.lineWidth = 0.5;
  ctx.beginPath();
  for (let x = plot.x; x <= plot.x + plot.w; x += minor) {
    ctx.moveTo(crisp(x), plot.y);
    ctx.lineTo(crisp(x), plot.y + plot.h);
  }
  for (let y = plot.y; y <= plot.y + plot.h; y += minor) {
    ctx.moveTo(plot.x, crisp(y));
    ctx.lineTo(plot.x + plot.w, crisp(y));
  }
  ctx.stroke();

  ctx.strokeStyle = COLORS.GRID_MAJOR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = plot.x; x <= plot.x + plot.w; x += major) {
    ctx.moveTo(crisp(x), plot.y);
    ctx.lineTo(crisp(x), plot.y + plot.h);
  }
  for (let y = plot.y; y <= plot.y + plot.h; y += major) {
    ctx.moveTo(plot.x, crisp(y));
    ctx.lineTo(plot.x + plot.w, crisp(y));
  }
  ctx.stroke();

  const windowMs = state.windowMs ?? WINDOW_MS;
  const oneSec = plot.w * 1000 / windowMs;
  ctx.strokeStyle = COLORS.GRID_SEC;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = plot.x + plot.w; x >= plot.x; x -= oneSec) {
    ctx.moveTo(crisp(x) - 1, plot.y);
    ctx.lineTo(crisp(x) - 1, plot.y + plot.h);
  }
  ctx.stroke();

  ctx.strokeStyle = COLORS.BASELINE;
  ctx.lineWidth = 1;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(plot.x, crisp(plot.centerY));
  ctx.lineTo(plot.x + plot.w, crisp(plot.centerY));
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = COLORS.PANEL_BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(plot.x + .5, plot.y + .5, plot.w - 1, plot.h - 1);

  // Etiquetas con margen interior: nunca tocan el marco ni se pisan entre sí.
  const seconds = Math.floor(windowMs / 1000);
  const timeStep = oneSec < 46 ? 2 : 1;
  ctx.font = `600 10px ${FONT_MONO}`;
  ctx.fillStyle = 'rgba(220, 242, 234, 0.86)';
  for (let s = 0; s <= seconds; s += timeStep) {
    const x = plot.x + plot.w - (s * 1000 / windowMs) * plot.w;
    const last = s + timeStep > seconds;
    ctx.textAlign = s === 0 ? 'right' : last && x - plot.x < 22 ? 'left' : 'center';
    const lx = s === 0 ? x - 6 : ctx.textAlign === 'left' ? x + 6 : x;
    ctx.fillText(s === 0 ? '0 s' : `−${s} s`, lx, plot.y + plot.h - 7);
  }

  if (drawAmplitudeLabels) drawAmplitudeScale(ctx, state);

  // Calibración permanente del canal (convención de monitor clínico): velocidad
  // de barrido y ganancia. La amplitud es en unidades arbitrarias (u.a.) — la
  // cámara no mide magnitud absoluta, así que nunca se muestra una escala en
  // mmHg/mV inventada.
  if (plot.h >= 120) {
    const windowS = (state.windowMs ?? WINDOW_MS) / 1000;
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.font = `9px ${FONT_MONO}`;
    ctx.fillText(`PPG · ${windowS.toFixed(1)} s · GAN AUTO · u.a.`, plot.x + plot.w - 8, plot.y + 13);
  }
}

/**
 * GAUGE DE PRESIÓN TRANSMURAL.
 *
 * Debe dibujarse DESPUÉS de `drawSignal`: hasta ahora se pintaba antes y la
 * onda lo tapaba, así que el usuario nunca veía la guía.
 *
 * Ya no se limita a pintar una etiqueta fija por veredicto: usa `guidance`
 * (la MISMA decisión que alimenta el háptico) y muestra las dos magnitudes
 * físicas que el modelo mide — sellado de lente y blanqueo capilar — para que
 * el usuario entienda por qué se le pide ajustar.
 */
export function drawAmplitudeScale(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { plot } = state.layout;
  const stats = state.amplitudeStats;
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold 10px ${FONT_MONO}`;
  ctx.textAlign = 'left';
  for (let i = 0; i <= 4; i++) {
    const y = plot.y + (i / 4) * plot.h;
    const value = stats.max - (i / 4) * stats.range;
    ctx.fillText(value.toFixed(0), plot.x + 8, Math.max(plot.y + 12, Math.min(y + 4, plot.y + plot.h - 19)));
  }
  ctx.restore();
}

export function drawPressureGauge(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  // La guía ergonómica de presión reside de forma nítida en el componente React PressureCoach.
  // En el canvas mantenemos una barra lineal discreta en la base del gráfico.
  const p = state.props;
  const evidence = p.diagnostics?.placementEvidence;
  if (!evidence || evidence.pressure === 'NONE' || !p.isMonitoring) return;

  const { plot } = state.layout;
  const score = typeof evidence.pressureScore === 'number'
    ? Math.max(0, Math.min(1, evidence.pressureScore))
    : 0.5;

  const barW = Math.min(180, plot.w * 0.4);
  const barH = 3;
  const barX = plot.x + (plot.w - barW) / 2;
  // Por encima de la barra de acciones DOM (fixed bottom-0), no en el borde del
  // plot: si no, el gauge queda oculto bajo DETENER/REINICIAR en móvil.
  // Bajo el canal principal cuando hay hueco con el canal de análisis; si no,
  // sobre el eje de tiempo. Nunca encima de etiquetas ni de otro canal.
  const plotBottom = plot.y + plot.h;
  const hasGapBelow = (state.layout.contentBottom ?? plotBottom) - plotBottom >= 8;
  const barY = hasGapBelow ? plotBottom + 3.5 : plotBottom - 24;

  ctx.save();
  ctx.fillStyle = 'rgba(7, 13, 16, 0.6)';
  ctx.fillRect(barX, barY, barW, barH);

  // Zona objetivo
  ctx.fillStyle = 'rgba(126, 224, 180, 0.5)';
  ctx.fillRect(barX + barW * 0.44, barY, barW * 0.12, barH);

  // Cursor aguja
  const needleX = barX + barW * score;
  ctx.fillStyle = evidence.pressure === 'HEAVY' ? '#fda4af' : evidence.pressure === 'LIGHT' ? '#fcd88a' : '#a2f1d9';
  ctx.beginPath();
  ctx.arc(needleX, barY + barH / 2, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawSignal(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const buffer = state.buffer;
  if (!buffer) return;
  const { plot } = state.layout;
  const p = state.props;

  const revealed = state.inspection?.traceRevealed ?? state.traceRevealed;
  const observedStrength = state.inspection?.strength ?? state.signalStrength;
  if (p.preserveResults && !p.isFingerDetected && !state.inspection) return;
  if (p.isPeak) state.sweepPulse = 1;

  if (p.isPeak) {
    const peakAge = state.now - state.lastPeakProcessedTime;
    if (peakAge > CARDIAC_WAVE_CONFIG.PEAK_DEBOUNCE_MS) {
      state.lastPeakProcessedTime = state.now;
      const currentCount = p.arrhythmiaCount || 0;
      const rrArr = p.rrIntervals;
      const lastRR = rrArr && rrArr.length > 0 ? rrArr[rrArr.length - 1] : 0;
      const isNewArr = currentCount > state.lastArrhythmiaCount;

      if (isNewArr) {
        state.lastArrhythmiaCount = currentCount;
        state.pendingTrendArr = true;
        const retroRR = lastRR > 0 ? lastRR : CARDIAC_WAVE_CONFIG.DEFAULT_RR_INTERVAL_MS;
        const retroDuration = Math.min(Math.max(retroRR, CARDIAC_WAVE_CONFIG.MIN_ARR_DURATION_MS), CARDIAC_WAVE_CONFIG.MAX_ARR_DURATION_MS);
        buffer.markArrhythmiaBack(retroDuration * CARDIAC_WAVE_CONFIG.ARR_RETRO_ALIGN_FACTOR);
        state.arrActiveUntil = state.now + retroDuration * CARDIAC_WAVE_CONFIG.ARR_ANTERO_ALIGN_FACTOR;
      }
      const storedRR = isPhysiologicalRR(lastRR) ? Math.round(lastRR) : 0;
      state.beatHistory.push({ isArrhythmia: isNewArr, time: state.now - VISUAL_DELAY_MS, rr: storedRR });
      if (state.beatHistory.length > BEAT_HISTORY_MAX) {
        state.beatHistory = state.beatHistory.slice(-BEAT_HISTORY_MAX);
      }
    }
  }

  const windowMs = state.windowMs ?? WINDOW_MS;
  const endMs = state.inspection?.endMs ?? state.now;
  const points = (state.inspection?.buffer ?? buffer).getRecentPointsSince(endMs - windowMs - VISUAL_DELAY_MS).filter(p => p.time <= endMs);

  if (points.length > 30 && !state.inspection) {
    const recentStart = Math.max(0, points.length - 150);
    let mn = Infinity, mx = -Infinity;
    for (let i = recentStart; i < points.length; i++) {
      const v = points[i].value;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const range = Math.max(24, mx - mn);
    const stats = state.amplitudeStats;
    const targetMin = mn - range * 0.1;
    const targetMax = mx + range * 0.1;
    const expanding = targetMax - targetMin > stats.range;
    const blend = expanding ? AMP_ATTACK : AMP_RELEASE;
    stats.min = stats.min * (1 - blend) + targetMin * blend;
    stats.max = stats.max * (1 - blend) + targetMax * blend;
    stats.range = stats.max - stats.min;
  }

  const stats = state.inspection?.stats ?? state.amplitudeStats;
  if (points.length < 2) return;
  const safeRange = stats.range > 1 ? stats.range : 1;
  const wavePadTop = CARDIAC_WAVE_CONFIG.WAVE_PAD_TOP;
  const wavePadBot = CARDIAC_WAVE_CONFIG.WAVE_PAD_BOTTOM;
  const waveH = Math.max(40, plot.h - wavePadTop - wavePadBot);
  const waveBaseY = plot.y + wavePadTop + waveH;

  const strength = revealed
    ? (observedStrength < 0 ? 0 : observedStrength > 1 ? 1 : observedStrength)
    : 0.5; // Default amplitude during warmup so we can see finger contact immediately
  const midValue = (stats.max + stats.min) / 2;
  const coords: { x: number; y: number; isArr: boolean; val: number; breakBefore?: boolean }[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const age = endMs - pt.time - VISUAL_DELAY_MS;
    if (age > windowMs) continue;
    const x = plot.x + plot.w - (age * plot.w / windowMs);
    if (x < plot.x || x > plot.x + plot.w) continue;
    const honestValue = midValue + (pt.value - midValue) * strength;
    
    // Mapeo normalizado [0..1] para aplicar la transformación de subida/bajada no lineal
    const pct = Math.max(0, Math.min(1, (honestValue - stats.min) / safeRange));
    const transformedPct = Math.pow(pct, CARDIAC_WAVE_CONFIG.WAVE_SHARPNESS_EXPONENT);
    const y = plot.y + wavePadTop + (1 - transformedPct) * waveH;
    
    coords.push({ x, y, isArr: pt.isArrhythmia, val: pt.value, breakBefore: pt.breakBefore });
  }

  if (coords.length < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  // El halo de la punta se amortigua una vez por frame; ambos modos (2D/3D) lo leen.
  state.sweepPulse *= CARDIAC_WAVE_CONFIG.SWEEP_PULSE_DECAY;

  if (state.threeD?.enabled) {
    // ── MODO 3D: onda como cinta extruida sobre el piso en perspectiva. ──
    // Reusa las MISMAS coords honestas → forma, amplitud y tiempo idénticos al 2D.
    let runStart = 0;
    for (let end = 1; end <= coords.length; end++) {
      if (end < coords.length && !coords[end].breakBefore) continue;
      if (end - runStart >= 2) {
        drawWaveRibbon3D(ctx, state, coords.slice(runStart, end),
          { waveBaseY, waveH, midValue }, end === coords.length);
      }
      runStart = end;
    }
    drawInspectionCursor3D(ctx, state, coords, { waveBaseY, waveH, midValue });
  } else {
  const segmentEnd = (start: number): { end: number; next: number } => {
    let boundary = start + 1;
    while (boundary < coords.length && !coords[boundary].breakBefore &&
      coords[boundary].isArr === coords[start].isArr) boundary++;
    // Al cambiar el color, compartir el punto de frontera conserva el enlace
    // medido. Un breakBefore sí corta ambos trazos.
    return boundary < coords.length && !coords[boundary].breakBefore
      ? { end: boundary + 1, next: boundary }
      : { end: boundary, next: boundary };
  };
  // Background areas for arrhythmia
  let seg = 0;
  while (seg < coords.length) {
    if (!coords[seg].isArr) { seg++; continue; }
    let end = seg + 1;
    while (end < coords.length && coords[end].isArr && !coords[end].breakBefore) end++;
    const x0 = coords[seg].x;
    const x1 = coords[end - 1].x;
    ctx.fillStyle = 'rgba(127, 29, 29, 0.26)';
    ctx.fillRect(x0, plot.y + wavePadTop, Math.max(3, x1 - x0 + 1), waveH);
    seg = end;
  }

  // Waveform Fill — gradientes de área creados UNA vez por frame (antes uno por
  // segmento por frame: asignaciones de CanvasGradient innecesarias, MDN:
  // cachear objetos costosos del contexto). Con `state.fx` se reutilizan entre
  // frames: dependen sólo de la geometría del plot, que es estática por layout.
  const fxGrads = state.fx;
  const grad = (key: string, make: () => CanvasGradient): CanvasGradient =>
    cachedGradient(fxGrads, key, make);
  const gk = (n: string) => `${n}|${plot.x}|${plot.y}|${plot.w}|${plot.h}`;
  const fillGradNormal = grad(gk('fillN'), () => {
    const g = ctx.createLinearGradient(0, plot.y + wavePadTop, 0, waveBaseY);
    g.addColorStop(0, 'rgba(126, 224, 180, 0.20)');
    g.addColorStop(0.55, 'rgba(126, 224, 180, 0.06)');
    g.addColorStop(1, 'rgba(126, 224, 180, 0)');
    return g;
  });
  const fillGradArr = grad(gk('fillA'), () => {
    const g = ctx.createLinearGradient(0, plot.y + wavePadTop, 0, waveBaseY);
    g.addColorStop(0, 'rgba(248, 113, 113, 0.20)');
    g.addColorStop(1, 'rgba(127, 29, 29, 0.02)');
    return g;
  });
  const fillSegment = (startIdx: number, endIdx: number, arrhythmia: boolean) => {
    if (!revealed) return; // Do not draw background fills when stabilizing
    if (endIdx <= startIdx) return;
    ctx.beginPath();
    ctx.moveTo(coords[startIdx].x, waveBaseY);
    ctx.lineTo(coords[startIdx].x, coords[startIdx].y);
    traceMeasuredPath(ctx, coords, startIdx, endIdx - 1);
    ctx.lineTo(coords[endIdx - 1].x, waveBaseY);
    ctx.closePath();
    ctx.fillStyle = arrhythmia ? fillGradArr : fillGradNormal;
    ctx.fill();
  };

  for (let fi = 0; fi < coords.length;) {
    const { end, next } = segmentEnd(fi);
    fillSegment(fi, end, coords[fi].isArr);
    fi = next;
  }

  // ── Trazo 2D: persistencia de fósforo graduada por antigüedad ───────────
  // Un solo recorrido de la trayectoria MEDIDA por capa. El brillo decae con
  // la edad de la muestra (degradado horizontal), como en un osciloscopio de
  // fósforo digital: lo reciente es nítido y luminoso, lo antiguo se atenúa
  // sin desaparecer. Sin `shadowBlur`: el halo son trazos anchos aditivos.
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const drawDirectSegment = (startIdx: number, endIdx: number) => {
    ctx.beginPath();
    ctx.moveTo(coords[startIdx].x, coords[startIdx].y);
    traceMeasuredPath(ctx, coords, startIdx, endIdx - 1);
  };
  const totalLen = coords.length;
  // Los degradados de persistencia dependen sólo del ancho del plot: se resuelven
  // una vez por layout (vía `state.fx`) y se reutilizan en las capas de trazo.
  const aged = (name: string, rgb: string, oldAlpha: number, newAlpha: number): CanvasGradient =>
    grad(gk(name), () => {
      const g = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
      g.addColorStop(0, `rgba(${rgb}, ${oldAlpha})`);
      g.addColorStop(0.7, `rgba(${rgb}, ${(oldAlpha + (newAlpha - oldAlpha) * 0.55).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb}, ${newAlpha})`);
      return g;
    });
  const haloFar = aged('haloFar', '126, 224, 180', 0.02, 0.09);
  const haloFarArr = aged('haloFarArr', '239, 68, 68', 0.03, 0.12);
  const haloMid = aged('haloMid', '126, 224, 180', 0.07, 0.26);
  const haloMidArr = aged('haloMidArr', '239, 68, 68', 0.09, 0.30);
  const coreGrad = aged('core', '150, 234, 194', 0.62, 1);
  const coreArrGrad = aged('coreArr', '244, 92, 82', 0.66, 1);
  const strokeRuns = (
    normal: string | CanvasGradient, arrhythmia: string | CanvasGradient, width: number,
  ) => {
    let i = 0;
    while (i < totalLen) {
      const { end, next } = segmentEnd(i);
      if (end - i >= 2) {
        drawDirectSegment(i, end);
        ctx.strokeStyle = coords[i].isArr ? arrhythmia : normal;
        ctx.lineWidth = width;
        ctx.stroke();
      }
      i = next;
    }
  };

  const wellOcclusion = Math.max(0, Math.min(1, state.wellPresence ?? 0));
  const core = CARDIAC_WAVE_CONFIG.BASE_STROKE_WIDTH;
  if (revealed) {
    // 1) Sombra proyectada: separa la onda del papel y le da relieve.
    ctx.save();
    ctx.translate(0, 2.5);
    strokeRuns('rgba(0, 0, 0, 0.30)', 'rgba(0, 0, 0, 0.30)', core + 1.6);
    ctx.restore();
    // 2) Subtrazo de contraste consciente del pozo (misma trayectoria).
    const under = `rgba(3, 5, 4, ${(0.22 + 0.30 * wellOcclusion).toFixed(3)})`;
    strokeRuns(under, under, core + 1.4 + 1.4 * wellOcclusion);
    // 3) Halo aditivo en dos anchuras (gradientes ya resueltos arriba).
    ctx.globalCompositeOperation = 'lighter';
    strokeRuns(haloFar, haloFarArr, 10);
    strokeRuns(haloMid, haloMidArr, 4.6);
    ctx.globalCompositeOperation = 'source-over';
    // 4) Núcleo nítido.
    strokeRuns(coreGrad, coreArrGrad, core);
    // 5) Filamento caliente sólo en el tramo más reciente.
    const hot = grad(gk('hot'), () => {
      const g = ctx.createLinearGradient(plot.x, 0, plot.x + plot.w, 0);
      g.addColorStop(0, 'rgba(240, 255, 247, 0)');
      g.addColorStop(0.78, 'rgba(240, 255, 247, 0)');
      g.addColorStop(1, 'rgba(240, 255, 247, 0.92)');
      return g;
    });
    strokeRuns(hot, hot, Math.max(0.8, core * 0.45));
  } else {
    // Estabilizando: trazo neutro, sin halo ni relleno.
    strokeRuns(aged('dim', '140, 178, 190', 0.22, 0.6), aged('dim', '140, 178, 190', 0.22, 0.6), core);
  }

  // La punta puede asomar al margen: se dibuja fuera del recorte del plot para
  // que el borde derecho no la corte por la mitad.
  ctx.restore();
  ctx.save();
  const head = coords[coords.length - 1];
  if (head) {
    const pulse = state.reducedMotion || state.inspection ? 0.04 : Math.max(state.sweepPulse, 0.04);
    const haloR = CARDIAC_WAVE_CONFIG.HEAD_PULSE_BASE_RADIUS + pulse * 7;
    ctx.beginPath();
    ctx.arc(head.x, head.y, haloR, 0, Math.PI * 2);
    ctx.fillStyle = revealed
      ? (head.isArr ? `rgba(248, 113, 113, ${(0.16 + 0.2 * pulse).toFixed(3)})` : `rgba(126, 224, 180, ${(0.14 + 0.2 * pulse).toFixed(3)})`)
      : 'rgba(140, 178, 190, 0.18)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(head.x, head.y, CARDIAC_WAVE_CONFIG.HEAD_PULSE_INNER_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();

  if (state.inspection?.cursorFraction !== undefined && coords.length > 0) {
    const x = plot.x + state.inspection.cursorFraction * plot.w;
    const nearest = coords.reduce((a, b) => Math.abs(a.x - x) < Math.abs(b.x - x) ? a : b);
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = '#9fc4d4';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(nearest.x, plot.y); ctx.lineTo(nearest.x, plot.y + plot.h); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(nearest.x, nearest.y, 4, 0, Math.PI * 2); ctx.fillStyle = '#eef7f4'; ctx.fill();
    ctx.font = `11px ${FONT_MONO}`; ctx.fillStyle = '#eef7f4'; ctx.textAlign = 'left';
    ctx.fillText(`${nearest.val.toFixed(1)} u.a.`, Math.min(nearest.x + 10, plot.x + plot.w - 90), plot.y + 28);
  }

  // ─── FIDUCIAL MARKERS: INSTRUMENTATION GRADE (Annotated) ───────────
  if (revealed && state.showAnnotations !== false) {
    ctx.font = `bold 9px ${FONT_MONO}`;
    // Las etiquetas no se pisan: una por latido y con separación mínima.
    // En un canal bajo sólo quedan los puntos: el texto taparía la propia onda.
    const LABEL_GAP = 30;
    const showLabels = plot.h >= 170;
    let lastSysX = -Infinity, lastDiaX = -Infinity;
    let notchOpen = false;
    for (let i = 2; i < coords.length - 2; i++) {
      // El primer punto del intervalo puede iniciar un tramo. Sus cuatro uniones deben ser continuas.
      if (coords[i - 1].breakBefore || coords[i].breakBefore ||
          coords[i + 1].breakBefore || coords[i + 2].breakBefore) continue;
      const v = coords[i].val;
      const isArr = coords[i].isArr;
      const prev2 = coords[i - 2].val;
      const prev = coords[i - 1].val;
      const next = coords[i + 1].val;
      const next2 = coords[i + 2].val;

      // Systolic Peak (Max Local)
      if (v > prev && v > next && v > prev2 && v > next2 && v > midValue) {
        ctx.beginPath();
        ctx.arc(coords[i].x, coords[i].y, CARDIAC_WAVE_CONFIG.SYS_PEAK_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = isArr ? COLORS.PEAK_ARR : '#ffffff';
        ctx.shadowBlur = 10;
        ctx.shadowColor = isArr ? COLORS.PEAK_ARR : COLORS.PEAK_NORMAL;
        ctx.fill();
        ctx.shadowBlur = 0;

        notchOpen = true;
        if (showLabels && coords[i].x - lastSysX >= LABEL_GAP) {
          lastSysX = coords[i].x;
          const lx = Math.max(plot.x + 16, Math.min(plot.x + plot.w - 16, coords[i].x));
          const above = coords[i].y - plot.y > 34;
          // Numerical Annotation (Magnitude)
          ctx.fillStyle = isArr ? COLORS.PEAK_ARR : COLORS.PEAK_NORMAL;
          ctx.textAlign = 'center';
          ctx.fillText(v.toFixed(1), lx, above ? coords[i].y - 11 : coords[i].y + 18);

          // Marker label (SYS or ARR)
          ctx.font = `8px ${FONT_MONO}`;
          ctx.fillStyle = isArr ? '#fecaca' : 'rgba(220, 245, 235, 0.7)';
          ctx.fillText(isArr ? 'ARR' : 'SYS', lx, above ? coords[i].y - 22 : coords[i].y + 28);
          ctx.font = `bold 9px ${FONT_MONO}`;
        }

        // Red Warning Ring for Arrhythmia
        if (isArr) {
          ctx.beginPath();
          ctx.arc(coords[i].x, coords[i].y, CARDIAC_WAVE_CONFIG.ARR_WARNING_RADIUS, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.65)';
          ctx.lineWidth = CARDIAC_WAVE_CONFIG.ARR_WARNING_WIDTH;
          ctx.stroke();
        }
      }

      // Diastolic Valley (Min Local)
      if (v < prev && v < next && v < prev2 && v < next2 && v < midValue) {
        ctx.beginPath();
        ctx.arc(coords[i].x, coords[i].y, CARDIAC_WAVE_CONFIG.DIA_VALLEY_RADIUS, 0, Math.PI * 2);
        ctx.strokeStyle = '#7e97a0';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        notchOpen = false;
        if (showLabels && coords[i].x - lastDiaX >= LABEL_GAP) {
          lastDiaX = coords[i].x;
          const lx = Math.max(plot.x + 16, Math.min(plot.x + plot.w - 16, coords[i].x));
          // Numerical Annotation
          ctx.fillStyle = '#8fa8b0';
          ctx.textAlign = 'center';
          ctx.fillText(v.toFixed(1), lx, coords[i].y + 16);
          ctx.font = `8px ${FONT_MONO}`;
          ctx.fillText('DIA', lx, coords[i].y + 26);
          ctx.font = `bold 9px ${FONT_MONO}`;
        }
      }

      // Dicrotic Notch Detection
      const d1_curr = v - prev;
      const d1_next = next - v;
      // Sólo la primera inflexión descendente tras cada pico: una muesca por latido.
      if (notchOpen && d1_curr < 0 && d1_next > d1_curr && d1_next < 0 && v > midValue) {
         notchOpen = false;
         ctx.beginPath();
         ctx.arc(coords[i].x, coords[i].y, CARDIAC_WAVE_CONFIG.DIC_NOTCH_RADIUS, 0, Math.PI * 2);
         ctx.fillStyle = 'rgba(240, 201, 135, 0.6)';
         ctx.fill();

         if (state.props.quality > 70 && showLabels) {
           ctx.font = `8px ${FONT_MONO}`;
           ctx.fillStyle = 'rgba(240, 201, 135, 0.8)';
           ctx.textAlign = 'left';
           ctx.fillText('DIC', coords[i].x + 6, coords[i].y + 3);
           ctx.textAlign = 'center';
           ctx.font = `bold 9px ${FONT_MONO}`;
         }
      }
    }

  }
  }

  ctx.restore();
}

export function drawAcquisitionOverlay(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const p = state.props;
  const diag = p.diagnostics;
  if (!p.isFingerDetected || p.preserveResults) return;
  if (state.traceRevealed) return;

  const { plot } = state.layout;
  const progress = Math.max(0, Math.min(1, diag?.acquisitionProgress ?? 0));
  const barX = plot.x + 12;
  const barW = plot.w - 24;
  const barH = 4;
  const barY = plot.y + 4;

  ctx.save();
  ctx.fillStyle = 'rgba(140, 178, 190, 0.16)';
  ctx.fillRect(barX, barY, barW, barH);
  const grad = cachedGradient(state.fx, `acq|${barX}|${barW}`, () => {
    const g = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    g.addColorStop(0, 'rgba(126, 224, 180, 0.9)');
    g.addColorStop(1, 'rgba(143, 211, 232, 0.95)');
    return g;
  });
  ctx.fillStyle = grad;
  ctx.fillRect(barX, barY, barW * progress, barH);
  ctx.restore();
}

export function drawTrendStrip(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { trend } = state.layout;
  if (trend.w < 80 || trend.h < 36) return;

  const compact = trend.h < 92;

  ctx.fillStyle = COLORS.PANEL_BG;
  ctx.fillRect(trend.x, trend.y, trend.w, trend.h);
  ctx.strokeStyle = COLORS.PANEL_BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(trend.x + 0.5, trend.y + 0.5, trend.w - 1, trend.h - 1);

  const data = state.bpmTrend;
  const hrv = state.hrv;
  const arrCnt = state.props.arrhythmiaCount ?? 0;

  ctx.font = `bold ${compact ? 9 : 10}px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_PRIMARY;
  ctx.textAlign = 'left';
  ctx.fillText(
    compact ? 'TENDENCIA BPM · 60s' : 'TENDENCIA DEL PULSO · 60 s',
    trend.x + 8,
    trend.y + (compact ? 12 : 14),
  );

  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
  const hrvBits: string[] = [];
  if (hrv.sdnn > 0) hrvBits.push(`SDNN ${hrv.sdnn}`);
  if (hrv.rmssd > 0) hrvBits.push(`RMSSD ${hrv.rmssd}`);
  if (arrCnt > 0) hrvBits.push(`${arrCnt} marcas`);
  if (hrvBits.length > 0 && !compact) {
    ctx.fillText(hrvBits.join(' · '), trend.x + 8, trend.y + 26);
  } else if (hrvBits.length > 0) {
    ctx.textAlign = 'right';
    ctx.fillText(hrvBits.join(' · '), trend.x + trend.w - 8, trend.y + 12);
    ctx.textAlign = 'left';
  }

  if (data.length < 2) {
    ctx.font = `9px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'center';
    ctx.fillText(state.props.isMonitoring ? 'Acumulando lecturas válidas…' : 'La tendencia aparecerá al medir', trend.x + trend.w / 2, trend.y + trend.h / 2 + 4);
    return;
  }

  const padTop = compact ? 24 : 32;
  const padBot = compact ? 10 : 16;
  const padL = compact ? 32 : 36;
  const padR = 8;
  const innerX = trend.x + padL;
  const innerY = trend.y + padTop;
  const innerW = trend.w - padL - padR;
  const innerH = trend.h - padTop - padBot;

  let mn = Infinity;
  let mx = -Infinity;
  let sum = 0;
  for (const point of data) {
    if (point.bpm < mn) mn = point.bpm;
    if (point.bpm > mx) mx = point.bpm;
    sum += point.bpm;
  }
  const avg = sum / data.length;
  const span = Math.max(24, mx - mn + 12);
  const yMin = Math.max(30, Math.floor((mn - 8) / 5) * 5);
  const yMax = yMin + span;

  const yToPx = (v: number) => innerY + innerH - ((v - yMin) / (yMax - yMin)) * innerH;
  const drawBand = (lo: number, hi: number, color: string) => {
    const y1 = Math.max(innerY, yToPx(hi));
    const y2 = Math.min(innerY + innerH, yToPx(lo));
    if (y2 > y1) {
      ctx.fillStyle = color;
      ctx.fillRect(innerX, y1, innerW, y2 - y1);
    }
  };
  drawBand(60, 100, 'rgba(126, 224, 180, 0.09)');
  drawBand(yMin, 60, 'rgba(245, 158, 11, 0.06)');
  drawBand(100, yMax, 'rgba(239, 68, 68, 0.06)');

  const refLines = [
    { v: 60, label: '60', color: 'rgba(245, 158, 11, 0.55)' },
    { v: 100, label: '100', color: 'rgba(239, 68, 68, 0.45)' },
  ];
  for (const ref of refLines) {
    if (ref.v < yMin || ref.v > yMax) continue;
    const y = yToPx(ref.v);
    ctx.strokeStyle = ref.color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerX + innerW, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = ref.color;
    ctx.textAlign = 'left';
    ctx.fillText(ref.label, innerX + 4, y - 3);
  }

  const tickStep = compact ? Math.max(10, Math.ceil(span / 3 / 5) * 5) : span > 50 ? 10 : 5;
  ctx.font = `9px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
  ctx.textAlign = 'right';
  for (let v = yMin; v <= yMax; v += tickStep) {
    const y = yToPx(v);
    ctx.fillText(`${v}`, innerX - 5, y + 3);
    ctx.strokeStyle = 'rgba(140, 178, 190, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(innerX, y);
    ctx.lineTo(innerX + innerW, y);
    ctx.stroke();
  }

  const now = Date.now();
  const tStart = now - TREND_WINDOW_MS;
  const xToPx = (t: number) => innerX + ((t - tStart) / TREND_WINDOW_MS) * innerW;

  for (let s = 0; s <= 60; s += 15) {
    const t = now - s * 1000;
    const x = xToPx(t);
    ctx.strokeStyle = 'rgba(140, 178, 190, 0.1)';
    ctx.beginPath();
    ctx.moveTo(x, innerY);
    ctx.lineTo(x, innerY + innerH);
    ctx.stroke();
    ctx.font = `8px ${FONT_MONO}`;
    ctx.fillStyle = COLORS.TEXT_DIM;
    ctx.textAlign = 'center';
    ctx.fillText(s === 0 ? 'ahora' : `−${s}s`, x, innerY + innerH + (compact ? 9 : 12));
  }

  const coords: { x: number; y: number; isArr: boolean }[] = data.map((point) => ({
    x: xToPx(point.t),
    y: yToPx(point.bpm),
    isArr: point.isArr,
  }));

  ctx.beginPath();
  ctx.moveTo(coords[0].x, innerY + innerH);
  for (const c of coords) ctx.lineTo(c.x, c.y);
  ctx.lineTo(coords[coords.length - 1].x, innerY + innerH);
  ctx.closePath();
  const areaGrad = cachedGradient(state.fx, `foot|${innerY}|${innerH}`, () => {
    const g = ctx.createLinearGradient(0, innerY, 0, innerY + innerH);
    g.addColorStop(0, 'rgba(126, 224, 180, 0.22)');
    g.addColorStop(1, 'rgba(126, 224, 180, 0.02)');
    return g;
  });
  ctx.fillStyle = areaGrad;
  ctx.fill();

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  let seg = 0;
  while (seg < coords.length - 1) {
    const isArr = coords[seg].isArr;
    let end = seg;
    while (end < coords.length - 1 && coords[end + 1].isArr === isArr) end++;
    ctx.beginPath();
    ctx.moveTo(coords[seg].x, coords[seg].y);
    for (let k = seg; k < end; k++) {
      const xc = (coords[k].x + coords[k + 1].x) / 2;
      const yc = (coords[k].y + coords[k + 1].y) / 2;
      ctx.quadraticCurveTo(coords[k].x, coords[k].y, xc, yc);
    }
    ctx.lineTo(coords[end].x, coords[end].y);
    ctx.strokeStyle = isArr ? COLORS.SIGNAL_ARR : COLORS.SIGNAL;
    ctx.lineWidth = isArr ? 2.4 : 2;
    ctx.shadowColor = isArr ? COLORS.SIGNAL_ARR_GLOW : COLORS.SIGNAL_GLOW;
    ctx.shadowBlur = isArr ? 8 : 5;
    ctx.stroke();
    seg = end + 1;
  }
  ctx.shadowBlur = 0;

  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    if (!data[i].isArr && i !== coords.length - 1) continue;
    ctx.beginPath();
    ctx.arc(c.x, c.y, data[i].isArr ? 3.5 : 4, 0, Math.PI * 2);
    ctx.fillStyle = data[i].isArr ? COLORS.SIGNAL_ARR : COLORS.SIGNAL;
    ctx.fill();
    if (data[i].isArr) {
      ctx.font = `bold 7px ${FONT_MONO}`;
      ctx.fillStyle = '#fecaca';
      ctx.textAlign = 'center';
      ctx.fillText('!', c.x, c.y - 8);
    }
  }

  const avgY = yToPx(avg);
  ctx.strokeStyle = 'rgba(143, 211, 232, 0.5)';
  ctx.setLineDash([2, 3]);
  ctx.beginPath();
  ctx.moveTo(innerX, avgY);
  ctx.lineTo(innerX + innerW, avgY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = `8px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_INFO;
  ctx.textAlign = 'right';
  ctx.fillText(`media ${Math.round(avg)}`, innerX + innerW - 4, avgY - 4);

  ctx.font = `9px ${FONT_MONO}`;
  ctx.fillStyle = COLORS.TEXT_DIM;
  ctx.textAlign = 'left';
  ctx.fillText(
    `min ${Math.round(mn)} · max ${Math.round(mx)}`,
    innerX,
    trend.y + trend.h - 4,
  );
  if (!compact) {
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(251, 113, 133, 0.85)';
    ctx.fillText('● intervalo marcado', innerX + innerW, trend.y + trend.h - 4);
  }
}

export function drawFooter(ctx: CanvasRenderingContext2D, state: PpgRenderState): void {
  const { footer } = state.layout;
  if (footer.h < 28) return;
  ctx.save();
  ctx.fillStyle = 'rgba(5, 11, 14, 0.96)';
  ctx.fillRect(footer.x, footer.y, footer.w, footer.h);
  ctx.strokeStyle = 'rgba(140, 175, 185, 0.18)';
  ctx.beginPath(); ctx.moveTo(footer.x + 12, footer.y); ctx.lineTo(footer.x + footer.w - 12, footer.y); ctx.stroke();
  const hrv = state.hrv;
  const enough = state.props.rrIntervals.filter(isPhysiologicalRR).length >= 3;
  const cells = [
    { label: 'IBI', value: state.ibiDisplay > 0 ? `${state.ibiDisplay} ms` : '—', color: COLORS.PEAK_NORMAL },
    { label: 'SDNN', value: enough ? `${hrv.sdnn} ms` : '—', color: '#a8bfb4' },
    { label: 'RMSSD', value: enough ? `${hrv.rmssd} ms` : '—', color: '#a8bfb4' },
    { label: 'pNN50', value: enough ? `${hrv.pnn50}%` : '—', color: '#a8bfb4' },
    { label: 'CV', value: enough ? hrv.cv.toFixed(2) : '—', color: '#a8bfb4' },
  ];
  const wide = footer.w >= 800;
  const cellW = (wide ? Math.min(660, footer.w * .62) : footer.w - 24) / cells.length;
  cells.forEach((c, i) => {
    const x = footer.x + 12 + i * cellW;
    ctx.textAlign = 'left';
    ctx.font = `9px ${FONT_MONO}`;
    ctx.fillStyle = '#a9c2b6';
    ctx.fillText(c.label, x, footer.y + 12);
    fitLabel(ctx, c.value, cellW - 6, 11);
    ctx.fillStyle = c.color;
    ctx.fillText(c.value, x, footer.y + 29);
  });
  if (wide) {
    const rhythm = buildRhythmPanel(state.props.arrhythmiaStatus, state.props.arrhythmiaCount, state.props.rrIntervals, state.hrv);
    ctx.textAlign = 'right';
    ctx.font = `10px ${FONT_MONO}`;
    ctx.fillStyle = rhythm.level === 'danger' ? '#fca5a5' : '#a9c2b6';
    ctx.fillText(rhythm.title, footer.x + footer.w - 20, footer.y + 14);
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = '#8fb0a2';
    ctx.fillText('Variabilidad del pulso · sin diagnóstico ECG', footer.x + footer.w - 20, footer.y + 30);
  }
  ctx.restore();
}
