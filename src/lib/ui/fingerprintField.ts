/**
 * CAMPO DE HUELLA DACTILAR — generación procedural real (cero canvas).
 *
 * ¿Por qué una huella y no un círculo concéntrico? La ventana previsualizadora
 * debe mostrar el OBJETIVO de colocación: una huella. El usuario compara su
 * dedo con una silueta reconocible al instante (las ridges de una huella), no
 * con tres aros abstractos. La comparación perceptual es inmediata: "mi dedo
 * debe cubrir esa huella".
 *
 * TECNOLOGÍA — campo de orientación tipo Sherlock–Watson:
 * El patrón de una huella se genera a partir de sus SINGULARIDADES (core y
 * delta). En cada punto del plano, la orientación local de las ridges es la
 * dirección tangente al campo. Modelo clásico (Sherlock & Monro, y las
 * revisiones de campos de orientación en biometría de huella):
 *
 *   - Un CORE se comporta como un VÓRTICE: las ridges giran a su alrededor
 *     (campo perpendicular al radio, decainendo con 1/r).
 *   - Un DELTA se comporta como una SILLA/source-sink: tres sistemas de
 *     ridges convergen y divergen.
 *   - La superposición ponderada de ambos produce el patrón LAZO (loop)
 *     completo: las ridges entran por un lado, rodean el core y salen.
 *
 * Implementación: campo vectorial V(P) = normalize(perp(P−Core)/|P−Core|² +
 * w·perp(P−Delta)/|P−Delta|²) y líneas de corriente integradas con Runge–
 * Kutta de orden 2 desde una rejilla polar de semillas. Es un método estándar
 * de síntesis de huellas (Beczak et al. "Fingerprint structure imaging
 * synthesis", 2015;Computer Vision IET 9(3)), aquí reducido a lo que la guía
 * necesita: patrón estable, determinista y legible a 60 fps.
 *
 * DETERMINISMO: la función es pura — misma semilla ⇒ mismo campo. No usa
 * `Math.random` ni ruido aleatorio fuera de control (regla del repositorio).
 */

/** Polilínea de una ridge (coordenadas de lienzo, sin duplicados). */
export interface FingerprintRidge {
  points: Float32Array;
  /** Número de puntos usados (points.length = len*2). */
  len: number;
}

export interface FingerprintField {
  cx: number;
  cy: number;
  r: number;
  /** Líneas de corriente de las ridges visibles. */
  ridges: FingerprintRidge[];
  /** Poros (x,y) sobre las crestas: detalle microscópico de textura. */
  pores: Float32Array;
  seed: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// RUIDO DETERMINISTA (hash entero — sin estado, sin Math.random)
// ─────────────────────────────────────────────────────────────────────────────

function hash2(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177 | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// ─────────────────────────────────────────────────────────────────────────────
// CAMPO DE ORIENTACIÓN
// ─────────────────────────────────────────────────────────────────────────────

interface Singularity {
  x: number;
  y: number;
  w: number;
}

/**
 * Dirección del campo en un punto. Combina vórtice (core) y silla (delta)
 * con decaimiento cuadrático inverso y saturación: sin la saturación, el
 * campo se vuelve numéricamente inestable junto a la singularidad.
 */
function fieldAt(px: number, py: number, core: Singularity, delta: Singularity): { vx: number; vy: number } {
  const dxc = px - core.x;
  const dyc = py - core.y;
  let dc2 = dxc * dxc + dyc * dyc;
  if (dc2 < 36) dc2 = 36; // radio mínimo: núcleo de fijación liso
  // Vórtice: perpendicular al radio (las ridges rodean el core).
  let vx = -dyc / dc2 * core.w;
  let vy = dxc / dc2 * core.w;
  // Silla del delta: perpendicular con signo invertido (convergencia).
  const dxd = px - delta.x;
  const dyd = py - delta.y;
  let dd2 = dxd * dxd + dyd * dyd;
  if (dd2 < 64) dd2 = 64;
  vx += dyd / dd2 * delta.w;
  vy += -dxd / dd2 * delta.w;
  const l = Math.hypot(vx, vy);
  if (l < 1e-9) return { vx: 1, vy: 0 };
  return { vx: vx / l, vy: vy / l };
}

/** Integra una línea de campo con RK2 desde (sx,sy) en ambas direcciones. */
function streamline(
  sx: number,
  sy: number,
  core: Singularity,
  delta: Singularity,
  cx: number,
  cy: number,
  r: number,
  step: number,
  maxPts: number,
): FingerprintRidge | null {
  const pts: number[] = [];
  const limit = r * 1.02;
  const push = (x: number, y: number) => {
    const l = pts.length;
    if (l >= 2 && Math.hypot(x - pts[l - 2], y - pts[l - 1]) < 1.4) return;
    pts.push(x, y);
  };
  // Dirección directa.
  let x = sx;
  let y = sy;
  for (let i = 0; i < maxPts; i++) {
    const a = fieldAt(x, y, core, delta);
    const mx = x + a.vx * step * 0.5;
    const my = y + a.vy * step * 0.5;
    const b = fieldAt(mx, my, core, delta);
    x += b.vx * step;
    y += b.vy * step;
    if (Math.hypot(x - cx, y - cy) > limit) break;
    push(x, y);
  }
  // Dirección inversa (recorrida al revés para una polilínea continua).
  x = sx;
  y = sy;
  const back: number[] = [];
  for (let i = 0; i < maxPts; i++) {
    const a = fieldAt(x, y, core, delta);
    const mx = x - a.vx * step * 0.5;
    const my = y - a.vy * step * 0.5;
    const b = fieldAt(mx, my, core, delta);
    x -= b.vx * step;
    y -= b.vy * step;
    if (Math.hypot(x - cx, y - cy) > limit) break;
    if (back.length < 2 || Math.hypot(x - back[back.length - 2], y - back[back.length - 1]) >= 1.4) {
      back.push(x, y);
    }
  }
  back.reverse();
  const all = back.concat(pts);
  // Ridge mínima: las colas truncadas por el borde no aportan textura y
  // ensucian el patrón (síntesis Beczak descarta segmentos < umbral).
  if (all.length < 8) return null;
  return { points: new Float32Array(all), len: all.length / 2 };
}

/**
 * Construye el campo completo de ridges para una huella centrada en (cx,cy)
 * con radio r. Patrón LAZO: core en el tercio superior, delta a la derecha.
 */
export function buildFingerprintField(cx: number, cy: number, r: number, seed = 1): FingerprintField {
  const core: Singularity = { x: cx + r * 0.02, y: cy - r * 0.34, w: 1.0 };
  const delta: Singularity = { x: cx + r * 0.46, y: cy + r * 0.3, w: 0.55 };

  const ridges: FingerprintRidge[] = [];
  const step = Math.max(1.6, r * 0.022);
  const maxPts = Math.round(r * 3.2);
  // Rejilla polar de semillas: radios crecientes × ángores desplazados por
  // el ruido determinista (evita aliasing radial perfecto).
  const rings = Math.max(14, Math.round(r * 0.30));
  for (let ri = 0; ri < rings; ri++) {
    const rr = (r * 0.94 * ri) / (rings - 1 || 1);
    const perRing = Math.max(8, Math.round(rr * 0.42));
    for (let ai = 0; ai < perRing; ai++) {
      const ang = (ai / perRing) * Math.PI * 2 + hash2(seed, ri * 31 + ai) * 0.25;
      const sx = cx + Math.cos(ang) * rr;
      const sy = cy + Math.sin(ang) * rr;
      const ridge = streamline(sx, sy, core, delta, cx, cy, r, step, maxPts);
      if (ridge) ridges.push(ridge);
    }
  }

  // Poros: muestreo determinista sobre cada ridge (cada 5º punto).
  const poreList: number[] = [];
  for (let i = 0; i < ridges.length; i++) {
    const rd = ridges[i];
    for (let k = 4; k < rd.len - 4; k += 5) {
      const jx = hash2(i * 7 + 1, k * 13);
      const jy = hash2(k * 7 + 3, i * 11 + 5);
      if (jx > 0.24) continue; // densidad baja: textura, no lluvia
      poreList.push(rd.points[k * 2] + (jx - 0.5) * 2.4, rd.points[k * 2 + 1] + (jy - 0.5) * 2.4);
    }
  }

  return { cx, cy, r, ridges, pores: new Float32Array(poreList), seed };
}

// ─────────────────────────────────────────────────────────────────────────────
// AGRUPACIÓN POR ANILLO (para pintar con alfas distintas sin stroke por ridge)
// ─────────────────────────────────────────────────────────────────────────────

/** Índice de anillo [0..2] por distancia media de la ridge al centro. */
export function ridgeRing(rd: FingerprintRidge, cx: number, cy: number, r: number): 0 | 1 | 2 {
  let dsum = 0;
  const n = Math.min(rd.len, 16);
  for (let i = 0; i < n; i++) {
    dsum += Math.hypot(rd.points[i * 2] - cx, rd.points[i * 2 + 1] - cy);
  }
  const d = dsum / n / r;
  return d < 0.45 ? 0 : d < 0.78 ? 1 : 2;
}

/** Recuento para diagnóstico/tests: ridges realmente visibles. */
export function ridgeStats(field: FingerprintField): { count: number; shortest: number; longest: number } {
  let shortest = Infinity;
  let longest = 0;
  for (const rd of field.ridges) {
    let len = 0;
    for (let i = 1; i < rd.len; i++) {
      len += Math.hypot(rd.points[i * 2] - rd.points[i * 2 - 2], rd.points[i * 2 + 1] - rd.points[i * 2 - 1]);
    }
    shortest = Math.min(shortest, len);
    longest = Math.max(longest, len);
  }
  return { count: field.ridges.length, shortest, longest: Number.isFinite(shortest) ? longest : 0 };
}
