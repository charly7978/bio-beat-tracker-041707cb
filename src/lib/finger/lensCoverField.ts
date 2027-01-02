/**
 * CAMPO DE COBERTURA DE LA LENTE — qué mide de verdad la cámara sobre la
 * colocación del dedo.
 *
 * Con la yema apoyada, el objeto está muy por dentro de la distancia mínima de
 * enfoque: la imagen NO es un retrato del dedo sino el mapa de la luz que
 * llega a la lente desde cada dirección. El flash entra al tejido a 1–2 cm de
 * la lente y la luz difundida decae con la distancia, de modo que un dedo que
 * cubre todo deja un lado brillante (el del flash) y otro oscuro. Ese
 * gradiente es geometría del teléfono: en 28 329 cuadros de contacto estable
 * de 60 mediciones reales el "centro del rojo" quedó siempre del mismo lado
 * (mediana x = 0,34; nunca pasó de 0,50) y la calidad de señal fue igual con
 * el centro "corrido" que "centrado" (73 y 72).
 *
 * Por eso aquí no existe "posición del dedo". Cada punto de luz es una de
 * tres cosas, y sólo una de ellas dice algo sobre cómo está apoyado el dedo:
 *
 *  - TISSUE: luz que atravesó tejido (rojo dominante con poco verde/azul:
 *    la hemoglobina absorbe el resto). Es el dedo transiluminado.
 *  - OPEN:   luz que NO atravesó tejido (ambiente, o piel iluminada de frente
 *    por el flash mientras el dedo se acerca). Es lente descubierta. Sólo se
 *    afirma cuando su verde+azul alcanza un nivel en el que el color todavía
 *    se puede leer (`OPEN_LIGHT_MIN`).
 *  - BLIND:  sin información. Oscuridad (lejos del flash no llega luz),
 *    penumbra (con poca luz la cámara pierde el color: el rojo tenue del lado
 *    lejano al flash se lee casi gris) o quemado (el color ya no se puede
 *    leer). La falta de luz NO es falta de dedo: nunca cuenta como lente
 *    descubierta.
 *
 * La lente está cubierta cuando hay luz de tejido y no entra luz ajena. La
 * única dirección que se puede indicar con verdad es hacia donde entra la luz
 * ajena. Fuente única: el hilo de medición y la ventana usan esta función.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const P = VITAL_THRESHOLDS.PIXEL_ROI;
const C = VITAL_THRESHOLDS.PLACEMENT.COVER;

export const LIGHT_BLIND = 0;
export const LIGHT_TISSUE = 1;
export const LIGHT_OPEN = 2;
export type LightClass = typeof LIGHT_BLIND | typeof LIGHT_TISSUE | typeof LIGHT_OPEN;

/** Clasifica un punto de luz. Sin estado y sin reservar memoria. */
export function classifyLight(r: number, g: number, b: number): LightClass {
  const top = r > g ? (r > b ? r : b) : (g > b ? g : b);
  if (top < P.TISSUE_RED_MIN) return LIGHT_BLIND;
  const foreign = (g + b) * 0.5;
  if (
    r >= P.TISSUE_RED_MIN &&
    r - foreign >= P.TISSUE_DOMINANCE_MIN &&
    foreign <= C.TRANSMISSION_CHROMA_MAX * r
  ) return LIGHT_TISSUE;
  // Rojo en el tope: su valor real es mayor que el leído, así que el color
  // medido exagera el verde/azul. No se puede afirmar que sea luz ajena.
  if (r >= P.SATURATION_RED) return LIGHT_BLIND;
  // Penumbra: el color de un punto tenue no es fiable (la cámara lo lleva al
  // gris). Luz ajena es una afirmación positiva: exige verde+azul legibles.
  if (foreign < C.OPEN_LIGHT_MIN) return LIGHT_BLIND;
  return LIGHT_OPEN;
}

export interface LensCoverField {
  /** Fracción del campo con luz que atravesó tejido [0..1]. */
  tissue: number;
  /** Fracción del campo con luz ajena [0..1]: lente descubierta. */
  open: number;
  /** Fracción del campo sin información [0..1]. */
  blind: number;
  /** Hay luz de tejido suficiente para afirmar que hay un dedo apoyado. */
  contact: boolean;
  /** Fracción del campo libre de luz ajena [0..1]; 0 si no hay dedo apoyado. */
  cover: number;
  /** Centro de la luz ajena en el cuadro [0..1]; 0,5 si no hay. */
  openX: number;
  openY: number;
  /** Color medio de la luz de tejido (0–255); 0 si no hay. */
  tissueRed: number;
  tissueGreen: number;
  tissueBlue: number;
  /** Color medio de la luz ajena (0–255); 0 si no hay. Sólo para el archivo de datos. */
  openRed: number;
  openGreen: number;
  openBlue: number;
}

export function createLensCoverField(): LensCoverField {
  return {
    tissue: 0, open: 0, blind: 1, contact: false, cover: 0,
    openX: 0.5, openY: 0.5, tissueRed: 0, tissueGreen: 0, tissueBlue: 0,
    openRed: 0, openGreen: 0, openBlue: 0,
  };
}

/** Completa el campo a partir de los conteos ya acumulados por el llamador. */
export function resolveLensCover(
  out: LensCoverField,
  samples: number,
  tissueCount: number,
  openCount: number,
  openSumX: number,
  openSumY: number,
  width: number,
  height: number,
): LensCoverField {
  const n = Math.max(1, samples);
  out.tissue = tissueCount / n;
  out.open = openCount / n;
  out.blind = Math.max(0, 1 - out.tissue - out.open);
  out.contact = samples > 0 && out.tissue >= C.CONTACT_LIGHT_MIN;
  out.cover = out.contact ? 1 - out.open : 0;
  out.openX = openCount > 0 ? openSumX / openCount / Math.max(1, width) : 0.5;
  out.openY = openCount > 0 ? openSumY / openCount / Math.max(1, height) : 0.5;
  return out;
}

/**
 * Mide el campo sobre un cuadro RGBA recorriendo una grilla de paso `step`.
 * `classes`, si se entrega, recibe la clase de cada punto (fila por fila).
 */
export function measureLensCover(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  step: number,
  out: LensCoverField,
  classes?: Uint8Array,
): LensCoverField {
  const s = Math.max(1, Math.floor(step));
  let samples = 0, tissue = 0, open = 0, openX = 0, openY = 0;
  let red = 0, green = 0, blue = 0;
  let openRed = 0, openGreen = 0, openBlue = 0;
  for (let y = 0; y < height; y += s) {
    for (let x = 0; x < width; x += s) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const light = classifyLight(r, g, b);
      if (classes) classes[samples] = light;
      samples++;
      if (light === LIGHT_TISSUE) {
        tissue++;
        red += r; green += g; blue += b;
      } else if (light === LIGHT_OPEN) {
        open++;
        openX += x + 0.5; openY += y + 0.5;
        openRed += r; openGreen += g; openBlue += b;
      }
    }
  }
  out.tissueRed = tissue > 0 ? red / tissue : 0;
  out.tissueGreen = tissue > 0 ? green / tissue : 0;
  out.tissueBlue = tissue > 0 ? blue / tissue : 0;
  out.openRed = open > 0 ? openRed / open : 0;
  out.openGreen = open > 0 ? openGreen / open : 0;
  out.openBlue = open > 0 ? openBlue / open : 0;
  return resolveLensCover(out, samples, tissue, open, openX, openY, width, height);
}

/**
 * Hacia dónde llevar el dedo, en coordenadas del cuadro: apunta a la luz
 * ajena y crece con la parte de lente descubierta. `(0,0)` cuando no entra
 * luz ajena suficiente: un lado oscuro no pide nada.
 */
export function coverCorrection(
  open: number,
  openX: number,
  openY: number,
  out: { u: number; v: number },
): { u: number; v: number } {
  if (!(open >= C.OPEN_MIN) || !Number.isFinite(openX) || !Number.isFinite(openY)) {
    out.u = 0; out.v = 0;
    return out;
  }
  const reach = 2 * Math.min(1, open);
  out.u = (openX - 0.5) * reach;
  out.v = (openY - 0.5) * reach;
  return out;
}

/**
 * Pinta la capa de cobertura (RGBA, un punto por celda): las celdas cubiertas
 * toman el color medio REAL de la luz de tejido del cuadro; las descubiertas
 * quedan transparentes para que se vea lo que la cámara ve por ahí.
 */
export function paintCoverLayer(
  classes: Uint8Array,
  cells: number,
  field: LensCoverField,
  rgba: Uint8ClampedArray,
): void {
  const r = Math.round(field.tissueRed);
  const g = Math.round(field.tissueGreen);
  const b = Math.round(field.tissueBlue);
  for (let i = 0, j = 0; i < cells; i++, j += 4) {
    const covered = field.contact && classes[i] !== LIGHT_OPEN;
    rgba[j] = r; rgba[j + 1] = g; rgba[j + 2] = b;
    rgba[j + 3] = covered ? 255 : 0;
  }
}
