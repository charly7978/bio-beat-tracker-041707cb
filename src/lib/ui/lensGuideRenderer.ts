/**
 * PINTOR DE LA GUÍA DACTILAR — canvas puro, cero decisiones de negocio.
 *
 * Toda la aritmética (relojes, geometría, tono, mapeo del centroide) vive en
 * `lensGuide.ts` y se testea sin canvas. Aquí sólo se pinta con esos números.
 *
 * QUÉ DIBUJA, Y POR QUÉ ASÍ.
 *  1. Huella esquemática y retícula fija: marcan el centro óptico objetivo,
 *     no diagnostican si el contorno anatómico de la yema está alineado. Las
 *     crestas se atenúan cuando el clasificador informa cobertura suficiente
 *     del ROI.
 *  2. El centroide estimado del ROI aparece como marcador y vector de ayuda;
 *     no representa el borde del dedo. Si no puede mapearse al crop, se omite.
 *  3. El aviso de cobertura usa tiles del ROI, no el área física del lente.
 *  4. ARO con respiración lenta + destello por LATIDO REAL (`sweepPulse`).
 *  5. INTRO: anillo iris que cierra al aparecer la lente y destello de
 *     «enganche» cuando el dedo se detecta por primera vez.
 *
 * RENDIMIENTO (MDN «Optimizing canvas»). Sin `shadowBlur`. Sin
 * `createRadialGradient` por fotograma: los degradados del cristal se cachean
 * por geometría en el renderer 2D. Las crestas se construyen una vez por radio
 * entero y se reutilizan. Las animaciones usan `now` (reloj de pared), así que
 * no dependen de los FPS. Con `reducedMotion` (WCAG 2.3.3) todo queda estático
 * salvo el estado, que es información, no decoración.
 */
import { FONT_MONO } from './ppgCanvasRenderer';
import { FONT, TYPE } from '@/design/tokens';
import {
  buildFingerprintRidges,
  breathPhase,
  clamp01,
  crownOffset,
  CROWN_ARC_OFFSET,
  CROWN_BRACKET_OFFSET,
  CROWN_NOMINAL_MAX,
  easeOutBack,
  easeOutCubic,
  fingerOffsetFromCenter,
  OFFSET_HINT_MIN_DISTANCE,
  progressFraction,
  resolveGuideTone,
  resolvePlacementGuidance,
  ridgeAlpha,
  scanAngle,
  scanIntensity,
  scanPeriodMsFor,
  type LensGuideReadout,
  type LensPhase,
  type RidgeArc,
} from './lensGuide';

export interface LensGuideFrame {
  cx: number;
  cy: number;
  /** Radio útil (borde interior del cristal), ya escalado por la intro. */
  radius: number;
  /** 1 = circular (monitor 2D). < 1 = elipse de suelo (perspectiva 3D). */
  tilt: number;
  phase: LensPhase;
  readout: LensGuideReadout & { fingerCenter?: { x: number; y: number } };
  frameW: number;
  frameH: number;
  now: number;
  reducedMotion: boolean;
  /** Latido real medido (0..1). */
  pulse: number;
  /** 0→1 aparición de la lente. */
  appear: number;
  /** 0→1 enganche al detectar el dedo. */
  lock: number;
  /** 0–1: compresión de la corona (1 = nominal). Lo calcula la sala. */
  crown: number;
  /** Alcance libre desde el centro al borde de la sala (px): tope absoluto. */
  reach: number;
}

/**
 * Parametros de construccion del cuadro de la guia. Objeto y no lista de 13
 * posicionales: en dos llamadas (2D y 3D) una transposicion de argumentos seria
 * invisible y pintaria la huella en el sitio equivocado.
 */
export interface LensFrameParams {
  cx: number;
  cy: number;
  radius: number;
  /** 1 = circular (monitor 2D). < 1 = elipse de suelo (perspectiva 3D). */
  tilt?: number;
  phase: LensPhase;
  readout: LensGuideReadout;
  frameW: number;
  frameH: number;
  now: number;
  reducedMotion: boolean;
  /** Latido real medido (0..1). */
  pulse?: number;
  appear: number;
  lock: number;
  /** 0–1: compresión de la corona (1 = nominal). La sala la calcula. */
  crown?: number;
  /** Alcance libre hasta el borde de la sala (px). Por defecto, el nominal. */
  reach?: number;
}

/**
 * Unico constructor del cuadro de la guia. Existe para que el 2D y el 3D no
 * rellenen a mano el mismo literal de 13 campos: si divergieran, la huella del
 * 3D dejaria de obedecer al mismo dato que la del 2D sin que nada avise.
 */
export function lensGuideFrame(p: LensFrameParams): LensGuideFrame {
  const radius = p.radius;
  return {
    cx: p.cx,
    cy: p.cy,
    radius,
    tilt: p.tilt ?? 1,
    phase: p.phase,
    readout: p.readout,
    frameW: p.frameW,
    frameH: p.frameH,
    now: p.now,
    reducedMotion: p.reducedMotion,
    pulse: p.pulse ?? 0,
    appear: p.appear,
    lock: p.lock,
    crown: p.crown ?? 1,
    reach: p.reach ?? radius * (1 + CROWN_NOMINAL_MAX),
  };
}

export function lensViewScale(appear: number): number {
  return 0.72 + 0.28 * easeOutBack(appear);
}

/** Opacidad de la lente durante la intro: entra más rápido que el tamaño. */
export function lensViewAlpha(appear: number): number {
  return clamp01(easeOutCubic(appear) * 1.35);
}

// ─── Cachés de geometría (una construcción por radio entero) ────────────────

let ridgeCacheKey = -1;
let ridgeCache: RidgeArc[] = [];

function ridgesFor(radius: number): RidgeArc[] {
  const key = Math.round(radius);
  if (key !== ridgeCacheKey) {
    ridgeCacheKey = key;
    ridgeCache = buildFingerprintRidges(radius);
  }
  return ridgeCache;
}

// ─── Utilidades de dibujo ───────────────────────────────────────────────────

/** Aplica la inclinación de perspectiva: todo lo circular pasa a elíptico. */
function beginTilt(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  ctx.save();
  if (f.tilt !== 1) {
    ctx.translate(f.cx, f.cy);
    ctx.scale(1, f.tilt);
    ctx.translate(-f.cx, -f.cy);
  }
}

function endTilt(ctx: CanvasRenderingContext2D): void {
  ctx.restore();
}

function ellipsePath(ctx: CanvasRenderingContext2D, f: LensGuideFrame, r: number): void {
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy, r, r * f.tilt, 0, 0, Math.PI * 2);
}

// ─── 1 y 2: huella y retícula (INTERNAS a la lente) ─────────────────────────

/**
 * Dibuja la guía interna. Se llama con el recorte circular de la lente ya
 * aplicado por el renderer, de modo que nada del dibujo se sale del cristal.
 */
export function drawFingerGuide(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  if (f.radius <= 2) return;
  const tone = resolveGuideTone(f.readout);
  const guidance = resolvePlacementGuidance(f.readout, f.frameW, f.frameH);
  const guideAlpha = lensViewAlpha(f.appear);
  if (guideAlpha <= 0.01) return;

  const detailed = f.phase === 'CALIBRATION';
  const baseRidges = ridgesFor(f.radius * 0.82);
  const ridgeCount = detailed ? 5 : 2;

  ctx.save();
  beginTilt(ctx, f);
  // Una referencia de yema fija y tenue, no una huella que oculte el vídeo.
  ctx.globalAlpha = guideAlpha * ridgeAlpha(guidance.ready) * (detailed ? 0.32 : 0.22);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1, f.radius * 0.012);
  const printed = 1 + Math.floor(clamp01(f.appear) * (ridgeCount - 1));
  for (let i = 0; i < printed; i++) {
    const arc = baseRidges[i];
    ctx.beginPath();
    ctx.ellipse(f.cx, f.cy, arc.rx, arc.ry, 0, arc.start, arc.end);
    ctx.stroke();
  }

  // Centro óptico: destino inmóvil. El marcador hueco de abajo es el dato real.
  ctx.globalAlpha = guideAlpha * (guidance.ready ? 0.9 : 0.7);
  ctx.strokeStyle = tone.accent;
  ctx.lineWidth = Math.max(1.5, f.radius * 0.018);
  ctx.beginPath();
  ctx.arc(f.cx, f.cy, Math.max(5, f.radius * 0.085), 0, Math.PI * 2);
  ctx.stroke();
  const tickInner = f.radius * 0.17;
  const tickOuter = f.radius * 0.25;
  ctx.beginPath();
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    ctx.moveTo(f.cx + Math.cos(a) * tickInner, f.cy + Math.sin(a) * tickInner);
    ctx.lineTo(f.cx + Math.cos(a) * tickOuter, f.cy + Math.sin(a) * tickOuter);
  }
  ctx.stroke();
  endTilt(ctx);

  drawFingerMarker(ctx, f, tone.accent, guideAlpha);
  ctx.restore();
}

/**
 * Indicador aproximado del centroide del ROI. Se omite si falta el dato o no
 * puede transformarse al recorte que muestra la preview.
 *
 * REDISEÑO: Marcador más grande y visible, vector de dirección más claro.
 */
function drawFingerMarker(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  accent: string,
  guideAlpha: number,
): void {
  const offset = fingerOffsetFromCenter(f.readout, f.frameW, f.frameH);
  if (!offset) return;

  const px = f.cx + (offset.u - 0.5) * 2 * f.radius;
  const py = f.cy + (offset.v - 0.5) * 2 * f.radius * f.tilt;
  const markerR = Math.max(5, f.radius * 0.055);

  ctx.save();
  ctx.globalAlpha = guideAlpha * 0.95;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(px, py, markerR, markerR * f.tilt, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Vector de corrección: apunta del dedo REAL hacia el centro óptico, que es
  // la dirección en la que hay que moverlo.
  if (offset.distance > OFFSET_HINT_MIN_DISTANCE) {
    const dx = f.cx - px;
    const dy = f.cy - py;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const startX = px + ux * (markerR + 3);
    const startY = py + uy * (markerR + 3);
    const endX = f.cx - ux * f.radius * 0.13;
    const endY = f.cy - uy * f.radius * 0.13;

    ctx.globalAlpha = guideAlpha * 0.8;
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(1.8, f.radius * 0.018);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    const head = Math.max(5, f.radius * 0.065);
    const nx = -uy;
    const ny = ux;
    ctx.fillStyle = accent;
    ctx.globalAlpha = clamp01(0.9 * guideAlpha);
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(endX - ux * head + nx * head * 0.6, endY - uy * head + ny * head * 0.6);
    ctx.lineTo(endX - ux * head - nx * head * 0.6, endY - uy * head - ny * head * 0.6);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// ─── 3, 4 y 5: aro, señales de estado e intro ───────────────────────────────

/**
 * Dibuja el aro clínico, las señales de estado y la etiqueta. Se llama SIN el
 * recorte de la lente (el aro vive justo sobre el borde del cristal).
 *
 * REDISEÑO: Aro más grueso y visible, efectos de pulso más impactantes,
 * mejor retroalimentación visual en tiempo real.
 */
export function drawLensChrome(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  if (f.radius <= 2) return;
  const tone = resolveGuideTone(f.readout);
  const alpha = lensViewAlpha(f.appear);
  if (alpha <= 0.01) return;

  const breath = breathPhase(f.now, f.reducedMotion);
  const breathe = f.reducedMotion ? 0 : Math.sin(breath * Math.PI * 2) * 0.5 + 0.5;
  const progress = progressFraction(f.readout);

  ctx.save();
  ctx.globalAlpha = alpha;

  drawIntroIris(ctx, f);
  drawLockFlash(ctx, f);
  drawBeatWaves(ctx, f);

  // Aro del cristal: en calibración es muy grueso y visible
  const calibrating = f.phase === 'CALIBRATION';
  ctx.strokeStyle = tone.accent;
  // Aumentado significativamente el grosor del aro
  ctx.lineWidth = calibrating ? 2.5 : 1.5;
  // INTELIGENTE: el aro gana brillo con el progreso REAL de adquisición. No es
  // un adorno: es la medida de que la ventana está enganchando la señal.
  ctx.globalAlpha = clamp01(alpha * (calibrating ? 0.65 + 0.35 * progress : 0.5 + breathe * 0.12));
  ellipsePath(ctx, f, f.radius);
  ctx.stroke();

  // Segundo aro interior para mayor visibilidad y efecto óptico
  if (calibrating) {
    ctx.strokeStyle = tone.accent;
    ctx.lineWidth = 1;
    ctx.globalAlpha = clamp01(alpha * 0.18);
    ellipsePath(ctx, f, f.radius * 0.92);
    ctx.stroke();
  }

  // Presión excesiva: el aro se APRIETA hacia dentro, en rojo alarma. No es
  // decoración: es la medida de presión leída como contracción, para que el
  // usuario vea el error antes de leer la palabra.
  if (f.readout.pressure === 'HEAVY') {
    const squeeze = f.reducedMotion ? 0.5 : Math.sin(breath * Math.PI * 2) * 0.5 + 0.5;
    ctx.strokeStyle = '#FF3333';
    ctx.lineWidth = Math.max(2, f.radius * 0.03);
    ctx.globalAlpha = clamp01(alpha * (0.35 + 0.35 * squeeze));
    ellipsePath(ctx, f, f.radius * (0.995 - 0.02 * squeeze));
    ctx.stroke();
  }

  // Destello por LATIDO REAL: el aro crece significativamente con el pulso medido.
  if (f.pulse > 0.02 && !f.reducedMotion) {
    const p = clamp01(f.pulse);
    const flashR = crownOffset(0.04, f.radius, f.crown, f.reach);
    ctx.globalAlpha = clamp01(alpha * p * 0.25);
    ctx.lineWidth = 1.5;
    ellipsePath(ctx, f, flashR);
    ctx.stroke();
  }

  if (calibrating) {
    drawScanSweep(ctx, f);
    drawLensBrackets(ctx, f);
  }
  drawProgressArc(ctx, f, tone.accent);

  ctx.restore();
  drawMicroLabel(ctx, f, tone.accent, tone.micro, calibrating);
}

// ─── Onda de latido REAL ────────────────────────────────────────────────────
//
// Cada pico NUEVO del pipeline expande un anillo desde el borde del cristal.
// El disparo es el flanco de subida del pulso medido (`sweepPulse`), que el
// detector de picos alimenta: nunca un temporizador. Sin picos, no hay ondas.

/** Duración de la onda (ms): suficiente para leerse, corta para no estorbar. */
export const BEAT_WAVE_MS = 620;
/** Ondas simultáneas como máximo: el lazo no inunda el lienzo. */
export const BEAT_WAVES_MAX = 3;
/** Umbral de disparo sobre el pulso medido (0..1). */
export const BEAT_WAVE_TRIGGER = 0.45;

/** Piscina preasignada: cero allocations por fotograma (regla del renderer). */
const BEAT_WAVES: number[] = new Array(BEAT_WAVES_MAX).fill(-1);
let beatWaveCursor = 0;
let lastPulseForWave = 0;

/** Registra el flanco de subida del pulso real. Devuelve false si ya hay 3. */
function pushBeatWave(pulse: number, now: number): boolean {
  const rising = lastPulseForWave < BEAT_WAVE_TRIGGER && pulse >= BEAT_WAVE_TRIGGER;
  lastPulseForWave = pulse;
  if (!rising) return false;
  BEAT_WAVES[beatWaveCursor] = now;
  beatWaveCursor = (beatWaveCursor + 1) % BEAT_WAVES_MAX;
  return true;
}

/** Ondas activas (edad 0→1). Reutiliza el buffer de salida: sin basura. */
function beatWaveAges(now: number, out: number[]): number {
  let n = 0;
  for (let i = 0; i < BEAT_WAVES_MAX; i++) {
    const born = BEAT_WAVES[i];
    if (born < 0) continue;
    const age = (now - born) / BEAT_WAVE_MS;
    if (age >= 1) {
      BEAT_WAVES[i] = -1;
      continue;
    }
    out[n++] = age;
  }
  return n;
}

/** Reinicia la piscina (cambio de fase / medición nueva). */
export function resetBeatWaves(): void {
  for (let i = 0; i < BEAT_WAVES_MAX; i++) BEAT_WAVES[i] = -1;
  beatWaveCursor = 0;
  lastPulseForWave = 0;
}

const BEAT_AGE_SCRATCH: number[] = new Array(BEAT_WAVES_MAX).fill(0);

function drawBeatWaves(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  if (f.reducedMotion || f.phase !== 'CALIBRATION') return;
  pushBeatWave(f.pulse, f.now);
  const n = beatWaveAges(f.now, BEAT_AGE_SCRATCH);
  if (n === 0) return;

  // La onda nace en el borde del cristal y se topa con la sala: donde no hay
  // sitio, la onda no se dibuja a medias —simplemente no cabe, y el destello
  // del aro (más corto) ya comunica el latido.
  const from = f.radius + 1;
  const to = Math.min(f.radius * 1.36, f.reach - 2);
  if (to <= from + 2) return;

  ctx.save();
  beginTilt(ctx, f);
  ctx.strokeStyle = resolveGuideTone(f.readout).accent;
  ctx.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const age = BEAT_AGE_SCRATCH[i];
    const eased = easeOutCubic(age);
    const r = from + (to - from) * eased;
    ctx.globalAlpha = clamp01((1 - age) * 0.5);
    ctx.lineWidth = Math.max(1, f.radius * 0.022 * (1 - age) + 0.6);
    ctx.beginPath();
    ctx.ellipse(f.cx, f.cy, r, r * f.tilt, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  endTilt(ctx);
  ctx.restore();
}

/**
 * Cuatro escuadras de visor en el borde del cristal (cuando el cálculo lo
 * pide). Es la señal «ESTA es la ventana»: la referencia es un objeto con
 * esquinas, no un círculo perdido entre la instrumentación clínica.
 *
 * La punta de la escuadra usa la MISMA compresión de corona que el arco: la
 * sala manda, así que en pantallas estrechas las escuadras se pegan al aro en
 * lugar de desaparecer recortadas por el borde.
 */
function drawLensBrackets(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  const r = f.radius;
  if (r <= 8) return;
  const gap = Math.PI / 5;          // apertura de cada escuadra
  const arm = Math.max(6, r * 0.17); // largo del brazo
  // Punta: nominal 1.045·R + brazo, comprimida por la corona y topada a la sala.
  const tip = crownOffset(CROWN_BRACKET_OFFSET, r, f.crown, f.reach);
  const rr = Math.max(r + 1, tip - arm * 0.18);
  const tone = resolveGuideTone(f.readout);
  const breath = breathPhase(f.now, f.reducedMotion);
  // Respiración mínima: la retícula está viva sin distraer (0.4 % del radio).
  const wobble = f.reducedMotion ? 0 : Math.sin(breath * Math.PI * 2) * r * 0.004;

  ctx.save();
  beginTilt(ctx, f);
  ctx.strokeStyle = tone.accent;
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear) * 0.85);
  ctx.lineWidth = Math.max(1.6, r * 0.022);
  ctx.lineCap = 'round';
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2 - Math.PI / 4; // 4 diagonales: NO tapa las flechas
    const rad = rr + wobble;
    ctx.beginPath();
    ctx.ellipse(f.cx, f.cy, rad, rad * f.tilt, 0, a - gap, a);
    ctx.stroke();
    // Brazo radial hacia fuera: la escuadra se lee como esquina de encuadre.
    ctx.beginPath();
    ctx.moveTo(f.cx + Math.cos(a - gap) * rad, f.cy + Math.sin(a - gap) * rad * f.tilt);
    ctx.lineTo(f.cx + Math.cos(a - gap) * tip, f.cy + Math.sin(a - gap) * tip * f.tilt);
    ctx.stroke();
  }
  endTilt(ctx);
  ctx.restore();
}

/** Anillo iris de entrada: cierra sobre el cristal al aparecer la lente. */
function drawIntroIris(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  const t = clamp01(f.appear);
  if (t >= 1 || f.reducedMotion) return;
  const eased = easeOutCubic(t);
  // El iris nace más ancho que la corona, pero se topa con la sala: recortar
  // la entrada de la lente sería el primer fotograma roto.
  const irisR = Math.min(
    f.radius * (1.42 - 0.42 * eased),
    Math.max(f.radius + 2, f.reach - 2),
  );
  ctx.globalAlpha = clamp01((1 - eased) * 0.85);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6 + (1 - eased) * 2.4;
  ellipsePath(ctx, f, irisR);
  ctx.stroke();
}

/** Destello de enganche: anillo que se expande cuando el dedo se detecta. */
function drawLockFlash(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  const t = clamp01(f.lock);
  if (t <= 0 || t >= 1 || f.reducedMotion) return;
  const eased = easeOutCubic(t);
  ctx.globalAlpha = clamp01((1 - eased) * 0.7);
  ctx.strokeStyle = resolveGuideTone(f.readout).accent;
  ctx.lineWidth = Math.max(1.4, f.radius * 0.05 * (1 - eased));
  ellipsePath(ctx, f, f.radius * (1.0 + 0.34 * eased));
  ctx.stroke();
}

/**
 * Aviso de cobertura basado en tiles del ROI. No representa porcentaje físico
 * del lente; sin dato no se acusa al usuario de una colocación incorrecta.
 */
/**
 * Barrido del lector de huellas: un haz con CABEZA brillante y cola que «lee»
 * la yema en círculo. Es la metáfora de que la lente está adquiriendo la señal.
 *
 * REDISEÑO: Barrido más visible y brillante, mejor retroalimentación visual.
 * INTELIGENTE: la velocidad la manda el estado REAL (`scanPeriodMsFor`).
 * Mientras buscas, no cubres o aprietas, el barrido corre: hay un problema que
 * resolver. Cuando la lectura ya es buena, se calma en una respiración tenue
 * para no distraer justo cuando la señal manda.
 */
function drawScanSweep(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  const guidance = resolvePlacementGuidance(f.readout, f.frameW, f.frameH);
  if (f.reducedMotion || guidance.ready) return;
  const head = scanAngle(f.now, f.reducedMotion, scanPeriodMsFor(f.readout, f.reducedMotion));
  const r = f.radius * 0.93;
  const drive = 0.35 + 0.45 * clamp01(scanIntensity(f.readout));
  ctx.save();
  beginTilt(ctx, f);
  ctx.strokeStyle = '#ffffff';

  // Cola lejana: estela más visible y ancha.
  ctx.globalAlpha = 0.20 * drive;
  ctx.lineWidth = Math.max(2, f.radius * 0.040);
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy, r, r * f.tilt, 0, head - 0.95, head);
  ctx.stroke();

  // Cola cercana: el barrido principal, más grueso.
  ctx.globalAlpha = 0.40 * drive;
  ctx.lineWidth = Math.max(2.5, f.radius * 0.035);
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy, r, r * f.tilt, 0, head - 0.42, head);
  ctx.stroke();

  // CABEZA del haz: arco corto y brillante en el frente + punto líder más grande.
  ctx.globalAlpha = 0.95 * drive;
  ctx.lineWidth = Math.max(3, f.radius * 0.030);
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy, r, r * f.tilt, 0, head - 0.14, head);
  ctx.stroke();

  {
    ctx.globalAlpha = drive;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(
      f.cx + Math.cos(head) * r,
      f.cy + Math.sin(head) * r * f.tilt,
      Math.max(3, f.radius * 0.040),
      Math.max(3, f.radius * 0.040 * f.tilt),
      0, 0, Math.PI * 2,
    );
    ctx.fill();
  }

  endTilt(ctx);
  ctx.restore();
}

/**
 * Arco de progreso de adquisición REAL, por fuera del aro para no confundirse
 * con él, con el porcentaje grande dentro de la lente.
 *
 * La posición del arco se comprime con la corona (la sala manda) y lleva una
 * CABEZA luminosa en su extremo: el progreso se lee como algo que avanza, no
 * como una barra quieta.
 */
function drawProgressArc(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  accent: string,
): void {
  const progress = progressFraction(f.readout);
  if (f.phase !== 'CALIBRATION' || progress <= 0.01) return;

  const arcR = crownOffset(CROWN_ARC_OFFSET, f.radius, f.crown, f.reach);
  const endAngle = -Math.PI / 2 + progress * Math.PI * 2;

  ctx.save();
  ctx.globalAlpha = 0.95;
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(2, f.radius * 0.025);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(
    f.cx, f.cy, arcR, arcR * f.tilt, 0,
    -Math.PI / 2, endAngle,
  );
  ctx.stroke();

  // Cometa: segmento corto de alta intensidad + punta en el frente.
  const head = Math.min(0.5, Math.max(0.06, progress * Math.PI * 2));
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = Math.max(2, f.radius * 0.03);
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy, arcR, arcR * f.tilt, 0, endAngle - head, endAngle);
  ctx.stroke();

  ctx.globalAlpha = 0.95;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(
    f.cx + Math.cos(endAngle) * arcR,
    f.cy + Math.sin(endAngle) * arcR * f.tilt,
    Math.max(1.8, f.radius * 0.018),
    Math.max(1.8, f.radius * 0.018 * f.tilt),
    0, 0, Math.PI * 2,
  );
  ctx.fill();
  ctx.restore();

  // El porcentaje es jerarquía de progreso: sólo cuando hay contacto real.
  if (!f.readout.detected) return;
  ctx.save();
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear));
  ctx.font = `600 ${Math.max(TYPE.BODY, Math.round(f.radius * 0.13))}px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${Math.round(progress * 100)}%`, f.cx, f.cy + f.radius * 0.48);
  ctx.restore();
}

/**
 * Etiqueta micro bajo el núcleo, dentro del cristal.
 *
 * POR QUÉ DENTRO Y NO DEBAJO. Con la lente ampliada, una etiqueta por debajo
 * del borde se saldría del área del trazado en pantallas cortas. Dentro, en una
 * cápsula oscura, siempre cabe.
 *
 * POR QUÉ SIEMPRE LA PALABRA CORTA. La frase la dice el héroe DOM de la etapa
 * de colocación (`FingerPlacementStage`), que es el único héroe verbal durante
 * la colocación. Dentro del cristal va UNA palabra de estado —la que se lee sin
 * apartar la vista del dedo— para no triplicar el mismo texto en pantalla.
 */
function drawMicroLabel(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  accent: string,
  micro: string,
  calibrating: boolean,
): void {
  const text = micro;
  ctx.save();
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear) * 0.95);
  ctx.font = calibrating ? `600 ${Math.max(TYPE.BODY, Math.min(18, f.radius * 0.15))}px ${FONT.sans}` : `bold ${TYPE.MICRO}px ${FONT_MONO}`;
  const padding = 9;
  const boxW = Math.ceil(ctx.measureText(text).width) + padding * 2;
  const boxH = (calibrating ? 22 : TYPE.MICRO) + 10;
  const boxX = Math.round(f.cx - boxW / 2);
  const boxY = Math.round(f.cy + f.radius * f.tilt - boxH - Math.max(6, f.radius * 0.08));

  ctx.fillStyle = 'rgba(2, 8, 20, 0.82)';
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, TYPE.MICRO / 2);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear) * 0.35);
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear));
  ctx.fillStyle = accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, f.cx, boxY + boxH / 2 + 0.5);
  ctx.restore();
}
