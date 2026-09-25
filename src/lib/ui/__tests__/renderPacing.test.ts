import { describe, expect, it } from 'vitest';
import {
  RENDER_PACING,
  createRenderPacingState,
  updateRenderPacing,
} from '../renderPacing';

describe('renderPacing (pacing adaptativo sin allocs)', () => {
  it('arranca a 60 fps', () => {
    const s = createRenderPacingState();
    expect(s.intervalMs).toBeCloseTo(1000 / 60, 5);
  });

  it('mantiene 60 fps con costo bajo sostenido', () => {
    const s = createRenderPacingState();
    for (let i = 0; i < 600; i++) updateRenderPacing(s, 5);
    expect(s.intervalMs).toBeCloseTo(1000 / 60, 5);
  });

  it('baja a 30 fps ante costo alto sostenido (stutter → estable)', () => {
    const s = createRenderPacingState();
    for (let i = 0; i < 400; i++) updateRenderPacing(s, 20);
    expect(s.intervalMs).toBeCloseTo(1000 / 30, 5);
  });

  it('no baja por un pico aislado (histéresis anti-parpadeo)', () => {
    const s = createRenderPacingState();
    for (let i = 0; i < 10; i++) updateRenderPacing(s, 40);
    for (let i = 0; i < 200; i++) updateRenderPacing(s, 5);
    expect(s.intervalMs).toBeCloseTo(1000 / 60, 5);
  });

  it('remonta a 60 fps tras recuperación sostenida', () => {
    const s = createRenderPacingState();
    for (let i = 0; i < 400; i++) updateRenderPacing(s, 20);
    expect(s.intervalMs).toBeCloseTo(1000 / 30, 5);
    for (let i = 0; i < RENDER_PACING.FAST_WINDOW + 50; i++) updateRenderPacing(s, 4);
    expect(s.intervalMs).toBeCloseTo(1000 / 60, 5);
  });

  it('tolera costos inválidos sin NaN ni intervalos absurdos', () => {
    const s = createRenderPacingState();
    updateRenderPacing(s, -50);
    updateRenderPacing(s, Number.NaN);
    expect(Number.isFinite(s.intervalMs)).toBe(true);
    expect(Number.isFinite(s.costEmaMs)).toBe(true);
  });
});
