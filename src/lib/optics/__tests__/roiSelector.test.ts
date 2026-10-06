import { describe, it, expect } from 'vitest';
import {
  createRoiSelection,
  selectRoi,
  tileSnr,
  fuseWeightedRgb,
  type TileReading,
} from '../roiSelector';

function tile(over: Partial<TileReading> = {}): TileReading {
  return {
    index: 0,
    red: 120,
    green: 60,
    blue: 40,
    count: 100,
    pulsatility: 0,
    temporalVariance: 0,
    isFinger: true,
    ...over,
  };
}

describe('roiSelector — elige señal, no brillo', () => {
  it('gana la celda con pulso, no la más brillante', () => {
    // Dos celdas de piel. La primera es MUCHO más brillante (ruido o pelo,
    // sin pulso); la segunda es más apagada pero tiene señal de verdad.
    const tiles = [
      tile({ index: 0, red: 250, green: 240, blue: 235, pulsatility: 0.0001, temporalVariance: 0.2 }),
      tile({ index: 1, red: 120, green: 60, blue: 40, pulsatility: 0.004, temporalVariance: 0.2 }),
    ];
    const out = selectRoi(tiles, createRoiSelection(2));
    // La celda con pulso debe pesar MÁS que la brillante sin pulso. Con un
    // selector por brillo, ganaría la primera y la señal sería ruido.
    expect(out.weights[1]).toBeGreaterThan(out.weights[0]);
    expect(out.anchorTile).toBe(1);
  });

  it('el peso de la mejor celda domina sin anular a las demás', () => {
    const tiles = [
      tile({ index: 0, pulsatility: 0.004, temporalVariance: 0.2 }),
      tile({ index: 1, pulsatility: 0.0005, temporalVariance: 0.2 }),
    ];
    const out = selectRoi(tiles, createRoiSelection(2));
    // La buena pesa más, pero la otra NO se descarta: tiene algo de señal.
    expect(out.weights[0]).toBeGreaterThan(out.weights[1]);
    expect(out.weights[1]).toBeGreaterThan(0);
  });

  it('los pesos normalizan a 1', () => {
    const tiles = [
      tile({ index: 0, pulsatility: 0.004, temporalVariance: 0.2 }),
      tile({ index: 1, pulsatility: 0.002, temporalVariance: 0.2 }),
      tile({ index: 2, pulsatility: 0.001, temporalVariance: 0.2 }),
    ];
    const out = selectRoi(tiles, createRoiSelection(3));
    const sum = Array.from(out.weights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 6);
  });
});

describe('roiSelector — degradación segura', () => {
  it('sin señal en ninguna celda: pesos planos, NUNCA ceros', () => {
    // Un selector que devolviera ceros al arrancar apagaría la señal
    // justo cuando el usuario está colocando el dedo.
    const tiles = [tile({ index: 0, pulsatility: 0 }), tile({ index: 1, pulsatility: 0 })];
    const out = selectRoi(tiles, createRoiSelection(2));
    expect(Array.from(out.weights).every((w) => w > 0)).toBe(true);
    expect(out.coverage).toBe(0);
  });

  it('sin celdas no lanza', () => {
    const out = selectRoi([], createRoiSelection(4));
    expect(out.weights.length).toBe(4);
  });

  it('las celdas vacías o sin piel pesan 0', () => {
    const tiles = [
      tile({ index: 0, count: 0, pulsatility: 0.004, temporalVariance: 0.2 }),
      tile({ index: 1, isFinger: false, pulsatility: 0.004, temporalVariance: 0.2 }),
      tile({ index: 2, pulsatility: 0.004, temporalVariance: 0.2 }),
    ];
    const out = selectRoi(tiles, createRoiSelection(3));
    expect(out.weights[0]).toBe(0);
    expect(out.weights[1]).toBe(0);
    expect(out.weights[2]).toBeGreaterThan(0);
    expect(out.coverage).toBeCloseTo(1 / 3, 6);
  });
});

describe('roiSelector — el ruido no se confunde con señal', () => {
  it('el SNR cae cuando la varianza temporal domina', () => {
    // Misma pulsatilidad, pero una celda con ruido mucho mayor. La buena
    // debe puntuar más: si solo importara la pulsatilidad, empatarían y el
    // selector elegiría la más ruidosa.
    const limpia = tile({ pulsatility: 0.004, temporalVariance: 0.1 });
    const ruidosa = tile({ pulsatility: 0.004, temporalVariance: 8 });
    expect(tileSnr(limpia)).toBeGreaterThan(tileSnr(ruidosa));
  });

  it('una celda que no es piel tiene SNR 0 aunque pulse', () => {
    expect(tileSnr(tile({ isFinger: false, pulsatility: 0.004 }))).toBe(0);
  });

  it('una celda vacía tiene SNR 0', () => {
    expect(tileSnr(tile({ count: 0, pulsatility: 0.004 }))).toBe(0);
  });
});

describe('roiSelector — fusión ponderada', () => {
  it('la fusión usa los pesos, no la media simple', () => {
    // Celda A muy brillante sin pulso, celda B apagada con pulso. La media
    // simple se iría hacia A; la fusión ponderada hacia B.
    const tiles = [
      tile({ index: 0, red: 250, green: 250, blue: 250, pulsatility: 0.0001, temporalVariance: 0.2 }),
      tile({ index: 1, red: 100, green: 50, blue: 30, pulsatility: 0.004, temporalVariance: 0.2 }),
    ];
    const out = selectRoi(tiles, createRoiSelection(2));
    const fused = fuseWeightedRgb(tiles, out.weights, { red: 0, green: 0, blue: 0 });
    const simple = { red: 175, green: 150, blue: 140 };
    // La fusión debe acercarse al rojo de la celda buena, no al promedio.
    expect(Math.abs(fused.red - 100)).toBeLessThan(Math.abs(simple.red - 100));
  });

  it('sin pesos válidos cae al fallback, nunca a negro', () => {
    const tiles = [tile({ count: 0 })];
    const weights = new Float64Array([0]);
    const fallback = { red: 77, green: 33, blue: 22 };
    expect(fuseWeightedRgb(tiles, weights, fallback)).toEqual(fallback);
  });
});
