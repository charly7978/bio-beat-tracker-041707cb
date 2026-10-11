import { describe, it, expect } from 'vitest';
import { createOneEuro, OneEuroFilter } from '../oneEuroFilter';

describe('OneEuroFilter', () => {
  it('valida las dimensiones en el constructor', () => {
    expect(() => new OneEuroFilter(0, { minCutoff: 1, beta: 0.01, dCutoff: 1 })).toThrow();
    expect(() => new OneEuroFilter(-1, { minCutoff: 1, beta: 0.01, dCutoff: 1 })).toThrow();
    expect(() => new OneEuroFilter(1.5, { minCutoff: 1, beta: 0.01, dCutoff: 1 })).toThrow();
  });

  it('inicializa correctamente con la primera muestra', () => {
    const filter = createOneEuro(2, { minCutoff: 1.0, beta: 0.0, dCutoff: 1.0 });
    expect(filter.initialized).toBe(false);

    filter.filter([10, 20], 33.3);
    expect(filter.initialized).toBe(true);
    expect(filter.output[0]).toBe(10);
    expect(filter.output[1]).toBe(20);
  });

  it('suaviza la señal en reposo y responde al movimiento', () => {
    const filter = createOneEuro(1, { minCutoff: 1.0, beta: 0.007, dCutoff: 1.0 });

    // Primera muestra
    filter.filter([0], 33.3);
    expect(filter.output[0]).toBe(0);

    // Muestra estable (reposo)
    filter.filter([0], 33.3);
    expect(filter.output[0]).toBe(0);

    // Salto brusco (movimiento)
    filter.filter([100], 33.3);
    // El filtro adaptativo no salta de golpe a 100 por el suavizado
    expect(filter.output[0]).toBeGreaterThan(0);
    expect(filter.output[0]).toBeLessThan(100);
  });

  it('ignora dt inválidos o no positivos sin corromper el estado', () => {
    const filter = createOneEuro(1, { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 });
    filter.filter([50], 33.3);
    expect(filter.output[0]).toBe(50);

    // dt inválido
    filter.filter([100], NaN);
    expect(filter.output[0]).toBe(50); // Mantiene el estado anterior

    filter.filter([100], 0);
    expect(filter.output[0]).toBe(50);
  });

  it('resetea correctamente el estado', () => {
    const filter = createOneEuro(1, { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 });
    filter.filter([50], 33.3);
    expect(filter.initialized).toBe(true);

    filter.reset();
    expect(filter.initialized).toBe(false);
    expect(filter.output[0]).toBe(0);
  });

  it('exporta la velocidad correctamente', () => {
    const filter = createOneEuro(1, { minCutoff: 1.0, beta: 0.01, dCutoff: 1.0 });
    filter.filter([0], 33.3);
    filter.filter([10], 33.3);

    const vel = new Float64Array(1);
    filter.velocityInto(vel);
    expect(vel[0]).toBeGreaterThan(0);
  });
});
