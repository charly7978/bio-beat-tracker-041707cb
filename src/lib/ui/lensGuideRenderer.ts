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
import { TYPE } from '@/design/tokens';
import {
  buildFingerprintRidges,
  breathPhase,
  clamp01,
  coverageHintStrength,
  easeOutBack,
  easeOutCubic,
  fingerOffsetFromCenter,
  OFFSET_HINT_MIN_DISTANCE,
  progressFraction,
  resolveGuideTone,
  ridgeAlpha,
  scanAngle,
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
}

/**
 * Unico constructor del cuadro de la guia. Existe para que el 2D y el 3D no
 * rellenen a mano el mismo literal de 13 campos: si divergieran, la huella del
 * 3D dejaria de obedecer al mismo dato que la del 2D sin que nada avise.
 */
export function lensGuideFrame(p: LensFrameParams): LensGuideFrame {
  return {
    cx: p.cx,
    cy: p.cy,
    radius: p.radius,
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
  // Aumentado de 1.2 a 1.5 para que la guía sea mucho más visible
  const guideAlpha = clamp01(f.appear * 1.5);
  if (guideAlpha <= 0.01) return;

  const detailed = f.phase === 'CALIBRATION';
  const baseRidges = ridgesFor(f.radius * 0.98);
  const ridgeCount = detailed ? baseRidges.length : 3;

  ctx.save();
  beginTilt(ctx, f);
  // Aumentado de ridgeAlpha(tone.locked) a 0.95 para máxima visibilidad
  ctx.globalAlpha = clamp01(0.95 * guideAlpha);
  ctx.strokeStyle = tone.accent;
  // Aumentado el grosor de las líneas para que sean más visibles
  ctx.lineWidth = Math.max(2, f.radius * (detailed ? 0.030 : 0.045));

  // «Impresión» progresiva de las crestas en la intro: la huella se forma.
  const printed = 1 + Math.floor(clamp01(f.appear) * (ridgeCount - 1));
  for (let i = 0; i < ridgeCount && i < printed; i++) {
    const arc = baseRidges[i];
    ctx.beginPath();
    ctx.ellipse(f.cx, f.cy, arc.rx, arc.ry, 0, arc.start, arc.end);
    ctx.stroke();
  }

  // Núcleo de la huella: el punto que debe caer en el centro óptico.
  // Aumentado el tamaño y opacidad del núcleo
  ctx.globalAlpha = clamp01((tone.locked ? 1.0 : 0.85) * guideAlpha);
  ctx.fillStyle = tone.accent;
  ctx.beginPath();
  ctx.arc(f.cx, f.cy, Math.max(3, f.radius * 0.045), 0, Math.PI * 2);
  ctx.fill();

  // Retícula de precisión: cuatro marcas separadas del núcleo.
  // Aumentado el tamaño de las marcas para mejor visibilidad
  const tickInner = f.radius * 0.15;
  const tickOuter = f.radius * 0.28;
  ctx.globalAlpha = clamp01(0.95 * guideAlpha);
  ctx.strokeStyle = tone.accent;
  ctx.lineWidth = Math.max(2, f.radius * 0.035);
  ctx.beginPath();
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    ctx.moveTo(f.cx + ca * tickInner, f.cy + sa * tickInner);
    ctx.lineTo(f.cx + ca * tickOuter, f.cy + sa * tickOuter);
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
  // Aumentado el tamaño del marcador para mejor visibilidad
  const markerR = Math.max(5, f.radius * 0.14);

  ctx.save();
  ctx.globalAlpha = clamp01(0.95 * guideAlpha);
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(2.5, f.radius * 0.035);
  ctx.beginPath();
  ctx.ellipse(px, py, markerR, markerR * f.tilt, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Relleno del marcador para mejor visibilidad
  ctx.fillStyle = accent;
  ctx.globalAlpha = clamp01(0.4 * guideAlpha);
  ctx.fill();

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
    // Aumentado la longitud del vector
    const endsAt = f.radius * 0.35;
    const endX = f.cx - ux * endsAt;
    const endY = f.cy - uy * endsAt;

    ctx.globalAlpha = clamp01(0.85 * guideAlpha);
    ctx.lineWidth = Math.max(2.5, f.radius * 0.030);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    // Flecha más grande y visible
    const head = Math.max(5, f.radius * 0.10);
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

  ctx.save();
  ctx.globalAlpha = alpha;

  drawIntroIris(ctx, f);
  drawLockFlash(ctx, f);

  // Aro del cristal: en calibración es muy grueso y visible
  const calibrating = f.phase === 'CALIBRATION';
  ctx.strokeStyle = tone.accent;
  // Aumentado significativamente el grosor del aro
  ctx.lineWidth = (calibrating ? 5 : 3) + breathe * 1.2;
  ctx.globalAlpha = clamp01(alpha * (calibrating ? 0.95 : 0.75 + breathe * 0.25));
  ellipsePath(ctx, f, f.radius);
  ctx.stroke();

  // Segundo aro interior para mayor visibilidad y efecto óptico
  if (calibrating) {
    ctx.strokeStyle = tone.accent;
    ctx.lineWidth = 2;
    ctx.globalAlpha = clamp01(alpha * 0.5);
    ellipsePath(ctx, f, f.radius * 0.92);
    ctx.stroke();
  }

  // Destello por LATIDO REAL: el aro crece significativamente con el pulso medido.
  if (f.pulse > 0.02 && !f.reducedMotion) {
    const p = clamp01(f.pulse);
    ctx.globalAlpha = clamp01(alpha * (0.25 + p * 0.45));
    // Aumentado el efecto de expansión del pulso
    ctx.lineWidth = Math.max(2, f.radius * 0.05);
    ellipsePath(ctx, f, f.radius * (1 + 0.10 * p));
    ctx.stroke();
  }

  drawCoverageChevrons(ctx, f, breathe);
  drawScanSweep(ctx, f);
  drawProgressArc(ctx, f, tone.accent);

  ctx.restore();
  drawMicroLabel(ctx, f, tone.accent, tone.micro, calibrating);
}

/** Anillo iris de entrada: cierra sobre el cristal al aparecer la lente. */
function drawIntroIris(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  const t = clamp01(f.appear);
  if (t >= 1 || f.reducedMotion) return;
  const eased = easeOutCubic(t);
  ctx.globalAlpha = clamp01((1 - eased) * 0.85);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.6 + (1 - eased) * 2.4;
  ellipsePath(ctx, f, f.radius * (1.42 - 0.42 * eased));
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
function drawCoverageChevrons(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  breathe: number,
): void {
  const strength = coverageHintStrength(f.readout);
  if (strength <= 0.02 || f.reducedMotion) return;

  const tone = resolveGuideTone(f.readout);
  const arrows = 8;
  const pulseOut = breathe * f.radius * 0.05;
  const inner = f.radius * 1.04 + pulseOut;
  const size = Math.max(3, f.radius * 0.075);

  ctx.save();
  beginTilt(ctx, f);
  ctx.globalAlpha = clamp01(0.30 + strength * 0.55);
  ctx.fillStyle = tone.accent;
  for (let i = 0; i < arrows; i++) {
    const a = (i / arrows) * Math.PI * 2 - Math.PI / 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const tipX = f.cx + ca * (inner + size);
    const tipY = f.cy + sa * (inner + size);
    const nx = -sa;
    const ny = ca;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(f.cx + ca * inner + nx * size * 0.62, f.cy + sa * inner + ny * size * 0.62);
    ctx.lineTo(f.cx + ca * inner - nx * size * 0.62, f.cy + sa * inner - ny * size * 0.62);
    ctx.closePath();
    ctx.fill();
  }
  endTilt(ctx);
  ctx.restore();
}

/**
 * Barrido del lector de huellas: un haz con CABEZA brillante y cola que «lee»
 * la yema en círculo. Es la metáfora de que la lente está adquiriendo la señal.
 *
 * REDISEÑO: Barrido más visible y brillante, mejor retroalimentación visual.
 * INTELIGENTE: escanea a plena intensidad mientras BUSCAS o COLOCAS el dedo, y
 * se CALMA (una respiración tenue) cuando ya está en la posición óptima
 * (`locked`). Así el barrido deja de distraer justo cuando la lectura es buena.
 */
function drawScanSweep(ctx: CanvasRenderingContext2D, f: LensGuideFrame): void {
  if (f.reducedMotion) return;
  const head = scanAngle(f.now, f.reducedMotion);
  const r = f.radius * 0.93;
  const locked = resolveGuideTone(f.readout).locked;
  // Al lograr la posición óptima el haz se atenúa; antes lee a tope.
  const drive = locked ? 0.5 : 1;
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

  if (!locked) {
    ctx.globalAlpha = 1.0;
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
 */
function drawProgressArc(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  accent: string,
): void {
  const progress = progressFraction(f.readout);
  if (f.phase !== 'CALIBRATION' || progress <= 0.01) return;

  ctx.save();
  ctx.globalAlpha = 0.95;
  ctx.strokeStyle = accent;
  ctx.lineWidth = Math.max(3, f.radius * 0.055);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.ellipse(
    f.cx, f.cy, f.radius * 1.12, f.radius * 1.12 * f.tilt, 0,
    -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2,
  );
  ctx.stroke();
  ctx.restore();

  // El porcentaje es jerarquía de progreso: sólo cuando hay contacto real.
  if (!f.readout.detected) return;
  ctx.save();
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear));
  ctx.font = `bold ${Math.max(20, Math.round(f.radius * 0.30))}px ${FONT_MONO}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${Math.round(progress * 100)}%`, f.cx, f.cy + f.radius * 0.34);
  ctx.restore();
}

/**
 * Etiqueta micro bajo el núcleo, dentro del cristal.
 *
 * POR QUÉ DENTRO Y NO DEBAJO. Con la lente ampliada, una etiqueta por debajo
 * del borde se saldría del área del trazado en pantallas cortas. Dentro, en una
 * cápsula oscura, siempre cabe.
 *
 * POR QUÉ EN CALIBRACIÓN SE MANTIENE «CALIBRANDO». La guía verbal accesible
 * (DOM, en `CameraView`) es el único héroe de texto durante la colocación; el
 * canvas no la duplica. `micro` sólo sustituye esa palabra en el PIP, donde el
 * héroe DOM ya está oculto (SQI alto) y el estado tiene que estar en pantalla.
 */
function drawMicroLabel(
  ctx: CanvasRenderingContext2D,
  f: LensGuideFrame,
  accent: string,
  micro: string,
  calibrating: boolean,
): void {
  const text = calibrating ? 'CALIBRANDO' : micro;
  ctx.save();
  ctx.globalAlpha = clamp01(lensViewAlpha(f.appear) * 0.95);
  ctx.font = `bold ${TYPE.MICRO}px ${FONT_MONO}`;
  const padding = 7;
  const boxW = Math.ceil(ctx.measureText(text).width) + padding * 2;
  const boxH = TYPE.MICRO + 6;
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
