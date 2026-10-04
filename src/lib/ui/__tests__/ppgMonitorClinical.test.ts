import { describe, expect, it } from 'vitest';
import {
  bpZoneLabel,
  buildRhythmPanel,
  formatContactState,
  hrZoneLabel,
  ibiSegmentLabel,
  levelColor,
  spo2ZoneLabel,
} from '../ppgMonitorClinical';
import { COLOR } from '@/design/tokens';

describe('ppgMonitorClinical', () => {
  it('clasifica FC en zonas clínicas', () => {
    expect(hrZoneLabel(55).text).toBe('BRADICARDIA');
    expect(hrZoneLabel(72).level).toBe('normal');
    expect(hrZoneLabel(130).text).toContain('TAQUICARDIA');
  });

  it('clasifica SpO2 y PA en rangos neutros experimentales (sin diagnósticos)', () => {
    expect(spo2ZoneLabel(96).text).toBe('EN RANGO (EXP.)');
    expect(bpZoneLabel(118, 76).text).toBe('EN RANGO (EXP.)');
    expect(bpZoneLabel(145, 92).text).toBe('ALTA (EXP.)');
  });

  it('formatea contacto y usa un solo color por nivel clínico', () => {
    expect(formatContactState('STABLE_CONTACT')).toBe('CONTACTO ESTABLE');
    // Un nivel = un token. Este es el fix de D1: la etiqueta de intervalo y la
    // onda de arritmia ya no pueden tener rojos distintos.
    expect(levelColor('danger')).toBe(COLOR.alarmHigh.hex);
    expect(levelColor('warn')).toBe(COLOR.alarmMedium.hex);
    expect(levelColor('normal')).toBe(COLOR.vitalsHR.hex);
  });

  it('los niveles clínicos no colapsan en el mismo color', () => {
    // Si dos niveles compartieran color, la etiqueta perdería su significado.
    const colors = new Set([
      levelColor('normal'),
      levelColor('warn'),
      levelColor('danger'),
      levelColor('dim'),
    ]);
    expect(colors.size).toBe(4);
  });

  it('el nivel atenuado conserva opacidad en vez de usar otro color', () => {
    expect(levelColor('dim')).toBe(`rgba(${COLOR.textDim.rgb.join(', ')}, 0.75)`);
  });

  it('detecta irregularidad RR y arritmia en panel', () => {
    expect(ibiSegmentLabel(1050, 800).level).toBe('danger');
    const panel = buildRhythmPanel('ARRITMIA DETECTADA', 2, [800, 620, 910], { sdnn: 85, rmssd: 42 });
    expect(panel.level).toBe('danger');
    expect(panel.title).toContain('ARRITMIA');
    expect(panel.irregularityPct).toBeGreaterThan(0);
  });
});
