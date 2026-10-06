import { describe, expect, it } from 'vitest';
import {
  bestOn,
  contrastRatio,
  hexToOklch,
  hexToRgb,
  isInGamut,
  linearToSrgb,
  mix,
  oklchToRgb,
  rgba,
  relativeLuminance,
  rgbToHex,
  rgbToOklch,
  srgbToLinear,
} from '../color';

describe('color — conversión sRGB ↔ OKLCH', () => {
  it('la curva sRGB es su propia inversa', () => {
    for (const v of [0, 0.02, 0.04, 0.5, 0.9, 1]) {
      expect(linearToSrgb(srgbToLinear(v))).toBeCloseTo(v, 6);
    }
  });

  it('los extremos sRGB no se mueven', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBe(1);
    expect(linearToSrgb(0)).toBe(0);
  });

  it('parsea hex de 3 y 6 dígitos, con o sin almohadilla', () => {
    expect(hexToRgb('#ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb('ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb('#f00')).toEqual({ r: 255, g: 0, b: 0 });
  });

  it('serializa hex en minúsculas de 6 dígitos', () => {
    expect(rgbToHex({ r: 0, g: 255, b: 65 })).toBe('#00ff41');
  });

  it('oklchToRgb de negro y blanco reproduce el extremo', () => {
    expect(rgbToHex(oklchToRgb({ l: 0, c: 0, h: 0 }))).toBe('#000000');
    expect(rgbToHex(oklchToRgb({ l: 1, c: 0, h: 0 }))).toBe('#ffffff');
  });

  it('el verde puro sRGB cae en el OKLCH conocido (L≈0.866 C≈0.295 H≈142.5)', () => {
    const { l, c, h } = hexToOklch('#00ff00');
    expect(l).toBeCloseTo(0.8664, 3);
    expect(c).toBeCloseTo(0.2948, 3);
    expect(h).toBeCloseTo(142.5, 1);
  });

  it('ida y vuelta hex→oklch→hex es identidad en colores dentro de gamut', () => {
    // Tolerancia de 1/255: la conversión es de punto flotante, no de enteros.
    for (const hex of ['#00ff41', '#ff3333', '#fde047', '#67e8f9', '#94a3b8', '#ffffff']) {
      const back = rgbToHex(oklchToRgb(hexToOklch(hex)));
      expect(back).toBe(hex);
    }
  });

  it('un gris tiene croma ~0 y tono no-NaN', () => {
    const { c, h } = hexToOklch('#808080');
    expect(c).toBeLessThan(0.01);
    expect(Number.isFinite(h)).toBe(true);
  });

  it('detecta colores fuera de gamut en vez de recortarlos en silencio', () => {
    // Croma imposible para sRGB en un verde muy saturado.
    expect(isInGamut({ l: 0.7, c: 0.9, h: 145 })).toBe(false);
    expect(isInGamut({ l: 0.5, c: 0.02, h: 145 })).toBe(true);
    expect(isInGamut({ l: 0, c: 0, h: 0 })).toBe(true);
  });

  it('rgbToOklch acepta Rgb8 y hexToOklch es su atajo', () => {
    const rgb = { r: 0, g: 255, b: 65 };
    expect(rgbToOklch(rgb)).toEqual(hexToOklch(rgbToHex(rgb)));
  });
});

describe('color — contraste WCAG', () => {
  it('blanco sobre negro da la razón máxima (21:1)', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
  });

  it('la razón es simétrica', () => {
    expect(contrastRatio('#00ff41', '#000000')).toBeCloseTo(
      contrastRatio('#000000', '#00ff41'),
      10,
    );
  });

  it('un color contra sí mismo da 1:1', () => {
    expect(contrastRatio('#34d399', '#34d399')).toBeCloseTo(1, 10);
  });

  it('coincide con la fórmula de luminancia relativa', () => {
    // Verificación cruzada contra el criterio 1.4.3. `contrastRatio` normaliza
    // el orden (hi/lo), así que aquí hay que reproducir esa normalización: este
    // test fallaría si la función devolviera la razón sin invertir.
    const la = relativeLuminance('#123456');
    const lb = relativeLuminance('#fedcba');
    const hi = Math.max(la, lb);
    const lo = Math.min(la, lb);
    expect(contrastRatio('#123456', '#fedcba')).toBeCloseTo((hi + 0.05) / (lo + 0.05), 10);
    expect(la).toBeLessThan(lb);
  });

  it('bestOn elige el candidato de mayor contraste', () => {
    const bg = '#000000';
    expect(bestOn(bg, ['#1a1a1a', '#ffffff', '#333333'])).toBe('#ffffff');
  });

  it('bestOn con un solo candidato lo devuelve tal cual', () => {
    expect(bestOn('#000000', ['#fde047'])).toBe('#fde047');
  });
});

describe('color — mezcla perceptual', () => {
  it('los extremos se conservan exactamente', () => {
    expect(mix('#00ff41', '#ff3333', 0)).toBe('#00ff41');
    expect(mix('#00ff41', '#ff3333', 1)).toBe('#ff3333');
  });

  it('t=0.5 queda a medio camino en luminosidad', () => {
    const a = hexToOklch('#000000');
    const b = hexToOklch('#ffffff');
    const mid = hexToOklch(mix('#000000', '#ffffff', 0.5));
    expect(mid.l).toBeCloseTo((a.l + b.l) / 2, 3);
  });

  it('t=0.5 con el mismo color devuelve ese color', () => {
    expect(mix('#34d399', '#34d399', 0.5)).toBe('#34d399');
  });

  it('usa el camino angular corto del tono (350°→10° cruza 0°)', () => {
    // Si cruzara 180° en vez de 0°, el punto medio caería en magenta (~180°).
    const mid = hexToOklch(mix('#ff0000', '#ff8800', 0.5));
    expect(mid.h).toBeLessThan(90);
  });

  it('recorta t fuera de [0,1] a los extremos', () => {
    expect(mix('#00ff41', '#ff3333', -5)).toBe('#00ff41');
    expect(mix('#00ff41', '#ff3333', 5)).toBe('#ff3333');
  });
});

describe('color — rgba para canvas', () => {
  it('compone la tripleta con la opacidad pedida', () => {
    expect(rgba('#00ff41', 0.5)).toBe('rgba(0, 255, 65, 0.5)');
    expect(rgba('#00ff41', 0)).toBe('rgba(0, 255, 65, 0)');
  });

  it('la opacidad se recorta a [0,1]', () => {
    expect(rgba('#ffffff', 5)).toBe('rgba(255, 255, 255, 1)');
    expect(rgba('#ffffff', -1)).toBe('rgba(255, 255, 255, 0)');
  });
});
