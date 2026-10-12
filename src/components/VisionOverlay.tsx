import React, { useRef, useEffect, useMemo } from 'react';
import type { HandVisionFrame, FaceVisionFrame, VisionStatus } from '@/lib/vision/visionTypes';
import { scoreFingerGeometry, fingerRoiFromLandmarks } from '@/lib/vision/fingerGeometry';
import { scoreFaceGeometry, faceRoisFromDetection } from '@/lib/vision/faceGeometry';
import { mapFingerGuidance, mapFaceGuidance } from '@/lib/vision/guidanceMapper';
import type { ContactState } from '@/types/signal';
import type { ContactVerdict } from '@/lib/optics/contactModel';
import { COLOR, TYPE, FONT, type ColorToken } from '@/design/tokens';
import { rgba } from '@/design/color';
import { getGradient } from '@/lib/ui/gradientCache';
import { timed, type RenderBudget } from '@/lib/ui/renderBudget';

function toContactVerdict(state: ContactState): ContactVerdict {
  switch (state) {
    case 'STABLE_CONTACT':
      return 'OPTIMAL';
    case 'UNSTABLE_CONTACT':
      return 'UNKNOWN';
    case 'NO_CONTACT':
    default:
      return 'NO_CONTACT';
  }
}

interface VisionOverlayProps {
  hand: HandVisionFrame | null;
  face: FaceVisionFrame | null;
  status: VisionStatus;
  measurementMode: 'finger' | 'gym';
  contactVerdict: ContactState;
  className?: string;
}

/**
 * Color de la guía por tono. Fuente única: los roles semánticos de tokens
 * (`ok`→success, `info`→info, `warn`→warning, `danger`→danger), el mismo mapa
 * que usa `toneRgb` en `lib/ui/previewWindow.ts`. El string `rgba()` se
 * construye con el helper del sistema de diseño (alfa 0.9, el que tenía el
 * literal original).
 */
const FINGER_GUIDE_TOKENS: Record<'ok' | 'info' | 'warn' | 'danger', ColorToken> = {
  ok: COLOR.success,
  info: COLOR.info,
  warn: COLOR.warning,
  danger: COLOR.danger,
};

const FACE_GUIDE_TOKENS: Record<'ok' | 'info' | 'warn' | 'danger', ColorToken> = {
  ok: COLOR.success,
  info: COLOR.info,
  warn: COLOR.warning,
  danger: COLOR.danger,
};

const GUIDE_ALPHA = 0.9;

function guideColor(token: ColorToken, alpha: number = GUIDE_ALPHA): string {
  return rgba(token.hex, alpha);
}

function drawFingerGuide(
  ctx: CanvasRenderingContext2D,
  hand: HandVisionFrame,
  verdict: ContactState,
  width: number,
  height: number
): void {
  if (!hand.present || hand.landmarks.length < 21) return;

  const geo = scoreFingerGeometry(hand.landmarks);
  const seed = fingerRoiFromLandmarks(hand.landmarks);
  const cue = mapFingerGuidance(geo, toContactVerdict(verdict));
  const token = FINGER_GUIDE_TOKENS[cue.tone];
  const color = guideColor(token);

  ctx.save();
  ctx.globalAlpha = 0.9;

  // Reticle at optical center
  const opticalX = width / 2;
  const opticalY = height / 2;
  const outer = Math.min(width, height) * 0.18;
  const core = outer * 0.3;

  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(opticalX, opticalY, outer, outer, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Core (caché: la retícula es estática por tamaño de canvas + tono).
  const coreGrad = getGradient(
    `vo:core:${Math.round(width)}:${Math.round(height)}:${cue.tone}`,
    () => {
      const g = ctx.createRadialGradient(opticalX, opticalY, 0, opticalX, opticalY, core);
      g.addColorStop(0, guideColor(token, 0.4));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      return g;
    },
  );
  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  ctx.ellipse(opticalX, opticalY, core, core, 0, 0, Math.PI * 2);
  ctx.fill();

  // Cardinal ticks
  const tickLen = outer * 0.4;
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  for (let q = 0; q < 4; q++) {
    const ang = q * (Math.PI / 2);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    ctx.beginPath();
    ctx.moveTo(opticalX + cos * (outer + 3), opticalY + sin * (outer + 3));
    ctx.lineTo(opticalX + cos * (outer + 3 + tickLen), opticalY + sin * (outer + 3 + tickLen));
    ctx.stroke();
  }

  // Fingertip (landmark 8 - index tip)
  const tip = hand.landmarks[8];
  const tipX = tip.x * width;
  const tipY = tip.y * height;

  // Vector from optical center to fingertip
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(opticalX, opticalY);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Fingertip dot
  const tipR = 6;
  ctx.beginPath();
  ctx.arc(tipX, tipY, tipR + 3, 0, Math.PI * 2);
  ctx.fillStyle = guideColor(COLOR.info, 0.25);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(tipX, tipY, tipR, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // ROI ellipse from seed
  if (seed) {
    const roiX = seed.nx * width + seed.nw * width / 2;
    const roiY = seed.ny * height + seed.nh * height / 2;
    const roiRx = seed.nw * width / 2;
    const roiRy = seed.nh * height / 2;

    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = guideColor(COLOR.info, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(roiX, roiY, roiRx, roiRy, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Instruction text
  ctx.font = `bold ${TYPE.LABEL}px ${FONT.mono}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  ctx.fillText(cue.action, width / 2, height - 40);
  ctx.font = `${TYPE.MICRO}px ${FONT.mono}`;
  ctx.fillStyle = guideColor(COLOR.textPrimary, 0.85);
  ctx.fillText(cue.detail, width / 2, height - 20);

  ctx.restore();
}

function drawFaceGuide(
  ctx: CanvasRenderingContext2D,
  face: FaceVisionFrame,
  width: number,
  height: number
): void {
  if (!face.present) return;

  const geo = scoreFaceGeometry(face.box, face.keypoints);
  const cue = mapFaceGuidance(geo, face.present);
  const token = FACE_GUIDE_TOKENS[cue.tone];
  const color = guideColor(token);
  const maskColor = cue.tone === 'ok' ? guideColor(COLOR.success) : color;

  const seeds = faceRoisFromDetection(face.box, face.keypoints);

  ctx.save();
  ctx.globalAlpha = 0.9;

  // Target face box (ideal position)
  const targetBox = {
    x: 0.25,
    y: 0.15,
    w: 0.5,
    h: 0.7,
  };
  const targetX = targetBox.x * width + targetBox.w * width / 2;
  const targetY = targetBox.y * height + targetBox.h * height / 2;
  const targetRx = targetBox.w * width / 2;
  const targetRy = targetBox.h * height / 2;

  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = face.present
    ? guideColor(COLOR.info, 0.3)
    : guideColor(COLOR.warning, 0.45);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(targetX, targetY, targetRx, targetRy, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target ROIs (forehead + cheeks)
  for (const roi of [{ x: 0.25 + 0.11, y: 0.15 + 0.04, w: 0.5 * 0.56, h: 0.7 * 0.2 },
                     { x: 0.25 + 0.075, y: 0.15 + 0.266, w: 0.5 * 0.7, h: 0.7 * 0.28 }]) {
    const rx = roi.x * width + roi.w * width / 2;
    const ry = roi.y * height + roi.h * height / 2;
    const rrx = roi.w * width / 2;
    const rry = roi.h * height / 2;
    ctx.strokeStyle = guideColor(COLOR.info, face.present ? 0.18 : 0.3);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(rx, ry, rrx, rry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Live face box
  const liveX = face.box.x * width + face.box.w * width / 2;
  const liveY = face.box.y * height + face.box.h * height / 2;
  const liveRx = face.box.w * width / 2;
  const liveRy = face.box.h * height / 2;

  ctx.strokeStyle = maskColor;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(liveX, liveY, liveRx, liveRy, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Live ROIs with pulse
  for (const roi of seeds) {
    const rx = roi.nx * width + roi.nw * width / 2;
    const ry = roi.ny * height + roi.nh * height / 2;
    const rrx = roi.nw * width / 2;
    const rry = roi.nh * height / 2;

    // ROIs faciales (caché por geometría redondeada: la caja ML llega a
    // 6-10 Hz con jitter de píxeles, la mayoría de frames acierta).
    const grad = getGradient(
      `vo:roi:${Math.round(rx)}:${Math.round(ry)}:${Math.round(Math.max(rrx, rry))}`,
      () => {
        const g = ctx.createRadialGradient(rx, ry, 0, rx, ry, Math.max(rrx, rry));
        g.addColorStop(0, guideColor(COLOR.success, 0.6));
        g.addColorStop(1, guideColor(COLOR.success, 0));
        return g;
      },
    );
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(rx, ry, rrx, rry, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = guideColor(COLOR.success, 0.65);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(rx, ry, rrx, rry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Alignment vector
  const vx = 0.5 - (face.box.x + face.box.w / 2);
  const vy = 0.5 - (face.box.y + face.box.h / 2);
  const vlen = Math.hypot(vx, vy);
  if (vlen > 0.06) {
    const toTargetX = width * (0.5 + vx);
    const toTargetY = height * (0.5 + vy);
    const fromCenterX = width / 2;
    const fromCenterY = height / 2;

    ctx.setLineDash([3, 5]);
    // Tono del vector = tono de la guía (la máscara usa success para `ok`).
    const vectorToken = cue.tone === 'ok' ? COLOR.success : token;
    ctx.strokeStyle = guideColor(vectorToken, 0.7);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(fromCenterX, fromCenterY);
    ctx.lineTo(toTargetX, toTargetY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrow head at target
    const dx = toTargetX - fromCenterX;
    const dy = toTargetY - fromCenterY;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const s = 6;
    ctx.beginPath();
    ctx.moveTo(toTargetX - ux * s - uy * s * 0.6, toTargetY - uy * s + ux * s * 0.6);
    ctx.lineTo(toTargetX, toTargetY);
    ctx.lineTo(toTargetX - ux * s + uy * s * 0.6, toTargetY - uy * s - ux * s * 0.6);
    ctx.stroke();
  }

  // Instruction text
  ctx.font = `bold ${TYPE.LABEL}px ${FONT.mono}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  ctx.fillText(cue.action, width / 2, height - 40);
  ctx.font = `${TYPE.MICRO}px ${FONT.mono}`;
  ctx.fillStyle = guideColor(COLOR.textPrimary, 0.85);
  ctx.fillText(cue.detail, width / 2, height - 20);

  // Mode label
  ctx.font = `bold ${TYPE.LABEL}px ${FONT.mono}`;
  ctx.fillStyle = guideColor(COLOR.textPrimary, 0.85);
  ctx.textAlign = 'left';
  ctx.fillText('rPPG FACIAL', 16, 24);
  // LED indicator
  const ledToken = face.present ? COLOR.success : COLOR.warning;
  ctx.beginPath();
  ctx.arc(16 - 12, 18, 3, 0, Math.PI * 2);
  ctx.fillStyle = guideColor(ledToken, 0.95);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = guideColor(ledToken, 0.55);
  ctx.stroke();

  ctx.restore();
}

export function VisionOverlay({
  hand,
  face,
  status,
  measurementMode,
  contactVerdict,
  className = '',
}: VisionOverlayProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>();

  const draw = useMemo(() => {
    return () => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const width = canvas.width;
      const height = canvas.height;

      ctx.clearRect(0, 0, width, height);

      if (status === 'DISABLED' || status === 'UNLOADED' || status === 'LOADING') {
        // Show loading/disabled state
        ctx.font = `${TYPE.LABEL}px ${FONT.mono}`;
        ctx.fillStyle = guideColor(COLOR.textDim, 0.75);
        ctx.textAlign = 'center';
        ctx.fillText(
          status === 'LOADING' ? 'Cargando modelos de visión...' :
          status === 'DISABLED' ? 'Visión deshabilitada' :
          'Modelos no disponibles',
          width / 2, height / 2
        );
        return;
      }

      if (measurementMode === 'finger') {
        drawFingerGuide(ctx, hand!, contactVerdict, width, height);
      } else {
        drawFaceGuide(ctx, face!, width, height);
      }
    };
  }, [hand, face, status, measurementMode, contactVerdict]);

  useEffect(() => {
    const loop = () => {
      // Coste del overlay en el MISMO presupuesto del monitor (sección
      // `vision`): si la guía ML se pasa de presupuesto, el diagnóstico
      // `overBudget()` lo señala igual que cualquier capa del monitor.
      const shared =
        typeof window !== 'undefined'
          ? (window.__ppgRenderBudget as RenderBudget | null | undefined)
          : undefined;
      if (shared) {
        timed(shared, 'vision', draw);
      } else {
        draw();
      }
      animationRef.current = requestAnimationFrame(loop);
    };
    animationRef.current = requestAnimationFrame(loop);
    return () => {
      if (animationRef.current) cancelAnimationFrame(animationRef.current);
    };
  }, [draw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio, 2);
      canvas.width = Math.floor(rect.width * dpr);
      canvas.height = Math.floor(rect.height * dpr);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement!);
    return () => ro.disconnect();
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className={`absolute inset-0 w-full h-full pointer-events-none ${className}`}
      role="img"
      aria-hidden="true"
    />
  );
}

VisionOverlay.displayName = 'VisionOverlay';

export default VisionOverlay;