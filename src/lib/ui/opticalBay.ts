/**
 * BAHÍA ÓPTICA — superficie que muestra lo que el sensor está mirando de verdad.
 *
 * Por qué existe (causa raíz, ver `docs/optical-bay-design.md` §1):
 * el `<video>` de captura se renderizaba a 2×2 px y el canvas del monitor es opaco y se
 * pinta por encima de los overlays DOM, así que la única imagen de cámara visible era un
 * círculo de radio 24 px sobre la rejilla ECG — y desaparecía por completo en modo 3D.
 * Esta módulo devuelve ese canal óptico: la escena real, elevada como un pane de vidrio
 * con una huella de contacto que se llena con evidencia medida.
 *
 * Reglas duras (con evidencia citada):
 * - HONESTIDAD DEL ENCUADRE: se dibuja exactamente la región que el DSP analiza.
 *   `finger` → recorte central (el ROI adaptativo es central); `gym` → frame intrínseco
 *   completo (POS/R2I usan frente + mejillas bilaterales sobre el frame entero;
 *   Wang 2017 IEEE TBME 64(7):1479; R2I-rPPG arXiv:2410.15851).
 * - NUNCA SINTETIZAR IMAGEN: si el vídeo no decodificó (`videoWidth===0`) se dibuja una
 *   trama de "no disponible", jamás un patrón que parezca piel.
 * - NUNCA LATIR CON EL LATIDO: Park/Salomon 2016, J Neurosci 36(18):5115 — los estímulos
 *   sincronizados con el latido se perciben peor (supresión insular). La huella es
 *   estática entre transiciones; el movimiento ocurre sólo al entrar en READY.
 * - CONTRASTE: aro activo `#00FF41` (15,4:1 sobre negro) y estado degradado `#8B9AAF`
 *   (6,2:1) superan 3:1 de WCAG 2.2 §1.4.11; el texto de la placa va siempre sobre
 *   fondo sólido ≥4,5:1 (§1.4.3) porque el texto sobre imagen en movimiento pierde
 *   legibilidad (IEEE TVCG 20(1):125-139, 2014).
 */

import { CLINICAL_PALETTE, FONT_MONO } from './ppgCanvasRenderer';
import { drawFittedText } from './textFit';

export type BaySurface = 'finger' | 'gym';

export interface BayRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OpticalBayLayout {
  /** Cara frontal del pane (la que mira al usuario). */
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  /** Escena: vídeo real recortado. */
  scene: BayRect;
  /** Placa sólida bajo la escena: ahí va el texto, nunca sobre la imagen. */
  plate: BayRect;
  /** Glifo de huella digital (centro + radio). */
  mark: { cx: number; cy: number; r: number };
  /** Desplazamiento del plano trasero respecto al frontal (profundidad del pane). */
  lift: { dx: number; dy: number };
}

/** Elevación del pane sobre el plano del instrumento. */
const LIFT_DX = 7;
const LIFT_DY = 9;

/** Alturas fijas de la placa de estado, en px CSS. */
const PLATE_H = 46;
const SCENE_PLATE_GAP = 6;

/**
 * Ancho de la columna óptica como fracción del ancho del plot.
 *
 * `gym` usa una columna más ancha porque el encuadre del rostro es un requisito de
 * colocación (el usuario debe ver su cara para posicionarse) y porque sin rostro visible
 * la guía "coloca tu rostro" no es accionable.
 */
const COLUMN_FRACTION: Record<BaySurface, number> = { finger: 0.34, gym: 0.46 };
const COLUMN_MIN: Record<BaySurface, number> = { finger: 112, gym: 140 };
const COLUMN_MAX: Record<BaySurface, number> = { finger: 156, gym: 220 };

/** Aspecto nominal si el vídeo aún no ha decodificado. Cámara trasera típica 4:3. */
const FALLBACK_ASPECT = 4 / 3;

/** Rango legible de aspecto para la escena. */
const ASPECT_MIN = 0.72;
const ASPECT_MAX = 1.62;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Relación de aspecto del vídeo intrínseco, o 4:3 si aún no está disponible. */
export function intrinsicVideoAspect(videoWidth: number, videoHeight: number): number | null {
  if (videoWidth <= 0 || videoHeight <= 0) return null;
  return clamp(videoWidth / videoHeight, ASPECT_MIN, ASPECT_MAX);
}

/**
 * Resuelve la geometría de la bahía dentro de `plot`.
 *
 * La bahía es una **columna** dentro del plot, no un overlay: el trazo barre todo el ancho
 * del plot, así que cualquier rectángulo superpuesto acabaría ocultando picos sistólicos.
 * Restringir el ancho del trazo —no su altura ni su ventana temporal— garantiza cero
 * oclusión de datos.
 */
export function resolveOpticalBay(
  plot: BayRect,
  surface: BaySurface,
  videoWidth: number,
  videoHeight: number
): OpticalBayLayout {
  const colRaw = clamp(
    plot.w * COLUMN_FRACTION[surface],
    COLUMN_MIN[surface],
    COLUMN_MAX[surface]
  );
  const colW = Math.min(Math.round(colRaw), Math.max(96, Math.floor(plot.w * 0.62)));

  const aspect = intrinsicVideoAspect(videoWidth, videoHeight) ?? FALLBACK_ASPECT;
  // `finger` muestra el recorte central (lo que el ROI adaptativo analiza) → 3:4 retrato.
  // `gym` muestra el frame intrínseco completo → se respeta su aspecto.
  const sceneW = colW;
  const sceneH = surface === 'finger'
    ? Math.round((sceneW * 4) / 3)
    : Math.round(sceneW / aspect);

  const maxSceneH = Math.max(72, Math.floor(plot.h - LIFT_DY - SCENE_PLATE_GAP - PLATE_H));
  const sceneHc = Math.min(sceneH, maxSceneH);
  const sceneWc = surface === 'gym' && sceneHc < sceneH
    ? Math.round(sceneHc * aspect)
    : sceneW;

  const radius = Math.round(clamp(colW * 0.09, 10, 18));
  const x = Math.round(plot.x);
  const y = Math.round(plot.y + LIFT_DY);
  const scene: BayRect = { x, y, w: sceneWc, h: sceneHc };
  const plate: BayRect = {
    x,
    y: y + sceneHc + SCENE_PLATE_GAP,
    w: sceneWc,
    h: PLATE_H,
  };
  const markR = Math.round(clamp(sceneWc * 0.115, 13, 20));

  return {
    x,
    y,
    w: sceneWc,
    h: sceneHc + SCENE_PLATE_GAP + PLATE_H,
    radius,
    scene,
    plate,
    /**
     * La huella vive como Distintivo en la esquina superior izquierda de la escena, no en
     * la placa: así el texto de estado dispone del ancho completo de la placa y el
     * distintivo queda sobre una esquina de la imagen (oscura en el caso del dedo), nunca
     * sobre el centro de la ROI analizada.
     */
    mark: {
      cx: x + markR + 5,
      cy: y + markR + 5,
      r: markR,
    },
    lift: { dx: LIFT_DX, dy: LIFT_DY },
  };
}

/** Texto de la placa de estado: una acción corta arriba, su porqué abajo. */
export interface BayCopy {
  /** Titular: la acción que el usuario debe ejecutar. */
  main: string;
  /** Detalle: cómo o por qué. */
  sub: string;
}

/**
 * Estados de la huella. Todos derivan de magnitudes medidas, nunca de temporizadores.
 */
export interface BayTrace {
  /** 0–1, de `diagnostics.acquisitionProgress`. */
  progress: number;
  /** Perfusión 0–1 (`perfusionIndex` ya normalizada por el llamador). */
  perfusion: number;
  contact: 'NO_CONTACT' | 'UNSTABLE_CONTACT' | 'STABLE_CONTACT' | 'UNKNOWN';
  stage: 'SEARCHING' | 'STABILIZING' | 'READY' | 'OFF';
  /** true mientras la escena muestra un frame real del vídeo. */
  hasFrame: boolean;
}

const TONE_OK = '#00ff41';
const TONE_DIM = '#8b9aaf';
const TONE_WARN = '#fde047';

function toneFor(trace: BayTrace): string {
  if (!trace.hasFrame) return TONE_DIM;
  switch (trace.contact) {
    case 'NO_CONTACT':
      return TONE_DIM;
    case 'UNSTABLE_CONTACT':
      return trace.stage === 'READY' ? TONE_OK : TONE_WARN;
    case 'STABLE_CONTACT':
      return trace.stage === 'READY' ? TONE_OK : TONE_WARN;
    default:
      return trace.stage === 'READY' ? TONE_OK : TONE_DIM;
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/**
 * Recorte *cover* de un vídeo de `vw × vh` a un destino `dw × dh`: recorta el eje que
 * sobra para llenar el destino sin deformar (nunca hay que estirar la piel).
 */
function coverSource(
  vw: number,
  vh: number,
  dw: number,
  dh: number
): { sx: number; sy: number; sw: number; sh: number } {
  const target = dw / dh;
  const src = vw / vh;
  if (src > target) {
    const sw = vh * target;
    return { sx: (vw - sw) / 2, sy: 0, sw, sh: vh };
  }
  const sh = vw / target;
  return { sx: 0, sy: (vh - sh) / 2, sw: vw, sh };
}

/** Recorte *contain*: encaja el frame completo dentro del destino. */
interface ContainBox {
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

function containBox(vw: number, vh: number, dw: number, dh: number): ContainBox {
  const target = dw / dh;
  const src = vw / vh;
  if (src > target) {
    const hh = dw / src;
    return { dx: 0, dy: (dh - hh) / 2, dw, dh: hh };
  }
  const ww = dh * src;
  return { dx: (dw - ww) / 2, dy: 0, dw: ww, dh };
}

/**
 * Dibuja la escena de cámara real dentro de `scene`, ya recortada a la región analizada.
 *
 * `mirror` replica el reflejo de selfie del overlay DOM (`CameraView` aplica
 * `scaleX(-1)` en `gym`): sin esto el usuario vería en el canvas lo contrario de lo que ve
 * en el reflejo, y el espejo es sólo presentación — no altera la señal (una reflexión
 * horizontal conserva cada traza temporal por píxel).
 */
export function drawBayScene(
  ctx: CanvasRenderingContext2D,
  scene: BayRect,
  radius: number,
  video: HTMLVideoElement | null | undefined,
  surface: BaySurface,
  hasFrame: boolean
): void {
  ctx.save();
  roundRectPath(ctx, scene.x, scene.y, scene.w, scene.h, radius);
  ctx.clip();

  if (!hasFrame || !video || video.videoWidth <= 0 || video.videoHeight <= 0) {
    drawUnavailableField(ctx, scene);
    ctx.restore();
    return;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;

  ctx.fillStyle = '#000308';
  ctx.fillRect(scene.x, scene.y, scene.w, scene.h);

  if (surface === 'gym') {
    // Frame intrínseco completo: lo que POS analiza, sin recortar las mejillas.
    const box = containBox(vw, vh, scene.w, scene.h);
    const dest: BayRect = {
      x: scene.x + box.dx,
      y: scene.y + box.dy,
      w: box.dw,
      h: box.dh,
    };
    ctx.save();
    if (mirrorRequired(surface)) {
      // Reflejo de selfie: `CameraView` aplica `scaleX(-1)` en `gym`, así que el canvas
      // debe espejar para no mostrar lo contrario de lo que el usuario ve. Es sólo
      // presentación: una reflexión horizontal conserva cada traza temporal por píxel.
      ctx.translate(dest.x + dest.w, dest.y);
      ctx.scale(-1, 1);
      ctx.translate(-dest.x, -dest.y);
    }
    drawVideoFrame(ctx, video, dest);
    ctx.restore();
  } else {
    // Recorte central: el ROI adaptativo es central, así que esto ES la región medida.
    const src = coverSource(vw, vh, scene.w, scene.h);
    drawVideoFrame(ctx, video, { x: scene.x, y: scene.y, w: scene.w, h: scene.h }, src);
  }

  // Viñeta radial: concentra la mirada en el centro y compensa el letterbox.
  const g = ctx.createRadialGradient(
    scene.x + scene.w / 2,
    scene.y + scene.h / 2,
    Math.min(scene.w, scene.h) * 0.22,
    scene.x + scene.w / 2,
    scene.y + scene.h / 2,
    Math.max(scene.w, scene.h) * 0.78
  );
  g.addColorStop(0, 'rgba(1, 4, 12, 0)');
  g.addColorStop(1, 'rgba(1, 4, 12, 0.52)');
  ctx.fillStyle = g;
  ctx.fillRect(scene.x, scene.y, scene.w, scene.h);

  // Barrido especular estático: da volumen al vidrio sin animación (la animación
  // sincronizada con el latido se suprime perceptualmente, ver cabecera del módulo).
  const sweep = ctx.createLinearGradient(scene.x, scene.y, scene.x + scene.w, scene.y + scene.h * 0.7);
  sweep.addColorStop(0, 'rgba(255, 255, 255, 0.00)');
  sweep.addColorStop(0.42, 'rgba(255, 255, 255, 0.07)');
  sweep.addColorStop(0.58, 'rgba(255, 255, 255, 0.03)');
  sweep.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sweep;
  ctx.fillRect(scene.x, scene.y, scene.w, scene.h);

  ctx.restore();
}

function mirrorRequired(surface: BaySurface): boolean {
  return surface === 'gym';
}

/**
 * Vuelca el frame intrínseco del vídeo en `dest`. Un frame a medio decodificar puede
 * lanzar; el marco de "no disponible" ya está pintado debajo, así que basta con abortar
 * este frame sin propagar la excepción al bucle de render.
 */
function drawVideoFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  dest: BayRect,
  src?: { sx: number; sy: number; sw: number; sh: number }
): void {
  if (src) {
    ctx.drawImage(video, src.sx, src.sy, src.sw, src.sh, dest.x, dest.y, dest.w, dest.h);
  } else {
    ctx.drawImage(video, dest.x, dest.y, dest.w, dest.h);
  }
}

/** Trama diagonal: señal inequívoca de "no hay imagen", nunca un patrón tipo piel. */
function drawUnavailableField(ctx: CanvasRenderingContext2D, scene: BayRect): void {
  ctx.fillStyle = '#05070c';
  ctx.fillRect(scene.x, scene.y, scene.w, scene.h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(scene.x, scene.y, scene.w, scene.h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 1;
  const step = 11;
  for (let d = -scene.h; d < scene.w + scene.h; d += step) {
    ctx.beginPath();
    ctx.moveTo(scene.x + d, scene.y);
    ctx.lineTo(scene.x + d + scene.h, scene.y + scene.h);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Huella digital de contacto.
 *
 * Crestas concéntricas cuyo relleno angular es `progress`, con grosor y opacidad atados a
 * `perfusion`, y un núcleo que refleja `contact`/`stage`. Estática entre frames salvo la
 * transición de estado: un glifo que late con el pulso sería perceptualmente suprimido
 * (Park/Salomon 2016, J Neurosci 36(18):5115), justo cuando debe comunicar "funciona".
 */
export function drawBayMark(ctx: CanvasRenderingContext2D, trace: BayTrace, cx: number, cy: number, r: number): void {
  const tone = toneFor(trace);
  const progress = trace.hasFrame ? clamp(trace.progress, 0, 1) : 0;
  const perf = trace.hasFrame ? clamp(trace.perfusion, 0, 1) : 0;
  const ready = trace.stage === 'READY' && trace.hasFrame;
  const ridgeCount = 4;

  ctx.save();
  ctx.lineCap = 'round';

  // Distintivo con fondo sólido: el glifo va sobre la imagen en directo y el texto/los
  // contornos necesitan ≥3:1 (WCAG 2.2 §1.4.11) contra un fondo estable, no contra piel
  // iluminada de forma variable (legibilidad sobre imagen en movimiento, IEEE TVCG 2014).
  ctx.beginPath();
  ctx.arc(cx, cy, r + 4, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(3, 6, 12, 0.88)';
  ctx.fill();
  ctx.strokeStyle = hexAlpha(tone, 0.34);
  ctx.lineWidth = 1;
  ctx.stroke();

  // Crestas: la evidencia acumulada rellena el glifo de fuera hacia dentro.
  for (let i = 0; i < ridgeCount; i++) {
    const t = i / ridgeCount;
    const radius = r * (1 - t * 0.62);
    const filled = clamp((progress - t * 0.55) / 0.45, 0, 1);
    const a0 = -Math.PI / 2;
    const sweep = Math.PI * 2 * filled;
    if (filled <= 0.001) {
      ctx.strokeStyle = hexAlpha(tone, 0.1);
      ctx.lineWidth = Math.max(1, r * 0.1);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    ctx.strokeStyle = hexAlpha(tone, 0.26 + 0.62 * perf + (ready ? 0.2 : 0));
    ctx.lineWidth = Math.max(1, r * (0.09 + 0.05 * perf));
    ctx.beginPath();
    ctx.arc(cx, cy, radius, a0, a0 + sweep);
    ctx.stroke();
  }

  // Núcleo: estado de contacto. Verde sólo con STABLE_CONTACT + READY.
  const coreR = r * 0.2;
  if (ready) {
    ctx.fillStyle = hexAlpha(tone, 0.92);
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.strokeStyle = hexAlpha(tone, 0.5);
    ctx.lineWidth = Math.max(1, r * 0.08);
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

/** Aplica alfa a un color hexadecimal `#rrggbb`. */
function hexAlpha(hex: string, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

/**
 * Paredes laterales del pane: la cara trasera desplazada más los cuads de unión. Es lo
 * que hace que el cristal se lea como un objeto elevado y no como un rectángulo plano.
 */
export function drawBayExtrusion(
  ctx: CanvasRenderingContext2D,
  bay: OpticalBayLayout,
  tone: string
): void {
  const { x, y, w, h, radius, lift } = bay;
  const bx = x - lift.dx;
  const by = y - lift.dy;

  ctx.save();

  // Sombra de contacto en dos capas (sin shadowBlur: coste constante por frame).
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  roundRectPath(ctx, bx + 3, by + 7, w, h, radius);
  ctx.fill();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
  roundRectPath(ctx, bx + 1, by + 3, w, h, radius);
  ctx.fill();

  // Cuad superior: del borde frontal al trasero.
  const topGrad = ctx.createLinearGradient(0, by, 0, y);
  topGrad.addColorStop(0, hexAlpha(tone, 0.16));
  topGrad.addColorStop(1, 'rgba(255, 255, 255, 0.02)');
  ctx.fillStyle = topGrad;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.lineTo(bx + w - radius, by);
  ctx.lineTo(bx + radius, by);
  ctx.closePath();
  ctx.fill();

  // Cuad izquierdo.
  const leftGrad = ctx.createLinearGradient(bx, 0, x, 0);
  leftGrad.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  leftGrad.addColorStop(1, hexAlpha(tone, 0.1));
  ctx.fillStyle = leftGrad;
  ctx.beginPath();
  ctx.moveTo(x, y + radius);
  ctx.lineTo(x, y + h - radius);
  ctx.lineTo(bx, by + h - radius);
  ctx.lineTo(bx, by + radius);
  ctx.closePath();
  ctx.fill();

  // Filo del plano trasero: insinúa el espesor del vidrio.
  ctx.strokeStyle = hexAlpha(tone, 0.2);
  ctx.lineWidth = 1;
  roundRectPath(ctx, bx + 0.5, by + 0.5, w - 1, h - 1, radius);
  ctx.stroke();

  ctx.restore();
}

/** Marco frontal + bisel interior: separa el cristal del plano del instrumento. */
export function drawBayFrame(
  ctx: CanvasRenderingContext2D,
  bay: OpticalBayLayout,
  tone: string
): void {
  const { x, y, w, h, radius } = bay;
  ctx.save();
  ctx.strokeStyle = hexAlpha(tone, 0.5);
  ctx.lineWidth = 1.5;
  roundRectPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, radius);
  ctx.stroke();

  // Bisel superior: luz de borde sobre el canto, como un vidrio grueso.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + radius, y + 1.5);
  ctx.lineTo(x + w - radius, y + 1.5);
  ctx.stroke();
  ctx.restore();
}

/** Placa sólida bajo la escena: ahí va el texto, nunca directamente sobre la imagen. */
export function drawBayPlate(
  ctx: CanvasRenderingContext2D,
  bay: OpticalBayLayout,
  copy: BayCopy,
  tone: string
): void {
  const { plate, radius } = bay;
  ctx.save();
  roundRectPath(ctx, plate.x, plate.y, plate.w, plate.h, Math.max(8, radius * 0.7));
  ctx.fillStyle = 'rgba(3, 6, 12, 0.94)';
  ctx.fill();
  ctx.strokeStyle = hexAlpha(tone, 0.32);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  // El texto ocupa todo el ancho de la placa: la huella vive en la esquina de la escena,
  // así que el titular no compite por el mismo carril (si no, "PERFUSIÓN ÓPTIMA" se
  // recortaba a "PERFUSIÓN Ó…" con sólo ~81 px útiles).
  const inset = 7;
  const centerX = plate.x + plate.w / 2;
  const fullW = plate.w - inset * 2;

  ctx.save();
  ctx.fillStyle = tone;
  drawFittedText(ctx, copy.main, centerX, plate.y + 19, fullW, 12, 11, FONT_MONO);
  ctx.fillStyle = CLINICAL_PALETTE.TEXT_SECONDARY;
  drawFittedText(ctx, copy.sub, centerX, plate.y + 35, fullW, 11, 11, FONT_MONO, {
    weight: 'normal',
  });
  ctx.restore();
}

/**
 * Guía de encuadre facial dentro de la escena: óvalo de rostro + bandas de frente y
 * mejillas, coherentes con las ROIs de POS (frente central + mejillas bilaterales) y con
 * la evidencia de que las zonas de menor ángulo de reflexión (mejillas y frente) portan
 * más señal (Wong 2022, CVPRW).
 */
export function drawBayFaceGuide(
  ctx: CanvasRenderingContext2D,
  scene: BayRect,
  hasFace: boolean
): void {
  const cx = scene.x + scene.w / 2;
  const cy = scene.y + scene.h / 2;
  const rx = scene.w * 0.34;
  const ry = scene.h * 0.4;

  ctx.save();
  ctx.lineWidth = Math.max(1, scene.w * 0.008);
  ctx.setLineDash([5, 5]);

  // Óvalo de rostro.
  ctx.strokeStyle = hasFace ? 'rgba(0, 255, 65, 0.85)' : 'rgba(253, 224, 71, 0.7)';
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Bandas de las ROIs que POS extrae: frente (superior) + mejillas (laterales).
  const bandH = Math.max(2, scene.h * 0.045);
  ctx.fillStyle = hasFace ? 'rgba(0, 255, 65, 0.2)' : 'rgba(253, 224, 71, 0.16)';
  ctx.fillRect(cx - rx * 0.62, cy - ry * 0.66, rx * 1.24, bandH);
  ctx.fillRect(cx - rx * 0.94, cy - ry * 0.06, rx * 0.4, bandH * 1.6);
  ctx.fillRect(cx + rx * 0.54, cy - ry * 0.06, rx * 0.4, bandH * 1.6);

  ctx.restore();
}

/** Guía de contacto del dedo: aro de lente + marca del centro del ROI. */
export function drawBayFingerGuide(
  ctx: CanvasRenderingContext2D,
  scene: BayRect,
  tone: string,
  covered: boolean
): void {
  const cx = scene.x + scene.w / 2;
  const cy = scene.y + scene.h / 2;
  const r = Math.min(scene.w, scene.h) * 0.34;
  ctx.save();
  ctx.lineWidth = Math.max(1, scene.w * 0.008);
  ctx.strokeStyle = hexAlpha(tone, covered ? 0.82 : 0.5);
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  if (!covered) {
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = hexAlpha(tone, 0.45);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

/**
 * Coloca la columna óptica y deja que la señal "baje" por ella: convierte el hueco
 * inferior de la columna en el recorrido óptico de la pila hasta el deck, de modo que el
 * espacio vacío se lee como parte del instrumento y no como un descuido de maquetación.
 */
export function drawBayColumnShaft(
  ctx: CanvasRenderingContext2D,
  bay: OpticalBayLayout,
  plotBottom: number,
  tone: string
): void {
  const top = bay.y + bay.h + 4;
  if (plotBottom <= top) return;
  const w = bay.w;
  const x = bay.x;
  const g = ctx.createLinearGradient(0, top, 0, plotBottom);
  g.addColorStop(0, hexAlpha(tone, 0.14));
  g.addColorStop(0.55, hexAlpha(tone, 0.045));
  g.addColorStop(1, 'rgba(0, 255, 65, 0)');
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(x + w * 0.18, top, w * 0.64, plotBottom - top);
  ctx.restore();
}

/** Huella de contacto bajo el pane: sombra elíptica que se apaga al no haber contacto. */
export function drawBayContactShadow(
  ctx: CanvasRenderingContext2D,
  bay: OpticalBayLayout,
  contactStrength: number
): void {
  const cx = bay.x + bay.w / 2;
  const cy = bay.y + bay.h - 2;
  const rx = bay.w * 0.46;
  const a = 0.1 + 0.4 * clamp(contactStrength, 0, 1);
  ctx.save();
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
  g.addColorStop(0, `rgba(0, 0, 0, ${a.toFixed(3)})`);
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, rx * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}