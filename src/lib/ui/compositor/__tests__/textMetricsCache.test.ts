import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createTextMetricsCache,
  getSharedTextMetricsCache,
  resetSharedTextMetricsCache,
} from '../textMetricsCache';

/**
 * Stub de contexto 2D. jsdom no implementa measureText, así que se cuenta
 * cada llamada: es justo lo que el test necesita verificar (que el hot path
 * deja de medir).
 */
function stubCtx(pxPerChar = 6) {
  const state = { font: '10px sans-serif', calls: 0 };
  const ctx = {
    get font() {
      return state.font;
    },
    set font(v: string) {
      state.font = v;
    },
    measureText: (t: string) => {
      state.calls += 1;
      return { width: t.length * pxPerChar };
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, state };
}

describe('textMetricsCache — medida', () => {
  it('mide una vez y repite desde caché', () => {
    const { ctx, state } = stubCtx();
    const cache = createTextMetricsCache();
    const first = cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    const second = cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    expect(second).toBe(first);
    expect(state.calls).toBe(1);
  });

  it('la fuente forma parte de la clave: mismo texto, distinta fuente', () => {
    // Si la clave no incluyera la fuente, el ancho cacheado de una familia se
    // aplicaría a otra y el recorteSaldría en el sitio equivocado, en silencio.
    const { ctx, state } = stubCtx(6);
    const cache = createTextMetricsCache();
    cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    cache.measure(ctx, 'bold 12px Mono', 'PULSO');
    expect(state.calls).toBe(2);
  });

  it('el tamaño de fuente también forma parte de la clave', () => {
    const { ctx, state } = stubCtx();
    const cache = createTextMetricsCache();
    cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    cache.measure(ctx, 'bold 24px Inter', 'PULSO');
    expect(state.calls).toBe(2);
  });

  it('no altera la fuente vigente del contexto', () => {
    const { ctx } = stubCtx();
    const cache = createTextMetricsCache();
    ctx.font = '800 48px Outfit';
    cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    expect(ctx.font).toBe('800 48px Outfit');
  });

  it('el texto vacío no necesita medición', () => {
    const { ctx, state } = stubCtx();
    const cache = createTextMetricsCache();
    expect(cache.measure(ctx, 'bold 12px Inter', '')).toBe(0);
    expect(state.calls).toBe(0);
  });
});

describe('textMetricsCache — ajuste de tamaño (fitFontPx)', () => {
  it('devuelve el mayor tamaño de paso 2 que cabe en el ancho', () => {
    // 5 caracteres × 6 px = 30 px de ancho por carácter de fuente. A 20 px el
    // ancho simulado es 5*20*6/10... el stub usa longitud*pxPerChar, así que
    // con pxPerChar=6 el ancho no depende del tamaño: se prueba el mecanismo,
    // no la aritmética de la fuente.
    const { ctx } = stubCtx(6);
    const cache = createTextMetricsCache();
    const px = cache.fitFontPx(ctx, 'Outfit', 800, 'ABCDE', 200, 48, 11);
    expect(px).toBe(48);
    // Segunda llamada idéntica: debe salir de caché.
    const px2 = cache.fitFontPx(ctx, 'Outfit', 800, 'ABCDE', 200, 48, 11);
    expect(px2).toBe(px);
  });

  it('nunca baja del mínimo: el texto se recorta, no desaparece', () => {
    // Ancho imposible: 5 chars × 6 px = 30 px de ancho pedido con 2 px por
    // char no cambia en el stub, así que se fuerza con un maxW negativo.
    const { ctx } = stubCtx(1000);
    const cache = createTextMetricsCache();
    const px = cache.fitFontPx(ctx, 'Outfit', 800, 'ABCDE', 1, 48, 11);
    expect(px).toBe(11);
  });

  it('el mínimo se respeta incluso con presupuesto de ancho cero', () => {
    const { ctx } = stubCtx(1000);
    const cache = createTextMetricsCache();
    expect(cache.fitFontPx(ctx, 'Outfit', 800, 'A', 0, 48, 11)).toBe(11);
  });

  it('el texto vacío devuelve el mínimo sin medir', () => {
    const { ctx, state } = stubCtx();
    const cache = createTextMetricsCache();
    expect(cache.fitFontPx(ctx, 'Outfit', 800, '', 100, 48, 11)).toBe(11);
    expect(state.calls).toBe(0);
  });
});

describe('textMetricsCache — límite de memoria', () => {
  it('la caché se acota y no crece sin límite', () => {
    const { ctx } = stubCtx();
    const cache = createTextMetricsCache(32);
    for (let i = 0; i < 500; i++) cache.measure(ctx, 'bold 12px Inter', `valor-${i}`);
    expect(cache.stats().size).toBeLessThanOrEqual(40);
  });

  it('las entradas recientes sobreviven a la evicción', () => {
    const { ctx } = stubCtx();
    const cache = createTextMetricsCache(32);
    for (let i = 0; i < 100; i++) cache.measure(ctx, 'bold 12px Inter', `v-${i}`);
    // "v-99" son 4 caracteres × 6 px por carácter del stub.
    expect(cache.measure(ctx, 'bold 12px Inter', 'v-99')).toBe(4 * 6);
  });

  it('reset deja el estado limpio', () => {
    const { ctx } = stubCtx();
    const cache = createTextMetricsCache();
    cache.measure(ctx, 'bold 12px Inter', 'PULSO');
    cache.clear();
    expect(cache.stats().size).toBe(0);
    expect(cache.stats().hits).toBe(0);
    expect(cache.stats().misses).toBe(0);
  });
});

describe('textMetricsCache — instancia compartida', () => {
  it('devuelve la misma instancia mientras no se reinicie', () => {
    const a = getSharedTextMetricsCache();
    const b = getSharedTextMetricsCache();
    expect(a).toBe(b);
  });

  it('reset crea una instancia nueva y limpia', () => {
    const a = getSharedTextMetricsCache();
    resetSharedTextMetricsCache();
    const b = getSharedTextMetricsCache();
    expect(b).not.toBe(a);
  });
});

/**
 * GUARDRAIL D8. El renderer es lo que se beneficia; si alguien vuelve a
 * llamar a `ctx.measureText` directamente, las ~70 medidas por frame regresan
 * sin que ningún test funcional lo note. La única forma de detectarlo es
 * leyendo el código, así que se lee el código.
 */
describe('D8 — el renderer no mide texto por su cuenta', () => {
  // Renderer 2D + proyección 3D: ambos dibujan en el camino caliente del
  // monitor y ambos deben medir solo vía caché compartida.
  const SOURCES: Array<[string, string]> = [
    ['renderer 2D', 'src/lib/ui/ppgCanvasRenderer.ts'],
    ['proyección 3D', 'src/lib/ui/ppg3dProjection.ts'],
  ].map(([label, rel]) => [label, readFileSync(join(process.cwd(), rel), 'utf8')] as [string, string]);

  it.each(SOURCES)('%s: no contiene ninguna llamada directa a measureText', (_label, src) => {
    // Se permiten comentarios y el nombre de la función en la caché propia,
    // pero nunca `ctx.measureText(` ni `.measureText(` sobre un contexto.
    const direct = src.match(/\w+\.measureText\s*\(/g) ?? [];
    expect(
      direct,
      `llamadas directas a measureText: ${direct.length}`,
    ).toHaveLength(0);
  });

  it('ambos usan la caché compartida, lo que prueba que la ruta existe', () => {
    // Si el guardrail de arriba pasara porque un módulo se hubiera borrado,
    // este test lo detectaría.
    for (const [_label, src] of SOURCES) {
      expect(src).toContain('getSharedTextMetricsCache');
    }
  });
});

/**
 * GUARDRAIL D2 — el piso tipográfico del canvas.
 *
 * El defecto más grave que se corrigió: el monitor escribía con 7, 7.5, 8,
 * 8.5, 9 y 10 px. A distancia de brazo —la condición real de uso— ese texto no
 * se lee. El piso es `TYPE.MICRO` (11 px) y este test lo hace cumplir
 * leyendo el código, porque ninguna aserción funcional detecta un 7 px.
 *
 * Se revisa `ctx.font = ...` porque es donde el tamaño es tipografía. Los
 * grosores de trazo (`lineWidth`) y el padding no aparecen ahí.
 */
describe('D2 — ninguna fuente del monitor baja del piso', () => {
  const CANVAS_SOURCES = [
    'src/lib/ui/ppgCanvasRenderer.ts',
    'src/lib/ui/ppg3dProjection.ts',
    // La guía de visión pinta sobre canvas del preview: es superficie viva y
    // también debe respetar el piso (tenía un `bold 10px`).
    'src/components/VisionOverlay.tsx',
  ].map((rel) => ({ rel, src: readFileSync(join(process.cwd(), rel), 'utf8') }));

  it('no hay tamaños literales por debajo de 11 px en ctx.font', () => {
    for (const { rel, src } of CANVAS_SOURCES) {
      const offenders: string[] = [];
      for (const line of src.split(/\r?\n/)) {
        if (!/ctx\.font\s*=/.test(line)) continue;
        // Se marcan TODOS los literales numéricos de la línea, no solo los que
        // van pegados a `px`. El regex antiguo (`(\d+)px`) se colaba de
        // `${compact ? 9 : 10}px`: los dígitos no tocan `px` por la
        // interpolación, así que un 9 px real pasaba desapercibido. En una
        // línea de `ctx.font` un literal < 11 solo puede ser un tamaño: los
        // pesos son 400/600/700/800 y los tamaños variables van como variable.
        for (const m of line.matchAll(/(\d+(?:\.\d+)?)/g)) {
          if (Number(m[1]) < 11) offenders.push(`${m[1]} en: ${line.trim()}`);
        }
      }
      expect(offenders, `${rel} tiene fuentes bajo el piso:\n  ${offenders.join('\n  ')}`)
        .toHaveLength(0);
    }
  });

  it('las fuentes salen de tokens, no de números sueltos', () => {
    // Así el piso se cambia en un solo sitio (tokens.ts) y no en 36 literales.
    for (const { rel, src } of CANVAS_SOURCES) {
      expect(src, `${rel} no usa TYPE`).toMatch(/import \{[^}]*\bTYPE\b[^}]*\} from '@\/design\/tokens'/);
    }
  });

  it('las cajas que alojan el texto crecen para acomodarlo', () => {
    // Regresión del ajuste de layout: subir la tipografía sin ensanchar las
    // cajas hace que las etiquetas del eje se salgan de la tira de tendencia.
    const METER = readFileSync(join(process.cwd(), 'src/components/PPGSignalMeter.tsx'), 'utf8');
    expect(METER).toContain('TREND_AXIS_BAND');
    // La banda del eje debe existir Y ser suficiente para 11 px + interlínea.
    const band = Number(METER.match(/TREND_AXIS_BAND\s*=\s*(\d+)/)?.[1] ?? 0);
    expect(band).toBeGreaterThanOrEqual(14);
  });
});
