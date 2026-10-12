import { describe, it, expect } from 'vitest';
import { COLOR, TYPE, RADIUS, SPACE, SHADOW, GRADIENT, LED, TYPE_FLOOR_PX } from '@/design/tokens';

describe('MedicalCard tokens', () => {
  it('RADIUS.lg is defined', () => {
    expect(RADIUS.lg).toBe(16);
  });

  it('SPACE.md is defined', () => {
    expect(SPACE.md).toBe(12);
  });
});

describe('MetricTile tokens', () => {
  it('TYPE.METRIC is defined', () => {
    expect(TYPE.METRIC).toBe(46);
  });
});

describe('StatusPill tokens', () => {
  it('TYPE.MICRO is 11px (piso tipográfico)', () => {
    expect(TYPE.MICRO).toBe(11);
  });

  it('TYPE_FLOOR_PX equals TYPE.MICRO', () => {
    expect(TYPE_FLOOR_PX).toBe(TYPE.MICRO);
    expect(TYPE_FLOOR_PX).toBe(11);
  });
});

describe('DeckButton tokens', () => {
  it('RADIUS.md is defined', () => {
    expect(RADIUS.md).toBe(10);
  });
});

describe('Token integrity', () => {
  it('COLOR tokens have css property with oklch', () => {
    expect(COLOR.signalTrace.css).toContain('oklch');
    expect(COLOR.alarmHigh.css).toContain('oklch');
    expect(COLOR.alarmMedium.css).toContain('oklch');
    expect(COLOR.alarmLow.css).toContain('oklch');
  });

  it('SHADOW tokens are defined', () => {
    expect(SHADOW.sm).toBeDefined();
    expect(SHADOW.md).toBeDefined();
    expect(SHADOW.lg).toBeDefined();
    expect(SHADOW.xl).toBeDefined();
  });

  it('GRADIENT tokens derive from COLOR', () => {
    expect(GRADIENT.primary).toContain('oklch');
    expect(GRADIENT.danger).toContain('oklch');
  });

  it('LED configs have color, shape, and label (redundancia forma+color WCAG 1.4.1)', () => {
    expect(LED.valid.color).toBeDefined();
    expect(LED.valid.shape).toBeDefined();
    expect(LED.valid.label).toBeDefined();
    expect(LED.alarmHigh.color.hex).toBe('#ff3333');
    expect(LED.alarmMedium.color.hex).toBe('#fde047');
    expect(LED.alarmLow.color.hex).toBe('#67e8f9');
  });

  it('Semantic roles are distinct from clinical colors', () => {
    expect(COLOR.success.hex).not.toBe(COLOR.signalTrace.hex);
    expect(COLOR.danger.hex).not.toBe(COLOR.alarmHigh.hex);
  });
});
