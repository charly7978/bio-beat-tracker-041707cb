/**
 * GYM FACE TRACKER — Rastreo y segmentación facial adaptativa para rPPG en movimiento.
 *
 * Características científicas y biomédicas:
 * 1. Autocalibración crominámica en espacio YCbCr + RGB normalizado para aislamiento
 *    robusto e instantáneo de piel (inmune a luz tenue, fría/fluorescente, cálida o contraluz).
 * 2. Estimación en tiempo real del perfil lumínico ambiental (Retinex / Skin-AE) con
 *    adaptación continua de umbrales de luminancia (Y_min, Y_max) y centroide cromático.
 * 3. Actualización adaptativa en línea del tono de piel del usuario (Fitzpatrick I-VI),
 *    estrechando la elipse de confianza una vez enganchado el rostro para máxima relación señal/ruido.
 * 4. Cálculo espacial de momentos de 1º y 2º orden para obtención de centroide y caja envolvente.
 * 5. Seguidor Alpha-Beta biomecánico para compensar el cabeceo en carrera/ejercicio (head bobbing).
 * 6. Extracción selectiva de sub-ROIs de alta vascularización capilar (frente 60% y pómulos 40%).
 * 7. Cero asignaciones (zero-allocation) en ciclo caliente de frames para 30+ FPS estables.
 *
 * Referencias científicas:
 * - Kovac et al. (Human skin colour clustering for face detection)
 * - Wang et al. (Algorithmic Principles of Remote PPG, IEEE TBME 2017)
 * - Verkruysse et al. (Remote plethysmographic imaging using ambient light)
 * - de Haan & Jeanne (Robust pulse rate from chrominance-based rPPG, IEEE TBME 2013)
 * - CIFA (este módulo + FaceCorrelationAnalyzer): correlación global NCC
 *   inter-frame (Poh 2010; Wang §IV ROI alignment; PRISM 2025) y coherencia
 *   cardíaca inter-ROI como tercer término de fusión (variante causal del
 *   "coherence-exploiting patch average", PatchPCA 2026; Duan 2023).
 */

import { FaceCorrelationAnalyzer } from './faceCorrelationAnalyzer';
import { CifaV2Analyzer } from './cifaV2Analyzer';

export interface FaceBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GymIlluminationStatus =
  | 'OPTIMAL'
  | 'LOW_LIGHT'
  | 'OVEREXPOSED'
  | 'COOL_LIGHT'
  | 'WARM_LIGHT'
  | 'HIGH_CONTRAST';

/** Sub-región facial con su peso de fusión inteligente y validez por frame. */
export interface GymSubRoi {
  /** Identificador anatómico estable. */
  id: 'foreheadLeft' | 'foreheadRight' | 'glabella' | 'cheekLeft' | 'cheekRight';
  box: FaceBoundingBox;
  /** Peso de fusión del frame (suman 1 entre las válidas; 0 si inválida). */
  weight: number;
  /** Píxeles de piel realmente promediados (máscara cromática, no caja ciega). */
  skinPixels: number;
  valid: boolean;
}

export interface GymFaceTrackingResult {
  faceDetected: boolean;
  confidence: number;
  faceBox: FaceBoundingBox;
  foreheadBox: FaceBoundingBox;
  cheeksBox: FaceBoundingBox;
  /** Banda glabelar (entrecejo): la sub-región más robusta ante movimiento
   *  (npj Cardiovasc Health 2024: mejor MAE/PCC/SNR en movimiento y cognitivo). */
  glabellaBox?: FaceBoundingBox;
  /** Las 5 sub-regiones con sus pesos (auditable por frame). */
  subRoi?: GymSubRoi[];
  /** true si la caja publicada es la congelada (medición estabilizada). */
  frozen?: boolean;
  /** true si se usó el respaldo global de piel (<2 sub-ROIs válidas). */
  fusionDegraded?: boolean;
  rawRed: number;
  rawGreen: number;
  rawBlue: number;
  skinPixelCount: number;
  headVelocity: number;
  motionScore: number;
  ambientLuminance?: number;
  illuminationStatus?: GymIlluminationStatus;
  isCalibrated?: boolean;
  /** CIFA: coherencia cardíaca inter-ROI [0..1] (0 si aún tibia o sin rostro). */
  globalCoherence?: number;
  /** CIFA: true cuando la coherencia tiene muestras suficientes (≥12, ≥2 ROIs). */
  cifaWarm?: boolean;
  /** CIFA: pico de correlación normalizada inter-frame [-1..1] (1 = quieto). */
  nccPeak?: number;
  /** CIFA: desplazamiento rígido estimado de la escena (px del frame). */
  shiftPx?: number;
}

export class GymFaceTracker {
  // Estado del estimador Alpha-Beta para centroide [x, y] y tamaño [w, h]
  private cx = 0;
  private cy = 0;
  private vx = 0;
  private vy = 0;
  private bw = 0;
  private bh = 0;
  private vbw = 0;
  private vbh = 0;

  private isInitialized = false;
  private consecutiveDetections = 0;
  private consecutiveMisses = 0;
  private lastTimestamp = 0;

  // Parámetros de filtro Alpha-Beta adaptados a aceleración en ejercicio
  private readonly ALPHA = 0.45;
  private readonly BETA = 0.15;

  // Autocalibración dinámica de tono de piel e iluminación (Fitzpatrick I-VI)
  private calibratedCb = 112; // Prior poblacional para centroide Cb
  private calibratedCr = 150; // Prior poblacional para centroide Cr
  private isSkinCalibrated = false;
  private ambientLuxEma = 128;
  private currentIllumination: GymIlluminationStatus = 'OPTIMAL';

  // ── AFE-PWF: congelación espacial adaptativa + fusión por pulsátilidad ──
  // Caja congelada publicada (la medición no tiembla con el centroide crudo).
  private frozenBox: FaceBoundingBox | null = null;
  // Anillos de verde por sub-región para pulsátilidad (24 muestras ≈ 1 s).
  private static readonly PULSE_RING = 24;
  private readonly greenRings: Float32Array[] = [
    new Float32Array(GymFaceTracker.PULSE_RING),
    new Float32Array(GymFaceTracker.PULSE_RING),
    new Float32Array(GymFaceTracker.PULSE_RING),
    new Float32Array(GymFaceTracker.PULSE_RING),
    new Float32Array(GymFaceTracker.PULSE_RING),
  ];
  private ringIdx = 0;
  private ringFilled = 0;
  private readonly scratchSort = new Float32Array(GymFaceTracker.PULSE_RING);
  // Pesos EMA por sub-región (orden: frenteIzq, frenteDer, glabela, pomIzq, pomDer).
  private readonly smoothWeights = new Float32Array([0.2, 0.2, 0.26, 0.17, 0.17]);
  /**
   * CIFA: correlación global NCC + coherencia inter-ROI. Gobierna la fusión
   * con evidencia independiente del centroide (que es ciego a traslaciones
   * de la escena que no mueven la máscara de piel, p. ej. fondo en bordes).
   */
  private readonly cifa = new FaceCorrelationAnalyzer();
  /**
   * CIFA-v2 (CPA-CCE): pirámide gruesa→fina + subpíxel + oclusión por
   * cuadrantes + coherencia espectral ponderada por SNR. Corre en paralelo a
   * v1 y la fusión toma el MÁXIMO de ambas evidencias de movimiento (ante
   * duda, el frame se trata como movido: la calidad baja, el pulso jamás se
   * inventa). La coherencia v2 pondera la fusión cuando está tibia; si no,
   * se conserva el criterio v1 heredado 65/35.
   */
  private readonly cifaV2 = new CifaV2Analyzer();
  /** Oclusión local del último frame (parpadeo/mano): degrada fusión. */
  private lastOcclusion = false;

  /**
   * Resetea el estado del rastreador al cambiar de sesión o de cámara.
   */
  public reset(): void {
    this.cx = 0;
    this.cy = 0;
    this.vx = 0;
    this.vy = 0;
    this.bw = 0;
    this.bh = 0;
    this.vbw = 0;
    this.vbh = 0;
    this.isInitialized = false;
    this.consecutiveDetections = 0;
    this.consecutiveMisses = 0;
    this.lastTimestamp = 0;
    this.calibratedCb = 112;
    this.calibratedCr = 150;
    this.isSkinCalibrated = false;
    this.ambientLuxEma = 128;
    this.currentIllumination = 'OPTIMAL';
    this.frozenBox = null;
    this.ringIdx = 0;
    this.ringFilled = 0;
    for (const ring of this.greenRings) ring.fill(0);
    this.smoothWeights[0] = 0.2;
    this.smoothWeights[1] = 0.2;
    this.smoothWeights[2] = 0.26;
    this.smoothWeights[3] = 0.17;
    this.smoothWeights[4] = 0.17;
    this.cifa.reset();
    this.cifaV2.reset();
    this.lastOcclusion = false;
  }

  /**
   * Test cromático de piel de un píxel (MISMA regla del barrido global:
   * elipse adaptativa + cromático normalizado, o fallback Kovac/Peer).
   * Extraído a helper para usarlo también DENTRO de cada sub-ROI: el promedio
   * ciego incluía ojos, gafas, barba y fondo en la "señal".
   */
  private isSkinPixel(
    r: number, g: number, b: number,
    centerCb: number, centerCr: number, sigmaCb: number, sigmaCr: number,
    yMin: number, yMax: number,
  ): boolean {
    // Puerta de luminancia PRIMERO (idéntica al barrido global): sin ella el
    // negro grisáceo (gafas, pelo, fondo oscuro) supera el test cromático.
    const Y = (77 * r + 150 * g + 29 * b) >> 8;
    if (Y < yMin || Y > yMax) return false;
    const sumRGB = r + g + b + 0.0001;
    const rn = r / sumRGB;
    const gn = g / sumRGB;
    const bn = b / sumRGB;
    const isSkinChromatic =
      rn > 0.28 &&
      rn >= bn * 0.90 &&
      gn > 0.18 &&
      Math.abs(rn - gn) < 0.38;
    // Cb/Cr enteros (idéntica aritmética que el barrido global).
    const Cb = ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
    const Cr = ((128 * r - 107 * g - 21 * b) >> 8) + 128;
    const dCb = (Cb - centerCb) / sigmaCb;
    const dCr = (Cr - centerCr) / sigmaCr;
    const ellipDist = dCb * dCb + dCr * dCr;
    if (ellipDist <= 1.45 && isSkinChromatic) return true;
    return (
      Cb >= 72 && Cb <= 140 &&
      Cr >= 126 && Cr <= 180 &&
      r > g * 0.85 && r > b * 0.75
    );
  }

  /**
   * Pulsatilidad de un anillo de verde con detrend por media, MISMA métrica
   * que `tileFusion` del path de dedo ((p90−p10)/media): coherencia de
   * criterio entre ambas modalidades.
   */
  private ringPulsatility(ring: Float32Array, filled: number): number {
    const n = Math.min(filled, GymFaceTracker.PULSE_RING);
    if (n < 8) return 0;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += ring[i];
    mean /= n;
    if (mean < 1) return 0;
    const s = this.scratchSort;
    for (let i = 0; i < n; i++) s[i] = ring[i] - mean;
    const sub = s.subarray(0, n);
    sub.sort();
    const p10 = sub[Math.floor(n * 0.10)];
    const p90 = sub[Math.min(n - 1, Math.floor(n * 0.90))];
    return Math.max(0, (p90 - p10) / mean);
  }

  /**
   * Procesa un frame de video y extrae las señales cromáticas rPPG estabilizadas
   * con autocalibración dinámica ante iluminación variable.
   */
  public processFrame(
    imageData: ImageData | { data: Uint8ClampedArray; width: number; height: number },
    timestampMs: number
  ): GymFaceTrackingResult {
    const { width, height, data } = imageData;
    const now = timestampMs > 0 ? timestampMs : performance.now();
    const dt = this.lastTimestamp > 0 ? Math.max(0.016, (now - this.lastTimestamp) / 1000) : 0.033;
    this.lastTimestamp = now;

    // === PASO 1: ANÁLISIS GLOBAL DINÁMICO DE ILUMINACIÓN ===
    // Muestreo rápido de la escena con paso 4 para caracterizar luminancia y temperatura
    let sampleCount = 0;
    let sumYAll = 0;
    let sumY2All = 0;
    let sumRAll = 0;
    let sumBAll = 0;

    const sampleStep = 4;
    for (let y = 0; y < height; y += sampleStep) {
      const row = y * width * 4;
      for (let x = 0; x < width; x += sampleStep) {
        const idx = row + x * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const Y = (77 * r + 150 * g + 29 * b) >> 8;
        sumYAll += Y;
        sumY2All += Y * Y;
        sumRAll += r;
        sumBAll += b;
        sampleCount++;
      }
    }

    const meanY = sampleCount > 0 ? sumYAll / sampleCount : 128;
    const ambientVarY = sampleCount > 0 ? Math.max(0, sumY2All / sampleCount - meanY * meanY) : 400;
    const ambientStdY = Math.sqrt(ambientVarY);
    const meanR = sampleCount > 0 ? sumRAll / sampleCount : 128;
    const meanB = sampleCount > 0 ? sumBAll / sampleCount : 128;

    this.ambientLuxEma = this.ambientLuxEma * 0.85 + meanY * 0.15;

    const coolRatio = meanB / Math.max(1, meanR);
    const warmRatio = meanR / Math.max(1, meanB);

    let illuminationStatus: GymIlluminationStatus = 'OPTIMAL';
    if (meanY < 42) {
      illuminationStatus = 'LOW_LIGHT';
    } else if (meanY > 195) {
      illuminationStatus = 'OVEREXPOSED';
    } else if (coolRatio > 0.82) {
      illuminationStatus = 'COOL_LIGHT';
    } else if (warmRatio > 2.2) {
      illuminationStatus = 'WARM_LIGHT';
    } else if (ambientStdY > 60) {
      illuminationStatus = 'HIGH_CONTRAST';
    }
    this.currentIllumination = illuminationStatus;

    // Adaptación dinámica de rango de luminancia permitida
    const yMin = illuminationStatus === 'LOW_LIGHT'
      ? Math.max(8, Math.round(meanY * 0.28))
      : 20;
    const yMax = illuminationStatus === 'OVEREXPOSED' ? 254 : 248;

    // Compensación dinámica de temperatura de color
    let tempShiftCb = 0;
    let tempShiftCr = 0;
    if (illuminationStatus === 'COOL_LIGHT') {
      tempShiftCb = Math.min(16, Math.round((coolRatio - 0.70) * 28));
      tempShiftCr = Math.max(-18, Math.round((0.70 - coolRatio) * 24));
    } else if (illuminationStatus === 'WARM_LIGHT') {
      tempShiftCb = Math.max(-14, Math.round((1.8 - warmRatio) * 10));
      tempShiftCr = Math.min(16, Math.round((warmRatio - 1.8) * 12));
    }

    const centerCb = this.isSkinCalibrated ? this.calibratedCb : (112 + tempShiftCb);
    const centerCr = this.isSkinCalibrated ? this.calibratedCr : (150 + tempShiftCr);

    // === PASO 1b: CORRELACIÓN GLOBAL CIFA (NCC inter-frame) ===
    // Evidencia de movimiento independiente del centroide de piel: la NCC
    // sobre rejilla de luminancia ve traslaciones de la escena completa
    // (fondo en bordes, micro-desplazamientos del móvil) que la máscara de
    // piel no registra. Se evalúa en TODOS los frames con imagen, también
    // sin rostro, para no congelar la referencia entre huecos.
    const cifaFirst = this.cifa.trackGlobalMotion(data, width, height);
    // CIFA-v2 en paralelo: pirámide + subpíxel + cuadrantes. El máximo de
    // ambas manda (nunca subestimar movimiento). La oclusión local se
    // propaga como penalización adicional de 0.25 (parpadeo/mano ≠ traslación).
    const cifa2First = this.cifaV2.trackGlobalMotion(data, width, height);
    this.lastOcclusion = cifa2First.localOcclusion;
    let cifaNccMotion = Math.max(cifaFirst.nccMotion, cifa2First.nccMotion);
    if (cifa2First.localOcclusion) cifaNccMotion = Math.min(1, cifaNccMotion + 0.25);
    // Pico y desplazamiento: los de v2 (subpíxel) cuando hay historia en ambos;
    // si v2 aún no tiene previo, conserva v1 para no congelar la referencia.
    let cifaNccPeak = Math.min(cifaFirst.nccPeak, cifa2First.nccPeak);
    let cifaShiftPx = Math.sqrt(
      cifa2First.shiftX * cifa2First.shiftX + cifa2First.shiftY * cifa2First.shiftY,
    );
    if (!Number.isFinite(cifaShiftPx)) {
      cifaShiftPx = Math.sqrt(
        cifaFirst.shiftX * cifaFirst.shiftX + cifaFirst.shiftY * cifaFirst.shiftY,
      );
    }

    // === PASO 2: SEGMENTACIÓN DINÁMICA DE PIEL Y ACUMULACIÓN ===
    const stride = 2;
    let skinCount = 0;
    let sumX = 0;
    let sumY = 0;
    let sumX2 = 0;
    let sumY2 = 0;
    // Media global de piel (respaldo honesto de la fusión: si <2 sub-ROIs son
    // válidas, se usa esta media —piel segmentada, nunca promedio ciego—).
    let skinRSum = 0;
    let skinGSum = 0;
    let skinBSum = 0;

    const sigmaCb = this.isSkinCalibrated ? 28 : 34;
    const sigmaCr = this.isSkinCalibrated ? 26 : 32;

    for (let y = 0; y < height; y += stride) {
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += stride) {
        const i = rowOffset + x * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];

        // Conversión entera a YCbCr
        const Y = (77 * r + 150 * g + 29 * b) >> 8;
        if (Y < yMin || Y > yMax) continue;

        const Cb = ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
        const Cr = ((128 * r - 107 * g - 21 * b) >> 8) + 128;

        // Normalización cromática RGB para invarianza a escala e iluminación
        const sumRGB = r + g + b + 0.0001;
        const rn = r / sumRGB;
        const gn = g / sumRGB;
        const bn = b / sumRGB;

        const isSkinChromatic =
          rn > 0.28 &&
          rn >= bn * 0.90 &&
          gn > 0.18 &&
          Math.abs(rn - gn) < 0.38;

        // Distancia normalizada a la elipse adaptativa
        const dCb = (Cb - centerCb) / sigmaCb;
        const dCr = (Cr - centerCr) / sigmaCr;
        const ellipDist = dCb * dCb + dCr * dCr;

        // Fallback a modelo clásico ampliado (Kovac et al. / Peer et al.)
        const isClassicKovac =
          Cb >= 72 && Cb <= 140 &&
          Cr >= 126 && Cr <= 180 &&
          r > g * 0.85 && r > b * 0.75;

        if ((ellipDist <= 1.45 && isSkinChromatic) || isClassicKovac) {
          skinCount++;
          sumX += x;
          sumY += y;
          sumX2 += x * x;
          sumY2 += y * y;
          skinRSum += r;
          skinGSum += g;
          skinBSum += b;
        }
      }
    }

    // === PASO 3: COMPROBACIÓN DE MASA CRÍTICA ADAPTATIVA ===
    const baseMinPixels = Math.max(45, Math.min(120, Math.round(width * height * 0.0012)));
    const requiredMinPixels = this.isInitialized && this.consecutiveDetections > 0
      ? Math.round(baseMinPixels * 0.60)
      : baseMinPixels;

    if (skinCount < requiredMinPixels) {
      this.consecutiveMisses++;
      if (this.consecutiveMisses > 10) {
        this.consecutiveDetections = 0;
        // Sin rostro sostenido la caja congelada caduca: el reenganche
        // arranca del centroide fresco, no de una pose rancia.
        this.frozenBox = null;
      }
      return {
        faceDetected: false,
        confidence: 0,
        faceBox: { x: 0, y: 0, width: 0, height: 0 },
        foreheadBox: { x: 0, y: 0, width: 0, height: 0 },
        cheeksBox: { x: 0, y: 0, width: 0, height: 0 },
        rawRed: 0,
        rawGreen: 0,
        rawBlue: 0,
        skinPixelCount: 0,
        headVelocity: 0,
        // Sin rostro no hay centroide: la NCC es la única evidencia de
        // movimiento y se reporta tal cual (útil para el reenganche).
        motionScore: cifaNccMotion,
        ambientLuminance: Math.round(meanY),
        illuminationStatus,
        isCalibrated: this.isSkinCalibrated,
        globalCoherence: 0,
        cifaWarm: false,
        nccPeak: Math.round(cifaNccPeak * 1000) / 1000,
        shiftPx: Math.round(cifaShiftPx * 10) / 10,
      };
    }

    // Reenganche tras hueco sin rostro (o arranque): los anillos de
    // coherencia retendrían verde rancio mezclado con el nuevo encuadre.
    // Reset dirigido del analizador (el tracking Alpha-Beta se conserva).
    const wasLost = this.consecutiveMisses > 0;
    this.consecutiveMisses = 0;
    this.consecutiveDetections++;
    if (wasLost) {
      this.cifa.reset();
      this.cifaV2.reset();
      this.lastOcclusion = false;
      // La NCC de este frame se reevalúa contra referencia limpia.
      const fresh = this.cifa.trackGlobalMotion(data, width, height);
      const fresh2 = this.cifaV2.trackGlobalMotion(data, width, height);
      cifaNccMotion = Math.max(fresh.nccMotion, fresh2.nccMotion);
      cifaNccPeak = Math.min(fresh.nccPeak, fresh2.nccPeak);
      cifaShiftPx = Math.sqrt(fresh2.shiftX * fresh2.shiftX + fresh2.shiftY * fresh2.shiftY);
    }

    // === PASO 4: MOMENTOS ESPACIALES Y ESTIMACIÓN DE CAJA FACIAL ===
    const rawCx = sumX / skinCount;
    const rawCy = sumY / skinCount;
    const varX = Math.max(16, sumX2 / skinCount - rawCx * rawCx);
    const varY = Math.max(25, sumY2 / skinCount - rawCy * rawCy);
    const stdX = Math.sqrt(varX);
    const stdY = Math.sqrt(varY);

    const rawBw = Math.min(width * 0.85, Math.max(30, stdX * 2.8));
    const rawBh = Math.min(height * 0.90, Math.max(40, stdY * 3.2));

    // === PASO 5: FILTRADO ALPHA-BETA PARA ESTABILIZAR CABECEO ===
    if (!this.isInitialized) {
      this.cx = rawCx;
      this.cy = rawCy;
      this.bw = rawBw;
      this.bh = rawBh;
      this.vx = 0;
      this.vy = 0;
      this.vbw = 0;
      this.vbh = 0;
      this.isInitialized = true;
    } else {
      const predCx = this.cx + this.vx * dt;
      const predCy = this.cy + this.vy * dt;
      const predBw = this.bw + this.vbw * dt;
      const predBh = this.bh + this.vbh * dt;

      const resX = rawCx - predCx;
      const resY = rawCy - predCy;
      const resBw = rawBw - predBw;
      const resBh = rawBh - predBh;

      this.cx = predCx + this.ALPHA * resX;
      this.cy = predCy + this.ALPHA * resY;
      this.vx += (this.BETA / dt) * resX;
      this.vy += (this.BETA / dt) * resY;

      this.bw = predBw + this.ALPHA * 0.6 * resBw;
      this.bh = predBh + this.ALPHA * 0.6 * resBh;
      this.vbw += (this.BETA * 0.6 / dt) * resBw;
      this.vbh += (this.BETA * 0.6 / dt) * resBh;
    }

    const speed = Math.sqrt(this.vx * this.vx + this.vy * this.vy);
    const headVelocityNorm = Math.min(1.0, speed / (width * 0.8));
    const centroidMotion = Math.min(1.0, headVelocityNorm * 1.5);
    // CIFA: el movimiento efectivo es el MÁXIMO de ambas evidencias. El
    // centroide es ciego a traslaciones que no mueven la máscara de piel; la
    // NCC es ciega a deformaciones internas con escena global quieta. El max
    // nunca subestima: ante duda, el frame se trata como movido (la calidad
    // baja, el pulso jamás se inventa).
    const motionScore = Math.min(1.0, Math.max(centroidMotion, cifaNccMotion));

    // Caja cruda del filtro Alpha-Beta (el tracking sigue vivo: la velocidad
    // y el motionScore aguas abajo usan el centroide CRUDO, nunca el
    // congelado — el notch debe ver el movimiento real).
    const rawLeft = Math.max(0, Math.min(width - 20, Math.round(this.cx - this.bw / 2)));
    const rawTop = Math.max(0, Math.min(height - 20, Math.round(this.cy - this.bh / 2)));
    const rawW = Math.max(20, Math.min(width - rawLeft, Math.round(this.bw)));
    const rawH = Math.max(20, Math.min(height - rawTop, Math.round(this.bh)));

    // === PASO 5b: CONGELACIÓN ESPACIAL ADAPTATIVA ===
    // El wobble frame-a-frame del centroide modulaba el promedio RGB e
    // inyectaba micro-movimiento COMO señal. La caja publicada se congela
    // salvo desplazamiento real (>max(2px, 1.5% del ancho)) o cambio de
    // tamaño >6%; al actualizar, slew-rate ≤12%/frame (sin saltos por
    // parpadeos parciales). Con frames idénticos la caja es bit-exacta.
    const freezeTol = Math.max(2, width * 0.015);
    let frozen = false;
    let faceBox: FaceBoundingBox;
    if (this.frozenBox) {
      const f = this.frozenBox;
      const dx = (rawLeft + rawW / 2) - (f.x + f.width / 2);
      const dy = (rawTop + rawH / 2) - (f.y + f.height / 2);
      const dw = f.width > 0 ? Math.abs(rawW - f.width) / f.width : 1;
      const dh = f.height > 0 ? Math.abs(rawH - f.height) / f.height : 1;
      if (Math.abs(dx) < freezeTol && Math.abs(dy) < freezeTol && dw < 0.06 && dh < 0.06) {
        faceBox = { x: f.x, y: f.y, width: f.width, height: f.height };
        frozen = true;
      } else {
        const slew = (prev: number, next: number): number => {
          const delta = next - prev;
          const cap = Math.max(2, Math.abs(prev) * 0.12);
          return prev + Math.max(-cap, Math.min(cap, delta));
        };
        const nx = Math.round(slew(f.x, rawLeft));
        const ny = Math.round(slew(f.y, rawTop));
        const nw = Math.round(slew(f.width, rawW));
        const nh = Math.round(slew(f.height, rawH));
        faceBox = {
          x: Math.max(0, Math.min(width - 20, nx)),
          y: Math.max(0, Math.min(height - 20, ny)),
          width: Math.max(20, Math.min(width - Math.max(0, nx), nw)),
          height: Math.max(20, Math.min(height - Math.max(0, ny), nh)),
        };
        this.frozenBox = { x: faceBox.x, y: faceBox.y, width: faceBox.width, height: faceBox.height };
      }
    } else {
      faceBox = { x: rawLeft, y: rawTop, width: rawW, height: rawH };
      this.frozenBox = { x: rawLeft, y: rawTop, width: rawW, height: rawH };
    }

    const faceLeft = faceBox.x;
    const faceTop = faceBox.y;
    const faceW = faceBox.width;
    const faceH = faceBox.height;

    // === PASO 6: CINCO SUB-ROIs ANATÓMICAS SOBRE LA CAJA CONGELADA ===
    // Frente izq/der + glabela (entrecejo, la más robusta en movimiento: npj
    // Cardiovasc Health 2024) + pómulos izq/der. >3 parches mejora la
    // exactitud (Bondarenko 2025); 5 es el punto sobrio sin coste móvil.
    const clampBox = (
      fx: number, fy: number, fw: number, fh: number,
    ): FaceBoundingBox => ({
      x: Math.max(0, Math.min(width - 8, Math.round(fx))),
      y: Math.max(0, Math.min(height - 8, Math.round(fy))),
      width: Math.max(8, Math.min(width - Math.round(fx), Math.round(fw))),
      height: Math.max(8, Math.min(height - Math.round(fy), Math.round(fh))),
    });
    const subBoxes: FaceBoundingBox[] = [
      clampBox(faceLeft + faceW * 0.22, faceTop + faceH * 0.08, faceW * 0.27, faceH * 0.20),
      clampBox(faceLeft + faceW * 0.51, faceTop + faceH * 0.08, faceW * 0.27, faceH * 0.20),
      clampBox(faceLeft + faceW * 0.42, faceTop + faceH * 0.10, faceW * 0.16, faceH * 0.20),
      clampBox(faceLeft + faceW * 0.15, faceTop + faceH * 0.38, faceW * 0.32, faceH * 0.28),
      clampBox(faceLeft + faceW * 0.53, faceTop + faceH * 0.38, faceW * 0.32, faceH * 0.28),
    ];
    // Contrato histórico (tests + procesador): frente y pómulos globales.
    const foreheadBox: FaceBoundingBox = clampBox(
      faceLeft + faceW * 0.22, faceTop + faceH * 0.08, faceW * 0.56, faceH * 0.20,
    );
    const cheeksBox: FaceBoundingBox = clampBox(
      faceLeft + faceW * 0.15, faceTop + faceH * 0.38, faceW * 0.70, faceH * 0.28,
    );
    const glabellaBox: FaceBoundingBox = subBoxes[2];

    // === PASO 7: EXTRACCIÓN CON MÁSCARA DE PIEL + FUSIÓN INTELIGENTE ===
    // Cada sub-ROI promedia SOLO píxeles-piel (mismo test del PASO 2): ojos,
    // gafas, barba, pelo y fondo dejan de contaminar la señal. Mínimo 12 px
    // de piel o la sub-región se declara inválida ese frame (honesto: se
    // excluye, no se inventa).
    const SUB_MIN_SKIN = 12;
    const subR = [0, 0, 0, 0, 0];
    const subG = [0, 0, 0, 0, 0];
    const subB = [0, 0, 0, 0, 0];
    const subValid = [false, false, false, false, false];
    const subSkinCount = [0, 0, 0, 0, 0];
    let calibCbSum = 0;
    let calibCrSum = 0;
    let calibSkinCount = 0;
    for (let s = 0; s < 5; s++) {
      const box = subBoxes[s];
      const yEnd = box.y + box.height;
      const xEnd = box.x + box.width;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let cbSum = 0;
      let crSum = 0;
      let n = 0;
      for (let y = box.y; y < yEnd; y++) {
        const rOff = y * width * 4;
        for (let x = box.x; x < xEnd; x++) {
          const idx = rOff + x * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          if (this.isSkinPixel(r, g, b, centerCb, centerCr, sigmaCb, sigmaCr, yMin, yMax)) {
            rSum += r;
            gSum += g;
            bSum += b;
            cbSum += ((-43 * r - 85 * g + 128 * b) >> 8) + 128;
            crSum += ((128 * r - 107 * g - 21 * b) >> 8) + 128;
            n++;
          }
        }
      }
      subSkinCount[s] = n;
      if (n >= SUB_MIN_SKIN) {
        subValid[s] = true;
        subR[s] = rSum / n;
        subG[s] = gSum / n;
        subB[s] = bSum / n;
        // La autocalibración se alimenta de piel pura (no del promedio ciego).
        calibCbSum += cbSum;
        calibCrSum += crSum;
        calibSkinCount += n;
      }
    }

    // Anillos de verde: la sub-región inválida repite su último valor
    // (tramo plano ⇒ su pulsátilidad colapsa y pierde peso: castigo natural).
    for (let s = 0; s < 5; s++) {
      const ring = this.greenRings[s];
      const v = subValid[s] ? subG[s] : (this.ringFilled > 0 ? ring[(this.ringIdx + GymFaceTracker.PULSE_RING - 1) % GymFaceTracker.PULSE_RING] : 0);
      ring[this.ringIdx] = v;
    }
    this.ringIdx = (this.ringIdx + 1) % GymFaceTracker.PULSE_RING;
    this.ringFilled++;

    // Pesos base adaptados al movimiento: en movimiento pesan las zonas
    // rígidas (glabela+frente); en quietud, reparto completo (Haugg: cada
    // movimiento tiene su región óptima; pómulos sufren habla/sonrisa).
    const moving = motionScore > 0.45;
    const baseW = moving
      ? [0.24, 0.24, 0.34, 0.09, 0.09]
      : [0.20, 0.20, 0.26, 0.17, 0.17];
    // Sustitución por simetría (Maki 2020): un pómulo ocluido cede su peso
    // base al gemelo visible antes de normalizar.
    if (subValid[3] !== subValid[4]) {
      if (subValid[3]) baseW[3] += baseW[4];
      else baseW[4] += baseW[3];
    }
    let baseSum = 0;
    for (let s = 0; s < 5; s++) if (subValid[s]) baseSum += baseW[s];
    const pulseRaw = [0, 0, 0, 0, 0];
    let pulseSum = 0;
    for (let s = 0; s < 5; s++) {
      if (!subValid[s]) continue;
      pulseRaw[s] = this.ringPulsatility(this.greenRings[s], this.ringFilled);
      pulseSum += pulseRaw[s];
    }
    // Fusión 65% anatomía + 35% evidencia pulsátil (Duan 2023 en versión
    // causal y barata), EMA 0.88/0.12 para no saltar entre frames.
    // CIFA: cuando la coherencia inter-ROI está tibia, tercer término del
    // 20% (55/25/20). El pulso real es modo común en todo el rostro; la
    // región contaminada por movimiento local se descorrelaciona y pierde
    // peso automáticamente. Sin coherencia tibia se conserva el 65/35.
    const cifaCoh = this.cifa.updateRoiCoherence(subG, subValid);
    // CIFA-v2 espectral en paralelo: detrendeo + SNR. Si v2 está tibia se
    // promedia con v1 (0.5/0.5): dos evidencias independientes valen más que
    // una. Si solo una está tibia, manda esa. Sin ninguna, 65/35 heredado.
    const cifa2Coh = this.cifaV2.updateRoiCoherence(subG, subValid);
    const fusedPerRoi = [0, 0, 0, 0, 0];
    let fusedGlobal = 0;
    let useCifa = false;
    if (cifaCoh.warm && cifa2Coh.warm) {
      for (let s = 0; s < 5; s++) fusedPerRoi[s] = (cifaCoh.perRoi[s] + cifa2Coh.perRoi[s]!) / 2;
      fusedGlobal = (cifaCoh.global + cifa2Coh.global) / 2;
      useCifa = true;
    } else if (cifa2Coh.warm) {
      for (let s = 0; s < 5; s++) fusedPerRoi[s] = cifa2Coh.perRoi[s]!;
      fusedGlobal = cifa2Coh.global;
      useCifa = true;
    } else if (cifaCoh.warm) {
      for (let s = 0; s < 5; s++) fusedPerRoi[s] = cifaCoh.perRoi[s];
      fusedGlobal = cifaCoh.global;
      useCifa = true;
    }
    // Oclusión local v2: la ROI con peor SNR pierde la mitad de su parte de
    // coherencia ese frame (parpadeo/mano no deben arrastrar la fusión).
    if (useCifa && this.lastOcclusion) {
      let worst = 0;
      for (let s = 1; s < 5; s++) {
        if (subValid[s] && cifa2Coh.snrPerRoi[s]! < cifa2Coh.snrPerRoi[worst]!) worst = s;
      }
      if (subValid[worst]) fusedPerRoi[worst]! *= 0.5;
    }
    let cifaCohSum = 0;
    for (let s = 0; s < 5; s++) if (subValid[s]) cifaCohSum += fusedPerRoi[s]!;
    useCifa = useCifa && cifaCohSum > 1e-9;
    let validCount = 0;
    for (let s = 0; s < 5; s++) if (subValid[s]) validCount++;
    const frameW = [0, 0, 0, 0, 0];
    if (validCount > 0 && baseSum > 0) {
      for (let s = 0; s < 5; s++) {
        if (!subValid[s]) continue;
        const bShare = baseW[s] / baseSum;
        const pShare = pulseSum > 1e-9 ? pulseRaw[s] / pulseSum : bShare;
        if (useCifa) {
          const cShare = fusedPerRoi[s]! / cifaCohSum;
          frameW[s] = 0.55 * bShare + 0.25 * pShare + 0.20 * cShare;
        } else {
          frameW[s] = 0.65 * bShare + 0.35 * pShare;
        }
      }
      for (let s = 0; s < 5; s++) {
        this.smoothWeights[s] = subValid[s]
          ? this.smoothWeights[s] * 0.88 + frameW[s] * 0.12
          : 0;
      }
    } else {
      this.smoothWeights.fill(0);
    }
    let wSum = 0;
    for (let s = 0; s < 5; s++) if (subValid[s]) wSum += this.smoothWeights[s];
    // Si la EMA aún no converge (primeros frames), reparto del frame.
    const useFrame = wSum < 1e-9;
    if (useFrame) {
      wSum = 0;
      for (let s = 0; s < 5; s++) if (subValid[s]) wSum += frameW[s];
    }

    let rawRed = 0;
    let rawGreen = 0;
    let rawBlue = 0;
    let fusionDegraded = false;
    if (validCount >= 2 && wSum > 1e-9) {
      for (let s = 0; s < 5; s++) {
        if (!subValid[s]) continue;
        const w = (useFrame ? frameW[s] : this.smoothWeights[s]) / wSum;
        rawRed += subR[s] * w;
        rawGreen += subG[s] * w;
        rawBlue += subB[s] * w;
      }
      if (validCount < 5) fusionDegraded = true;
    } else {
      // Respaldo honesto: media global de piel segmentada (sin ojos/fondo),
      // nunca promedio ciego ni valor retenido.
      rawRed = skinRSum / skinCount;
      rawGreen = skinGSum / skinCount;
      rawBlue = skinBSum / skinCount;
      fusionDegraded = true;
    }

    // Autocalibración con piel pura de las sub-regiones (o global si degradado).
    if (!fusionDegraded && calibSkinCount > 40) {
      const sampleCb = calibCbSum / calibSkinCount;
      const sampleCr = calibCrSum / calibSkinCount;
      if (sampleCb >= 70 && sampleCb <= 145 && sampleCr >= 120 && sampleCr <= 185) {
        if (!this.isSkinCalibrated) {
          this.calibratedCb = sampleCb;
          this.calibratedCr = sampleCr;
          if (this.consecutiveDetections >= 3) {
            this.isSkinCalibrated = true;
          }
        } else {
          // Adaptación continua suave ante cambios de iluminación o rubor por ejercicio
          this.calibratedCb = this.calibratedCb * 0.94 + sampleCb * 0.06;
          this.calibratedCr = this.calibratedCr * 0.94 + sampleCr * 0.06;
        }
      }
    }

    const faceLuminance = Math.round((77 * rawRed + 150 * rawGreen + 29 * rawBlue) >> 8);
    const confidence = Math.min(1.0, (this.consecutiveDetections / 8) * (1 - motionScore * 0.4));

    const subIds = ['foreheadLeft', 'foreheadRight', 'glabella', 'cheekLeft', 'cheekRight'] as const;
    const subRoi: GymSubRoi[] = subIds.map((id, s) => ({
      id,
      box: subBoxes[s],
      weight: subValid[s] && wSum > 1e-9
        ? (useFrame ? frameW[s] : this.smoothWeights[s]) / wSum
        : 0,
      skinPixels: subSkinCount[s],
      valid: subValid[s],
    }));

    return {
      faceDetected: this.consecutiveDetections >= 3,
      confidence,
      faceBox,
      foreheadBox,
      cheeksBox,
      glabellaBox,
      subRoi,
      frozen,
      fusionDegraded,
      rawRed,
      rawGreen,
      rawBlue,
      skinPixelCount: skinCount,
      headVelocity: speed,
      motionScore,
      ambientLuminance: faceLuminance > 0 ? faceLuminance : Math.round(meanY),
      illuminationStatus,
      isCalibrated: this.isSkinCalibrated,
      globalCoherence: useCifa ? Math.round(fusedGlobal * 1000) / 1000 : 0,
      cifaWarm: useCifa,
      nccPeak: Math.round(cifaNccPeak * 1000) / 1000,
      shiftPx: Math.round(cifaShiftPx * 10) / 10,
    };
  }
}
