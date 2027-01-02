import { CAMERA_EXPOSURE_RECOVERY_DEFAULTS as C, OPTICAL_ANALYSIS_DEFAULTS } from '@/config/signalProcessing';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

/**
 * CUÁNDO SE FIJA LA CÁMARA PARA EL DEDO (decisión pura, sin hardware).
 *
 * Fijar la exposición cambia la imagen (medido: el rojo cae ~30 % y el verde
 * ~60 %). Ese cambio corta la señal. Si se fija DESPUÉS de encontrar el pulso,
 * el pulso recién encontrado se pierde y hay que buscarlo de nuevo; por eso se
 * fija ANTES: en cuanto el dedo cubre la lente y la escena quedó quieta.
 *
 * Reglas:
 *  - Sin dedo: nada fijado. Al retirarse un dedo fijado se pide soltar.
 *  - Una sola fijación por colocación.
 *  - Contacto estable sin haber fijado todavía: se fija en ese cuadro, igual
 *    que antes. La regla nueva nunca fija más tarde que la anterior.
 *  - Fijado anticipado: lente cubierta, sin movimiento, sin ajuste de cámara en
 *    curso, imagen no quemada (mientras lo esté, la corrección automática sigue
 *    trabajando) y rojo dentro de un mismo régimen fotométrico durante
 *    `lockDwellMs`. Verde: conserva el límite original, salvo oscilación acotada
 *    con rojo útil (ni oscuro ni cerca del recorte), sin saltos y con retorno al
 *    nivel inicial. Esto verifica quietud de captura, NO prueba un latido.
 *
 * No mira pulso ni calidad: no puede relajar ningún criterio de señal.
 */
export interface FingerLockObservation {
  timestampMs: number;
  contactState: string | null | undefined;
  motionArtifact: boolean;
  /** Hay un cambio de cámara en curso (corrección automática, fijado, restauración). */
  cameraSettling: boolean;
  sealRatio: number;
  clippedRatio: number;
  red: number;
  green: number;
}

export type FingerLockAction = 'none' | 'lock' | 'release';

export class FingerLockPolicy {
  private locked = false;
  private lastMs: number | null = null;
  private dwellStartMs: number | null = null;
  private redMin = 0;
  private redMax = 0;
  private greenMin = 0;
  private greenMax = 0;
  private greenAnchor = 0;
  private previousGreen = 0;
  // Ventana original conservada: la vía acotada puede adelantar, nunca retrasar
  // la fijación cuando una deriva termina asentándose en un nivel nuevo.
  private strictStartMs: number | null = null;
  private strictRedMin = 0;
  private strictRedMax = 0;
  private strictGreenMin = 0;
  private strictGreenMax = 0;

  get isLocked(): boolean { return this.locked; }

  reset(): void {
    this.locked = false;
    this.lastMs = null;
    this.dwellStartMs = null;
    this.strictStartMs = null;
  }

  private beginDwell(o: FingerLockObservation): void {
    this.dwellStartMs = o.timestampMs;
    this.redMin = this.redMax = o.red;
    this.greenMin = this.greenMax = o.green;
    this.greenAnchor = this.previousGreen = o.green;
  }

  private strictWindowReady(o: FingerLockObservation, continuous: boolean): boolean {
    if (continuous && this.strictStartMs !== null) {
      this.strictRedMin = Math.min(this.strictRedMin, o.red);
      this.strictRedMax = Math.max(this.strictRedMax, o.red);
      this.strictGreenMin = Math.min(this.strictGreenMin, o.green);
      this.strictGreenMax = Math.max(this.strictGreenMax, o.green);
      const bound = OPTICAL_ANALYSIS_DEFAULTS.maxLogStep;
      if (Math.log(this.strictRedMax / this.strictRedMin) <= bound &&
          Math.log(this.strictGreenMax / this.strictGreenMin) <= bound) {
        return o.timestampMs - this.strictStartMs >= C.lockDwellMs;
      }
    }
    this.strictStartMs = o.timestampMs;
    this.strictRedMin = this.strictRedMax = o.red;
    this.strictGreenMin = this.strictGreenMax = o.green;
    return false;
  }

  observe(o: FingerLockObservation): FingerLockAction {
    if (!o.contactState || o.contactState === 'NO_CONTACT') {
      const wasLocked = this.locked;
      this.reset();
      return wasLocked ? 'release' : 'none';
    }
    if (this.locked) return 'none';
    if (o.contactState === 'STABLE_CONTACT') {
      this.locked = true;
      this.dwellStartMs = null;
      return 'lock';
    }

    const t = o.timestampMs;
    if (!Number.isFinite(t)) {
      this.dwellStartMs = null;
      this.strictStartMs = null;
      return 'none';
    }
    // El mismo cuadro observado dos veces no aporta tiempo ni evidencia.
    if (this.lastMs !== null && t === this.lastMs) return 'none';
    const continuous = this.lastMs !== null && t > this.lastMs && t - this.lastMs <= C.observationGapMs;
    this.lastMs = t;

    const eligible = !o.motionArtifact && !o.cameraSettling &&
      Number.isFinite(o.sealRatio) && o.sealRatio >= VITAL_THRESHOLDS.PRESSURE.COVER_GOOD &&
      Number.isFinite(o.clippedRatio) && o.clippedRatio < C.clippedFraction &&
      Number.isFinite(o.red) && o.red > 0 && Number.isFinite(o.green) && o.green > 0;
    if (!eligible) {
      this.dwellStartMs = null;
      this.strictStartMs = null;
      return 'none';
    }
    if (this.strictWindowReady(o, continuous)) {
      this.locked = true;
      this.dwellStartMs = null;
      return 'lock';
    }
    if (!continuous || this.dwellStartMs === null) {
      this.beginDwell(o);
      return 'none';
    }
    this.redMin = Math.min(this.redMin, o.red);
    this.redMax = Math.max(this.redMax, o.red);
    this.greenMin = Math.min(this.greenMin, o.green);
    this.greenMax = Math.max(this.greenMax, o.green);
    const bound = OPTICAL_ANALYSIS_DEFAULTS.maxLogStep;
    const greenRange = Math.log(this.greenMax / this.greenMin);
    // El rojo casi saturado puede ocultar un reajuste: ahí el verde sigue
    // teniendo poder de veto completo. Tampoco usar como testigo un rojo oscuro.
    const boundedGreenOscillation = this.redMin >= C.darkTissueRed &&
      this.redMax < C.clippedTissueRedMin && greenRange <= C.lockGreenExcursionLog &&
      Math.abs(Math.log(o.green / this.previousGreen)) <= bound;
    this.previousGreen = o.green;
    if (Math.log(this.redMax / this.redMin) > bound || (greenRange > bound && !boundedGreenOscillation)) {
      // La luz cambió de régimen: la quietud se vuelve a contar desde este cuadro.
      this.beginDwell(o);
      return 'none';
    }
    if (t - this.dwellStartMs >= C.lockDwellMs) {
      // Una deriva sin retorno no es oscilación: exigir otra ventana completa.
      if (greenRange > bound && Math.abs(Math.log(o.green / this.greenAnchor)) > bound) {
        this.beginDwell(o);
        return 'none';
      }
      this.locked = true;
      this.dwellStartMs = null;
      return 'lock';
    }
    return 'none';
  }
}
