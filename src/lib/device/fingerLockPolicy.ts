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
 *    trabajando) y rojo y verde dentro de un mismo régimen fotométrico durante
 *    `lockDwellMs`. "Mismo régimen" usa el mismo límite con el que el análisis
 *    decide que la luz cambió (`maxLogStep`): el latido queda por debajo, un
 *    reajuste automático de la cámara queda por encima.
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

  get isLocked(): boolean { return this.locked; }

  reset(): void {
    this.locked = false;
    this.lastMs = null;
    this.dwellStartMs = null;
  }

  private beginDwell(o: FingerLockObservation): void {
    this.dwellStartMs = o.timestampMs;
    this.redMin = this.redMax = o.red;
    this.greenMin = this.greenMax = o.green;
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
      return 'none';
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
    if (Math.log(this.redMax / this.redMin) > bound || Math.log(this.greenMax / this.greenMin) > bound) {
      // La luz cambió de régimen: la quietud se vuelve a contar desde este cuadro.
      this.beginDwell(o);
      return 'none';
    }
    if (t - this.dwellStartMs >= C.lockDwellMs) {
      this.locked = true;
      this.dwellStartMs = null;
      return 'lock';
    }
    return 'none';
  }
}
