import { CalibrationInfo } from '../../types/measurements';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { AnthropometricProfile } from '@/lib/vitals/pwaPhysiologicalBpEngine';
import type {
  BpPhysicalCalibration,
  OpticalEnvironment,
  SpO2OpticalCalibration,
} from '@/lib/vitals/opticalCalibrationModel';

export type CalibrationType = 'SPO2' | 'BP' | 'HR' | 'DEVICE' | 'PPG_BASELINE';

export type CalibrationOpticalProfile = SpO2OpticalCalibration | BpPhysicalCalibration;

export interface CalibrationProfile {
  id: string;
  type: CalibrationType;
  deviceId: string;
  modelName: string;
  coefficients: Record<string, number>;
  referenceValues: Record<string, number>;
  /**
   * Ajuste físico derivado de una medida de referencia real. Es la única
   * fuente que puede aplicar una calibración: si falta, el perfil es legado y
   * no se usa para modificar ninguna lectura.
   */
  optical?: CalibrationOpticalProfile;
  createdAt: number;
  expiresAt: number;
  method: string;
}

export class CalibrationManager {
  private static instance: CalibrationManager;
  private profiles: Map<string, CalibrationProfile> = new Map();
  private activeProfileId: string | null = null;
  private anthropometric: AnthropometricProfile | null = null;

  private constructor() {
    this.loadFromStorage();
    this.loadAnthropometric();
  }

  public static getInstance(): CalibrationManager {
    if (!CalibrationManager.instance) {
      CalibrationManager.instance = new CalibrationManager();
    }
    return CalibrationManager.instance;
  }

  private loadFromStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const stored = localStorage.getItem('calibration_profiles');
      if (stored) {
        const parsed = JSON.parse(stored);
        Object.keys(parsed).forEach(id => {
          this.profiles.set(id, parsed[id]);
        });
      }
      this.activeProfileId = localStorage.getItem('active_calibration_id');
    } catch (e) {
      console.error('Error loading calibrations:', e);
    }
  }

  private saveToStorage(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const obj: Record<string, CalibrationProfile> = {};
      this.profiles.forEach((p, id) => {
        obj[id] = p;
      });
      localStorage.setItem('calibration_profiles', JSON.stringify(obj));
      if (this.activeProfileId) {
        localStorage.setItem('active_calibration_id', this.activeProfileId);
      }
    } catch (e) {
      console.error('Error saving calibrations:', e);
    }
  }

  private loadAnthropometric(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const stored = localStorage.getItem('anthropometric_profile');
      if (stored) {
        this.anthropometric = JSON.parse(stored);
      }
    } catch { /* ignore */ }
  }

  private saveAnthropometric(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      if (this.anthropometric) {
        localStorage.setItem('anthropometric_profile', JSON.stringify(this.anthropometric));
      }
    } catch { /* ignore */ }
  }

  public setAnthropometric(profile: AnthropometricProfile): void {
    this.anthropometric = profile;
    this.saveAnthropometric();
  }

  public getAnthropometric(): AnthropometricProfile | null {
    return this.anthropometric;
  }

  public addProfile(profile: CalibrationProfile): void {
    this.profiles.set(profile.id, profile);
    this.activeProfileId = profile.id;
    this.saveToStorage();
  }

  public getProfile(id: string): CalibrationProfile | undefined {
    return this.profiles.get(id);
  }

  public getActiveProfile(type: CalibrationType): CalibrationProfile | undefined {
    if (this.activeProfileId) {
      const p = this.profiles.get(this.activeProfileId);
      if (p && p.type === type && p.expiresAt > Date.now()) {
        return p;
      }
    }
    
    // Fallback search for latest valid of type
    const valid = Array.from(this.profiles.values())
      .filter(p => p.type === type && p.expiresAt > Date.now())
      .sort((a, b) => b.createdAt - a.createdAt);
    
    return valid[0];
  }

  public getCalibrationInfo(type: CalibrationType): CalibrationInfo {
    const now = Date.now();
    const candidates = Array.from(this.profiles.values())
      .filter((p) => p.type === type)
      .sort((a, b) => b.createdAt - a.createdAt);
    const active = this.getActiveProfile(type);
    const latest = active ?? candidates[0];
    const physical = type === 'SPO2'
      ? candidates.find((p) => p.expiresAt > now && this.isUsablePhysical(p, 'MBLL_V1'))
      : type === 'BP'
        ? candidates.find((p) => p.expiresAt > now && this.isUsablePhysical(p, 'WINDKESSEL_V1'))
        : undefined;
    const expired = !!(latest && latest.expiresAt <= now);
    return {
      required: type === 'BP' || type === 'SPO2',
      available: !!physical,
      expired,
      profileId: (physical ?? latest)?.id,
      lastCalibrationAt: (physical ?? latest)?.createdAt,
      expiresAt: (physical ?? latest)?.expiresAt,
      method: (physical ?? latest)?.method
    };
  }

  private latestPhysicalProfile(
    type: CalibrationType,
    model: 'MBLL_V1' | 'WINDKESSEL_V1',
  ): CalibrationProfile | null {
    const now = Date.now();
    const active = this.getActiveProfile(type);
    if (active && this.isUsablePhysical(active, model) && active.expiresAt > now) return active;
    const valid = Array.from(this.profiles.values())
      .filter((p) => p.type === type && p.expiresAt > now && this.isUsablePhysical(p, model))
      .sort((a, b) => b.createdAt - a.createdAt);
    return valid[0] ?? null;
  }

  private isUsablePhysical(
    profile: CalibrationProfile,
    model: 'MBLL_V1' | 'WINDKESSEL_V1',
  ): boolean {
    const optical = profile.optical;
    if (!optical || optical.model !== model) return false;
    if (optical.model === 'MBLL_V1') {
      return Number.isFinite(optical.pathRatio) &&
        optical.pathRatio >= VITAL_THRESHOLDS.OPTICAL.PATH_RATIO_MIN &&
        optical.pathRatio <= VITAL_THRESHOLDS.OPTICAL.PATH_RATIO_MAX &&
        Number.isFinite(optical.referenceSpo2) &&
        !!optical.referenceEnvironment;
    }
    return Number.isFinite(optical.resistanceRef) &&
      !!optical.referenceIndices &&
      Number.isFinite(optical.referenceIndices.resistanceIndex) &&
      Number.isFinite(optical.referenceIndices.complianceIndex) &&
      Number.isFinite(optical.referenceIndices.reflectionIndex) &&
      Number.isFinite(optical.complianceRef) &&
      Number.isFinite(optical.mapRef) &&
      Number.isFinite(optical.ppRef) &&
      !!optical.referenceEnvironment;
  }

  /**
   * Última comprobación vigente del pulso contra un instrumento real. Solo
   * informa: el pulso medido nunca se corrige con ella.
   */
  public getPulseVerification(): { referenceBpm: number; differenceBpm: number; createdAt: number } | null {
    const profile = this.getActiveProfile('HR');
    const referenceBpm = profile?.referenceValues.heartRate;
    const differenceBpm = profile?.referenceValues.differenceBpm;
    if (!profile || typeof referenceBpm !== 'number' || typeof differenceBpm !== 'number' ||
        !Number.isFinite(referenceBpm) || !Number.isFinite(differenceBpm)) return null;
    return { referenceBpm, differenceBpm, createdAt: profile.createdAt };
  }

  /** Perfil óptico SpO2 vigente (mBLL) o null si no hay calibración física. */
  public getSpo2OpticalCalibration(): SpO2OpticalCalibration | null {
    const profile = this.latestPhysicalProfile('SPO2', 'MBLL_V1');
    return profile?.optical?.model === 'MBLL_V1' ? profile.optical : null;
  }

  /** Calibración física de PA vigente (Windkessel) o null. */
  public getBpPhysicalCalibration(): BpPhysicalCalibration | null {
    const profile = this.latestPhysicalProfile('BP', 'WINDKESSEL_V1');
    return profile?.optical?.model === 'WINDKESSEL_V1' ? profile.optical : null;
  }

  /** Condiciones ópticas registradas en la calibración vigente. */
  public getCalibrationEnvironment(type: CalibrationType): OpticalEnvironment | null {
    const model = type === 'SPO2' ? 'MBLL_V1' : type === 'BP' ? 'WINDKESSEL_V1' : null;
    if (!model) return null;
    const profile = this.latestPhysicalProfile(type, model);
    return profile?.optical?.referenceEnvironment ?? null;
  }

  public reset(): void {
    this.profiles.clear();
    this.activeProfileId = null;
    this.anthropometric = null;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('calibration_profiles');
      localStorage.removeItem('active_calibration_id');
      localStorage.removeItem('anthropometric_profile');
    }
  }
}
