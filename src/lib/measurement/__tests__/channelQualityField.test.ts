import { describe, expect, it } from 'vitest';
import { buildChannelQualityField } from '../channelQualityField';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const BASE = {
  timestamp: 1000,
  ac: { red: 0.4, green: 0.8, blue: 0.2 },
  dc: { red: 120, green: 110, blue: 100 },
  periodicity: VITAL_THRESHOLDS.QUALITY.WAVE_PERIODICITY_REF,
  motion: 0,
  coverage: 0.8,
  saturation: 0,
};

describe('buildChannelQualityField', () => {
  it('canal con DC fuera de rango queda en calidad cero', () => {
    const f = buildChannelQualityField({
      ...BASE,
      dc: { red: 5, green: 110, blue: 100 },
    });
    expect(f.red.quality).toBe(0);
    expect(f.red.usableDc).toBe(false);
    expect(f.green.quality).toBeGreaterThan(0);
  });

  it('SpO₂ exige rojo Y verde: el canal débil manda', () => {
    const strong = buildChannelQualityField(BASE);
    const weakRed = buildChannelQualityField({
      ...BASE,
      ac: { red: 0.05, green: 0.8, blue: 0.2 },
    });
    // HR usa el mejor canal: apenas cambia.
    expect(weakRed.objectives.hr).toBeGreaterThan(strong.objectives.hr * 0.8);
    // SpO₂ usa el mínimo: cae fuerte porque el rojo casi no modula.
    expect(weakRed.objectives.spo2).toBeLessThan(strong.objectives.spo2 * 0.3);
    expect(weakRed.bottleneck).toBe('RED');
  });

  it('la saturación global castiga todos los canales por igual', () => {
    const clean = buildChannelQualityField(BASE);
    const burned = buildChannelQualityField({ ...BASE, saturation: 0.9 });
    for (const ch of ['red', 'green', 'blue'] as const) {
      expect(burned[ch].quality).toBeLessThan(clean[ch].quality * 0.2);
    }
    expect(burned.objectives.spo2).toBeLessThan(clean.objectives.spo2 * 0.15);
  });

  it('respiración depende de estabilidad, no de amplitud de pulso', () => {
    const calm = buildChannelQualityField(BASE);
    const shaky = buildChannelQualityField({ ...BASE, motion: 0.9, coverage: 0.3 });
    expect(shaky.objectives.respiration).toBeLessThan(calm.objectives.respiration * 0.4);
    // El pulso puede seguir bien aunque la respiración sea inestable.
    expect(shaky.objectives.hr).toBeGreaterThan(0);
  });

  it('es determinista: mismos datos, mismo campo', () => {
    expect(buildChannelQualityField(BASE)).toEqual(buildChannelQualityField(BASE));
  });
});
