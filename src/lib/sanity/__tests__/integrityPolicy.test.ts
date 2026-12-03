import { describe, expect, it } from 'vitest';
import { evaluateIntegrity } from '../integrityPolicy';
import type { IntegrityIncident, IntegritySnapshot } from '../integritySentinel';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const NOW = 1_000_000;
const RECENT = NOW - 1000;
const STALE = NOW - VITAL_THRESHOLDS.INTEGRITY.BLOCK_RECENCY_MS - 1000;

function incident(over: Partial<IntegrityIncident>): IntegrityIncident {
  return {
    incident: 'FALLBACK_PROLONGED',
    severity: 'WARN',
    subject: 'pipeline',
    detail: 'detalle',
    action: 'LOG',
    count: 1,
    firstSeenAt: RECENT,
    lastSeenAt: RECENT,
    ...over,
  };
}

function snapshot(incidents: IntegrityIncident[]): IntegritySnapshot {
  return {
    report: {
      totalIncidents: incidents.length,
      distinctIncidents: incidents.length,
      bySeverity: { INFO: 0, WARN: 0, CRITICAL: 0 },
      byType: {},
      lastIncidentAt: incidents.at(-1)?.lastSeenAt ?? null,
    },
    incidents,
  };
}

describe('evaluateIntegrity', () => {
  it('snapshot vacío o nulo no bloquea ni advierte', () => {
    const v1 = evaluateIntegrity(undefined, NOW);
    const v2 = evaluateIntegrity(snapshot([]), NOW);
    for (const v of [v1, v2]) {
      expect(v.blockSave).toBe(false);
      expect(v.blockReasons).toEqual([]);
      expect(v.userWarnings).toEqual([]);
    }
  });

  it('incidente bloqueante reciente veta el guardado', () => {
    const v = evaluateIntegrity(
      snapshot([incident({ incident: 'TIMESTAMP_INCOHERENT', severity: 'CRITICAL', action: 'BLOCK_RESULT' })]),
      NOW,
    );
    expect(v.blockSave).toBe(true);
    expect(v.blockReasons).toEqual(['INTEGRITY_TIMESTAMP_INCOHERENT_PIPELINE']);
  });

  it('incidente bloqueante viejo (fuera de recencia) NO veta', () => {
    const v = evaluateIntegrity(
      snapshot([
        incident({
          incident: 'DISPLAY_WITHOUT_SOURCE',
          severity: 'CRITICAL',
          action: 'BLOCK_RESULT',
          firstSeenAt: STALE,
          lastSeenAt: STALE,
        }),
      ]),
      NOW,
    );
    expect(v.blockSave).toBe(false);
    expect(v.blockReasons).toEqual([]);
  });

  it('episodio viejo + episodio reciente del mismo tipo+sujeto: el reciente bloquea', () => {
    const v = evaluateIntegrity(
      snapshot([
        incident({
          incident: 'VALUE_WITHOUT_PROVENANCE',
          subject: 'spo2',
          severity: 'WARN',
          action: 'BLOCK_RESULT',
          firstSeenAt: STALE,
          lastSeenAt: STALE,
        }),
        incident({
          incident: 'VALUE_WITHOUT_PROVENANCE',
          subject: 'spo2',
          severity: 'WARN',
          action: 'BLOCK_RESULT',
          firstSeenAt: RECENT,
          lastSeenAt: RECENT,
        }),
      ]),
      NOW,
    );
    expect(v.blockSave).toBe(true);
    expect(v.blockReasons).toEqual(['INTEGRITY_VALUE_WITHOUT_PROVENANCE_SPO2']);
  });

  it('incidentes no bloqueantes (FALLBACK_PROLONGED, DIVERGENCE) no vetan', () => {
    const v = evaluateIntegrity(
      snapshot([
        incident({ incident: 'FALLBACK_PROLONGED', action: 'WARN_USER' }),
        incident({ incident: 'DISPLAY_ENGINE_DIVERGENCE', subject: 'spo2', action: 'WARN_USER' }),
        incident({ incident: 'ESTIMATOR_FROZEN', subject: 'spo2', action: 'LOG' }),
      ]),
      NOW,
    );
    expect(v.blockSave).toBe(false);
    expect(v.userWarnings).toHaveLength(2);
    expect(v.loggedOnly).toBe(1);
  });

  it('warnings se deduplican por tipo+sujeto quedándose con el episodio más reciente', () => {
    const v = evaluateIntegrity(
      snapshot([
        incident({ incident: 'FALLBACK_PROLONGED', action: 'WARN_USER', firstSeenAt: STALE, lastSeenAt: STALE, detail: 'viejo' }),
        incident({ incident: 'FALLBACK_PROLONGED', action: 'WARN_USER', firstSeenAt: RECENT, lastSeenAt: RECENT, detail: 'nuevo' }),
      ]),
      NOW,
    );
    expect(v.userWarnings).toHaveLength(1);
    expect(v.userWarnings[0].detail).toBe('nuevo');
  });
});
