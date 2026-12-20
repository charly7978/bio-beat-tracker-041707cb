/**
 * CALIBRACIÓN FÍSICA DE SpO2 Y PA SOBRE LA LEY DE BEER–LAMBERT MODIFICADA.
 *
 * Sustituye los offsets aditivos por dos ajustes con significado físico:
 *
 *  1. SpO2: la medida de referencia de un oxímetro fija la relación de camino
 *     pulsátil k = ℓ_verde/ℓ_rojo del sensor del usuario. Con k fijada, la
 *     inversión exacta de la mBLL reproduce la referencia en las condiciones
 *     ópticas medidas (CCT del iluminante y presión de contacto). No se suma
 *     ningún porcentaje a la salida.
 *
 *  2. PA: la referencia de un tensiómetro fija los parámetros físicos del
 *     modelo de Windkessel — resistencia periférica y compliancia arterial —
 *     que producen la MAP y la presión de pulso de referencia. En condiciones
 *     equivalentes, la rama física calibrada domina la fusión.
 *
 * La temperatura de entrada es la CCT del iluminante medida por la cámara; la
 * presión es el grado continuo del modelo transmural. Ambas son magnitudes
 * realmente observadas por el pipeline. Cuando la medición actual se aleja de
 * las condiciones de calibración, el peso del ajuste decae de forma gaussiana:
 * la app no extrapola una calibración fuera de su dominio de validez.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import { clamp, clamp01Finite } from '@/utils/math';
import {
  channelWavelengths,
  pathRatioForReference,
  saturationFromRatio,
  saturationSensitivityToLogPathRatio,
  type ChannelWavelengths,
} from './beerLambertOptics';

const O = VITAL_THRESHOLDS.OPTICAL;
const BP = VITAL_THRESHOLDS.BP;

export interface OpticalEnvironment {
  /** Temperatura de color del iluminante medida por el ISP (K), si existe. */
  illuminantCctK: number | null;
  /** Grado continuo del modelo transmural: 0 leve, 0.5 óptimo, 1 excesivo. */
  contactPressureScore: number;
  /** Índice de blanqueo medido [0..1]. */
  blanching: number;
  /** Sellado óptico medido [0..1]. */
  seal: number;
}

export interface SpO2OpticalCalibration {
  model: 'MBLL_V1';
  /** Relación de camino pulsátil verde/rojo del sensor calibrado. */
  pathRatio: number;
  referenceSpo2: number;
  referenceR: number;
  referenceEnvironment: OpticalEnvironment;
  referenceWavelengths: ChannelWavelengths;
  createdAt: number;
}

export interface BpMorphologyIndices {
  resistanceIndex: number;
  complianceIndex: number;
  reflectionIndex: number;
}

export interface BpPhysicalCalibration {
  model: 'WINDKESSEL_V1';
  /** Índices realmente observados al tomar la referencia; ausentes en perfiles antiguos. */
  referenceIndices?: BpMorphologyIndices;
  resistanceRef: number;
  complianceRef: number;
  mapRef: number;
  ppRef: number;
  referenceSystolic: number;
  referenceDiastolic: number;
  referenceEnvironment: OpticalEnvironment;
  createdAt: number;
}

export interface SpO2OpticalState {
  saturationPct: number;
  rawSaturationPct: number;
  ratio: number;
  pathRatio: number;
  referencePathRatio: number;
  wavelengths: ChannelWavelengths;
  pressureBiasPct: number;
  pressureAdjusted: boolean;
  calibrated: boolean;
}

export interface BpCalibrationApplication {
  resistanceIndex: number;
  complianceIndex: number;
  reflectionIndex: number;
  calibrationWeight: number;
  pressureQuality: number;
}

export const DEFAULT_OPTICAL_ENVIRONMENT: OpticalEnvironment = {
  illuminantCctK: null,
  contactPressureScore: 0.5,
  blanching: 0,
  seal: 0,
};

function finiteOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Normaliza y acota una observación de entorno óptico. */
export function normalizeOpticalEnvironment(
  input?: Partial<OpticalEnvironment> | null,
): OpticalEnvironment {
  const rawCct = input?.illuminantCctK;
  const cct = typeof rawCct === 'number' && Number.isFinite(rawCct) && rawCct > 0
    ? clamp(rawCct, O.MIN_ILLUMINANT_CCT_K, O.MAX_ILLUMINANT_CCT_K)
    : null;
  return {
    illuminantCctK: cct,
    contactPressureScore: clamp01Finite(finiteOr(input?.contactPressureScore, 0.5)),
    blanching: clamp01Finite(finiteOr(input?.blanching, 0)),
    seal: clamp01Finite(finiteOr(input?.seal, 0)),
  };
}

/**
 * Peso de validez de una calibración bajo las condiciones actuales. Decae con
 * la distancia a las condiciones de referencia; si falta la CCT en algún lado,
 * se conserva un peso parcial en vez de afirmar una coincidencia inexistente.
 */
export function calibrationConditionWeight(
  environment: OpticalEnvironment,
  reference: OpticalEnvironment,
): number {
  const pressureTolerance = Math.max(1e-3, O.CALIBRATION_PRESSURE_TOLERANCE);
  const dp = (environment.contactPressureScore - reference.contactPressureScore) / pressureTolerance;
  const pressureWeight = Math.exp(-0.5 * dp * dp);

  let temperatureWeight = 0.9;
  if (environment.illuminantCctK !== null && reference.illuminantCctK !== null) {
    const dt = (environment.illuminantCctK - reference.illuminantCctK) /
      Math.max(1, O.CALIBRATION_TEMP_TOLERANCE_K);
    temperatureWeight = Math.exp(-0.5 * dt * dt);
  } else if (environment.illuminantCctK === null && reference.illuminantCctK === null) {
    // Ambos usan la CCT nominal del mismo modelo óptico: las condiciones son
    // equivalentes aunque el ISP no publique el valor.
    temperatureWeight = 1;
  }
  return clamp01Finite(pressureWeight * temperatureWeight);
}

/** Calidad del apoyo en presión para morfología PWA (0.5 = óptimo). */
export function pressureMorphologyQuality(pressureScore: number): number {
  const p = clamp01Finite(pressureScore);
  return clamp01Finite(1 - Math.abs(p - 0.5) / 0.5);
}

/**
 * Construye el perfil óptico de SpO2 a partir de una referencia real.
 * Devuelve null si la referencia o el cociente medido no son utilizables: no se
 * inventa un perfil cuando falta la evidencia.
 */
export function buildSpo2OpticalProfile(input: {
  referenceSpo2: number;
  ratio: number;
  environment?: Partial<OpticalEnvironment> | null;
  createdAt?: number;
}): SpO2OpticalCalibration | null {
  const spo2 = input.referenceSpo2;
  const ratio = input.ratio;
  if (!Number.isFinite(spo2) || spo2 < VITAL_THRESHOLDS.SPO2.MIN_VALID || spo2 > VITAL_THRESHOLDS.SPO2.MAX_VALID) {
    return null;
  }
  if (!Number.isFinite(ratio) || ratio < VITAL_THRESHOLDS.SPO2.R_VALUE_MIN || ratio > VITAL_THRESHOLDS.SPO2.R_VALUE_MAX) {
    return null;
  }
  const environment = normalizeOpticalEnvironment(input.environment);
  const wavelengths = channelWavelengths(environment.illuminantCctK);
  const pathRatio = pathRatioForReference(spo2 / 100, ratio, wavelengths);
  if (!Number.isFinite(pathRatio) || pathRatio < O.PATH_RATIO_MIN || pathRatio > O.PATH_RATIO_MAX) {
    return null;
  }
  return {
    model: 'MBLL_V1',
    pathRatio,
    referenceSpo2: spo2,
    referenceR: ratio,
    referenceEnvironment: environment,
    referenceWavelengths: wavelengths,
    createdAt: input.createdAt ?? Date.now(),
  };
}

/**
 * Resuelve la saturación actual con la mBLL. La presión de contacto se corrige
 * en la relación de camino pulsátil usando el sesgo máximo publicado (1.9 pp)
 * como cota, y la CCT entra por las longitudes de onda efectivas.
 */
export function resolveSpo2OpticalState(input: {
  ratio: number;
  environment?: Partial<OpticalEnvironment> | null;
  profile?: SpO2OpticalCalibration | null;
}): SpO2OpticalState | null {
  const ratio = input.ratio;
  if (!Number.isFinite(ratio) || ratio <= 0) return null;

  const environment = normalizeOpticalEnvironment(input.environment);
  const profile = input.profile ?? null;
  const wavelengths = channelWavelengths(environment.illuminantCctK);
  const referencePathRatio = profile && Number.isFinite(profile.pathRatio) && profile.pathRatio > 0
    ? profile.pathRatio
    : O.NOMINAL_PATH_RATIO;
  const referencePressure = profile
    ? profile.referenceEnvironment.contactPressureScore
    : 0.5;

  const rawSaturation = saturationFromRatio(ratio, referencePathRatio, wavelengths);
  const sensitivity = saturationSensitivityToLogPathRatio(
    rawSaturation,
    referencePathRatio,
    wavelengths,
  );

  const requestedBiasPct = O.PRESSURE_BIAS_PCT_FULL_SCALE *
    (environment.contactPressureScore - referencePressure);
  const pressureBiasPct = clamp(
    requestedBiasPct,
    -O.PRESSURE_BIAS_MAX_PCT,
    O.PRESSURE_BIAS_MAX_PCT,
  );

  let pathRatio = referencePathRatio;
  const targetDeltaSaturation = -pressureBiasPct / 100;
  if (Math.abs(targetDeltaSaturation) > 1e-9 && Math.abs(sensitivity) > 1e-6) {
    const deltaLogK = clamp(targetDeltaSaturation / sensitivity, -0.6, 0.6);
    pathRatio = clamp(
      referencePathRatio * Math.exp(deltaLogK),
      O.PATH_RATIO_MIN,
      O.PATH_RATIO_MAX,
    );
  }

  const saturation = saturationFromRatio(ratio, pathRatio, wavelengths);
  return {
    saturationPct: saturation * 100,
    rawSaturationPct: rawSaturation * 100,
    ratio,
    pathRatio,
    referencePathRatio,
    wavelengths,
    pressureBiasPct,
    pressureAdjusted: Math.abs(pathRatio - referencePathRatio) > 1e-9,
    calibrated: !!profile,
  };
}

/**
 * Construye la calibración física de PA: invierte las ecuaciones de Windkessel
 * para obtener la resistencia y la compliancia que reproducen la MAP y la PP de
 * la referencia del tensiómetro.
 */
export function buildBpPhysicalCalibration(input: {
  referenceSystolic: number;
  referenceDiastolic: number;
  indices: BpMorphologyIndices;
  environment?: Partial<OpticalEnvironment> | null;
  createdAt?: number;
}): BpPhysicalCalibration | null {
  const systolic = input.referenceSystolic;
  const diastolic = input.referenceDiastolic;
  if (!Number.isFinite(systolic) || !Number.isFinite(diastolic)) return null;
  if (!Number.isFinite(input.indices.resistanceIndex) ||
      !Number.isFinite(input.indices.complianceIndex) ||
      !Number.isFinite(input.indices.reflectionIndex)) return null;
  if (systolic < BP.SYSTOLIC_MIN || systolic > BP.SYSTOLIC_MAX) return null;
  if (diastolic < BP.DIASTOLIC_MIN || diastolic > BP.DIASTOLIC_MAX) return null;
  const pp = systolic - diastolic;
  if (pp < BP.PP_MIN || pp > BP.PP_MAX || diastolic >= systolic) return null;

  const mapRef = diastolic + pp / 3;
  if (mapRef < BP.MAP_MIN || mapRef > BP.MAP_MAX) return null;

  const reflection = clamp01Finite(finiteOr(input.indices.reflectionIndex, 0));
  const resistanceRef = clamp(
    (mapRef - BP.MAP_MIN) / (BP.MAP_MAX - BP.MAP_MIN),
    0,
    1,
  );
  const reflectedPp = reflection * (BP.PP_MAX - BP.PP_MIN) * BP.REFLECTION_PP_FRAC;
  const complianceRef = clamp(
    1 - (pp - BP.PP_MIN - reflectedPp) / (BP.PP_MAX - BP.PP_MIN),
    0.05,
    1,
  );

  return {
    model: 'WINDKESSEL_V1',
    referenceIndices: { ...input.indices },
    resistanceRef,
    complianceRef,
    mapRef,
    ppRef: pp,
    referenceSystolic: systolic,
    referenceDiastolic: diastolic,
    referenceEnvironment: normalizeOpticalEnvironment(input.environment),
    createdAt: input.createdAt ?? Date.now(),
  };
}

/**
 * Mezcla los índices morfológicos medidos con los parámetros físicos
 * calibrados, ponderando por la cercanía de las condiciones actuales.
 */
export function applyBpPhysicalCalibration(input: {
  indices: BpMorphologyIndices;
  environment?: Partial<OpticalEnvironment> | null;
  calibration?: BpPhysicalCalibration | null;
  /** Calidad morfológica [0..100]; una señal pobre no debe heredar la referencia. */
  signalQuality?: number;
}): BpCalibrationApplication {
  const environment = normalizeOpticalEnvironment(input.environment);
  const calibration = input.calibration ?? null;
  const pressureQuality = pressureMorphologyQuality(environment.contactPressureScore);
  const reference = calibration?.referenceIndices;
  if (!calibration || !reference || !Number.isFinite(reference.resistanceIndex) ||
      !Number.isFinite(reference.complianceIndex) || !Number.isFinite(reference.reflectionIndex)) {
    return {
      resistanceIndex: clamp01Finite(input.indices.resistanceIndex),
      complianceIndex: clamp(clamp01Finite(input.indices.complianceIndex), 0.05, 1),
      reflectionIndex: clamp01Finite(input.indices.reflectionIndex),
      calibrationWeight: 0,
      pressureQuality,
    };
  }

  const signalGate = input.signalQuality === undefined
    ? 1
    : clamp((input.signalQuality - 30) / 50, 0, 1);
  const condition = calibrationConditionWeight(environment, calibration.referenceEnvironment);
  const weight = clamp01Finite(condition * O.CALIBRATION_MAX_WEIGHT * signalGate);
  return {
    resistanceIndex: clamp01Finite(
      input.indices.resistanceIndex +
      (calibration.resistanceRef - reference.resistanceIndex) * weight,
    ),
    complianceIndex: clamp(
      input.indices.complianceIndex +
      (calibration.complianceRef - reference.complianceIndex) * weight,
      0.05,
      1,
    ),
    reflectionIndex: clamp01Finite(input.indices.reflectionIndex),
    calibrationWeight: weight,
    pressureQuality,
  };
}

