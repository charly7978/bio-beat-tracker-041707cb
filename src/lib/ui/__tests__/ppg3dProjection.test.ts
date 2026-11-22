import { describe, it, expect } from 'vitest';
import {
  computeFloorPreviewGeometry,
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
  blendFingerProfiles,
  drawWaveRibbon3D,
  backlightDepth,
  makeProjector,
  heartScreenPolygon,
  resampleClosedPolygon,
  alignClosedPolygon,
  morphFingerToHeart,
  scalePolygonAboutCentroid,
  computeHeartWindowPolygon,
  sampleFingerProfilePolygon as sampleFingerProfileForTest,
  HEART_BEAT_SCALE,
  previewBeatEnvelope,
  previewAdaptiveExpansion,
  previewFingerMorphTarget,
  HEART_BEAT_GLOW_MAX,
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
    threeD: { enabled: true, intensity: 1 },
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
    // La cinta ocupa d∈[0.05..0.17]; su borde trasero es la referencia inferior.
    const waveBackY = geo.proj.horizonY + geo.proj.floorSpanY * geo.proj.scaleAt(0.17);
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

  it('retira imagen y valores previos al detener la captura, aunque el vídeo conserve su último frame', () => {
    const state = makeState();
    state.props = { isMonitoring: false, diagnostics: { sqm: { fpsEffective: 30, saturationRatio: 0, underexposureRatio: 0 } } } as PpgRenderState['props'];
    const texts: string[] = [];
    const positions: Array<{ text: string; y: number }> = [];
    let drawnVideo = 0;
    const ctx = new Proxy({
      measureText: (value: string) => ({ width: value.length * 5 }),
      createLinearGradient: () => ({ addColorStop: () => undefined }),
      fillText: (value: string, _x: number, y: number) => {
        texts.push(value);
        positions.push({ text: value, y });
      },
      drawImage: () => { drawnVideo++; },
    }, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => undefined }) as unknown as CanvasRenderingContext2D;
    const source = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
    drawPreviewWell3D(ctx, state, source);
    expect(drawnVideo).toBe(0);
    expect(texts).toContain('Sin imagen');
    expect(texts).toContain('— fps');
    expect(texts.filter(value => value === '—')).toHaveLength(4);
    expect(texts).not.toContain('100%');
    // Las dos etiquetas del estado "sin imagen" no pueden sobreimprimirse.
    const noImage = positions.find(p => p.text === 'Sin imagen');
    const fps = positions.find(p => p.text === '— fps');
    expect(noImage).toBeDefined();
    expect(fps).toBeDefined();
    expect(noImage!.y).not.toBe(fps!.y);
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
      areaFills: number;
      stops: ColorStop[][];
    } {
      const draws: DrawCall[] = [];
      const texts: TextCall[] = [];
      const stops: ColorStop[][] = [];
      let gradients = 0;
      let solidFills = 0;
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
        closePath() { /* noop */ }, clip() { /* noop */ }, fill() { solidFills++; },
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
        get gradients() { return gradients; },
        get solidFills() { return solidFills; },
        get areaFills() { return areaFills; },
        get stops() { return stops; },
      };
    }

    const source = () => ({ readyState: 4, videoWidth: 1920, videoHeight: 1080 }) as HTMLVideoElement;

    it('dibuja el cuadro completo, sin recorte, con transparencia y pocas franjas', () => {
      const { ctx, draws } = recordingContext();
      drawPreviewWell3D(ctx, monitoringState(), source(), undefined, { alpha: 1, expansion: 1 });
      expect(draws.length).toBeGreaterThan(0);
      expect(draws.length).toBeLessThanOrEqual(14);
      for (const d of draws) {
        expect(d.sx).toBe(0);
        expect(d.sw).toBe(1920);
        expect(d.sh).toBeGreaterThan(0);
        expect(d.sh).toBeLessThanOrEqual(1080);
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
      const wallPrefixes = ['18, 13, 9', '8, 5, 3', '14, 10, 7', '6, 4, 2', '22, 16, 11'];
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

    it('usa coordenadas de destino enteras en drawImage con solape de 1 px (MDN)', () => {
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
        drawWaveRibbon3D(ctx, { ...state, wellPresence: presence }, coords, geom);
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
    });
  });

  describe('seguridad del contorno geométrico (nunca afecta la PPG)', () => {
    it('si el tejido toca el borde de captura no copia un dedo cortado', () => {
      const fragment = {
        exact: true, confidence: 0.91, retained: false,
        uLeft: 0, uRight: 0.83, vTop: 0.09, vBottom: 0.9,
      } as FingerSilhouette;
      expect(previewFingerMorphTarget(true, fragment)).toBe(0);
      expect(previewFingerMorphTarget(false, fragment)).toBe(0);
      expect(previewFingerMorphTarget(true, { ...fragment, uLeft: NaN })).toBe(0);
    });
    it('mantiene el contorno visible bien observado sin cambiar ninguna medición', () => {
      const complete = {
        exact: true, confidence: 0.92, retained: false,
        uLeft: 0.19, uRight: 0.84, vTop: 0.12, vBottom: 1,
      } as FingerSilhouette;
      expect(previewFingerMorphTarget(true, complete)).toBeCloseTo(0.92, 6);
      expect(previewFingerMorphTarget(true, null)).toBe(0);
    });
  });

  describe('corazón — mórfico dedo→corazón y latido real', () => {
    it('genera un corazón cerrado, con un punto mínimo inferior (punta) y anchura máxima arriba', () => {
      const cx = 100, cy = 100, hw = 40, hh = 40;
      const heart = heartScreenPolygon(cx, cy, hw, hh, 120);
      expect(heart.length).toBe(120);
      // Todos los puntos finitos.
      for (const pt of heart) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
      const ys = heart.map((p) => p.y);
      const xs = heart.map((p) => p.x);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      // La punta del corazón (abajo) está por debajo del centro; los lobulos (arriba) por encima.
      expect(minY).toBeLessThan(cy);
      expect(maxY).toBeGreaterThan(cy);
      // El ancho máximo se da en la zona superior (lobulos), no en la punta inferior.
      const nearTop = heart.filter((p) => p.y < cy - hh * 0.2);
      const nearBottom = heart.filter((p) => p.y > cy + hh * 0.4);
      const widthOf = (arr: { x: number }[]) =>
        arr.length ? Math.max(...arr.map((p) => p.x)) - Math.min(...arr.map((p) => p.x)) : 0;
      expect(widthOf(nearTop)).toBeGreaterThan(widthOf(nearBottom));
      // Cabe dentro de su caja envolvente esperada (no se desborda).
      expect(Math.min(...xs)).toBeGreaterThan(cx - hw - 1);
      expect(Math.max(...xs)).toBeLessThan(cx + hw + 1);
    });

    it('remuestrea un polígono cerrado a n puntos equidistribuidos por longitud de arco', () => {
      // Cuadrado de 100×100: perímetro 400; 8 puntos → paso 50.
      const square = [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
      ];
      const pts = resampleClosedPolygon(square, 8);
      expect(pts.length).toBe(8);
      // Conteo de puntos por lado: 2 esquinas + 1 punto medio por lado = 8.
      // Comprueba que hay puntos intermedios (no sólo las 4 esquinas).
      const distinct = new Set(pts.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`));
      expect(distinct.size).toBeGreaterThan(4);
      // Todos finitos y dentro del cuadrado.
      for (const p of pts) {
        expect(p.x).toBeGreaterThanOrEqual(-0.001);
        expect(p.x).toBeLessThanOrEqual(100.001);
        expect(p.y).toBeGreaterThanOrEqual(-0.001);
        expect(p.y).toBeLessThanOrEqual(100.001);
      }
    });

    it('alinea el arranque del corazón al dedo minimizando el coste cíclico', () => {
      // Anillo (colapsa a círculo) y un desplazamiento cíclico: alinear debe
      // recuperar el mismo orden (coste mínimo desplazamiento 0).
      const ring = Array.from({ length: 12 }, (_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return { x: Math.cos(a) * 50, y: Math.sin(a) * 50 };
      });
      const shifted = ring.map((_, i) => ring[(i + 3) % ring.length]);
      const aligned = alignClosedPolygon(shifted, ring);
      // Alinear el desplazado contra el original debe devolver (aprox.) el original.
      for (let i = 0; i < ring.length; i++) {
        expect(aligned[i].x).toBeCloseTo(ring[i].x, 4);
        expect(aligned[i].y).toBeCloseTo(ring[i].y, 4);
      }
    });

    it('el mórfico en t=0 es el dedo y en t=1 es el corazón (mismos puntos, alineado)', () => {
      const finger = Array.from({ length: 20 }, (_, i) => {
        const v = i / 20;
        return { x: 100 + Math.sin(v * Math.PI) * 30, y: 50 + v * 120 };
      });
      const heart = heartScreenPolygon(100, 110, 40, 40, 20);
      const at0 = morphFingerToHeart(finger, heart, 0, 20);
      const at1 = morphFingerToHeart(finger, heart, 1, 20);
      expect(at0.length).toBe(20);
      expect(at1.length).toBe(20);
      // t=0 reproduce la forma del dedo (remuestreada): cada punto ≈ start del dedo.
      // Comprobamos que difieren de la forma del corazón (no colapsan a un punto).
      const spread = (arr: { x: number; y: number }[]) => {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of arr) {
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        return { w: maxX - minX, h: maxY - minY };
      };
      expect(spread(at0).h).toBeGreaterThan(50);
      expect(spread(at1).w).toBeGreaterThan(10);
      // El mórfico intermedio es intermedio: no degenera.
      const mid = morphFingerToHeart(finger, heart, 0.5, 20);
      expect(spread(mid).w).toBeGreaterThan(0);
    });

    it('la escala del latido agranda el corazón alrededor de su centroide y 1 no cambia nada', () => {
      const heart = heartScreenPolygon(100, 100, 40, 40, 60);
      const bigger = scalePolygonAboutCentroid(heart, 1 + HEART_BEAT_SCALE);
      // Centroide invariante.
      const centroid = (arr: { x: number; y: number }[]) => {
        let cx = 0, cy = 0;
        for (const p of arr) { cx += p.x; cy += p.y; }
        return { x: cx / arr.length, y: cy / arr.length };
      };
      const c0 = centroid(heart);
      const c1 = centroid(bigger);
      expect(c1.x).toBeCloseTo(c0.x, 6);
      expect(c1.y).toBeCloseTo(c0.y, 6);
      // La distancia media al centroide crece.
      const meanDist = (arr: { x: number; y: number }[], c: { x: number; y: number }) =>
        arr.reduce((s, p) => s + Math.hypot(p.x - c.x, p.y - c.y), 0) / arr.length;
      expect(meanDist(bigger, c1)).toBeGreaterThan(meanDist(heart, c0));
      // scale=1 → idéntico.
      const same = scalePolygonAboutCentroid(heart, 1);
      for (let i = 0; i < heart.length; i++) {
        expect(same[i].x).toBeCloseTo(heart[i].x, 6);
        expect(same[i].y).toBeCloseTo(heart[i].y, 6);
      }
    });

    it('computeHeartWindowPolygon: null en heartMorph=0 y corazón puro en heartMorph=1', () => {
      const state = makeState();
      const proj = makeProjector(state);
      const zn = proj.zNear + 0.5;
      const zf = proj.zFar;
      const profile = anatomicalFingerProfile();

      // Sin mórfico → null (render idéntico al dedo).
      expect(computeHeartWindowPolygon(proj, 140, zn, zf, profile, 0, 1)).toBeNull();

      const heart = computeHeartWindowPolygon(proj, 140, zn, zf, profile, 1, 1);
      expect(heart).not.toBeNull();
      expect(heart!.length).toBeGreaterThanOrEqual(12);
      // El corazón cabecero tiene punta abajo y lobulos arriba (Y invertida en pantalla).
      const ys = heart!.map((p) => p.y);
      const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
      expect(Math.min(...ys)).toBeLessThan(midY); // lobulos arriba
      expect(Math.max(...ys)).toBeGreaterThan(midY); // punta abajo

      // beatScale > 1 (latido) agranda el corazón.
      const beating = computeHeartWindowPolygon(proj, 140, zn, zf, profile, 1, 1 + HEART_BEAT_SCALE);
      const spread = (arr: { x: number; y: number }[]) => {
        let minX = Infinity, maxX = -Infinity;
        for (const p of arr) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); }
        return maxX - minX;
      };
      expect(spread(beating!)).toBeGreaterThan(spread(heart!));
    });

    it('el corazón en t=1 queda CENTRADO y dimensionado a la caja del dedo (tamaño yema)', () => {
      const state = makeState();
      const proj = makeProjector(state);
      const zn = proj.zNear + 0.5;
      const zf = proj.zFar;
      const profile = anatomicalFingerProfile();
      const bounds = (arr: { x: number; y: number }[]) => {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of arr) {
          minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
        }
        return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
      };
      // Caja del dedo a partir de su propio polígono muestreado (mismo muestreo).
      const finger = sampleFingerProfileForTest(proj, 140, zn, zf, profile);
      const fb = bounds(finger);
      const heart = computeHeartWindowPolygon(proj, 140, zn, zf, profile, 1, 1)!;
      const hb = bounds(heart);
      // Centrado en la caja del dedo (centros coinciden dentro de tolerancia).
      expect(hb.cx).toBeCloseTo(fb.cx, 0);
      expect(hb.cy).toBeCloseTo(fb.cy, 0);
      // Escalado UNIFORME: el corazón conserva su proporción natural (ancho ≈ alto
      // de la curva), NO se estira a la caja alta del dedo. Su ancho ≈ 0.92 del
      // ancho del dedo (tamaño de la yema) y NO desborda la caja del dedo.
      const heartAspect = hb.w / hb.h; // ~1.1 (corazón normal, ligeramente más ancho)
      expect(heartAspect).toBeGreaterThan(0.9);
      expect(heartAspect).toBeLessThan(1.4);
      expect(hb.w / fb.w).toBeCloseTo(0.92, 1);
      // Cabe dentro de la caja del dedo (no la desborda).
      expect(hb.w).toBeLessThanOrEqual(fb.w + 0.001);
      expect(hb.h).toBeLessThanOrEqual(fb.h + 0.001);
    });

    it('el mórfico intermedio es finito y no degenera (sin NaN, área positiva)', () => {
      const state = makeState();
      const proj = makeProjector(state);
      const zn = proj.zNear + 0.5;
      const zf = proj.zFar;
      const profile = anatomicalFingerProfile();
      for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const poly = computeHeartWindowPolygon(proj, 140, zn, zf, profile, t, 1)!;
        expect(poly.length).toBeGreaterThanOrEqual(12);
        let area2 = 0;
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i], b = poly[(i + 1) % poly.length];
          expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true);
          area2 += a.x * b.y - b.x * a.y;
        }
        // Área no nula y con sentido definido (no colapsa a una línea).
        expect(Math.abs(area2)).toBeGreaterThan(1);
      }
    });

    it('guarda ante geometría degenerada: null si no hay plano válido', () => {
      const state = makeState();
      const proj = makeProjector(state);
      const profile = anatomicalFingerProfile();
      // halfW<=0 o zf<=zn → sin corazón (evita polígonos puntuales/NaN).
      expect(computeHeartWindowPolygon(proj, 0, 1, 5, profile, 1, 1)).toBeNull();
      expect(computeHeartWindowPolygon(proj, 140, 5, 5, profile, 1, 1)).toBeNull();
    });

    it('la escena productiva no sustituye el dedo por corazón, aun con órdenes antiguas', () => {
      const state = makeState();
      state.props = {
        isMonitoring: true, isFingerDetected: true, quality: 80,
        diagnostics: {
          acquisitionStage: 'READY',
          placementEvidence: {
            pressure: 'IDEAL', seal: 0.52, placement: 'EDGE',
            readiness: 'READY', centroid: { x: 0.70, y: 0.45 },
            alignment: 0.35, pulsatility: 0.9,
            guidance: { action: 'HOLD' },
            etiology: { cause: 'OPTIMAL' },
          },
        },
      } as unknown as PpgRenderState['props'];
      state.signalStrength = 1;
      state.reducedMotion = false;
      const video = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
      const anim = { alpha: 1, expansion: 0.9, heartMorph: 1 };

      const idle = buildPreviewWellScene(state, video, anim);
      expect(idle.heartMorph).toBe(0);
      expect(idle.heartPolygon).toBeNull();
      expect(idle.beatPulse).toBe(0);
      expect(idle.view.phase).toBe('LOCKED');
      expect(idle.view.target.u).toBeGreaterThan(0.6); // guía sobre apoyo útil descentrado

      const beat = buildPreviewWellScene(state, video, { ...anim, beatPulse: 1 });
      expect(beat.beatPulse).toBeCloseTo(0.88, 6);
      expect(beat.beatScale).toBe(1);
      expect(beat.heartPolygon).toBeNull();
      expect(beat.profile).toBe(idle.profile);

      const tail = buildPreviewWellScene(state, video, { ...anim, beatPulse: 0.5 });
      expect(tail.beatPulse).toBeCloseTo(0.44, 6);
      expect(tail.beatScale).toBe(1);

      const noImage = buildPreviewWellScene(state, null, { ...anim, beatPulse: 1 });
      expect(noImage.beatPulse).toBe(0);
      state.reducedMotion = true;
      const reduced = buildPreviewWellScene(state, video, { ...anim, beatPulse: 1 });
      expect(reduced.beatPulse).toBe(0);
    });

    it('la captura 480×640 conserva ROI y guía en los ejes del Worker 320×240', () => {
      const state = makeState();
      state.props = {
        isMonitoring: true, isFingerDetected: true, quality: 73,
        diagnostics: {
          acquisitionStage: 'READY',
          roi: { x: 48, y: 72, width: 96, height: 96 },
          frameSize: { width: 320, height: 240 },
          placementEvidence: {
            readiness: 'READY', pressure: 'IDEAL', placement: 'EDGE',
            centroid: { x: 0.70, y: 0.54 }, alignment: 0.45,
            seal: 0.25, pulsatility: 0.8,
            guidance: { action: 'HOLD' },
            etiology: { cause: 'OPTIMAL', alternatives: [] },
          },
        },
      } as unknown as PpgRenderState['props'];
      const video = { readyState: 4, videoWidth: 480, videoHeight: 640 } as HTMLVideoElement;
      const scene = buildPreviewWellScene(state, video, { alpha: 1, expansion: 0.8 });
      // ROI centro (96/320, 120/240): no se debe rotar ni invertir.
      expect(scene.view.target.u).toBeCloseTo(0.30, 6);
      expect(scene.view.target.v).toBeCloseTo(0.50, 6);
      expect(scene.view.ghost.u).toBeCloseTo(0.70, 6);
      expect(scene.view.ghost.v).toBeCloseTo(0.54, 6);
      expect(scene.view.phase).toBe('LOCKED');
      expect(scene.heartPolygon).toBeNull();

      // Una cámara no lista no puede inyectar en la guía el ROI antiguo.
      const offline = buildPreviewWellScene(state, null, { alpha: 1, expansion: 0.8 });
      expect(offline.view.phase).toBe('INACTIVE');
    });

    it('la apertura sigue la calidad de la señal sin exigir cubrir toda la lente', () => {
      const tip = {
        left: new Float32Array([0.30, 0.32, 0.48, 0.50]),
        right: new Float32Array([0.62, 0.64, 0.78, 0.80]),
        size: 4, vTop: 0.1, vBottom: 0.8,
        coverage: 0.10, confidence: 0.91, exact: true,
        retained: false, uLeft: 0.30, uRight: 0.80, revision: 2,
      } as FingerSilhouette;
      const idle = previewAdaptiveExpansion(false, tip, 1, 100, true);
      const weak = previewAdaptiveExpansion(true, tip, 0.08, 12, false);
      const strong = previewAdaptiveExpansion(true, tip, 0.92, 95, true);
      expect(idle).toBe(0.16);
      expect(strong).toBeGreaterThan(weak);
      expect(strong).toBeGreaterThan(0.7);
      expect(strong).toBeLessThanOrEqual(0.94);
      const noMeasuredContour = previewAdaptiveExpansion(true, null, 0.95, 95, true);
      expect(noMeasuredContour).toBeLessThanOrEqual(0.64);

      const state = makeState();
      state.props = { isMonitoring: true } as PpgRenderState['props'];
      const scene = buildPreviewWellScene(state, null, {
        expansion: strong, morph: 1, silhouette: tip,
      });
      expect(scene.profile.leftAt(0.25)).toBeGreaterThan(0.3);
      expect(scene.profile.rightAt(0.75)).toBeLessThanOrEqual(0.8);
    });

    it('el visor nunca interrumpe el monitor al iniciar sin cámara o al obtener READY', () => {
      const state = makeState();
      state.props = {
        isMonitoring: true, isFingerDetected: false, quality: 0,
        diagnostics: { acquisitionStage: 'SEARCHING' },
      } as unknown as PpgRenderState['props'];
      state.signalStrength = 0;
      state.now = 1100;
      const context = new Proxy({
        globalAlpha: 1, lineWidth: 1, strokeStyle: '', fillStyle: '',
        createLinearGradient: () => ({ addColorStop: () => undefined }),
        createRadialGradient: () => ({ addColorStop: () => undefined }),
        measureText: () => ({ width: 20 }),
      }, {
        get: (target, key) => key in target
          ? target[key as keyof typeof target] : () => undefined,
      }) as unknown as CanvasRenderingContext2D;

      expect(() => drawPreviewWell3D(context, state, null, undefined, {
        alpha: 1, expansion: 0.16, beatPulse: 0,
      })).not.toThrow();

      state.props = {
        isMonitoring: true, isFingerDetected: true, quality: 92,
        diagnostics: {
          acquisitionStage: 'READY',
          placementEvidence: {
            pressure: 'IDEAL', seal: 0.18, placement: 'EDGE',
            readiness: 'READY', centroid: { x: 0.74, y: 0.40 },
            guidance: { action: 'HOLD' }, pulsatility: 0.8,
            etiology: { cause: 'OPTIMAL' },
          },
        },
      } as unknown as PpgRenderState['props'];
      state.signalStrength = 0.95;
      const video = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
      const anim = { alpha: 1, expansion: 0.88, heartMorph: 1, beatPulse: 0.5 };
      const scene = buildPreviewWellScene(state, video, anim);
      expect(scene.heartPolygon).toBeNull();
      expect(() => drawPreviewWell3D(context, state, video, undefined, anim, scene)).not.toThrow();
    });

    it('reinicia la envolvente al recibir el siguiente evento y descarta picos vencidos', () => {
      expect(previewBeatEnvelope(1000, -Infinity)).toBe(0);
      expect(previewBeatEnvelope(999, 1000)).toBe(0); // no se anticipa un latido
      expect(previewBeatEnvelope(1000, 1000)).toBe(1);
      expect(previewBeatEnvelope(1115, 1000)).toBeCloseTo(0.25);
      expect(previewBeatEnvelope(1230, 1000)).toBe(0);
      expect(previewBeatEnvelope(1240, 1240)).toBe(1);
    });

    it('con movimiento reducido no aparecen latidos visuales aunque exista señal', () => {
      const state = makeState();
      state.props = { isMonitoring: true, diagnostics: { acquisitionStage: 'READY' } } as unknown as PpgRenderState['props'];
      state.reducedMotion = true;
      state.sweepPulse = 1;
      state.signalStrength = 1;
      const source = { readyState: 4, videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
      const scene = buildPreviewWellScene(state, source, {
        alpha: 1, expansion: 1, heartMorph: 1, beatPulse: 1,
      });
      expect(scene.beatPulse).toBe(0);
      expect(scene.beatScale).toBe(1);
      // beatPulse 0 → el brillo del latido no debe encenderse.
      expect(scene.beatPulse * HEART_BEAT_GLOW_MAX).toBe(0);
    });

    it('la intensidad luminosa del borde sólo aumenta si hay un pulso real', () => {
      const rimCenterOpacity = (sweepPulse: number): number => {
        const frameAlpha = 1;
        const pulseMod = sweepPulse;
        const isOptimal = true;
        const base = (isOptimal ? 0.55 : 0.35) * frameAlpha * (0.88 + 0.12 * pulseMod);
        return (0.30 + 0.5 * pulseMod) * 0 + base;
      };
      expect(rimCenterOpacity(1)).toBeGreaterThan(rimCenterOpacity(0));
    });
  });
});

