import { describe, it, expect, beforeEach } from 'vitest';
import { IntegritySentinel, type AuditableVital } from '../integritySentinel';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const I = VITAL_THRESHOLDS.INTEGRITY;

function vital(value: unknown, status = 'VALID', withProvenance = true): AuditableVital {
  return {
    value,
    status,
    provenance: withProvenance ? { algorithm: 'TEST_ALGO' } : undefined,
  };
}

describe('IntegritySentinel', () => {
  let s: IntegritySentinel;
  beforeEach(() => {
    s = new IntegritySentinel();
  });

  describe('observeFrameTimestamp', () => {
    it('acepta timestamps monótonos crecientes y duplicados', () => {
      s.observeFrameTimestamp(100, 1000);
      s.observeFrameTimestamp(100, 1001);
      s.observeFrameTimestamp(200, 1002);
      expect(s.getIncidents()).toHaveLength(0);
    });

    it('registra TIMESTAMP_INCOHERENT WARN ante timestamp inválido', () => {
      s.observeFrameTimestamp(0, 1000);
      s.observeFrameTimestamp(Number.NaN, 1001);
      const inc = s.getIncidents().filter((i) => i.incident === 'TIMESTAMP_INCOHERENT');
      expect(inc.length).toBeGreaterThanOrEqual(1);
      expect(inc[0].severity).toBe('WARN');
    });

    it('registra TIMESTAMP_INCOHERENT CRITICAL cuando el timestamp retrocede', () => {
      s.observeFrameTimestamp(500, 1000);
      s.observeFrameTimestamp(400, 1001);
      const inc = s.getIncidents().find((i) => i.incident === 'TIMESTAMP_INCOHERENT');
      expect(inc?.severity).toBe('CRITICAL');
      expect(inc?.action).toBe('BLOCK_RESULT');
    });
  });

  describe('observeEngineCycle — estimador congelado', () => {
    it('detecta ESTIMATOR_FROZEN tras N ciclos bitwise idénticos en spo2', () => {
      for (let i = 0; i < I.FROZEN_REPEAT_COUNT + 1; i++) {
        s.observeEngineCycle({ spo2: vital(97.42) }, 1000 + i * 100);
      }
      const inc = s.getIncidents().find((i) => i.incident === 'ESTIMATOR_FROZEN');
      expect(inc).toBeDefined();
      expect(inc?.subject).toBe('spo2');
      expect(inc?.severity).toBe('WARN');
    });

    it('no dispara cuando el valor cambia', () => {
      for (let i = 0; i < I.FROZEN_REPEAT_COUNT + 5; i++) {
        s.observeEngineCycle({ spo2: vital(90 + (i % 7) * 0.01) }, 1000 + i * 100);
      }
      expect(s.getIncidents().find((i) => i.incident === 'ESTIMATOR_FROZEN')).toBeUndefined();
    });

    it('no aplica a respiración (entero, repetición legítima)', () => {
      for (let i = 0; i < I.FROZEN_REPEAT_COUNT + 10; i++) {
        s.observeEngineCycle({ respiration: vital(14) }, 1000 + i * 100);
      }
      expect(s.getIncidents().find((i) => i.incident === 'ESTIMATOR_FROZEN')).toBeUndefined();
    });

    it('reinicia la cuenta cuando el valor vuelve a null', () => {
      for (let i = 0; i < I.FROZEN_REPEAT_COUNT + 1; i++) {
        s.observeEngineCycle({ spo2: vital(97.42) }, 1000 + i * 100);
      }
      s.observeEngineCycle({ spo2: vital(null, 'NO_VALID_SIGNAL') }, 9999);
      for (let i = 0; i < I.FROZEN_REPEAT_COUNT + 1; i++) {
        s.observeEngineCycle({ spo2: vital(97.42) }, 10000 + i * 100);
      }
      expect(s.getIncidents().filter((i) => i.incident === 'ESTIMATOR_FROZEN')).toHaveLength(1);
    });
  });

  describe('observeEngineCycle — procedencia', () => {
    it('registra VALUE_WITHOUT_PROVENANCE en VALID sin provenance', () => {
      s.observeEngineCycle({ spo2: vital(97.5, 'VALID', false) }, 1000);
      const inc = s.getIncidents().find((i) => i.incident === 'VALUE_WITHOUT_PROVENANCE');
      expect(inc?.subject).toBe('spo2');
      expect(inc?.action).toBe('BLOCK_RESULT');
    });

    it('no exige provenance en estados sin valor', () => {
      s.observeEngineCycle({ spo2: vital(null, 'NO_VALID_SIGNAL', false) }, 1000);
      expect(s.getIncidents()).toHaveLength(0);
    });

    it('no exige provenance fuera de estados publicables', () => {
      s.observeEngineCycle({ spo2: vital(97.5, 'WARMUP', false) }, 1000);
      expect(s.getIncidents().find((i) => i.incident === 'VALUE_WITHOUT_PROVENANCE')).toBeUndefined();
    });
  });

  describe('auditDisplayedMeasurements', () => {
    it('registra DISPLAY_WITHOUT_SOURCE CRITICAL si nunca hubo muestra del motor', () => {
      s.auditDisplayedMeasurements({ spo2: vital(98) }, 5000);
      const inc = s.getIncidents().find((i) => i.incident === 'DISPLAY_WITHOUT_SOURCE');
      expect(inc?.severity).toBe('CRITICAL');
      expect(inc?.sourceSample).toBeNull();
    });

    it('no dispara cuando el motor produjo la muestra', () => {
      s.observeEngineCycle({ spo2: vital(97.5) }, 1000);
      s.auditDisplayedMeasurements({ spo2: vital(97.5) }, 2000);
      expect(s.getIncidents().find((i) => i.incident === 'DISPLAY_WITHOUT_SOURCE')).toBeUndefined();
    });

    it('WARN cuando la muestra del motor envejeció más que el máximo', () => {
      s.observeEngineCycle({ spo2: vital(97.5) }, 1000);
      s.auditDisplayedMeasurements(
        { spo2: vital(97.5) },
        1000 + I.DISPLAY_SOURCE_MAX_AGE_MS + 1,
      );
      const inc = s.getIncidents().find((i) => i.incident === 'DISPLAY_WITHOUT_SOURCE');
      expect(inc?.severity).toBe('WARN');
    });

    it('ignora valores vacíos en display', () => {
      s.auditDisplayedMeasurements({ spo2: vital(null, 'NO_VALID_SIGNAL') }, 5000);
      expect(s.getIncidents()).toHaveLength(0);
    });
  });

  describe('auditDisplayEngineDelta', () => {
    const engine = { spo2: vital(90), bloodPressure: vital({ systolic: 120, diastolic: 80 }), respiration: vital(14) };

    it('no dispara dentro de la cota del filtro de display', () => {
      for (let i = 0; i < VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES + 5; i++) {
        s.auditDisplayEngineDelta(
          { spo2: vital(92), bloodPressure: vital({ systolic: 125, diastolic: 82 }), respiration: vital(15) },
          engine,
          1000 + i,
        );
      }
      expect(s.getIncidents().find((i) => i.incident === 'DISPLAY_ENGINE_DIVERGENCE')).toBeUndefined();
    });

    it('emite DISPLAY_ENGINE_DIVERGENCE tras ciclos sostenidos fuera de cota', () => {
      const far = {
        spo2: vital(99),
        bloodPressure: vital({ systolic: 180, diastolic: 110 }),
        respiration: vital(25),
      };
      for (let i = 0; i < VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES; i++) {
        s.auditDisplayEngineDelta(far, engine, 1000 + i);
      }
      const inc = s.getIncidents().filter((i) => i.incident === 'DISPLAY_ENGINE_DIVERGENCE');
      expect(inc.map((i) => i.subject).sort()).toEqual(['bloodPressure', 'respiration', 'spo2']);
    });

    it('reinicia la racha cuando la divergencia se corrige', () => {
      const far = { spo2: vital(99) };
      for (let i = 0; i < VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES - 1; i++) {
        s.auditDisplayEngineDelta(far, { spo2: vital(90) }, 1000 + i);
      }
      s.auditDisplayEngineDelta({ spo2: vital(90.5) }, { spo2: vital(90) }, 5000);
      for (let i = 0; i < VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES - 1; i++) {
        s.auditDisplayEngineDelta(far, { spo2: vital(90) }, 6000 + i);
      }
      expect(s.getIncidents().find((i) => i.incident === 'DISPLAY_ENGINE_DIVERGENCE')).toBeUndefined();
    });

    it('ignora vitales sin valor en alguno de los dos lados', () => {
      for (let i = 0; i < VITAL_THRESHOLDS.INTEGRITY.DISPLAY_ENGINE_DIVERGENCE_CYCLES + 5; i++) {
        s.auditDisplayEngineDelta({ spo2: vital(99) }, { spo2: vital(null, 'NO_VALID_SIGNAL') }, 1000 + i);
      }
      expect(s.getIncidents().find((i) => i.incident === 'DISPLAY_ENGINE_DIVERGENCE')).toBeUndefined();
    });
  });

  describe('observeSampleValidity', () => {
    const invalid = (s: IntegritySentinel, from: number, n: number) => {
      for (let i = 0; i < n; i++) s.observeSampleValidity(false, true, from + i);
    };

    it('emite FALLBACK_PROLONGED una sola vez por racha', () => {
      invalid(s, 1000, I.FALLBACK_PROLONGED_FRAMES);
      s.observeSampleValidity(false, true, 5000);
      const inc = s.getIncidents().filter((i) => i.incident === 'FALLBACK_PROLONGED');
      expect(inc).toHaveLength(1);
    });

    it('re-arma el detector cuando la racha se recupera', () => {
      invalid(s, 1000, I.FALLBACK_PROLONGED_FRAMES);
      s.observeSampleValidity(true, true, 2000);
      // Fuera del cooldown de deduplicación: el episodio expirado se cierra y
      // la nueva racha genera un incidente propio con firstSeenAt nuevo.
      const later = 1000 + I.INCIDENT_DEDUP_COOLDOWN_MS + 1;
      invalid(s, later, I.FALLBACK_PROLONGED_FRAMES);
      const inc = s.getIncidents().filter((i) => i.incident === 'FALLBACK_PROLONGED');
      expect(inc).toHaveLength(1);
      expect(inc[0].firstSeenAt).toBe(later + I.FALLBACK_PROLONGED_FRAMES - 1);
      expect(inc[0].count).toBe(1);
    });

    it('no cuenta frames sin contacto usable', () => {
      invalid(s, 1000, I.FALLBACK_PROLONGED_FRAMES * 2);
      // Los mismos frames sin contacto no suman: la racha se reinicia.
      for (let i = 0; i < I.FALLBACK_PROLONGED_FRAMES * 2; i++) {
        s.observeSampleValidity(false, false, 5000 + i);
      }
      expect(s.getIncidents().filter((i) => i.incident === 'FALLBACK_PROLONGED')).toHaveLength(1);
      s.observeSampleValidity(true, true, 9000);
      invalid(s, 10000, I.FALLBACK_PROLONGED_FRAMES - 1);
      expect(s.getIncidents().filter((i) => i.incident === 'FALLBACK_PROLONGED')).toHaveLength(1);
    });

    it('no emite por debajo del umbral', () => {
      invalid(s, 1000, I.FALLBACK_PROLONGED_FRAMES - 1);
      expect(s.getIncidents().filter((i) => i.incident === 'FALLBACK_PROLONGED')).toHaveLength(0);
    });
  });

  describe('deduplicación y reporte', () => {
    it('deduplica incidentes por tipo+sujeto dentro del cooldown', () => {
      s.observeEngineCycle({ spo2: vital(97.5, 'VALID', false) }, 1000);
      s.observeEngineCycle({ spo2: vital(97.6, 'VALID', false) }, 2000);
      const inc = s.getIncidents().filter((i) => i.incident === 'VALUE_WITHOUT_PROVENANCE');
      expect(inc).toHaveLength(1);
      expect(inc[0].count).toBe(2);
    });

    it('cierra el incidente previo al expirar el cooldown sin corromper el índice', () => {
      s.observeEngineCycle({ spo2: vital(97.5, 'VALID', false) }, 1000);
      const later = 1000 + I.INCIDENT_DEDUP_COOLDOWN_MS + 1;
      s.observeEngineCycle({ spo2: vital(97.6, 'VALID', false) }, later);
      const inc = s.getIncidents().filter((i) => i.incident === 'VALUE_WITHOUT_PROVENANCE');
      expect(inc).toHaveLength(1);
      expect(inc[0].firstSeenAt).toBe(later);
      expect(s.getReport().distinctIncidents).toBe(1);
      // Una tercera emisión dentro del nuevo cooldown mergea, no duplica.
      s.observeEngineCycle({ spo2: vital(97.7, 'VALID', false) }, later + 100);
      expect(s.getIncidents().filter((i) => i.incident === 'VALUE_WITHOUT_PROVENANCE')).toHaveLength(1);
      expect(s.getIncidents()[0].count).toBe(2);
    });

    it('reporta totales por severidad y tipo', () => {
      s.observeFrameTimestamp(500, 1000);
      s.observeFrameTimestamp(400, 1001);
      s.observeEngineCycle({ spo2: vital(null, 'NO_VALID_SIGNAL', false) }, 1002);
      const report = s.getReport();
      expect(report.totalIncidents).toBe(1);
      expect(report.byType.TIMESTAMP_INCOHERENT).toBe(1);
      expect(report.bySeverity.CRITICAL).toBe(1);
      expect(report.distinctIncidents).toBe(1);
      expect(report.lastIncidentAt).toBe(1001);
    });

    it('reset limpia incidentes y trackers', () => {
      s.observeFrameTimestamp(500, 1000);
      s.reset();
      expect(s.getIncidents()).toHaveLength(0);
      expect(s.getReport().totalIncidents).toBe(0);
      // Tras reset, un timestamp menor que el anterior ya no dispara.
      s.observeFrameTimestamp(100, 2000);
      expect(s.getIncidents()).toHaveLength(0);
    });
  });
});
