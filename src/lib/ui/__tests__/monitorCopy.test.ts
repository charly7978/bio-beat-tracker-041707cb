import { describe, expect, it } from 'vitest';
import { CENTER_ARROWS, MONITOR_COPY, SPLASH_HONEST_NOTE, SPLASH_STEPS, centerCopy } from '../monitorCopy';

describe('monitorCopy (copia única, cálida y explicativa)', () => {
  it('expone las 9 claves sin strings vacíos', () => {
    const keys = ['idle', 'cover', 'center', 'seal', 'press', 'release', 'stabilizing', 'measuring', 'perfect'] as const;
    for (const k of keys) {
      expect(MONITOR_COPY[k].action.trim().length).toBeGreaterThan(0);
      expect(MONITOR_COPY[k].detail.trim().length).toBeGreaterThan(0);
    }
  });

  it('el verde real nunca promete sin medición ("ya mido", no "perfecto" a secas)', () => {
    expect(MONITOR_COPY.perfect.action).toMatch(/ya mido/i);
  });

  it('cada detalle explica la causa (no regaña)', () => {
    expect(MONITOR_COPY.release.detail).toMatch(/aplana/i);
    expect(MONITOR_COPY.seal.detail).toMatch(/escapa/i);
    expect(MONITOR_COPY.stabilizing.detail).toMatch(/peri[oó]dico/i);
  });

  it('centerCopy compone flechas direccionales', () => {
    expect(centerCopy('up', null).action).toContain(CENTER_ARROWS.up);
    expect(centerCopy(null, 'left').action).toContain(CENTER_ARROWS.left);
    expect(centerCopy('down', 'right').action).toContain(CENTER_ARROWS.down);
    expect(centerCopy(null, null).action).toBe(MONITOR_COPY.center.action);
  });

  it('splash: 3 pasos + nota honesta (bienestar, no médico)', () => {
    expect(SPLASH_STEPS).toHaveLength(3);
    expect(SPLASH_HONEST_NOTE).toMatch(/no.*m[eé]dico/i);
  });
});
