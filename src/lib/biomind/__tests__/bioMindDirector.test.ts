import { describe, expect, it } from 'vitest';
import {
  bioMindDirectiveExpired,
  parseBioMindDirective,
  type BioMindDirective,
} from '../bioMindDirective';
import { BioMindDirector } from '../bioMindDirector';

describe('parseBioMindDirective', () => {
  it('acepta el JSON puro del contrato', () => {
    const d = parseBioMindDirective(
      '{"action":"guidance","instruction":"Corré el dedo hacia el centro.","region":2,"rationale":"dedo muy a la izquierda","confidence":0.8}',
      1000,
    );
    expect(d).toMatchObject({
      action: 'guidance', instruction: 'Corré el dedo hacia el centro.',
      region: 2, rationale: 'dedo muy a la izquierda', confidence: 0.8, observedAtMs: 1000,
    });
  });

  it('tolera fences markdown y texto alrededor del JSON', () => {
    const d = parseBioMindDirective(
      'Aquí va:\n```json\n{"action":"wait","instruction":"Mantené el dedo quieto.","confidence":0.9}\n```\nFin',
      5,
    );
    expect(d?.action).toBe('wait');
    expect(d?.region).toBeNull();
  });

  it('rechaza acciones desconocidas y respuestas sin instrucción', () => {
    expect(parseBioMindDirective('{"action":"explode","instruction":"x"}', 0)).toBeNull();
    expect(parseBioMindDirective('{"action":"guidance","instruction":""}', 0)).toBeNull();
    expect(parseBioMindDirective('no json at all', 0)).toBeNull();
    expect(parseBioMindDirective('', 0)).toBeNull();
  });

  it('normaliza region fuera de rango y confidence', () => {
    const d = parseBioMindDirective(
      '{"action":"pressure","instruction":"Apretá menos.","region":9,"confidence":1.7}',
      0,
    );
    expect(d?.region).toBeNull();
    expect(d?.confidence).toBe(1);
  });

  it('recorta instrucciones largas', () => {
    const d = parseBioMindDirective(
      `{"action":"guidance","instruction":"${'x'.repeat(300)}"}`,
      0,
    );
    expect(d?.instruction.length).toBeLessThanOrEqual(160);
  });
});

describe('bioMindDirectiveExpired', () => {
  const d: BioMindDirective = {
    action: 'wait', instruction: 'ok', region: null, rationale: '', confidence: 0.9, observedAtMs: 1000,
  };
  it('caduca pasada la TTL', () => {
    expect(bioMindDirectiveExpired(d, 1000 + 15000, 15000)).toBe(false);
    expect(bioMindDirectiveExpired(d, 1000 + 15001, 15000)).toBe(true);
  });
});

describe('BioMindDirector', () => {
  const VALID = '{"action":"guidance","instruction":"Mové el dedo al centro.","confidence":0.9}';

  function makeDeps(overrides: Partial<ConstructorParameters<typeof BioMindDirector>[0]> = {}) {
    return {
      captureFrame: () => 'data:image/png;base64,AAAA',
      buildEvidence: () => '{"contact":"UNSTABLE_CONTACT"}',
      analyzeFrame: async () => VALID,
      now: () => 0,
      ...overrides,
    };
  }

  it('evalúa sólo cuando está activo y respeta el intervalo', async () => {
    let now = 0;
    let calls = 0;
    const phases: string[] = [];
    const director = new BioMindDirector(makeDeps({
      now: () => now,
      analyzeFrame: async () => { calls++; return VALID; },
      onChange: (s) => phases.push(s.phase),
    }));

    director.tick(false);
    expect(calls).toBe(0);

    director.tick(true);
    expect(calls).toBe(1);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(director.current()?.instruction).toBe('Mové el dedo al centro.');

    // Dentro del intervalo no reevalúa.
    now = 5000;
    director.tick(true);
    expect(calls).toBe(1);

    // Pasado el intervalo reevalúa.
    now = 13000;
    director.tick(true);
    expect(calls).toBe(2);
    expect(phases).toContain('evaluating');
    expect(phases).toContain('ready');
  });

  it('descarta la directiva al desactivarse (la señal buena siempre gana)', async () => {
    const director = new BioMindDirector(makeDeps());
    director.tick(true);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(director.current()).not.toBeNull();
    director.tick(false);
    expect(director.current()).toBeNull();
    expect(director.state().phase).toBe('idle');
  });

  it('respuestas inválidas → backoff y phase error controlado', async () => {
    let now = 0;
    let calls = 0;
    const director = new BioMindDirector(makeDeps({
      now: () => now,
      analyzeFrame: async () => { calls++; return 'basura sin json'; },
    }));
    director.tick(true);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(director.state().failures).toBe(1);
    expect(director.current()).toBeNull();

    // Con 1 fallo el intervalo crece a 24 s.
    now = 13000;
    director.tick(true);
    expect(calls).toBe(1);
    now = 25000;
    director.tick(true);
    expect(calls).toBe(2);
  });

  it('el intervalo se adapta a la duración real de la inferencia', async () => {
    let now = 0;
    let calls = 0;
    const director = new BioMindDirector(makeDeps({
      now: () => now,
      // La inferencia tarda 4 s: la siguiente evaluación debe esperar
      // ~6.5 s desde el inicio (4 s + 2.5 s de margen), no el intervalo fijo.
      analyzeFrame: async () => {
        calls++;
        now += 4000;
        return VALID;
      },
    }));
    director.tick(true);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    await Promise.resolve(); await Promise.resolve();
    expect(calls).toBe(1);

    now += 2000; // ahora = 6000 desde el inicio de la primera eval
    director.tick(true);
    expect(calls).toBe(1); // aún dentro del intervalo adaptativo (~6.5 s)

    now += 1000; // ahora = 7000
    director.tick(true);
    expect(calls).toBe(2);
  });

  it('sin frame no evalúa', () => {
    let calls = 0;
    const director = new BioMindDirector(makeDeps({
      captureFrame: () => null,
      analyzeFrame: async () => { calls++; return VALID; },
    }));
    director.tick(true);
    expect(calls).toBe(0);
    expect(director.state().phase).toBe('idle');
  });

  it('no rejuvenece una respuesta lenta: conserva el tiempo de captura', async () => {
    let now = 1000;
    let complete: ((text: string) => void) | undefined;
    const pending = new Promise<string>((resolve) => { complete = resolve; });
    const director = new BioMindDirector(makeDeps({
      now: () => now,
      analyzeFrame: () => pending,
    }));

    director.tick(true);
    now = 16_001;
    complete?.(VALID);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();

    expect(director.current()).toBeNull();
  });
});
