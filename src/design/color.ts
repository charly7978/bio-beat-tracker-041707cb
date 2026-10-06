/**
 * COLOR — Conversión y accesibilidad en espacio perceptual (OKLab / OKLCH).
 *
 * POR QUÉ EXISTE (y no un simple `contrastRatio` suelto):
 * La app hoy tiene DOS paletas que se contradicen en la misma pantalla: el DOM
 * usa HSL de shadcn (emerald `#34d399`) y el canvas usa hex crudos (`#00FF41`).
 * La causa de fondo no es "olvidé un color": es que HSL y OKLCH no se mezclan.
 * En HSL, dos colores con la misma "L" tienen luminosidad PERCIBIDA muy
 * distinta, así que la igualdad de L no garantiza igualdad de contraste y no
 * permiten generar rampas coherentes. OKLCH separa luminosidad percibida (L),
 * croma (C) y tono (H), que es lo que hace que "mismo L ⇒ mismo contraste
 * relativo" sea aproximadamente cierto (Björn Ottosson, 2020).
 *
 * Esta es la pieza que elimina la duplicación: los tokens se declaran UNA vez
 * en OKLCH y de ahí se derivan mecánicamente el hex (canvas) y el rgb (efectos).
 * No hay dos listas que sincronizar, porque no hay dos listas.
 *
 * Todo es puro y sin DOM: se puede testear en Node.
 *
 * REFERENCIAS: Ottosson, "A perceptual color space for image processing" (Oklab);
 * WCAG 2.x para luminancia relativa y razón de contraste.
 */

/** Componentes OKLCH: L 0..1 (percibida), C 0..~0.4, H en grados. */
export interface Oklch {
  l: number;
  c: number;
  h: number;
}

/** sRGB de 8 bits, 0..255. */
export interface Rgb8 {
  r: number;
  g: number;
  b: number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const clamp255 = (v: number): number => {
  const n = Math.round(v);
  return n < 0 ? 0 : n > 255 ? 255 : n;
};

/** sRGB (0..1) → lineal. Curva oficial sRGB, piecewise. */
export function srgbToLinear(c: number): number {
  const x = clamp01(c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** Lineal → sRGB (0..1). Inversa exacta de `srgbToLinear`. */
export function linearToSrgb(c: number): number {
  const x = c <= 0 ? 0 : c;
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** `#rgb` o `#rrggbb` → Rgb8. Tolera el `#` opcional. */
export function hexToRgb(hex: string): Rgb8 {
  const h = hex.trim().replace(/^#/, '');
  if (h.length === 3) {
    return {
      r: parseInt(h[0] + h[0], 16),
      g: parseInt(h[1] + h[1], 16),
      b: parseInt(h[2] + h[2], 16),
    };
  }
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/** Rgb8 → `#rrggbb` en minúsculas. */
export function rgbToHex({ r, g, b }: Rgb8): string {
  const to2 = (v: number) => clamp255(v).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

/** Luminancia relativa WCAG (0..1) a partir de un hex. */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * srgbToLinear(r / 255) +
    0.7152 * srgbToLinear(g / 255) +
    0.0722 * srgbToLinear(b / 255)
  );
}

/**
 * Razón de contraste WCAG entre dos colores: (L1 + 0.05) / (L2 + 0.05).
 * Rango 1..21. `a` y `b` pueden ir en cualquier orden.
 */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = la > lb ? la : lb;
  const lo = la > lb ? lb : la;
  return (hi + 0.05) / (lo + 0.05);
}

/** Rgb8 → OKLCH. */
export function rgbToOklch({ r, g, b }: Rgb8): Oklch {
  const lr = srgbToLinear(r / 255);
  const lg = srgbToLinear(g / 255);
  const lb = srgbToLinear(b / 255);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.sqrt(A * A + B * B);
  // atan2(0,0) es 0: en grises el tono es irrelevante, pero nunca debe ser NaN.
  const H = C < 1e-7 ? 0 : (Math.atan2(B, A) * 180) / Math.PI;
  return { l: L, c: C, h: H < 0 ? H + 360 : H };
}

/**
 * OKLCH → Rgb8. Lo que cae fuera de gamut se recorta al borde; por eso los
 * tokens se validan con `isInGamut` en los tests: un token recortado es un
 * token cuya L real NO es la que el diseño cree haber elegido.
 */
export function oklchToRgb({ l, c, h }: Oklch): Rgb8 {
  const hr = (h * Math.PI) / 180;
  const A = c * Math.cos(hr);
  const B = c * Math.sin(hr);

  const l_ = l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = l - 0.0894841775 * A - 1.291485548 * B;

  const L = l_ * l_ * l_;
  const M = m_ * m_ * m_;
  const S = s_ * s_ * s_;

  const lr = 4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S;
  const lg = -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S;
  const lb = -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S;

  return {
    r: clamp255(linearToSrgb(lr) * 255),
    g: clamp255(linearToSrgb(lg) * 255),
    b: clamp255(linearToSrgb(lb) * 255),
  };
}

/** ¿El color OKLCH cae dentro del gamut sRGB sin recortarse? */
export function isInGamut({ l, c, h }: Oklch, tolerance = 0.0005): boolean {
  const hr = (h * Math.PI) / 180;
  const A = c * Math.cos(hr);
  const B = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = l - 0.0894841775 * A - 1.291485548 * B;
  const L = l_ * l_ * l_;
  const M = m_ * m_ * m_;
  const S = s_ * s_ * s_;
  const rgb = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
  return rgb.every((v) => v >= -tolerance && v <= 1 + tolerance);
}

/** Hex → OKLCH. Puente para auditar colores ya existentes en el código. */
export function hexToOklch(hex: string): Oklch {
  return rgbToOklch(hexToRgb(hex));
}

/** Devuelve, de los candidatos, el de mayor contraste sobre `bg`. */
export function bestOn(bg: string, candidates: readonly string[]): string {
  let best = candidates[0] ?? '#ffffff';
  let bestRatio = contrastRatio(bg, best);
  for (let i = 1; i < candidates.length; i++) {
    const ratio = contrastRatio(bg, candidates[i]);
    if (ratio > bestRatio) {
      best = candidates[i];
      bestRatio = ratio;
    }
  }
  return best;
}

/**
 * Mezcla dos colores en OKLCH (no en sRGB): mezclar en sRGB un color de croma
 * alto como `#00FF41` atraviesa el gris y produce un color sucio. En OKLCH el
 * tono se mantiene y la mezcla se ve como lo que es.
 */
export function mix(a: string, b: string, t: number): string {
  const k = clamp01(t);
  const ca = hexToOklch(a);
  const cb = hexToOklch(b);
  // Camino angular más corto para el tono: 350°→10° cruza 0°, no 180°.
  let dh = cb.h - ca.h;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return rgbToHex(
    oklchToRgb({
      l: ca.l + (cb.l - ca.l) * k,
      c: ca.c + (cb.c - ca.c) * k,
      h: ca.h + dh * k,
    }),
  );
}

/** Tripleta `rgba()` lista para canvas, a partir de un hex y una opacidad. */
export function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha)})`;
}
