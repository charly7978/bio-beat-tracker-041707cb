import { describe, expect, it } from 'vitest';
import {
  RENDER_BUDGET,
  RENDER_SECTIONS,
  RENDER_TOTAL_BUDGET_MS,
  createRenderBudget,
  timed,
  type RenderSection,
} from '../renderBudget';

/** Alimenta una sección con un coste constante hasta que el EMA converge. */
function feed(budget: ReturnType<typeof createRenderBudget>, name: RenderSection, ms: number, n: number) {
  for (let i = 0; i < n; i++) budget.section(name, ms);
}

describe('renderBudget (presupuesto por sección)', () => {
  it('define un presupuesto para cada sección, sin huecos ni duplicados', () => {
    expect(RENDER_SECTIONS.length).toBe(11);
    expect(new Set(RENDER_SECTIONS).size).toBe(RENDER_SECTIONS.length);
    for (const name of RENDER_SECTIONS) {
      expect(RENDER_BUDGET.BUDGET_MS[name]).toBeGreaterThan(0);
    }
  });

  it('la sección vision mide el overlay de guía ML dentro del mismo budget', () => {
    expect(RENDER_SECTIONS).toContain('vision');
    expect(RENDER_BUDGET.BUDGET_MS.vision).toBeGreaterThan(0);
    const b = createRenderBudget();
    feed(b, 'vision', 0.5, 200);
    expect(b.snapshot().vision.emaMs).toBeCloseTo(0.5, 1);
    expect(b.overBudget()).not.toContain('vision');
  });

  it('el presupuesto total cabe en el frame de 60 Hz con holgura', () => {
    // 16.67 ms a 60 Hz. El total debe dejar margen para React y el resto.
    expect(RENDER_TOTAL_BUDGET_MS).toBeLessThan(16.67);
    expect(RENDER_TOTAL_BUDGET_MS).toBeGreaterThan(8);
  });

  it('el EMA converge al coste real de la sección', () => {
    const b = createRenderBudget();
    feed(b, 'trend', 2, 400);
    expect(b.snapshot().trend.emaMs).toBeCloseTo(2, 1);
  });

  it('acumula coste de varias secciones en totalEmaMs', () => {
    const b = createRenderBudget();
    feed(b, 'trend', 1, 400);
    feed(b, 'footer', 1, 400);
    expect(b.totalEmaMs()).toBeCloseTo(2, 1);
  });

  it('p95 caza el pico, no solo el promedio', () => {
    const b = createRenderBudget();
    // 60 muestras baratas + 4 picos de 40 ms, saturando el anillo (64).
    // Aritmética: el índice p95 es floor(64*0.95) = 60, y con 60 muestras de
    // 1 ms + 4 de 40 ms la posición 60 ya cae en el pico → p95 ≈ 40.
    // El EMA (α=0.08, constante de tiempo ~12 muestras) solo llega a ~12 ms.
    feed(b, 'lens', 1, 60);
    feed(b, 'lens', 40, 4);
    const s = b.snapshot().lens;
    expect(s.p95Ms).toBeGreaterThanOrEqual(35);
    expect(s.emaMs).toBeLessThan(20);
    // Esta es la razón de existir de p95: el pico se ve aunque la media oculte.
    expect(s.p95Ms).toBeGreaterThan(s.emaMs * 2);
  });

  it('overBudget ordena peor primero y solo lo que excede su presupuesto', () => {
    const b = createRenderBudget();
    feed(b, 'trend', 1, 100);
    feed(b, 'lens', 30, 100);
    const over = b.overBudget();
    expect(over).toContain('lens');
    expect(over).not.toContain('trend');
    expect(over[0]).toBe('lens');
  });

  it('sanea costes inválidos sin envenenar el EMA', () => {
    const b = createRenderBudget();
    b.section('trend', Number.NaN);
    b.section('trend', Number.POSITIVE_INFINITY);
    b.section('trend', -80);
    b.section('trend', 10_000);
    const s = b.snapshot().trend;
    expect(Number.isFinite(s.emaMs)).toBe(true);
    expect(s.emaMs).toBeLessThanOrEqual(RENDER_BUDGET.MAX_SAMPLE_MS);
  });

  it('ignora secciones desconocidas sin romper el frame', () => {
    const b = createRenderBudget();
    expect(() => b.section('noExiste' as RenderSection, 5)).not.toThrow();
    expect(b.totalEmaMs()).toBe(0);
  });

  it('el anillo de muestras se satura en RING_SIZE (memoria acotada)', () => {
    const b = createRenderBudget();
    feed(b, 'trend', 1, 500);
    expect(b.snapshot().trend.calls).toBe(RENDER_BUDGET.RING_SIZE);
  });

  it('reset limpia el estado por completo', () => {
    const b = createRenderBudget();
    feed(b, 'trend', 2, 100);
    b.reset();
    expect(b.totalEmaMs()).toBe(0);
    expect(b.snapshot().trend.calls).toBe(0);
    expect(b.overBudget()).toEqual([]);
  });

  it('timed registra el coste aunque la función lance (finally garantizado)', () => {
    const b = createRenderBudget();
    expect(() =>
      timed(b, 'overlay', () => {
        throw new Error('fallo de dibujo');
      }),
    ).toThrow('fallo de dibujo');
    // La sección queda registrada: un budget congelado hidearía el error real.
    expect(b.snapshot().overlay.calls).toBe(1);
  });

  it('timed devuelve el valor de la función', () => {
    const b = createRenderBudget();
    expect(timed(b, 'trend', () => 42)).toBe(42);
  });

  it('dos presupuestos no comparten estado', () => {
    const a = createRenderBudget();
    const b = createRenderBudget();
    feed(a, 'trend', 3, 200);
    expect(b.totalEmaMs()).toBe(0);
  });
});
