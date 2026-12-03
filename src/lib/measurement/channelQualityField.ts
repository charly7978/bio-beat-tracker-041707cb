/**
 * CHANNEL QUALITY FIELD — verdad física por canal RGB y por objetivo.
 *
 * Responde la pregunta que el veredicto de colocación NO responde: no "¿hay
 * pulso?" sino "¿qué tan buena es la señal que cada modalidad necesita?".
 *
 * Cada canal reporta su modulación relativa (AC/DC), si su DC es utilizable
 * (ni tan oscuro ni saturado) y una calidad [0..1]. Los objetivos derivan el
 * MÍNIMO sobre los canales que cada modalidad exige: SpO₂ necesita rojo Y
 * verde sanos a la vez; un promedio escondería el canal muerto.
 *
 * Todo sale de valores ya medidos por el pipeline (AC/DC por canal, periodicidad,
 * movimiento, cobertura, saturación). Son índices de calidad interna en unidades
 * de cámara — no porcentajes clínicos ni scores inventados.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp01 } from '@/utils/math';

export type ChannelName = 'RED' | 'GREEN' | 'BLUE';

export interface ChannelQuality {
  /** Modulación relativa AC/DC [0..∞); se normaliza contra PI_REF. */
  modulation: number;
  /** DC dentro de rango utilizable (ni subexpuesto ni cortado). */
  usableDc: boolean;
  /** Calidad del canal [0..1]: modulación sana y DC usable. */
  quality: number;
}

export interface ChannelFieldObjectives {
  /** FC/RR: basta UN canal pulsátil + periodicidad. */
  hr: number;
  /** SpO₂: exige los dos canales de la razón (rojo y verde) sanos a la vez. */
  spo2: number;
  /** PA: morfología del latido → pulso limpio + periodicidad sostenida. */
  bp: number;
  /** Respiración: modulación lenta → estabilidad (poco movimiento + contacto). */
  respiration: number;
}

export interface ChannelQualityField {
  red: ChannelQuality;
  green: ChannelQuality;
  blue: ChannelQuality;
  /** Canal más débil de los que SpO₂ exige (rojo/verde). */
  bottleneck: ChannelName | null;
  objectives: ChannelFieldObjectives;
  timestamp: number;
}

export interface ChannelFieldInput {
  timestamp: number;
  /** Amplitud AC por canal (unidades de cámara, ya medida por el pipeline). */
  ac: { red: number; green: number; blue: number };
  /** Nivel DC por canal (unidades de cámara). */
  dc: { red: number; green: number; blue: number };
  /** Periodicidad espectral del pulso [0..1] (medida, no estimada). */
  periodicity: number;
  /** Score de movimiento [0..1] (mayor = peor). */
  motion: number;
  /** Cobertura del contacto [0..1]. */
  coverage: number;
  /** Fracción de píxeles saturados [0..1]. */
  saturation: number;
}

const C = {
  /** PI RAW (AC/DC) que representa modulación plena — misma referencia que PRESSURE.PI_REF. */
  PI_FULL: VITAL_THRESHOLDS.PRESSURE.PI_REF,
  /** DC mínimo utilizable: por debajo el canal es subexposición, no tejido. */
  DC_MIN: VITAL_THRESHOLDS.FINGER.MAINTAIN_MIN_RED,
  /** DC máximo utilizable: por encima el canal está cortado por el sensor. */
  DC_MAX: 250,
  /** Piso de periodicidad para que el objetivo HR/BP no sea cero con pulso real. */
  PERIODICITY_REF: VITAL_THRESHOLDS.QUALITY.WAVE_PERIODICITY_REF,
} as const;

function channelQuality(ac: number, dc: number, saturation: number): ChannelQuality {
  const usableDc = Number.isFinite(dc) && dc >= C.DC_MIN && dc <= C.DC_MAX;
  const modulation = usableDc && dc > 0 && Number.isFinite(ac)
    ? Math.abs(ac) / dc
    : 0;
  const pulseNorm = clamp01(modulation / C.PI_FULL);
  // La saturación global castiga a todos los canales: un frame quemado no
  // tiene ratio-of-ratios válido aunque un canal concreto se salve.
  const quality = usableDc ? pulseNorm * (1 - clamp01(saturation)) : 0;
  return { modulation, usableDc, quality };
}

/**
 * Construye el campo de calidad por canal y por objetivo.
 * Función pura: mismos datos → mismo campo (auditable y testeable).
 */
export function buildChannelQualityField(input: ChannelFieldInput): ChannelQualityField {
  const saturation = clamp01(input.saturation);
  const red = channelQuality(input.ac.red, input.dc.red, saturation);
  const green = channelQuality(input.ac.green, input.dc.green, saturation);
  const blue = channelQuality(input.ac.blue, input.dc.blue, saturation);

  const periodicity = clamp01(input.periodicity / Math.max(1e-6, C.PERIODICITY_REF));
  const motion = clamp01(input.motion);
  const coverage = clamp01(input.coverage);

  // HR/BP: el mejor canal disponible, ponderado por periodicidad.
  const bestPulse = Math.max(red.quality, green.quality, blue.quality);
  const hr = bestPulse * (0.5 + 0.5 * periodicity);
  const bp = bestPulse * periodicity;

  // SpO₂: mínimo entre los dos canales de la razón — el eslabón más débil manda.
  const spo2Channel = Math.min(red.quality, green.quality);
  const spo2 = spo2Channel * (1 - saturation);

  // Respiración: estabilidad del contacto, no amplitud de pulso.
  const respiration = (1 - motion) * (0.4 + 0.6 * coverage);

  const bottleneck: ChannelName | null =
    red.quality <= green.quality ? 'RED' : 'GREEN';

  return {
    red,
    green,
    blue,
    bottleneck,
    objectives: { hr, spo2, bp, respiration },
    timestamp: input.timestamp,
  };
}
