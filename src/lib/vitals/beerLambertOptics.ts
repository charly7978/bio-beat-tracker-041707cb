/**
 * OPTICA DE BEER–LAMBERT MODIFICADA (mBLL) PARA PPG DE CÁMARA.
 *
 * Módulo puro (sin React, DOM ni temporizadores) que implementa la física óptica
 * del cálculo de saturación:
 *
 *   R = ΔA(rojo) / ΔA(verde) = ε_rojo(S) / (ε_verde(S) · k)
 *
 * donde ε_i(S) = S·ε_HbO2(λ_i) + (1−S)·ε_Hb(λ_i) y k = ℓ_verde/ℓ_rojo es la
 * relación de camino pulsátil entre canales. Despejando S:
 *
 *   S = (ε_Hb,rojo − q·ε_Hb,verde) /
 *       [(ε_Hb,rojo − ε_HbO2,rojo) + q·(ε_HbO2,verde − ε_Hb,verde)]
 *   q = R · k
 *
 * Esta es la inversión exacta de la ley (Jacques, J. Biomed. Opt. 29(S3):
 * S33313, 2024; Caltech BE/EE/MedE 189), no una curva empírica.
 *
 * ── Temperatura ─────────────────────────────────────────────────────────────
 * La temperatura de color correlacionada (CCT) del iluminante, medida por el
 * ISP de la cámara, desplaza el centroide espectral efectivo de cada canal de
 * color. El módulo integra la radiancia de cuerpo negro de Planck ponderada por
 * la respuesta gaussiana del canal para obtener la longitud de onda efectiva.
 * Al cambiar la CCT cambian los coeficientes de extinción efectivos y, por
 * tanto, la curva R→SpO2. Es una corrección óptica real, no una temperatura
 * corporal estimada.
 *
 * ── Coeficientes de extinción ───────────────────────────────────────────────
 * Tabla de coeficientes de extinción molar de HbO2 y Hb en agua, compilada por
 * Scott Prahl (Oregon Medical Laser Center) a partir de medidas de W. B.
 * Gratzer (MRC, Holly Hill) y N. Kollias (Wellman Labs, Harvard). Unidades
 * cm⁻¹·M⁻¹ (decádicas); como la fórmula usa cocientes, el factor 2.303 de
 * conversión a coeficiente de absorción se cancela.
 *
 *   https://omlc.org/spectra/hemoglobin/summary.html
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const O = VITAL_THRESHOLDS.OPTICAL;

export interface HemoglobinExtinction {
  /** Coeficiente de extinción molar de la oxihemoglobina (cm⁻¹·M⁻¹). */
  hbo2: number;
  /** Coeficiente de extinción molar de la desoxihemoglobina (cm⁻¹·M⁻¹). */
  hb: number;
}

export interface ChannelBand {
  centerNm: number;
  fwhmNm: number;
}

export interface ChannelWavelengths {
  redNm: number;
  greenNm: number;
}

export interface OpticalRatioState {
  saturation: number;
  ratio: number;
  pathRatio: number;
  wavelengths: ChannelWavelengths;
}

/**
 * Tabla Prahl 520–700 nm en pasos de 2 nm: [λ, ε_HbO2, ε_Hb].
 * Sólo se incluye la región visible usada por los canales rojo y verde.
 */
const HEMOGLOBIN_TABLE: ReadonlyArray<readonly [number, number, number]> = [
  [520, 24202.4, 31589.6],
  [522, 26450.4, 32851.2],
  [524, 29269.2, 34397.6],
  [526, 32496.4, 35944],
  [528, 35990, 37490],
  [530, 39956.8, 39036.4],
  [532, 43876, 40584],
  [534, 46924, 42088],
  [536, 49752, 43592],
  [538, 51712, 45092],
  [540, 53236, 46592],
  [542, 53292, 48148],
  [544, 52096, 49708],
  [546, 49868, 51268],
  [548, 46660, 52496],
  [550, 43016, 53412],
  [552, 39675.2, 54080],
  [554, 36815.2, 54520],
  [556, 34476.8, 54540],
  [558, 33456, 54164],
  [560, 32613.2, 53788],
  [562, 32620, 52276],
  [564, 33915.6, 50572],
  [566, 36495.2, 48828],
  [568, 40172, 46948],
  [570, 44496, 45072],
  [572, 49172, 43340],
  [574, 53308, 41716],
  [576, 55540, 40092],
  [578, 54728, 38467.6],
  [580, 50104, 37020],
  [582, 43304, 35676.4],
  [584, 34639.6, 34332.8],
  [586, 26600.4, 32851.6],
  [588, 19763.2, 31075.2],
  [590, 14400.8, 28324.4],
  [592, 10468.4, 25470],
  [594, 7678.8, 22574.8],
  [596, 5683.6, 19800],
  [598, 4504.4, 17058.4],
  [600, 3200, 14677.2],
  [602, 2664, 13622.4],
  [604, 2128, 12567.6],
  [606, 1789.2, 11513.2],
  [608, 1647.6, 10477.6],
  [610, 1506, 9443.6],
  [612, 1364.4, 8591.2],
  [614, 1222.8, 7762],
  [616, 1110, 7344.8],
  [618, 1026, 6927.2],
  [620, 942, 6509.6],
  [622, 858, 6193.2],
  [624, 774, 5906.8],
  [626, 707.6, 5620],
  [628, 658.8, 5366.8],
  [630, 610, 5148.8],
  [632, 561.2, 4930.8],
  [634, 512.4, 4730.8],
  [636, 478.8, 4602.4],
  [638, 460.4, 4473.6],
  [640, 442, 4345.2],
  [642, 423.6, 4216.8],
  [644, 405.2, 4088.4],
  [646, 390.4, 3965.08],
  [648, 379.2, 3857.6],
  [650, 368, 3750.12],
  [652, 356.8, 3642.64],
  [654, 345.6, 3535.16],
  [656, 335.2, 3427.68],
  [658, 325.6, 3320.2],
  [660, 319.6, 3226.56],
  [662, 314, 3140.28],
  [664, 308.4, 3053.96],
  [666, 302.8, 2967.68],
  [668, 298, 2881.4],
  [670, 294, 2795.12],
  [672, 290, 2708.84],
  [674, 285.6, 2627.64],
  [676, 282, 2554.4],
  [678, 279.2, 2481.16],
  [680, 277.6, 2407.92],
  [682, 276, 2334.68],
  [684, 274.4, 2261.48],
  [686, 272.8, 2188.24],
  [688, 274.4, 2115],
  [690, 276, 2051.96],
  [692, 277.6, 2000.48],
  [694, 279.2, 1949.04],
  [696, 282, 1897.56],
  [698, 286, 1846.08],
  [700, 290, 1794.28],
];

const TABLE_MIN_NM = HEMOGLOBIN_TABLE[0][0];
const TABLE_MAX_NM = HEMOGLOBIN_TABLE[HEMOGLOBIN_TABLE.length - 1][0];

/** Clamp numérico local (evita dependencias de UI en un módulo puro). */
function clamp(value: number, low: number, high: number): number {
  return value < low ? low : value > high ? high : value;
}

function clampSaturation(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, 1) : 0;
}

/** Coeficientes de extinción molar interpolados linealmente en λ (nm). */
export function hemoglobinExtinction(nm: number): HemoglobinExtinction {
  if (!Number.isFinite(nm)) return { hbo2: 0, hb: 0 };
  const clamped = clamp(nm, TABLE_MIN_NM, TABLE_MAX_NM);
  const index = clamp(
    Math.floor((clamped - TABLE_MIN_NM) / 2),
    0,
    HEMOGLOBIN_TABLE.length - 2,
  );
  const [lambda0, hbo2_0, hb0] = HEMOGLOBIN_TABLE[index];
  const [lambda1, hbo2_1, hb1] = HEMOGLOBIN_TABLE[index + 1];
  const span = lambda1 - lambda0;
  const t = span > 0 ? clamp((clamped - lambda0) / span, 0, 1) : 0;
  return {
    hbo2: hbo2_0 + (hbo2_1 - hbo2_0) * t,
    hb: hb0 + (hb1 - hb0) * t,
  };
}

/** Radiancia espectral de Planck (unidades relativas; el cociente la normaliza). */
export function planckRadiance(nm: number, temperatureK: number): number {
  if (!Number.isFinite(nm) || nm <= 0 || !Number.isFinite(temperatureK) || temperatureK <= 0) {
    return 0;
  }
  const lambdaM = nm * 1e-9;
  const h = 6.62607015e-34;
  const c = 2.99792458e8;
  const kB = 1.380649e-23;
  const exponent = (h * c) / (lambdaM * kB * temperatureK);
  if (exponent > 700) return 0;
  return (2 * h * c * c) / Math.pow(lambdaM, 5) / (Math.exp(exponent) - 1);
}

/** Respuesta gaussiana normalizada del filtro de color del canal. */
function channelResponse(nm: number, band: ChannelBand): number {
  if (!(band.fwhmNm > 0)) return 0;
  const sigma = band.fwhmNm / 2.3548200450309493;
  const z = (nm - band.centerNm) / sigma;
  return Math.exp(-0.5 * z * z);
}

/**
 * Longitud de onda efectiva del canal: centroide de la radiancia del iluminante
 * ponderada por la respuesta del filtro. Una CCT más alta desplaza el centroide
 * hacia el azul, igual que el espectro de cuerpo negro.
 */
export function effectiveChannelWavelength(band: ChannelBand, cctK: number): number {
  const temperature = Number.isFinite(cctK) && cctK > 0 ? cctK : O.DEFAULT_ILLUMINANT_CCT_K;
  let weighted = 0;
  let weight = 0;
  for (let nm = 400; nm <= 820; nm += 1) {
    const w = planckRadiance(nm, temperature) * channelResponse(nm, band);
    weighted += nm * w;
    weight += w;
  }
  return weight > 1e-12 ? weighted / weight : band.centerNm;
}

const RED_BAND: ChannelBand = { centerNm: O.RED_CENTER_NM, fwhmNm: O.RED_FWHM_NM };
const GREEN_BAND: ChannelBand = { centerNm: O.GREEN_CENTER_NM, fwhmNm: O.GREEN_FWHM_NM };

/** Longitudes de onda efectivas de los canales rojo y verde para una CCT. */
export function channelWavelengths(cctK: number | null | undefined): ChannelWavelengths {
  const temperature = Number.isFinite(cctK) ? Number(cctK) : O.DEFAULT_ILLUMINANT_CCT_K;
  return {
    redNm: effectiveChannelWavelength(RED_BAND, temperature),
    greenNm: effectiveChannelWavelength(GREEN_BAND, temperature),
  };
}

/** Cociente teórico ε_rojo(S)/ε_verde(S) a una saturación dada. */
export function extinctionRatioForSaturation(
  saturation: number,
  wavelengths: ChannelWavelengths,
): number {
  const s = clampSaturation(saturation);
  const red = hemoglobinExtinction(wavelengths.redNm);
  const green = hemoglobinExtinction(wavelengths.greenNm);
  const redAtS = red.hb + s * (red.hbo2 - red.hb);
  const greenAtS = green.hb + s * (green.hbo2 - green.hb);
  return greenAtS > 1e-9 ? redAtS / greenAtS : 0;
}

/** Cociente de ratios R que produce una saturación para una relación de camino k. */
export function ratioForSaturation(
  saturation: number,
  pathRatio: number,
  wavelengths: ChannelWavelengths,
): number {
  const k = Number.isFinite(pathRatio) && pathRatio > 0 ? pathRatio : O.NOMINAL_PATH_RATIO;
  const q = extinctionRatioForSaturation(saturation, wavelengths);
  return k > 0 ? q / k : 0;
}

/**
 * Inversión exacta de la mBLL: saturación [0..1] a partir de R y de la relación
 * de camino pulsátil k.
 */
export function saturationFromRatio(
  ratio: number,
  pathRatio: number,
  wavelengths: ChannelWavelengths,
): number {
  if (!Number.isFinite(ratio) || ratio <= 0 || !Number.isFinite(pathRatio) || pathRatio <= 0) {
    return 0;
  }
  const q = ratio * pathRatio;
  const red = hemoglobinExtinction(wavelengths.redNm);
  const green = hemoglobinExtinction(wavelengths.greenNm);
  const numerator = red.hb - q * green.hb;
  const denominator = red.hb - red.hbo2 + q * (green.hbo2 - green.hb);
  if (Math.abs(denominator) < 1e-9) return 0;
  return clampSaturation(numerator / denominator);
}

/**
 * Relación de camino pulsátil k que hace que la mBLL reproduzca una medida de
 * referencia (SpO2 y R medidos en las mismas condiciones ópticas).
 */
export function pathRatioForReference(
  saturation: number,
  ratio: number,
  wavelengths: ChannelWavelengths,
): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  const q = extinctionRatioForSaturation(saturation, wavelengths);
  return q > 0 ? q / ratio : 0;
}

/**
 * Sensibilidad dS/d(ln k) en el punto de operación. Convierte un sesgo de
 * saturación conocido (p. ej. el publicado para presión de contacto) en un
 * cambio físico de la relación de camino pulsátil.
 */
export function saturationSensitivityToLogPathRatio(
  saturation: number,
  pathRatio: number,
  wavelengths: ChannelWavelengths,
): number {
  const k = Number.isFinite(pathRatio) && pathRatio > 0 ? pathRatio : O.NOMINAL_PATH_RATIO;
  const baseline = ratioForSaturation(saturation, k, wavelengths);
  if (!(baseline > 0)) return 0;
  const h = 1e-3;
  const high = saturationFromRatio(baseline * Math.exp(h), k, wavelengths);
  const low = saturationFromRatio(baseline * Math.exp(-h), k, wavelengths);
  return (high - low) / (2 * h);
}

/**
 * Densidad óptica de Beer–Lambert para una intensidad de cámara 0–255.
 * Se usa +1 para evitar log(0) en el píxel negro.
 */
export function opticalDensity(intensity: number): number {
  if (!Number.isFinite(intensity)) return 0;
  const clamped = clamp(intensity, 0, 255);
  return -Math.log((clamped + 1) / 256);
}

/** Estado óptico completo (R, k, longitudes de onda y saturación) en un punto. */
export function opticalStateFromRatio(
  ratio: number,
  pathRatio: number,
  wavelengths: ChannelWavelengths,
): OpticalRatioState {
  const k = Number.isFinite(pathRatio) && pathRatio > 0 ? pathRatio : O.NOMINAL_PATH_RATIO;
  return {
    saturation: saturationFromRatio(ratio, k, wavelengths),
    ratio,
    pathRatio: k,
    wavelengths,
  };
}
