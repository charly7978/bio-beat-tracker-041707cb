import { describe, it, expect } from 'vitest';
import {
  computeFloorPreviewGeometry,
  computeWellVideoStrips,
  computeCapturePreviewLayout,
  mapCapturePreviewRoi,
  buildPreviewWellScene,
  drawPreviewWell3D,
  drawPreviewWellText,
  fingerAnatomicalHalfWidth,
  traceAnatomicalFingerPath,
  anatomicalFingerPath,
  anatomicalFingerProfile,
  silhouetteFingerProfile,
  silhouetteCentroid,
  blendFingerProfiles,
  drawWaveRibbon3D,
  backlightDepth,
  makeProjector,
  previewBeatEnvelope,
  previewAdaptiveExpansion,
  previewOpticalImpulse,
  previewVideoFrameKey,
} from '../ppg3dProjection';
import type { PpgRenderState } from '../ppgCanvasRenderer';
import type { FingerSilhouette } from '../fingerSilhouetteTracker';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Geometría real de un móvil de 390×844 (misma que `recomputeLayout`).
const PLOT = { x: 12, y: 132, w: 366, h: 542, centerY: 403 };

function makeState(): PpgRenderState {
  return {
    layout: {
      width: 390,
      height: 844,
      header: { x: 0, y: 0, w: 390, h: 36 },
      metrics: { x: 0, y: 36, w: 390, h: 93 },
      plot: PLOT,
      trend: { x: 12, y: 677, w: 366, h: 80 },
      footer: { x: 0, y: 754, w: 390, h: 42 },
    },
    threeD: { intensity: 1 },
  } as unknown as PpgRenderState;
}

const quadWidthNear = (q: ReturnType<typeof computeFloorPreviewGeometry>['quad']) =>
  q.nearRight.x - q.nearLeft.x;
const quadWidthFar = (q: ReturnType<typeof computeFloorPreviewGeometry>['quad']) =>
  q.farRight.x - q.farLeft.x;

describe('retroiluminación del dorso', () => {
  it('la luz adelanta a la silueta y su foco viaja en z desde el dorso hacia la yema', () => {
    const closed = backlightDepth(0.16);
    const mid = backlightDepth(0.5);
    const open = backlightDepth(1);

    // A mitad de la animación la luz ya casi está encendida: precede al tejido.
    expect(mid.lead).toBeGreaterThan(0.7);
    expect(open.lead).toBe(1);
    expect(closed.lead).toBeLessThan(0.2);
    // El foco nace lejos (cerca del borde lejano, 1.0) y se adelanta hasta 0.40.
    expect(closed.centerFrac).toBeGreaterThan(mid.centerFrac);
    expect(mid.centerFrac).toBeGreaterThan(open.centerFrac);
    expect(open.centerFrac).toBeCloseTo(0.4, 6);
  });
});

describe('identidad de cuadros del visor', () => {
  it('prefiere el contador de cuadros presentados y conserva la identidad', () => {
    const source = {
      currentTime: 12.345,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: 87 }),
    };
    expect(previewVideoFrameKey(source)).toBe('frames:87');
    expect(previewVideoFrameKey({
      currentTime: 12.345,
      getVideoPlaybackQuality: () => ({ totalVideoFrames: 88 }),
    })).not.toBe(previewVideoFrameKey(source));
  });

  it('usa el tiempo cuando el navegador no expone el contador y no inventa estabilidad', () => {
    expect(previewVideoFrameKey({ currentTime: 1.234 })).toBe('time:1234');
    expect(previewVideoFrameKey({ currentTime: 0 })).toBeNull();
    expect(previewVideoFrameKey({ currentTime: Number.NaN })).toBeNull();
  });
});

describe('computeFloorPreviewGeometry — ventana acostada sobre la grilla', () => {
  it('ancla el borde lejano y abre la ventana hacia el observador', () => {
    const closed = computeFloorPreviewGeometry(makeState(), 0);
    const open = computeFloorPreviewGeometry(makeState(), 1);

    // El borde lejano no se mueve: la ventana queda sujeta a la misma fila.
    expect(open.farY).toBeCloseTo(closed.farY, 6);
    // El borde cercano baja (se acerca al observador) al abrirse.
    expect(open.nearY).toBeGreaterThan(closed.nearY);
    // La profundidad visible crece con la colocación.
    expect(open.nearY - open.farY).toBeGreaterThan(closed.nearY - closed.farY);
    // Y también el ancho: la ventana se despliega sobre el piso.
    expect(quadWidthNear(open.quad)).toBeGreaterThan(quadWidthNear(closed.quad));
    expect(quadWidthFar(open.quad)).toBeGreaterThan(quadWidthFar(closed.quad));
  });

  it('proyecta un trapecio keystone: el borde cercano es más ancho', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    const nearW = quadWidthNear(geo.quad);
    const farW = quadWidthFar(geo.quad);

    expect(nearW).toBeGreaterThan(farW);
    // Lados convergentes hacia el punto de fuga (misma x de fuga).
    expect(geo.quad.nearLeft.x).toBeLessThan(geo.quad.farLeft.x);
    expect(geo.quad.nearRight.x).toBeGreaterThan(geo.quad.farRight.x);
    expect((geo.quad.nearLeft.x + geo.quad.nearRight.x) / 2).toBeCloseTo(geo.proj.vpX, 6);
    expect((geo.quad.farLeft.x + geo.quad.farRight.x) / 2).toBeCloseTo(geo.proj.vpX, 6);
  });

  it('mantiene las cuatro esquinas dentro del monitor en toda la apertura', () => {
    for (const size of [0, 0.25, 0.5, 0.75, 1]) {
      const { quad } = computeFloorPreviewGeometry(makeState(), size);
      for (const p of [quad.nearLeft, quad.nearRight, quad.farLeft, quad.farRight]) {
        expect(p.x).toBeGreaterThanOrEqual(PLOT.x);
        expect(p.x).toBeLessThanOrEqual(PLOT.x + PLOT.w);
        expect(p.y).toBeGreaterThanOrEqual(PLOT.y);
        expect(p.y).toBeLessThanOrEqual(PLOT.y + PLOT.h);
      }
    }
  });

  it('muestrea el video de forma monótona: arriba→lejos, abajo→cerca', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    const vFar = geo.sourceVAt(geo.farY + 0.001);
    const vMid = geo.sourceVAt((geo.farY + geo.nearY) / 2);
    const vNear = geo.sourceVAt(geo.nearY - 0.001);

    expect(vFar).toBeLessThan(0.02);       // fila superior del recorte = borde lejano
    expect(vNear).toBeGreaterThan(0.98);   // fila inferior = borde cercano
    expect(vMid).toBeGreaterThan(vFar);
    expect(vMid).toBeLessThan(vNear);
    // Profundidad creciente: el borde lejano está más lejos que el cercano.
    expect(geo.quad.zn).toBeLessThan(geo.quad.zf);
  });

  it('deja la ventana abierta detrás de la cinta de la onda', () => {
    const geo = computeFloorPreviewGeometry(makeState(), 1);
    // La cinta ocupa d∈[0.05..0.07]; su borde trasero es la referencia inferior.
    const waveBackY = geo.proj.horizonY + geo.proj.floorSpanY * geo.proj.scaleAt(0.07);
    expect(geo.nearY).toBeLessThan(waveBackY);
  });
});

describe('visor de captura frontal', () => {
  it('mantiene el visor legible dentro del plot en móvil, escritorio y horizontal', () => {
    for (const [width, height, plotH] of [[390, 844, 440], [1440, 900, 580], [844, 390, 155]]) {
      const state = makeState();
      state.layout.width = width;
      state.layout.height = height;
      state.layout.plot = { x: 12, y: 80, w: width - 24, h: plotH, centerY: 80 + plotH / 2 };
      const { card, video, text } = computeCapturePreviewLayout(state);
      const plot = state.layout.plot;
      expect(card.x).toBeGreaterThanOrEqual(plot.x);
      expect(card.y).toBeGreaterThanOrEqual(plot.y);
      expect(card.x + card.w).toBeLessThanOrEqual(plot.x + plot.w);
      expect(card.y + card.h).toBeLessThanOrEqual(plot.y + plot.h);
      expect(video.x + video.w).toBeLessThan(text.x);
      expect(text.w).toBeGreaterThan(80);
    }
  });

  it('superpone las coordenadas observadas al encuadre completo y acota el ROI', () => {
    const video = { x: 100, y: 200, w: 80, h: 60 };
    expect(mapCapturePreviewRoi({ x: 80, y: 60, width: 160, height: 120 }, { width: 320, height: 240 }, video))
      .toEqual({ x: 120, y: 215, w: 40, h: 30 });
    expect(mapCapturePreviewRoi({ x: -20, y: -30, width: 400, height: 300 }, { width: 320, height: 240 }, video))
      .toEqual(video);
    expect(mapCapturePreviewRoi(undefined, { width: 320, height: 240 }, video)).toBeNull();
    expect(mapCapturePreviewRoi({ x: 0, y: 0, width: 20, height: 20 }, { width: 0, height: 240 }, video)).toBeNull();
    expect(mapCapturePreviewRoi({ x: NaN, y: 0, width: 20, height: 20 }, { width: 320, height: 240 }, video)).toBeNull();
    expect(mapCapturePreviewRoi({ x: 400, y: 0, width: 20, height: 20 }, { width: 320, height: 240 }, video)).toBeNull();
  });

  it('al detenerse deja una silueta diminuta sin mostrar imagen ni valores anteriores', () => {
    const state = makeState();
    state.props = { isMonitoring: false } as PpgRenderState['props'];
    let images = 0;
    let outlines = 0;
    let labels = 0;
    const ctx = new Proxy({
      drawImage: () => { images++; },
      stroke: () => { outlines++; },
      fillText: () => { labels++; },
    }, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => undefined }) as unknown as CanvasRenderingContext2D;
    const source = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
    drawPreviewWell3D(ctx, state, source);
    expect(images).toBe(0);
    expect(labels).toBe(0);
    expect(outlines).toBeGreaterThan(0);
    const idle = computeFloorPreviewGeometry(state, 0.14);
    const open = computeFloorPreviewGeometry(state, 0.97);
    expect(quadWidthNear(idle.quad)).toBeLessThan(quadWidthNear(open.quad) * 0.5);
  });

  describe('ventana previsualizadora operativa dentro del monitor', () => {
    function monitoringState(): PpgRenderState {
      const state = makeState();
      state.props = {
        isMonitoring: true,
        diagnostics: {
          acquisitionStage: 'READY',
          placementEvidence: {
            pressure: 'IDEAL', pressureScore: 0.5, seal: 0.7, alignment: 0.95,
            placement: 'CENTERED', readiness: 'READY', pulsatility: 0.8,
            centroid: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 },
            guidance: { action: 'HOLD' }, etiology: { cause: 'OPTIMAL' },
          },
          sqm: { fpsEffective: 30 },
        },
      } as unknown as PpgRenderState['props'];
      state.now = 1600;
      state.sweepPulse = 0.4;
      return state;
    }

    interface DrawCall {
      sx: number; sy: number; sw: number; sh: number;
      dx: number; dy: number; dw: number; dh: number; alpha: number;
    }
    interface TextCall { text: string; x: number; y: number }
    interface ColorStop { offset: number; color: string }

    function recordingContext(): {
      ctx: CanvasRenderingContext2D;
      draws: DrawCall[];
      texts: TextCall[];
      gradients: number;
      solidFills: number;
      solidColors: string[];
      areaFills: number;
      stops: ColorStop[][];
    } {
      const draws: DrawCall[] = [];
      const texts: TextCall[] = [];
      const stops: ColorStop[][] = [];
      let gradients = 0;
      let solidFills = 0;
      const solidColors: string[] = [];
      let areaFills = 0;
      let currentAlpha = 1;
      const recordGradient = () => {
        gradients++;
        const group: ColorStop[] = [];
        stops.push(group);
        return { addColorStop: (offset: number, color: string) => { group.push({ offset, color }); } };
      };
      const ctx = {
        get globalAlpha() { return currentAlpha; },
        set globalAlpha(v: number) { currentAlpha = v; },
        fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
        shadowColor: '', shadowBlur: 0, lineCap: '', lineJoin: '', lineDashOffset: 0,
        save() { /* noop */ }, restore() { /* noop */ }, beginPath() { /* noop */ },
        closePath() { /* noop */ }, clip() { /* noop */ },
        fill() { solidFills++; solidColors.push(this.fillStyle); },
        stroke() { /* noop */ }, fillRect() { areaFills++; }, strokeRect() { /* noop */ },
        rect() { /* noop */ }, moveTo() { /* noop */ }, lineTo() { /* noop */ },
        arc() { /* noop */ }, ellipse() { /* noop */ }, setLineDash() { /* noop */ },
        translate() { /* noop */ }, rotate() { /* noop */ },
        measureText: (v: string) => ({ width: v.length * 6 }),
        createLinearGradient: () => recordGradient(),
        createRadialGradient: () => recordGradient(),
        fillText: (text: string, x: number, y: number) => { texts.push({ text, x, y }); },
        drawImage: (
          _s: unknown, sx: number, sy: number, sw: number, sh: number,
          dx: number, dy: number, dw: number, dh: number,
        ) => { areaFills++; draws.push({ sx, sy, sw, sh, dx, dy, dw, dh, alpha: currentAlpha }); },
      };
      return {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        draws,
        texts,
        solidColors,
        get gradients() { return gradients; },
        get solidFills() { return solidFills; },
        get areaFills() { return areaFills; },
        get stops() { return stops; },
      };
    }

    const source = () => ({ readyState: 4, videoWidth: 1920, videoHeight: 1080 }) as HTMLVideoElement;

    it.each([
      { reducedMotion: false, now: 0, color: 'rgba(22, 36, 52, 0.180)' },
      { reducedMotion: false, now: 200 * Math.PI, color: 'rgba(22, 36, 52, 0.260)' },
      { reducedMotion: true, now: 200 * Math.PI, color: 'rgba(22, 36, 52, 0.25)' },
    ])('dibuja el visor activo sin vídeo ($reducedMotion, $now)', ({ reducedMotion, now, color }) => {
      const { ctx, draws, solidColors } = recordingContext();
      drawPreviewWell3D(ctx, { ...monitoringState(), reducedMotion, now }, null);
      expect(draws).toHaveLength(0);
      expect(solidColors).toContain(color);
    });

    it('dibuja el cuadro completo, sin recorte, con transparencia y pocas franjas', () => {
      const { ctx, draws } = recordingContext();
      drawPreviewWell3D(ctx, monitoringState(), source(), undefined, { alpha: 1, expansion: 1 });
      expect(draws.length).toBeGreaterThan(0);
      expect(draws.length).toBeLessThanOrEqual(48);
      for (const d of draws) {
        expect(d.sx).toBe(0);
        // En navegador se usa una copia acotada; jsdom no implementa canvas y
        // por eso recae de forma segura en el vídeo original.
        expect([480, 1920]).toContain(d.sw);
        expect(d.sh).toBeGreaterThan(0);
        expect(d.sh).toBeLessThanOrEqual(d.sw === 480 ? 270 : 1080);
        expect(d.alpha).toBeGreaterThan(0);
        expect(d.alpha).toBeLessThanOrEqual(0.5);
      }
    });

    it('pinta el texto DESPUÉS de la onda: el pozo no dibuja texto y la guía no tiene carteles', () => {
      const state = monitoringState();
      const anim = { alpha: 1, expansion: 1 };
      // La escena se construye UNA vez y la comparten pozo y texto (mismo frame).
      const scene = buildPreviewWellScene(state, source(), anim);
      const well = recordingContext();
      const scrim = recordingContext();
      drawPreviewWell3D(well.ctx, state, source(), undefined, anim, scene);
      expect(well.texts).toHaveLength(0);
      drawPreviewWellText(scrim.ctx, scene);
      const texts = scrim.texts;
      expect(texts.length).toBeGreaterThanOrEqual(2);
      for (const t of texts) {
        expect(t.text).not.toMatch(/DESLIZAR|RETROCEDER|AVANZAR|EJE FIJADO|CENTRAR YEMA/);
      }
      const geo = computeFloorPreviewGeometry(state, 1);
      const xs = [geo.quad.nearLeft.x, geo.quad.nearRight.x, geo.quad.farLeft.x, geo.quad.farRight.x];
      for (const t of texts) {
        expect(t.x).toBeGreaterThan(Math.min(...xs));
        expect(t.x).toBeLessThan(Math.max(...xs));
        expect(t.y).toBeGreaterThan(geo.farY);
        expect(t.y).toBeLessThan(geo.nearY);
      }
    });

    it('la pasada de texto no extiende ningún degradado sobre la onda', () => {
      const state = monitoringState();
      const scene = buildPreviewWellScene(state, source(), { alpha: 1, expansion: 1 });
      const well = recordingContext();
      drawPreviewWell3D(well.ctx, state, source(), undefined, { alpha: 1, expansion: 1 }, scene);
      expect(well.gradients).toBeGreaterThan(0); // cristal / transiluminación / viñeta / zócalo

      const text = recordingContext();
      drawPreviewWellText(text.ctx, scene);
      expect(text.texts.length).toBeGreaterThanOrEqual(2);
      // El relleno oscuro quedó en la pasada del pozo (debajo de la onda): repintar
      // texto no puede volver a teñir la cresta con una franja semiopaca.
      expect(text.gradients).toBe(0);
      // Ni degradados ni rellenos de área: sólo glifos y el punto de estado (2.2 px).
      expect(text.areaFills).toBe(0);
      expect(text.solidFills).toBeLessThanOrEqual(1);
    });

    it('pozo y texto consumen la misma escena canónica sin recalcularla', () => {
      const state = monitoringState();
      const anim = { alpha: 1, expansion: 1 };
      const scene = buildPreviewWellScene(state, source(), anim);
      const well = recordingContext();
      const text = recordingContext();
      drawPreviewWell3D(well.ctx, state, source(), undefined, anim, scene);
      drawPreviewWellText(text.ctx, scene);
      expect(text.texts[0].text).toBe(scene.view.instruction);
      expect(text.texts[1].text).toBe(scene.view.detail);

      // Si el texto recalculara la escena con un expansion distinto, anclas
      // distintas: se comprueba que obedece a la escena que recibió.
      const partial = buildPreviewWellScene(state, source(), { alpha: 1, expansion: 0.6 });
      const partialText = recordingContext();
      drawPreviewWellText(partialText.ctx, partial);
      expect(partialText.texts[0].text).toBe(text.texts[0].text);
      expect(partialText.texts[0].y).not.toBe(text.texts[0].y);
      expect(partial.geo.quad.nearLeft.y).not.toBe(scene.geo.quad.nearLeft.y);
    });

    it('frameAlpha atenúa paredes y bisel en el estado compacto y los libera al abrirse', () => {
      const state = monitoringState();
      const wallPrefixes = ['9, 15, 20', '4, 7, 10', '7, 12, 16', '3, 6, 9', '11, 18, 23'];
      const alphaOf = (color: string): number => {
        const m = color.match(/rgba\([^)]*,\s*([\d.]+)\)/);
        return m ? Number(m[1]) : 1;
      };
      const wallAlphas = (expansion: number): number[] => {
        const anim = { alpha: 1, expansion };
        const ctx = recordingContext();
        drawPreviewWell3D(ctx.ctx, state, source(), undefined, anim, buildPreviewWellScene(state, source(), anim));
        return ctx.stops.flat()
          .filter(stop => wallPrefixes.some(prefix => stop.color.startsWith(`rgba(${prefix}`)))
          .map(stop => alphaOf(stop.color));
      };
      const small = wallAlphas(0.16);
      const big = wallAlphas(1);
      expect(small.length).toBeGreaterThan(0);
      expect(Math.max(...small)).toBeLessThanOrEqual(0.30);
      expect(Math.max(...big)).toBeGreaterThanOrEqual(0.90);
      expect(Math.max(...big)).toBeGreaterThan(Math.max(...small) * 3);
    });

    it('el monitor pinta pozo → GRILLA → onda → texto: el dedo queda detrás del papel', () => {
      const source = readFileSync(
        resolve(process.cwd(), 'src/components/PPGSignalMeter.tsx'),
        'utf8',
      );
      const backdrop = source.indexOf('drawGrid3DBackdrop(ctx, renderState)');
      const well = source.indexOf('drawPreviewWell3D(ctx');
      const grid = source.indexOf('drawGrid3DLines(ctx, renderState)');
      const wave = source.indexOf('drawSignal(ctx, renderState)');
      const text = source.indexOf('drawPreviewWellText(ctx, wellScene)');
      const hud = source.indexOf('drawMetricsBar(ctx, renderState)');
      expect(backdrop).toBeGreaterThan(-1);
      expect(well).toBeGreaterThan(backdrop);
      // La grilla se pinta DESPUÉS del pozo: ilusión de imagen desde el dorso.
      expect(grid).toBeGreaterThan(well);
      // El HUD va tras la grilla pero ANTES de la onda: ninguna tarjeta opaca
      // puede tapar la cresta (requisito explícito del usuario).
      expect(hud).toBeGreaterThan(grid);
      expect(wave).toBeGreaterThan(hud);
      expect(text).toBeGreaterThan(wave);
      expect(source).not.toContain('drawPreviewWellScrim');
    });

    it('arranca chiquita y se adelanta sobre la grilla al confirmar contacto', () => {
      const state = monitoringState();
      const small = recordingContext();
      const big = recordingContext();
      drawPreviewWell3D(small.ctx, state, source(), undefined, { alpha: 1, expansion: 0.16 });
      drawPreviewWell3D(big.ctx, state, source(), undefined, { alpha: 1, expansion: 1 });
      const maxWidth = (calls: DrawCall[]) => Math.max(...calls.map((d) => d.dw));
      expect(small.draws.length).toBeGreaterThan(0);
      expect(maxWidth(small.draws)).toBeLessThan(maxWidth(big.draws) * 0.5);
    });

    it('usa coordenadas enteras y bandas disjuntas sin sobreexposición en costuras', () => {
      const { ctx, draws } = recordingContext();
      drawPreviewWell3D(ctx, monitoringState(), source(), undefined, { alpha: 1, expansion: 1 });
      expect(draws.length).toBeGreaterThan(0);
      for (const d of draws) {
        expect(Number.isInteger(d.dx)).toBe(true);
        expect(Number.isInteger(d.dy)).toBe(true);
        expect(Number.isInteger(d.dw)).toBe(true);
        expect(Number.isInteger(d.dh)).toBe(true);
        expect(d.dh).toBeGreaterThanOrEqual(1);
      }
      for (let i = 1; i < draws.length; i++) expect(draws[i].dy).toBe(draws[i - 1].dy + draws[i - 1].dh);
    });

    it('al abrir con GUIDE_FLOOR (sin contacto aún), la ventana permite leer la instrucción y muestra el encuadre completo', () => {
      const state = monitoringState();
      state.props.diagnostics = {
        acquisitionStage: 'SEARCHING',
        placementEvidence: {
          pressure: 'NONE', pressureScore: 0.5, seal: 0.01, alignment: 0,
          placement: 'NO_FINGER', readiness: 'NO_CONTACT', pulsatility: 0,
          centroid: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 },
          guidance: { action: 'REPOSITION' }, etiology: { cause: 'NO_CONTACT' },
        },
      } as unknown as PpgRenderState['props'];
      const anim = { alpha: 1, expansion: 0.78, morph: 0 };
      const scene = buildPreviewWellScene(state, source(), anim);
      expect(scene.geo.quad.nearRight.x - scene.geo.quad.nearLeft.x).toBeGreaterThan(160);
      const text = recordingContext();
      drawPreviewWellText(text.ctx, scene);
      expect(text.texts.length).toBeGreaterThanOrEqual(2);
      expect(text.texts[0].text).toBe('Apoyá el dedo');
    });

    it('mantiene la diana fija aunque la ROI adaptativa siga al dedo', () => {
      const state = monitoringState();
      state.props.diagnostics = {
        acquisitionStage: 'STABILIZING',
        frameSize: { width: 1000, height: 1000 },
        // Esta ROI representa una región observada desplazada; no es una
        // referencia válida para mover la diana del usuario.
        roi: { x: 720, y: 180, width: 180, height: 180 },
        placementEvidence: {
          pressure: 'IDEAL', pressureScore: 0.5, seal: 0.7, alignment: 0.4,
          placement: 'EDGE', readiness: 'ALIGNING', pulsatility: 0.5,
          centroid: { x: 0.72, y: 0.18 }, offset: { x: -0.22, y: 0.32 },
          guidance: { action: 'REPOSITION' }, etiology: { cause: 'MISALIGNED' },
        },
      } as unknown as PpgRenderState['props'];
      const scene = buildPreviewWellScene(state, source(), { alpha: 1, expansion: 0.78 });
      expect(scene.view.target).toEqual({ u: 0.5, v: 0.5 });
      expect(scene.view.ghost).toEqual({ u: 0.72, v: 0.18 });
      // Con sellado y pulsatilidad suficientes no se persigue la diana.
      expect(scene.view.correction).toEqual({ u: 0, v: 0 });
      expect(scene.view.phase).toBe('SETTLING');
      state.props.diagnostics!.placementEvidence!.seal = 0.28;
      const partial = buildPreviewWellScene(state, source(), { alpha: 1, expansion: 0.78 });
      expect(partial.view.correction).toEqual({ u: -0.22, v: 0.32 });
      expect(partial.view.phase).toBe('ALIGN');
    });

    it('muestra la espera de cámara antes de recibir vídeo, salvo si la fila de estado ya es visible', () => {
      const state = monitoringState();
      const anim = { alpha: 1, expansion: 0.14 };
      state.props.diagnostics = { opticalSignalVerified: true };
      const pending = buildPreviewWellScene(state, null, anim);
      const mobile = recordingContext();
      drawPreviewWellText(mobile.ctx, pending);
      expect(pending.isOptimal).toBe(false);
      expect(mobile.texts.map(({ text }) => text)).toEqual(['Esperando cámara…']);

      state.layout.feedback = { x: 30, y: 116, w: 500, h: 36 };
      const desktop = recordingContext();
      drawPreviewWellText(desktop.ctx, buildPreviewWellScene(state, null, anim));
      expect(desktop.texts).toHaveLength(0);

      const afterVideo = recordingContext();
      drawPreviewWellText(afterVideo.ctx, buildPreviewWellScene(state, source(), anim));
      expect(afterVideo.texts).toHaveLength(0);
    });
  });

  describe('morfología anatómica del dedo y proyección 3D', () => {
    it('sigue el perfil biomecánico de la yema: ápice redondeado, pulpejo ancho y fuste suave', () => {
      // En el ápice distal (v=0), el semiancho converge a cero
      expect(fingerAnatomicalHalfWidth(0)).toBeCloseTo(0, 4);

      // Cúpula apical crece de forma monótona y suave
      const w01 = fingerAnatomicalHalfWidth(0.1);
      const w02 = fingerAnatomicalHalfWidth(0.2);
      expect(w01).toBeGreaterThan(0.2);
      expect(w02).toBeGreaterThan(w01);

      // La anchura máxima se encuentra en el pulpejo (v ~ 0.35 - 0.45, zona de la huella dactilar)
      const wPulp = fingerAnatomicalHalfWidth(0.4);
      expect(wPulp).toBeGreaterThan(w02);
      expect(wPulp).toBeGreaterThan(0.45);

      // El fuste digital proximal (v=0.8 - 1.0) se estrecha suavemente hacia la falange
      const wBase = fingerAnatomicalHalfWidth(1.0);
      expect(wBase).toBeLessThan(wPulp);
      expect(wBase).toBeGreaterThan(0.35);
    });

    it('traza un camino cerrado continuo proyectado sobre el piso 3D', () => {
      const state = makeState();
      const proj = makeProjector(state);
      const points: { x: number; y: number }[] = [];
      let closed = false;

      const ctx = {
        beginPath: () => undefined,
        moveTo: (x: number, y: number) => points.push({ x, y }),
        lineTo: (x: number, y: number) => points.push({ x, y }),
        closePath: () => { closed = true; },
      } as unknown as CanvasRenderingContext2D;

      traceAnatomicalFingerPath(ctx, proj, 120, proj.zNear + 0.5, proj.zFar);

      expect(closed).toBe(true);
      expect(points.length).toBeGreaterThan(40);
      for (const pt of points) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
        // Debe permanecer dentro del área del monitor
        expect(pt.x).toBeGreaterThan(PLOT.x - 20);
        expect(pt.x).toBeLessThan(PLOT.x + PLOT.w + 20);
        expect(pt.y).toBeGreaterThanOrEqual(PLOT.y);
      }
    });

    it('la cresta gana contraste con la presencia del pozo sin alterar su trayectoria', () => {
      const state = makeState();
      state.traceRevealed = true;
      state.showAnnotations = false;
      const coords = Array.from({ length: 40 }, (_, i) => ({
        x: PLOT.x + i * (PLOT.w / 39),
        y: PLOT.y + PLOT.h * 0.45 - 36 * Math.sin(i / 3),
        isArr: false,
        val: 0.5 + Math.sin(i / 3),
      }));
      const geom = { waveBaseY: PLOT.y + PLOT.h * 0.45, waveH: 80, midValue: 0.5 };

      const capture = (presence: number) => {
        const strokes: { color: string; width: number }[] = [];
        const path: { x: number; y: number }[] = [];
        const target: Record<string, unknown> = {
          strokeStyle: '', lineWidth: 0, fillStyle: '', font: '', textAlign: '',
          shadowColor: '', shadowBlur: 0,
          moveTo(x: number, y: number) { path.push({ x, y }); },
          lineTo(x: number, y: number) { path.push({ x, y }); },
          stroke() { strokes.push({ color: String(target.strokeStyle), width: Number(target.lineWidth) }); },
        };
        const ctx = new Proxy(target, {
          get(t, p) {
            if (p in t) return t[p as string];
            if (p === 'createLinearGradient' || p === 'createRadialGradient') {
              return () => ({ addColorStop: () => undefined });
            }
            return () => undefined;
          },
          set(t, p, v) { t[p as string] = v; return true; },
        }) as unknown as CanvasRenderingContext2D;
        drawWaveRibbon3D(ctx, { ...state, wellPresence: presence }, coords, geom, true, 0, coords.length);
        return { strokes, path };
      };

      const quiet = capture(0);
      const covered = capture(1);
      const darkWidth = (s: { color: string; width: number }[]) =>
        Math.max(...s.filter(x => x.color.includes('rgba(3, 5, 4')).map(x => x.width));
      expect(darkWidth(quiet.strokes)).toBeGreaterThan(0);
      expect(darkWidth(covered.strokes)).toBeGreaterThan(darkWidth(quiet.strokes) * 1.8);
      // El núcleo de la onda conserva su color y grosor: sólo cambia el contraste.
      const core = (s: { color: string; width: number }[]) =>
        s.find(x => x.color === 'rgb(178, 240, 202)');
      expect(core(quiet.strokes)?.width).toBe(2.2);
      expect(core(covered.strokes)?.width).toBe(2.2);
      // La trayectoria SÍ se comprueba: idéntica con y sin pozo.
      expect(quiet.path.length).toBeGreaterThan(40);
      expect(covered.path).toEqual(quiet.path);
    });

    it('reutiliza la silueta cacheada por geometría con LRU acotado (MDN Path2D)', () => {
      class FakePath2D {
        readonly commands: string[] = [];
        moveTo(x: number, y: number) { this.commands.push(`M${x},${y}`); }
        lineTo(x: number, y: number) { this.commands.push(`L${x},${y}`); }
        closePath() { this.commands.push('Z'); }
      }
      const g = globalThis as unknown as { Path2D?: unknown };
      const original = g.Path2D;
      g.Path2D = FakePath2D;
      try {
        const proj = makeProjector(makeState());
        const zn = proj.zNear + 0.5;
        const first = anatomicalFingerPath(proj, 200, zn, proj.zFar);
        expect(first).toBeInstanceOf(FakePath2D);
        expect((first as unknown as FakePath2D).commands.length).toBeGreaterThan(80);
        // Misma geometría → MISMA instancia (retain and replay).
        expect(anatomicalFingerPath(proj, 200, zn, proj.zFar)).toBe(first);

        // Cuatro geometrías distintas caben; la quinta expulsa la más antigua.
        const path210 = anatomicalFingerPath(proj, 210, zn, proj.zFar);
        anatomicalFingerPath(proj, 220, zn, proj.zFar);
        anatomicalFingerPath(proj, 230, zn, proj.zFar);
        // Re-pedir 200 la vuelve la más reciente (LRU).
        expect(anatomicalFingerPath(proj, 200, zn, proj.zFar)).toBe(first);
        anatomicalFingerPath(proj, 240, zn, proj.zFar); // expulsa a 210
        expect(anatomicalFingerPath(proj, 210, zn, proj.zFar)).not.toBe(path210);
      } finally {
        if (original === undefined) delete g.Path2D;
        else g.Path2D = original;
      }
    });

  });

  describe('perfil medido — la ventana adopta el contorno real del dedo', () => {
    function silhouette(
      left: number[],
      right: number[],
      vTop: number,
      vBottom: number,
    ): FingerSilhouette {
      return {
        left: new Float32Array(left),
        right: new Float32Array(right),
        size: left.length,
        vTop,
        vBottom,
        coverage: 0.4,
        confidence: 0.9,
        exact: true,
        uLeft: Math.min(...left),
        uRight: Math.max(...right),
        revision: 1,
      };
    }

    it('muestrea los bordes y la extensión de la silueta medida', () => {
      // 5 filas que representan el encuadre v=0, .25, .5, .75, 1: fuera del
      // tejido (v=0 y v=1) el borde colapsa al centro, como manda el tracker.
      const p = silhouetteFingerProfile(
        silhouette(
          [0.5, 0.2, 0.3, 0.4, 0.5],
          [0.5, 0.8, 0.7, 0.6, 0.5],
          0.25,
          0.75,
        ),
      );
      expect(p.vTop).toBeCloseTo(0.25, 6);
      expect(p.vBottom).toBeCloseTo(0.75, 6);
      expect(p.leftAt(0.25)).toBeCloseTo(0.2, 5);
      expect(p.leftAt(0.5)).toBeCloseTo(0.3, 5);
      expect(p.leftAt(0.75)).toBeCloseTo(0.4, 5);
      expect(p.rightAt(0.25)).toBeCloseTo(0.8, 5);
      expect(p.rightAt(0.5)).toBeCloseTo(0.7, 5);
      expect(p.rightAt(0.75)).toBeCloseTo(0.6, 5);
      // Fuera de la extensión el perfil colapsa al centro (no inventa anchura).
      expect(p.leftAt(0.0)).toBeCloseTo(p.rightAt(0.0), 6);
    });

    it('mezcla sin saltos el perfil anatómico con el medido', () => {
      const a = anatomicalFingerProfile();
      const b = silhouetteFingerProfile(
        silhouette(
          [0.5, 0.2, 0.3, 0.4, 0.5],
          [0.5, 0.8, 0.7, 0.6, 0.5],
          0.25,
          0.75,
        ),
      );
      expect(blendFingerProfiles(a, b, 0)).toBe(a);
      expect(blendFingerProfiles(a, b, 1)).toBe(b);

      const m = blendFingerProfiles(a, b, 0.5);
      expect(m.vTop).toBeCloseTo(0.125, 6);
      expect(m.vBottom).toBeCloseTo(0.875, 6);
      const v = 0.5;
      expect(m.leftAt(v)).toBeCloseTo((a.leftAt(v) + b.leftAt(v)) / 2, 6);
      expect(m.rightAt(v)).toBeCloseTo((a.rightAt(v) + b.rightAt(v)) / 2, 6);
    });

    it('la escena adopta el contorno medido cuando morph=1', () => {
      const state = makeState();
      state.props = {
        isMonitoring: true,
        diagnostics: { acquisitionStage: 'READY' },
      } as unknown as PpgRenderState['props'];
      const s = silhouette(
        [0.5, 0.2, 0.3, 0.4, 0.5],
        [0.5, 0.8, 0.7, 0.6, 0.5],
        0.25,
        0.75,
      );
      const scene = buildPreviewWellScene(state, null, {
        alpha: 1,
        expansion: 1,
        morph: 1,
        silhouette: s,
      });
      expect(scene.morph).toBe(1);
      expect(scene.profile.vTop).toBeCloseTo(0.25, 6);
      expect(scene.profile.vBottom).toBeCloseTo(0.75, 6);
      // Sin silueta (o morph=0) la escena conserva el perfil anatómico de reserva.
      const fallback = buildPreviewWellScene(state, null, {
        alpha: 1,
        expansion: 1,
        morph: 0,
        silhouette: s,
      });
      expect(fallback.profile.vTop).toBeCloseTo(0, 6);
      expect(fallback.profile.vBottom).toBeCloseTo(1, 6);
      const partial = buildPreviewWellScene(state, null, { alpha: 1, expansion: 1, morph: 0.4, silhouette: s });
      expect(partial.profile.vTop).toBeCloseTo(0.25, 6);
      expect(partial.profile.vBottom).toBeCloseTo(0.75, 6);
    });

    it('silhouetteCentroid devuelve el centro del tejido ponderado por anchura', () => {
      // Simétrico: centro exacto del encuadre.
      const centered = silhouetteCentroid(
        silhouette(
          [0.5, 0.3, 0.3, 0.3, 0.5],
          [0.5, 0.7, 0.7, 0.7, 0.5],
          0.25,
          0.75,
        ),
      );
      expect(centered).not.toBeNull();
      expect(centered!.u).toBeCloseTo(0.5, 5);
      expect(centered!.v).toBeCloseTo(0.5, 5);

      // Desplazado a la izquierda: el centroide acompaña al contorno.
      const left = silhouetteCentroid(
        silhouette(
          [0.5, 0.1, 0.1, 0.1, 0.5],
          [0.5, 0.5, 0.5, 0.5, 0.5],
          0.25,
          0.75,
        ),
      );
      expect(left).not.toBeNull();
      expect(left!.u).toBeCloseTo(0.3, 5);
      expect(left!.v).toBeCloseTo(0.5, 5);
    });

    it('silhouetteCentroid rechaza siluetas no fiables y conserva las retenidas', () => {
      const base = silhouette(
        [0.5, 0.3, 0.3, 0.3, 0.5],
        [0.5, 0.7, 0.7, 0.7, 0.5],
        0.25,
        0.75,
      );
      // Sin confianza ni marca exact: no hay ancla fiable.
      expect(silhouetteCentroid({ ...base, exact: false, confidence: 0.1 })).toBeNull();
      // Retenida tras sellar la lente: sigue siendo la última posición real.
      const kept = silhouetteCentroid({ ...base, exact: false, retained: true });
      expect(kept).not.toBeNull();
      expect(kept!.u).toBeCloseTo(0.5, 5);
      // Sin tejido (bordes colapsados al centro) no hay centroide.
      const empty = silhouette(
        [0.5, 0.5, 0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5, 0.5, 0.5],
        0,
        1,
      );
      expect(silhouetteCentroid(empty)).toBeNull();
      expect(silhouetteCentroid(null)).toBeNull();
    });
  });

  describe('respuesta óptica anatómica impulsada por señal medida', () => {
    const video = () => ({
      readyState: 4, videoWidth: 1920, videoHeight: 1080,
    }) as HTMLVideoElement;

    function readyState(): PpgRenderState {
      const state = makeState();
      state.props = {
        isMonitoring: true, isFingerDetected: true, quality: 90,
        diagnostics: {
          opticalSignalVerified: true,
          acquisitionStage: 'READY',
          placementEvidence: {
            pressure: 'IDEAL', pressureScore: 0.5, seal: 0.8, alignment: 0.95,
            placement: 'CENTERED', readiness: 'READY', pulsatility: 0.8,
            centroid: { x: 0.5, y: 0.5 }, offset: { x: 0, y: 0 },
            guidance: { action: 'HOLD' }, etiology: { cause: 'OPTIMAL' },
          },
        },
      } as unknown as PpgRenderState['props'];
      state.signalStrength = 0.8;
      state.now = 1000;
      state.reducedMotion = false;
      return state;
    }

    it('mantiene en reposo la ventana y sólo se expande con evidencia del dedo', () => {
      const silhouette = {
        left: new Float32Array([0.5, 0.20, 0.22, 0.50]),
        right: new Float32Array([0.5, 0.80, 0.78, 0.50]),
        size: 4, vTop: 0.1, vBottom: 0.9, coverage: 0.85,
        confidence: 0.9, exact: true, retained: false,
        uLeft: 0.20, uRight: 0.80, revision: 1,
      } as FingerSilhouette;
      const idle = previewAdaptiveExpansion(false, silhouette, 1, 100, true);
      const weak = previewAdaptiveExpansion(true, { ...silhouette, coverage: 0.25 }, 0.1, 20, false);
      const stable = previewAdaptiveExpansion(true, silhouette, 0.9, 95, true);
      expect(idle).toBe(0.14);
      expect(weak).toBeGreaterThan(idle);
      expect(stable).toBeGreaterThan(weak);
      expect(stable).toBeLessThanOrEqual(0.97);
      const uncertain = previewAdaptiveExpansion(true, null, 1, 100, true);
      expect(uncertain).toBeLessThanOrEqual(0.62);
    });

    it('una huella inclinada y pequeña abre el visor con señal fiable y mantiene su orientación', () => {
      const tip = {
        left: new Float32Array([0.5, 0.12, 0.28, 0.40, 0.5]),
        right: new Float32Array([0.5, 0.42, 0.58, 0.70, 0.5]),
        size: 5, vTop: 0.25, vBottom: 0.75,
        coverage: 0.10, confidence: 0.9, exact: true, retained: false,
        uLeft: 0.12, uRight: 0.70, revision: 17,
      } as FingerSilhouette;
      const visual = silhouetteFingerProfile(tip);
      const centerTop = (visual.leftAt(0.25) + visual.rightAt(0.25)) / 2;
      const centerBottom = (visual.leftAt(0.75) + visual.rightAt(0.75)) / 2;
      expect(centerBottom).toBeGreaterThan(centerTop + 0.2);

      const open = previewAdaptiveExpansion(true, tip, 0.9, 94, true);
      const noSignal = previewAdaptiveExpansion(true, tip, 0.1, 15, false);
      expect(open).toBeGreaterThan(0.7);
      expect(open).toBeGreaterThan(noSignal);
      expect(open).toBeLessThanOrEqual(0.97);
      // La expansión no altera las coordenadas del borde obtenido por la cámara.
      const state = makeState();
      state.props = { isMonitoring: true } as PpgRenderState['props'];
      const scene = buildPreviewWellScene(state, null, {
        alpha: 1, expansion: open, morph: 1, silhouette: tip,
      });
      expect(scene.profile.leftAt(0.25)).toBeCloseTo(0.12, 5);
      expect(scene.profile.rightAt(0.75)).toBeCloseTo(0.70, 5);
    });

    it('cada impulso usa un latido recibido, calidad y fuerza periférica reales', () => {
      expect(previewBeatEnvelope(1000, -Infinity)).toBe(0);
      expect(previewBeatEnvelope(999, 1000)).toBe(0);
      expect(previewBeatEnvelope(1000, 1000)).toBe(1);
      expect(previewBeatEnvelope(1115, 1000)).toBeCloseTo(0.25);
      expect(previewBeatEnvelope(1230, 1000)).toBe(0);
      expect(previewOpticalImpulse(1, 0.8, 90, false, false)).toBe(0);
      expect(previewOpticalImpulse(0, 0.8, 90, true, false)).toBe(0);
      expect(previewOpticalImpulse(1, 0, 90, true, false)).toBe(0);
      expect(previewOpticalImpulse(1, 0.8, 90, true, true)).toBe(0);
      expect(previewOpticalImpulse(1, 0.8, 90, true, false))
        .toBeGreaterThan(previewOpticalImpulse(1, 0.5, 10, true, false));
    });

    it('la silueta no cambia al iluminarse y no queda ninguna figura de corazón', () => {
      const state = readyState();
      const idle = buildPreviewWellScene(state, video(), { alpha: 1, expansion: 0.85, beatPulse: 0 });
      const active = buildPreviewWellScene(state, video(), { alpha: 1, expansion: 0.85, beatPulse: 1 });
      expect(idle.beatPulse).toBe(0);
      expect(active.beatPulse).toBeCloseTo(0.8 * (0.45 + 0.55 * 0.9), 5);
      expect(active.beatProgress).toBe(0);
      expect(active.geo.quad).toEqual(idle.geo.quad);
      expect(active.profile).toBe(idle.profile);
      expect('heartPolygon' in active).toBe(false);

      const tail = buildPreviewWellScene(state, video(), { alpha: 1, expansion: 0.85, beatPulse: 0.25 });
      expect(tail.beatProgress).toBeCloseTo(0.5, 6);
      expect(tail.beatPulse).toBeLessThan(active.beatPulse);

      state.reducedMotion = true;
      const still = buildPreviewWellScene(state, video(), { alpha: 1, expansion: 0.85, beatPulse: 1 });
      expect(still.beatPulse).toBe(0);
      state.reducedMotion = false;

      const noVideo = buildPreviewWellScene(state, null, { alpha: 1, expansion: 0.85, beatPulse: 1 });
      expect(noVideo.beatPulse).toBe(0);
    });

    it('renderiza el núcleo del impulso sólo durante un evento de pulso válido', () => {
      const state = readyState();
      const renderPulse = (envelope: number) => {
        const strokes: string[] = [];
        const target = {
          strokeStyle: '', lineWidth: 0, globalAlpha: 1, lineDashOffset: 0,
          stroke() { strokes.push(String(target.strokeStyle)); },
          createLinearGradient: () => ({ addColorStop: () => undefined }),
          createRadialGradient: () => ({ addColorStop: () => undefined }),
        };
        const ctx = new Proxy(target, {
          get(v, key) {
            return key in v ? v[key as keyof typeof v] : () => undefined;
          },
        }) as unknown as CanvasRenderingContext2D;
        const anim = { alpha: 1, expansion: 0.85, beatPulse: envelope };
        const scene = buildPreviewWellScene(state, video(), anim);
        drawPreviewWell3D(ctx, state, video(), undefined, anim, scene);
        return strokes.filter(color => color.includes('228, 247, 250'));
      };
      expect(renderPulse(0)).toHaveLength(0);
      expect(renderPulse(1)).toHaveLength(1);
    });
  });
});


describe('teselación registrada con perspectiva', () => {
  it.each([0.16, 0.78, 1])('cada banda usa su centro real a escala %s', expansion => {
    const geo = computeFloorPreviewGeometry(makeState(), expansion);
    const strips = computeWellVideoStrips(geo);
    expect(strips.length).toBeGreaterThan(0);
    expect(strips.length).toBeLessThanOrEqual(48);
    expect(strips[0].v0).toBeCloseTo(0, 6);
    expect(strips.at(-1)!.v1).toBeCloseTo(1, 6);
    for (const [i, strip] of strips.entries()) {
      const scale = (strip.y + strip.h * 0.5 - geo.proj.horizonY) / geo.proj.floorSpanY;
      expect(Math.abs(strip.x + strip.w * 0.5 - geo.proj.vpX)).toBeLessThanOrEqual(1);
      expect(Math.abs(strip.w - 2 * geo.quad.halfW * scale)).toBeLessThanOrEqual(2);
      if (i > 0) { expect(strip.y).toBe(strips[i-1].y + strips[i-1].h); expect(strip.v0).toBeCloseTo(strips[i-1].v1, 10); }
    }
  });
});
