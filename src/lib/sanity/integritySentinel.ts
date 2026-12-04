/**
 * APP INTEGRITY SENTINEL (v1) — guardián canónico de procedencia.
 *
 * Detecta en runtime las fallas que un pipeline de medición puede producir
 * sin romperse visiblemente: timestamps que retroceden, estimadores que
 * emiten el mismo valor bit a bit durante segundos, valores en pantalla sin
 * muestra del motor que los origine, rachas de fallback prolongadas y
 * mediciones publicadas sin bloque de procedencia.
 *
 * Regla del plan de integridad: un valor que no puede rastrearse hasta una
 * señal y un algoritmo versionados NO es una medición — se registra como
 * incidente con severidad y acción, nunca se inventa ni se tapa.
 *
 * El sentinel OBSERVA y REGISTRA; no bloquea la UI por sí mismo (los gates
 * de señal siguen siendo los dueños de "no reading"). Su reporte alimenta
 * diagnósticos, auditoría y futuras políticas de bloqueo.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const I = VITAL_THRESHOLDS.INTEGRITY;

export type IntegritySeverity = 'INFO' | 'WARN' | 'CRITICAL';

export type IntegrityIncidentType =
  /** Timestamp de muestra no finito, cero o retrocediendo respecto al anterior. */
  | 'TIMESTAMP_INCOHERENT'
  /** El motor emitió el mismo valor bit a bit durante demasiados ciclos. */
  | 'ESTIMATOR_FROZEN'
  /** La UI muestra un valor sin muestra del motor que lo origine en la sesión. */
  | 'DISPLAY_WITHOUT_SOURCE'
  /** Valor en pantalla que diverge del motor más allá del retardo del filtro. */
  | 'DISPLAY_ENGINE_DIVERGENCE'
  /** Racha de muestras inválidas sostenida con valores aún en pantalla. */
  | 'FALLBACK_PROLONGED'
  /** Medición publicada en estado VALID sin bloque `provenance`. */
  | 'VALUE_WITHOUT_PROVENANCE';

export type IntegrityAction = 'LOG' | 'WARN_USER' | 'BLOCK_RESULT';

export interface IntegrityIncident {
  incident: IntegrityIncidentType;
  severity: IntegritySeverity;
  /** Vital afectada ('spo2', 'bloodPressure', ...) o 'pipeline' para eventos globales. */
  subject: string;
  measurementId?: string;
  displayedValue?: number | null;
  sourceSample?: number | null;
  detail: string;
  action: IntegrityAction;
  /** Veces que ocurrió dentro de la ventana de deduplicación. */
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface IntegrityReport {
  totalIncidents: number;
  distinctIncidents: number;
  bySeverity: Record<IntegritySeverity, number>;
  byType: Partial<Record<IntegrityIncidentType, number>>;
  lastIncidentAt: number | null;
}

/** Snapshot serializable para diagnósticos y persistencia de intentos. */
export interface IntegritySnapshot {
  report: IntegrityReport;
  incidents: readonly IntegrityIncident[];
}

/** Lectura mínima que el sentinel audita en la salida de display. */
export interface AuditableVital {
  value: unknown;
  status: string;
  provenance?: { algorithm?: string } | undefined;
}

interface VitalTrack {
  /** Clave bitwise del último valor no nulo producido por el motor. */
  lastValueKey: string | null;
  identicalCount: number;
  /** Instante (nowMs) de la última muestra no nula del motor para este vital. */
  lastEngineAtMs: number | null;
  /** Ciclos consecutivos con display divergente del motor. */
  divergentCount: number;
}

const FROZEN_CHECK_VITALS = new Set(['spo2', 'bloodPressure']);
const VALID_STATUSES = new Set(['VALID', 'REQUIRES_CALIBRATION', 'CALIBRATION_EXPIRED']);

/** Delta numérica display−motor por vital; null si alguno de los dos lados no aporta valor. */
function numericDelta(name: string, displayed: unknown, engine: unknown): number | null {
  if (!vitalHasValue(displayed) || !vitalHasValue(engine)) return null;
  if (name === 'bloodPressure') {
    const d = displayed as { systolic?: unknown; diastolic?: unknown };
    const e = engine as { systolic?: unknown; diastolic?: unknown };
    if (typeof d.systolic !== 'number' || typeof d.diastolic !== 'number' ||
        typeof e.systolic !== 'number' || typeof e.diastolic !== 'number') return null;
    return Math.max(Math.abs(d.systolic - e.systolic), Math.abs(d.diastolic - e.diastolic));
  }
  if (typeof displayed !== 'number' || typeof engine !== 'number') return null;
  return Math.abs(displayed - engine);
}

function vitalHasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return Object.values(v).some((x) => typeof x === 'number' && x !== 0);
  }
  return false;
}

function valueKey(name: string, value: unknown): string | null {
  if (!vitalHasValue(value)) return null;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return Object.keys(v)
      .sort()
      .map((k) => `${k}=${String(v[k])}`)
      .join('|');
  }
  return null;
}

export class IntegritySentinel {
  private readonly incidents: IntegrityIncident[] = [];
  private readonly incidentIndex = new Map<string, IntegrityIncident>();
  private lastFrameTimestampMs: number | null = null;
  private readonly tracks = new Map<string, VitalTrack>();
  private invalidSampleStreak = 0;
  private fallbackStreakReported = false;

  private track(name: string): VitalTrack {
    let t = this.tracks.get(name);
    if (!t) {
      t = { lastValueKey: null, identicalCount: 0, lastEngineAtMs: null, divergentCount: 0 };
      this.tracks.set(name, t);
    }
    return t;
  }

  private emit(
    type: IntegrityIncidentType,
    severity: IntegritySeverity,
    subject: string,
    detail: string,
    action: IntegrityAction,
    nowMs: number,
    extra?: { displayedValue?: number | null; sourceSample?: number | null },
  ): void {
    const key = `${type}:${subject}`;
    const existing = this.incidentIndex.get(key);
    if (existing && nowMs - existing.lastSeenAt < I.INCIDENT_DEDUP_COOLDOWN_MS) {
      existing.count += 1;
      existing.lastSeenAt = nowMs;
      return;
    }
    if (existing) {
      // Cooldown vencido: el incidente anterior se cierra y se emite uno nuevo.
      // Sacarlo del array evita que un evict futuro borre del índice la entrada
      // del incidente sucesor (mismo type+subject).
      const pos = this.incidents.indexOf(existing);
      if (pos >= 0) this.incidents.splice(pos, 1);
    }
    const incident: IntegrityIncident = {
      incident: type,
      severity,
      subject,
      detail,
      action,
      count: 1,
      firstSeenAt: nowMs,
      lastSeenAt: nowMs,
      ...extra,
    };
    this.incidents.push(incident);
    this.incidentIndex.set(key, incident);
    if (this.incidents.length > I.INCIDENT_LOG_MAX) {
      const evicted = this.incidents.shift();
      if (evicted && this.incidentIndex.get(`${evicted.incident}:${evicted.subject}`) === evicted) {
        this.incidentIndex.delete(`${evicted.incident}:${evicted.subject}`);
      }
    }
  }

  /**
   * Reloj de muestras del pipeline. `timestampMs` es el timestamp de muestra
   * (base monótona del frame); `nowMs` es el reloj de auditoría.
   */
  observeFrameTimestamp(timestampMs: number, nowMs: number): void {
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
      this.emit(
        'TIMESTAMP_INCOHERENT',
        'WARN',
        'pipeline',
        `frame timestamp inválido: ${String(timestampMs)}`,
        'LOG',
        nowMs,
      );
      return;
    }
    if (this.lastFrameTimestampMs !== null && timestampMs < this.lastFrameTimestampMs) {
      this.emit(
        'TIMESTAMP_INCOHERENT',
        'CRITICAL',
        'pipeline',
        `timestamp retrocedió: ${this.lastFrameTimestampMs} → ${timestampMs}`,
        'BLOCK_RESULT',
        nowMs,
        { sourceSample: timestampMs },
      );
    }
    this.lastFrameTimestampMs = timestampMs;
  }

  /**
   * Ciclo del motor de vitales. `value` es la salida del procesador (null =
   * sin lectura). Registra la última muestra por vital, detecta estimadores
   * congelados (solo vitals float: spo2/bloodPressure) y exige procedencia
   * en estados que publican valor.
   */
  observeEngineCycle(
    measurements: Record<string, AuditableVital>,
    nowMs: number,
  ): void {
    for (const [name, m] of Object.entries(measurements)) {
      const t = this.track(name);
      const key = valueKey(name, m.value);
      if (key !== null) {
        t.lastEngineAtMs = nowMs;
        if (FROZEN_CHECK_VITALS.has(name)) {
          if (key === t.lastValueKey) {
            t.identicalCount += 1;
            if (t.identicalCount === I.FROZEN_REPEAT_COUNT) {
              this.emit(
                'ESTIMATOR_FROZEN',
                'WARN',
                name,
                `${name} emitió el mismo valor ${I.FROZEN_REPEAT_COUNT} ciclos seguidos (posible estimador congelado)`,
                'LOG',
                nowMs,
                { displayedValue: typeof m.value === 'number' ? m.value : null },
              );
            }
          } else {
            t.identicalCount = 0;
          }
          t.lastValueKey = key;
        }
      } else {
        t.lastValueKey = null;
        t.identicalCount = 0;
      }

      if (VALID_STATUSES.has(m.status) && vitalHasValue(m.value) && !m.provenance) {
        this.emit(
          'VALUE_WITHOUT_PROVENANCE',
          'WARN',
          name,
          `${name} publicado como ${m.status} sin bloque provenance`,
          'BLOCK_RESULT',
          nowMs,
        );
      }
    }
  }

  /**
   * Auditoría de lo que la UI está por mostrar. Un valor visible exige una
   * muestra del motor en esta sesión; valores sostenidos por política de
   * retención (último BPM medido, smoothing de display) no disparan porque
   * el motor sí produjo la muestra que les da origen.
   */
  auditDisplayedMeasurements(
    measurements: Record<string, AuditableVital>,
    nowMs: number,
  ): void {
    for (const [name, m] of Object.entries(measurements)) {
      if (!vitalHasValue(m.value)) continue;
      const t = this.track(name);
      if (t.lastEngineAtMs === null) {
        this.emit(
          'DISPLAY_WITHOUT_SOURCE',
          'CRITICAL',
          name,
          `${name} visible sin ninguna muestra del motor en la sesión`,
          'BLOCK_RESULT',
          nowMs,
          { displayedValue: typeof m.value === 'number' ? m.value : null, sourceSample: null },
        );
      } else if (nowMs - t.lastEngineAtMs > I.DISPLAY_SOURCE_MAX_AGE_MS) {
        this.emit(
          'DISPLAY_WITHOUT_SOURCE',
          'WARN',
          name,
          `${name} visible pero el motor no produce hace ${Math.round(nowMs - t.lastEngineAtMs)} ms`,
          'WARN_USER',
          nowMs,
        );
      }
    }
  }

  /**
   * Divergencia display/motor. Compara el valor que la UI muestra contra la
   * última salida del motor por vital; una divergencia sostenida más allá de
   * la cota del filtro de display solo puede venir de un bug de render o de
   * una escritura externa al pipeline.
   */
  auditDisplayEngineDelta(
    displayed: Record<string, AuditableVital>,
    engine: Record<string, AuditableVital>,
    nowMs: number,
  ): void {
    const deltas = VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_MAX_DELTA;
    for (const name of ['spo2', 'bloodPressure', 'respiration'] as const) {
      const d = numericDelta(name, displayed[name]?.value, engine[name]?.value);
      if (d === null) {
        this.track(name).divergentCount = 0;
        continue;
      }
      const bound =
        name === 'spo2' ? deltas.SPO2_POINTS
        : name === 'bloodPressure' ? deltas.BP_MMHG
        : deltas.RESPIRATION_RPM;
      const t = this.track(name);
      if (d > bound) {
        t.divergentCount += 1;
        if (t.divergentCount === VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES) {
          this.emit(
            'DISPLAY_ENGINE_DIVERGENCE',
            'WARN',
            name,
            `${name} en pantalla diverge del motor por ${d.toFixed(1)} (cota ${bound}) durante ${t.divergentCount} ciclos`,
            'WARN_USER',
            nowMs,
          );
        }
      } else {
        t.divergentCount = 0;
      }
    }
  }

  /**
   * Validez de la muestra por frame. El sentinel lleva su propia racha de
   * inválidos: el contador del router está capeado por diseño (reset de
   * sesión) y no puede alimentar un umbral de "fallback prolongado".
   */
  observeSampleValidity(sampleValid: boolean, hasUsableContact: boolean, nowMs: number): void {
    // Sin contacto no hay intento de medición: la racha se reinicia (un episodio
    // de fallback termina cuando el dedo sale, no se arrastra a la próxima).
    if (!hasUsableContact || sampleValid) {
      this.invalidSampleStreak = 0;
      this.fallbackStreakReported = false;
      return;
    }
    this.invalidSampleStreak += 1;
    if (this.invalidSampleStreak >= I.FALLBACK_PROLONGED_FRAMES && !this.fallbackStreakReported) {
      this.fallbackStreakReported = true;
      this.emit(
        'FALLBACK_PROLONGED',
        'WARN',
        'pipeline',
        `racha de ${this.invalidSampleStreak} frames con muestra inválida sin recuperar señal`,
        'WARN_USER',
        nowMs,
      );
    }
  }

  getIncidents(): readonly IntegrityIncident[] {
    return this.incidents;
  }

  getReport(): IntegrityReport {
    const bySeverity: Record<IntegritySeverity, number> = { INFO: 0, WARN: 0, CRITICAL: 0 };
    const byType: Partial<Record<IntegrityIncidentType, number>> = {};
    let last: number | null = null;
    for (const inc of this.incidents) {
      bySeverity[inc.severity] += 1;
      byType[inc.incident] = (byType[inc.incident] ?? 0) + 1;
      if (last === null || inc.lastSeenAt > last) last = inc.lastSeenAt;
    }
    return {
      totalIncidents: this.incidents.length,
      distinctIncidents: this.incidentIndex.size,
      bySeverity,
      byType,
      lastIncidentAt: last,
    };
  }

  reset(): void {
    this.incidents.length = 0;
    this.incidentIndex.clear();
    this.lastFrameTimestampMs = null;
    this.tracks.clear();
    this.invalidSampleStreak = 0;
    this.fallbackStreakReported = false;
  }
}
