/**
 * Contrato de PINTADO de la guía de colocación.
 *
 * El resto de tests cubre el modelo (qué debe decir la ventana); este cubre el
 * dibujo (qué se pinta DENTRO del cristal y dónde), que es exactamente lo que el
 * usuario ve. Se usa un contexto 2D de grabación: sin navegador, sin dependencias.
 */
import { describe, expect, it } from 'vitest';
import { computeFloorPreviewGeometry } from '../ppg3dProjection';
import {
  deriveWellGuide,
  drawWellFingerprintGuide,
  drawWellGuideText,
  fingerprintRidges,
  projectWellUV,
  type WellGuideInput,
} from '../fingerPlacementOverlay';
import type { FingerPlacementEvidence } from '@/lib/finger/fingerPlacementEvidence';
import type { PpgRenderState } from '../ppgCanvasRenderer';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

interface Call {
  op: string;
  args: number[];
  text?: string;
  dash?: number[];
  path?: [number, number][];
}

class RecordingContext {
  calls: Call[] = [];
  private m = [1, 0, 0, 1, 0, 0];
  private stack: number[][] = [];
  private dash: number[] = [];
  private path: [number, number][] = [];
  globalAlpha = 1;
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  shadowBlur = 0;
  shadowColor = '';
  lineCap = '';
  lineJoin = '';
  lineDashOffset = 0;

  private apply(x: number, y: number): [number, number] {
    const [a, b, c, d, e, f] = this.m;
    return [a * x + c * y + e, b * x + d * y + f];
  }
  private push(op: string, ...args: number[]): void {
    this.calls.push({ op, args, dash: [...this.dash] });
  }
  save(): void { this.stack.push([...this.m]); }
  restore(): void { const m = this.stack.pop(); if (m) this.m = m; }
  translate(x: number, y: number): void {
    this.m = [this.m[0], this.m[1], this.m[2], this.m[3], this.m[4] + this.m[0] * x + this.m[2] * y, this.m[5] + this.m[1] * x + this.m[3] * y];
  }
  rotate(r: number): void {
    const [a, b, c, d, e, f] = this.m;
    const co = Math.cos(r);
    const si = Math.sin(r);
    this.m = [a * co + c * si, b * co + d * si, -a * si + c * co, -b * si + d * co, e, f];
  }
  beginPath(): void { this.path = []; }
  moveTo(x: number, y: number): void { this.path.push(this.apply(x, y)); }
  lineTo(x: number, y: number): void { this.path.push(this.apply(x, y)); }
  closePath(): void {}
  arc(x: number, y: number, r: number, s: number, e: number): void { this.push('A', x, y, r, s, e); }
  rect(): void {}
  clip(): void {}
  fill(): void {}
  stroke(): void {
    this.calls.push({ op: 'S', args: [this.lineWidth], dash: [...this.dash], path: [...this.path] });
  }
  strokeRect(): void {}
  fillRect(): void {}
  fillText(text: string, x: number, y: number): void { this.calls.push({ op: 'T', args: [x, y], text }); }
  measureText(text: string): { width: number } {
    const px = Number((this.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 10));
    return { width: text.length * px * 0.6 };
  }
  createLinearGradient(): { addColorStop: () => void } { return { addColorStop: () => {} }; }
  createRadialGradient(): { addColorStop: () => void } { return { addColorStop: () => {} }; }
  setLineDash(d: number[]): void { this.dash = d; }
  drawImage(): void {}
}

function makeState(width = 390): PpgRenderState {
  return {
    layout: {
      width,
      height: 844,
      header: { x: 0, y: 0, w: width, h: 36 },
      metrics: { x: 0, y: 36, w: width, h: 93 },
      plot: { x: 12, y: 132, w: width - 24, h: 542, centerY: 403 },
      trend: { x: 12, y: 677, w: width - 24, h: 80 },
      footer: { x: 0, y: 754, w: width, h: 42 },
    },
    threeD: { enabled: true, intensity: 1 },
  } as unknown as PpgRenderState;
}

function evidence(o: Partial<FingerPlacementEvidence>): FingerPlacementEvidence {
  return {
    score: 0.8, pressure: 'IDEAL', pressureScore: 0.5, pressureAxis: 'NONE', blanching: 0,
    seal: 0.62, pulsatility: 0.9, perfusedFraction: 0.7, placement: 'CENTERED',
    centroid: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 }, alignment: 1, readiness: 'READY',
    failing: [], coverage: 0.62, centering: 1, stability: 1, motion: 0.05,
    guidance: { action: 'HOLD', headline: '', detail: '', progress: 1, confidence: 1 },
    etiology: { cause: 'OPTIMAL', confidence: 1, alternatives: [], explanation: '', headline: '', action: 'HOLD', evidence: [] },
    ...o,
  } as unknown as FingerPlacementEvidence;
}

function paint(overrides: Partial<WellGuideInput>, width = 390): { ctx: RecordingContext; geo: ReturnType<typeof computeFloorPreviewGeometry> } {
  const geo = computeFloorPreviewGeometry(makeState(width), 1);
  const input: WellGuideInput = {
    evidence: evidence({}),
    acquisitionStage: 'READY',
    hasVideo: true,
    nowMs: 1600,
    beatPulse: 0.4,
    reducedMotion: false,
    ...overrides,
  };
  const ctx = new RecordingContext();
  const view = deriveWellGuide(input);
  const palette = { tint: '34,197,94', accent: '125,211,252' };
  drawWellFingerprintGuide(ctx as unknown as CanvasRenderingContext2D, geo, view, palette, 'monospace');
  // El monitor reparte el pintado en dos pasadas: relleno/víctima antes de la
  // onda y glifos después. Aquí se encadenan para comprobar el contrato completo.
  drawWellGuideText(ctx as unknown as CanvasRenderingContext2D, geo, view, palette, 'monospace');
  return { ctx, geo };
}

const textCalls = (ctx: RecordingContext): Call[] => ctx.calls.filter((c) => c.op === 'T');

describe('contrato de pintado de la guía', () => {
  it('sin evidencia no pinta texto: no hay cartel', () => {
    const { ctx } = paint({ evidence: undefined });
    expect(textCalls(ctx)).toHaveLength(0);
  });

  it('el texto se pinta DENTRO del trapecio de la ventana', () => {
    const { ctx, geo } = paint({});
    const texts = textCalls(ctx);
    expect(texts.length).toBeGreaterThanOrEqual(2);

    const xs = [geo.quad.nearLeft.x, geo.quad.nearRight.x, geo.quad.farLeft.x, geo.quad.farRight.x];
    const ys = [geo.quad.nearLeft.y, geo.quad.farLeft.y];
    for (const t of texts) {
      const [x, y] = t.args;
      expect(x).toBeGreaterThan(Math.min(...xs));
      expect(x).toBeLessThan(Math.max(...xs));
      expect(y).toBeGreaterThan(Math.min(...ys));
      expect(y).toBeLessThan(Math.max(...ys));
    }
  });

  it('la instrucción principal es la primera línea y el detalle la segunda', () => {
    const { ctx } = paint({});
    const texts = textCalls(ctx);
    expect(texts[0].text).toMatch(/ESTABLE/);
    expect(texts[1].text).toMatch(/MANTÉN/);
  });

  it('SEARCH: sin fantasma (no hay tejido) y con instrucción de colocación', () => {
    const { ctx } = paint({
      evidence: evidence({ placement: 'NO_FINGER', readiness: 'NO_CONTACT', seal: 0.02, alignment: 0 }),
    });
    const texts = textCalls(ctx);
    expect(texts[0].text).toBe('APOYÁ PUNTA O YEMA');
    // Sin línea discontinua: el fantasma (que se dibuja con [5,5]) no existe.
    expect(ctx.calls.some((c) => c.op === 'S' && c.dash?.length === 2)).toBe(false);
  });

  it('ALIGN: el fantasma se pinta en la posición MEDIDA y el haz une fantasma y diana', () => {
    const centroid = { x: 0.82, y: 0.68 };
    const evidenceValue = evidence({
      placement: 'EDGE',
      readiness: 'ALIGNING',
      alignment: 0.1,
      centroid,
      offset: { x: -0.32, y: -0.18 },
      seal: 0.28,
      guidance: { ...evidence({}).guidance, action: 'CENTER' },
    });
    const input: WellGuideInput = {
      evidence: evidenceValue,
      acquisitionStage: 'STABILIZING',
      hasVideo: true,
      nowMs: 1600,
      beatPulse: 0.4,
      reducedMotion: false,
    };
    const view = deriveWellGuide(input);
    expect(view.phase).toBe('ALIGN');
    expect(view.ghostVisible).toBe(true);
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    const ctx = new RecordingContext();
    drawWellFingerprintGuide(
      ctx as unknown as CanvasRenderingContext2D,
      geo,
      view,
      { tint: '34,197,94', accent: '125,211,252' },
      'monospace',
    );

    // El fantasma usa el patrón [5,5]. Los puntos de sus trazos deben
    // caer dentro del radio de la huella centrada en el centroide MEDIDO: eso
    // demuestra el registro sin depender del orden interno de las crestas.
    const dashed = ctx.calls
      .filter((c) => c.op === 'S' && c.dash?.[0] === 5 && c.dash[1] === 5)
      .flatMap((c) => c.path ?? []);
    expect(dashed.length).toBeGreaterThan(20);
    expect(ctx.calls.find((c) => c.op === 'S' && c.dash?.[0] === 3 && c.dash[1] === 7)?.path).toHaveLength(2);

    const centre = projectWellUV(geo, view.ghost.u, view.ghost.v);
    const rimU = projectWellUV(
      geo,
      view.ghost.u + VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGE_U * view.ghostScale,
      view.ghost.v,
    );
    const rimV = projectWellUV(
      geo,
      view.ghost.u,
      view.ghost.v + VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGE_V * view.ghostScale,
    );
    const radius =
      Math.max(Math.abs(rimU.x - centre.x), Math.abs(rimV.y - centre.y)) * 1.35 + 2;
    for (const [x, y] of dashed) {
      expect(Math.hypot(x - centre.x, y - centre.y)).toBeLessThan(radius);
    }
    // Y el fantasma está claramente fuera del centro: si estuviera centrado, la
    // prueba no distinguiría "registrado" de "dibujado en el centro".
    expect(Math.hypot(view.ghost.u - 0.5, view.ghost.v - 0.5)).toBeGreaterThan(0.1);
    expect(fingerprintRidges(0, 0, 1).length).toBe(VITAL_THRESHOLDS.PLACEMENT.OVERLAY.RIDGES);
  });

  it('LOCKED: sin trazo discontinuo (el fantasma desaparece) y con color de confirmación', () => {
    const { ctx } = paint({});
    expect(ctx.calls.some((c) => c.op === 'S' && c.dash?.length === 2)).toBe(false);
    const texts = textCalls(ctx);
    expect(texts[0].text).toMatch(/ESTABLE/);
  });

  it('pinta la pista secundaria y la ambigüedad si caben en el zócalo', () => {
    const input: WellGuideInput = {
      evidence: evidence({
        failing: ['Sostén el dedo quieto'],
        guidance: { action: 'PRESS_MORE', headline: 'PRESIONA MÁS', detail: 'Apoya más superficie', progress: 0.4, confidence: 0.45 },
        etiology: {
          cause: 'OFF_CENTER', confidence: 0.45,
          alternatives: [{ cause: 'MOTION', probability: 0.32 }],
          explanation: 'Apoya más superficie', headline: '', action: 'PRESS_MORE', evidence: [],
        },
      }),
      acquisitionStage: 'STABILIZING',
      hasVideo: true, nowMs: 1600, beatPulse: 0.4, reducedMotion: false,
    };
    const view = deriveWellGuide(input);
    expect(view.secondary).toMatch(/quieto/);
    expect(view.rivalNote).toMatch(/movimiento \(32%\)/);

    const mobileTexts = textCalls(paint(input).ctx).map((t) => t.text);
    expect(mobileTexts).toContain('→ Sostén el dedo quieto');
    expect(mobileTexts).not.toContain(view.rivalNote);

    const { ctx, geo } = paint(input, 560);
    const meta = textCalls(ctx).filter((t) => t.text === view.rivalNote || t.text === '→ Sostén el dedo quieto');
    expect(meta.map((t) => t.text)).toEqual([view.rivalNote, '→ Sostén el dedo quieto']);
    const scrimTop = projectWellUV(geo, 0.5, VITAL_THRESHOLDS.PLACEMENT.OVERLAY.SCRIM_V).y;
    for (const t of meta) {
      expect(t.args[1]).toBeGreaterThan(scrimTop);
      expect(t.args[1]).toBeLessThan(geo.nearY);
    }
  });

  it('el texto vive dentro de la banda del zócalo, no por encima de la ventana', () => {
    const { ctx, geo } = paint({});
    const scrimTop = projectWellUV(geo, 0.5, VITAL_THRESHOLDS.PLACEMENT.OVERLAY.SCRIM_V).y;
    const texts = textCalls(ctx);
    expect(texts.length).toBeGreaterThanOrEqual(2);
    for (const t of texts) {
      expect(t.args[1]).toBeGreaterThan(scrimTop);
      expect(t.args[1]).toBeLessThan(geo.nearY);
    }
  });
});