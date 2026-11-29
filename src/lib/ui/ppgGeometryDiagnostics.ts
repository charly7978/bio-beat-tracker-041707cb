/**
 * Superposición geométrica opt-in para verificar registro entre cámara,
 * centroide del Worker, ROI de medición y contorno de presentación.
 *
 * Sólo se ejecuta con ?ppgGeometry=1. No lee píxeles, no modifica el
 * procesador PPG, no cambia el ROI y no transmite datos del vídeo.
 */
import type { PpgRenderState } from './ppgCanvasRenderer';
import type { PreviewWellScene } from './ppg3dProjection';
import { projectWellUV } from './fingerPlacementOverlay';

export interface DiagnosticUvRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type PixelRoi = { x: number; y: number; width: number; height: number };
type FrameSize = { width: number; height: number };

const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** ROI del Worker a coordenadas normalizadas del cuadro completo, sin recorte. */
export function normalizeDiagnosticRoi(
  roi?: PixelRoi,
  frame?: FrameSize,
): DiagnosticUvRect | null {
  if (!roi || !frame) return null;
  const values = [roi.x, roi.y, roi.width, roi.height, frame.width, frame.height];
  if (!values.every(Number.isFinite) || frame.width <= 0 || frame.height <= 0 ||
      roi.width <= 0 || roi.height <= 0) return null;
  const left = clamp01(roi.x / frame.width);
  const top = clamp01(roi.y / frame.height);
  const right = clamp01((roi.x + roi.width) / frame.width);
  const bottom = clamp01((roi.y + roi.height) / frame.height);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

export function drawPpgGeometryDiagnostics(
  ctx: CanvasRenderingContext2D,
  state: PpgRenderState,
  scene: PreviewWellScene,
  video: HTMLVideoElement | null,
): void {
  if (!state.props.isMonitoring || !scene.hasVideo) return;
  const { plot } = state.layout;
  const { geo, view, silhouette } = scene;
  const frame = state.props.diagnostics?.frameSize;
  const roi = normalizeDiagnosticRoi(state.props.diagnostics?.roi, frame);

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.w, plot.h);
  ctx.clip();
  ctx.lineWidth = 1.5;

  const rectangle = (
    r: DiagnosticUvRect,
    color: string,
    dash: number[],
  ) => {
    const a = projectWellUV(geo, r.left, r.top);
    const b = projectWellUV(geo, r.right, r.top);
    const c = projectWellUV(geo, r.right, r.bottom);
    const d = projectWellUV(geo, r.left, r.bottom);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(d.x, d.y);
    ctx.closePath();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.setLineDash([]);
  };

  // Celeste: píxeles del ROI REAL informado por la cadena de medición.
  if (roi) rectangle(roi, '#42d9ff', [6, 3]);

  // Magenta: caja del contorno del tracker (NO es la huella biométrica).
  if (silhouette && (silhouette.exact || silhouette.retained)) {
    rectangle({
      left: clamp01(silhouette.uLeft),
      top: clamp01(silhouette.vTop),
      right: clamp01(silhouette.uRight),
      bottom: clamp01(silhouette.vBottom),
    }, '#fa78d8', [2, 3]);
  }

  const marker = (u: number, v: number, color: string, letter: string) => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    const p = projectWellUV(geo, u, v);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 5, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.7;
    ctx.stroke();
    ctx.font = 'bold 10px monospace';
    ctx.fillStyle = color;
    ctx.fillText(letter, p.x + 7, p.y - 5);
  };

  // Amarillo: centroide real del Worker. Blanco: diana de la guía.
  if (scene.evidence) marker(view.ghost.u, view.ghost.v, '#ffd16b', 'D');
  marker(view.target.u, view.target.v, '#ffffff', 'G');

  const sourceRatio = video && video.videoHeight > 0 ? video.videoWidth / video.videoHeight : 0;
  const workerRatio = frame && frame.height > 0 ? frame.width / frame.height : 0;
  const ratioMismatch = sourceRatio > 0 && workerRatio > 0 &&
    Math.abs(sourceRatio / workerRatio - 1) > 0.03;
  const status = silhouette
    ? silhouette.exact ? 'ACTUAL' : silhouette.retained ? 'RETENIDA' : 'SIN BORDE'
    : 'SIN BORDE';
  const rows = [
    'DIAGNOSTICO PPG | CIAN=ROI ROSA=DEDO',
    'AMARILLO=D CENTROIDE | BLANCO=G GUIA',
    `SILUETA ${status} | ROI ${roi ? 'VISIBLE' : 'NO DISPONIBLE'}`,
    `VIDEO ${video?.videoWidth ?? 0}x${video?.videoHeight ?? 0} | WORKER ${frame?.width ?? 0}x${frame?.height ?? 0}${ratioMismatch ? ' !FORMATO DISTINTO' : ''}`,
  ];
  const x = plot.x + 8;
  const y = plot.y + 8;
  const textWidth = Math.min(plot.w - 16, 340);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
  ctx.fillRect(x - 4, y - 3, textWidth, 60);
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  rows.forEach((line, i) => {
    ctx.fillStyle = i === 3 && ratioMismatch ? '#ff9a74' : '#e8f2f5';
    ctx.fillText(line, x, y + i * 14, textWidth - 8);
  });
  ctx.restore();
}
