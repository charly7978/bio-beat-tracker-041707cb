import { describe, expect, it } from 'vitest';
import {
  LIGHT_BLIND, LIGHT_OPEN, LIGHT_TISSUE,
  classifyLight, coverCorrection, createLensCoverField, measureLensCover, paintCoverLayer,
} from '../lensCoverField';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const { OPEN_MIN } = VITAL_THRESHOLDS.PLACEMENT.COVER;

type Rgb = [number, number, number];

/** Cuadro RGBA armado punto por punto a partir de una regla de color. */
function frame(width: number, height: number, at: (x: number, y: number) => Rgb): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = at(x, y);
      const i = (y * width + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return data;
}

/**
 * Dedo que cubre toda la lente con el flash a la izquierda: el rojo decae con
 * la distancia al flash y el verde mucho más rápido, hasta quedar a oscuras.
 */
const flashFromLeft = (width: number) => (x: number): Rgb => {
  const d = x / (width - 1);
  return [Math.round(235 * Math.exp(-4.5 * d)), Math.round(60 * Math.exp(-9 * d)), Math.round(8 * Math.exp(-9 * d))];
};
const daylight: Rgb = [190, 200, 205];

describe('classifyLight — qué clase de luz llega a cada punto', () => {
  it.each([
    [[200, 40, 12], LIGHT_TISSUE, 'rojo con poco verde y azul: luz que atravesó tejido'],
    [[60, 5, 2], LIGHT_TISSUE, 'rojo tenue sin verde: sigue siendo luz de tejido'],
    [[255, 120, 60], LIGHT_TISSUE, 'rojo en el tope con verde moderado'],
    [[190, 200, 205], LIGHT_OPEN, 'luz blanca de ambiente'],
    [[210, 150, 135], LIGHT_OPEN, 'piel iluminada de frente por el flash: el dedo todavía no está apoyado'],
    [[40, 90, 60], LIGHT_OPEN, 'escena sin rojo dominante'],
    [[34, 24, 18], LIGHT_BLIND, 'penumbra rojiza (nivel medido en dedos reales a oscuras): el color no es fiable'],
    [[45, 33, 25], LIGHT_BLIND, 'penumbra: verde y azul bajo el piso de luz ajena'],
    [[90, 73, 64], LIGHT_OPEN, 'luz ajena tenue pero legible (percentil 5 de la luz ajena real)'],
    [[12, 6, 4], LIGHT_BLIND, 'oscuridad: sin información'],
    [[255, 255, 255], LIGHT_BLIND, 'quemado: el color ya no se puede leer'],
    [[255, 235, 215], LIGHT_BLIND, 'rojo en el tope con mucho verde: no se puede afirmar luz ajena'],
  ] as Array<[Rgb, number, string]>)('%j → %i (%s)', (rgb, expected) => {
    expect(classifyLight(rgb[0], rgb[1], rgb[2])).toBe(expected);
  });
});

describe('measureLensCover — cobertura de la lente', () => {
  const W = 32, H = 24;

  it('dedo que cubre todo, iluminado sólo desde un lado: cubierta y sin dirección que indicar', () => {
    const light = flashFromLeft(W);
    const field = measureLensCover(frame(W, H, (x) => light(x)), W, H, 1, createLensCoverField());
    // La luz de tejido ocupa sólo el lado del flash…
    expect(field.tissue).toBeGreaterThan(0.25);
    expect(field.tissue).toBeLessThan(0.75);
    expect(field.blind).toBeGreaterThan(0.25);
    // …pero no entra luz ajena: la lente está cubierta entera.
    expect(field.open).toBe(0);
    expect(field.contact).toBe(true);
    expect(field.cover).toBe(1);
    expect(coverCorrection(field.open, field.openX, field.openY, { u: 9, v: 9 })).toEqual({ u: 0, v: 0 });
  });

  it('la penumbra del lado lejano al flash no es luz ajena: no pide mover el dedo hacia lo oscuro', () => {
    // Niveles medidos en dedos reales con poca luz: rojo 27–54 con verde y
    // azul casi iguales (la cámara pierde el color). Antes contaban como luz
    // ajena y la guía mandaba el dedo hacia el lado oscuro.
    const light = flashFromLeft(W);
    const withPenumbra = (x: number): Rgb => {
      const [r, g, b] = light(x);
      return r >= 60 ? [r, g, b] : [Math.max(r, 34), 24, 18];
    };
    const field = measureLensCover(frame(W, H, (x) => withPenumbra(x)), W, H, 1, createLensCoverField());
    expect(field.open).toBe(0);
    expect(field.cover).toBe(1);
    expect(coverCorrection(field.open, field.openX, field.openY, { u: 9, v: 9 })).toEqual({ u: 0, v: 0 });
  });

  it('informa el color medio de la luz ajena para el archivo de datos', () => {
    const field = measureLensCover(
      frame(W, H, (x, y) => (y < 6 ? daylight : [200, 40, 12])), W, H, 1, createLensCoverField(),
    );
    expect(field.open).toBeCloseTo(0.25, 6);
    expect([field.openRed, field.openGreen, field.openBlue]).toEqual(daylight);
  });

  it('la misma mano con el flash del otro lado da el mismo veredicto', () => {
    const light = flashFromLeft(W);
    const left = measureLensCover(frame(W, H, (x) => light(x)), W, H, 1, createLensCoverField());
    const right = measureLensCover(frame(W, H, (x) => light(W - 1 - x)), W, H, 1, createLensCoverField());
    expect(right.cover).toBe(left.cover);
    expect(right.tissue).toBeCloseTo(left.tissue, 6);
    expect(right.open).toBe(0);
  });

  it('luz de ambiente entrando por arriba: descubierta, y la corrección apunta hacia arriba', () => {
    const light = flashFromLeft(W);
    const field = measureLensCover(
      frame(W, H, (x, y) => (y < 8 ? daylight : light(x))), W, H, 1, createLensCoverField(),
    );
    expect(field.open).toBeCloseTo(8 / 24, 6);
    expect(field.cover).toBeCloseTo(16 / 24, 6);
    expect(field.openY).toBeLessThan(0.2);
    const leak = coverCorrection(field.open, field.openX, field.openY, { u: 0, v: 0 });
    expect(leak.v).toBeLessThan(-0.15);
    expect(Math.abs(leak.u)).toBeLessThan(0.02);
  });

  it('un resquicio de luz por debajo del mínimo no pide nada', () => {
    const light = flashFromLeft(W);
    const field = measureLensCover(
      frame(W, H, (x, y) => (y === 0 && x < 20 ? daylight : light(x))), W, H, 1, createLensCoverField(),
    );
    expect(field.open).toBeGreaterThan(0);
    expect(field.open).toBeLessThan(OPEN_MIN);
    expect(coverCorrection(field.open, field.openX, field.openY, { u: 0, v: 0 })).toEqual({ u: 0, v: 0 });
  });

  it('sin dedo (escena abierta u oscuridad total) no afirma cobertura', () => {
    const scene = measureLensCover(frame(W, H, () => daylight), W, H, 1, createLensCoverField());
    expect(scene.contact).toBe(false);
    expect(scene.cover).toBe(0);
    const dark = measureLensCover(frame(W, H, () => [3, 3, 3]), W, H, 1, createLensCoverField());
    expect(dark.contact).toBe(false);
    expect(dark.cover).toBe(0);
    expect(dark.blind).toBe(1);
  });

  it('un dedo que se acerca iluminado de frente no cuenta como apoyado', () => {
    const field = measureLensCover(
      frame(W, H, (x) => (x > 8 && x < 24 ? [215, 150, 130] : [6, 6, 6])), W, H, 1, createLensCoverField(),
    );
    expect(field.contact).toBe(false);
    expect(field.cover).toBe(0);
  });

  it('el paso de muestreo no cambia la medida de un campo suave', () => {
    const light = flashFromLeft(64);
    const data = frame(64, 48, (x, y) => (y < 16 ? daylight : light(x)));
    const fine = measureLensCover(data, 64, 48, 1, createLensCoverField());
    const coarse = measureLensCover(data, 64, 48, 4, createLensCoverField());
    expect(coarse.open).toBeCloseTo(fine.open, 2);
    expect(coarse.cover).toBeCloseTo(fine.cover, 2);
  });
});

describe('paintCoverLayer — lo que muestra la ventana', () => {
  const W = 32, H = 24;

  it('con el dedo apoyado pinta parejo todo lo cubierto, también el lado oscuro', () => {
    const light = flashFromLeft(W);
    const classes = new Uint8Array(W * H);
    const field = measureLensCover(frame(W, H, (x) => light(x)), W, H, 1, createLensCoverField(), classes);
    const rgba = new Uint8ClampedArray(W * H * 4);
    paintCoverLayer(classes, W * H, field, rgba);
    const lit = 2 * 4, dark = (W - 2) * 4;
    expect(rgba[lit + 3]).toBe(255);
    expect(rgba[dark + 3]).toBe(255);
    // Mismo color en el lado del flash y en el lado oscuro: el color medio medido.
    expect([rgba[dark], rgba[dark + 1], rgba[dark + 2]]).toEqual([rgba[lit], rgba[lit + 1], rgba[lit + 2]]);
    expect(rgba[lit]).toBe(Math.round(field.tissueRed));
    expect(rgba[lit]).toBeGreaterThan(rgba[lit + 1] * 2);
  });

  it('deja transparente por donde entra luz ajena', () => {
    const light = flashFromLeft(W);
    const classes = new Uint8Array(W * H);
    const field = measureLensCover(
      frame(W, H, (x, y) => (y < 8 ? daylight : light(x))), W, H, 1, createLensCoverField(), classes,
    );
    const rgba = new Uint8ClampedArray(W * H * 4);
    paintCoverLayer(classes, W * H, field, rgba);
    expect(rgba[(2 * W + 5) * 4 + 3]).toBe(0);
    expect(rgba[(20 * W + 5) * 4 + 3]).toBe(255);
  });

  it('sin dedo apoyado no pinta nada: se ve el vídeo tal cual', () => {
    const classes = new Uint8Array(W * H);
    const field = measureLensCover(frame(W, H, () => [6, 6, 6]), W, H, 1, createLensCoverField(), classes);
    const rgba = new Uint8ClampedArray(W * H * 4).fill(255);
    paintCoverLayer(classes, W * H, field, rgba);
    for (let i = 3; i < rgba.length; i += 4) expect(rgba[i]).toBe(0);
  });
});
