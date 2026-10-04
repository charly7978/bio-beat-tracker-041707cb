import { beforeEach, describe, expect, it } from 'vitest';
import { createFeedbackHub, setFeedbackClock, type FeedbackHub } from '../feedbackHub';
import { MAX_RHYTHMIC_HZ, type HapticSignature, type VibrateFn } from '../hapticLanguage';
import { decideBeatHaptic, decideHaptic, type HapticContext } from '../hapticPolicy';

/** Vibración registrada: cada llamada es un patrón emitido. */
function recorder() {
  const calls: number[][] = [];
  const fn: VibrateFn = (p) => {
    calls.push(p === 0 ? [0] : [...p]);
    return true;
  };
  return { calls, fn, emitted: () => calls.filter((c) => c[0] !== 0).length };
}

let clockMs = 1_000_000;
beforeEach(() => {
  clockMs = 1_000_000;
  setFeedbackClock(() => clockMs);
});

function ctx(over: Partial<HapticContext> = {}): HapticContext {
  return {
    phase: 'M3_MEASURING',
    sqi: 80,
    hasRealBeat: true,
    enabled: true,
    reducedMotion: false,
    ...over,
  };
}

function hub(fn: VibrateFn, bpm = 0): FeedbackHub {
  return createFeedbackHub({ vibrate: () => fn, bpm });
}

describe('feedbackHub — degradación sin soporte', () => {
  it('sin navigator.vibrate (escritorio) no lanza y no emite', () => {
    const h = createFeedbackHub({ vibrate: () => null });
    expect(h.supported).toBe(false);
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(false);
    expect(h.onBeat(ctx())).toBe(false);
    // El motivo nombra la CAUSA concreta, no un "sin soporte" genérico: en
    // dispositivo ese texto es lo que dice si es entorno o código.
    expect(h.lastReason()).toContain('navigator.vibrate');
  });

  it('una fábrica que lanza degrada en vez de propagar el error', () => {
    // Un WebView raro puede lanzar al construir. Si esto se propagara, el
    // bucle de render moriría por un detalle de háptica.
    const h = createFeedbackHub({
      vibrate: () => {
        throw new Error('política de permisos');
      },
    });
    expect(h.supported).toBe(false);
    expect(() => h.onBeat(ctx())).not.toThrow();
  });

  it('una vibración que lanza a mitad no tumba el flujo ni reintena', () => {
    let n = 0;
    const h = hub(() => {
      n += 1;
      throw new Error('actuador falló');
    });
    expect(() => h.onBeat(ctx())).not.toThrow();
    expect(n).toBe(1);
    // Tras el fallo el canal queda deshabilitado en vez de reintentar y fallar.
    expect(h.supported).toBe(false);
    expect(h.onBeat(ctx())).toBe(false);
    expect(n).toBe(1);
  });
});

describe('feedbackHub — deduplicación de gestos', () => {
  it('un doble toque NO suena dos veces', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    clockMs += 10;
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(true);
    clockMs += 40; // dentro de la ventana de 120 ms
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(false);
    expect(rec.emitted()).toBe(1);
  });

  it('pasada la ventana, vuelve a permitirse', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    clockMs += 10;
    h.notify('tap', ctx({ phase: 'M0_IDLE' }));
    clockMs += 200;
    expect(h.notify('tap', ctx({ phase: 'M0_IDLE' }))).toBe(true);
    expect(rec.emitted()).toBe(2);
  });

  it('las firmas del pipeline NO se deduplican', () => {
    // Dos arritmias reales en 200 ms son dos hechos distintos. Silenciar la
    // segunda sería ocultar un evento clínico.
    const rec = recorder();
    const h = hub(rec.fn);
    clockMs += 10;
    h.notify('arrhythmia', ctx());
    clockMs += 20;
    expect(h.notify('arrhythmia', ctx())).toBe(true);
    expect(rec.emitted()).toBe(2);
  });

  it('la deduplicación es por firma: tocar y detener no se estorban', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    clockMs += 10;
    h.notify('tap', ctx({ phase: 'M0_IDLE' }));
    clockMs += 10;
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(true);
    expect(rec.emitted()).toBe(2);
  });
});

describe('feedbackHub — pulso por latido', () => {
  it('no emite sin latido real y no gasta decisión', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    for (let i = 0; i < 60; i++) h.onBeat(ctx({ hasRealBeat: false }));
    expect(rec.calls).toHaveLength(0);
    expect(h.stats().suppressed).toBe(60);
  });

  it('pulsa en cada latido a ritmo normal', () => {
    const rec = recorder();
    const h = hub(rec.fn, 72);
    for (let i = 0; i < 5; i++) h.onBeat(ctx());
    expect(rec.emitted()).toBe(5);
  });

  it('a ritmo alto espacia los pulsos y respeta el tope', () => {
    const rec = recorder();
    const h = hub(rec.fn, 180); // 3 Hz, por encima del tope de 2.2 Hz
    for (let i = 0; i < 12; i++) h.onBeat(ctx());
    // 12 latidos a 180 lpm con 1 pulso cada 2 → 6 pulsos = 1.5 Hz.
    expect(rec.emitted()).toBe(6);
    expect(6 / (12 / 3)).toBeLessThanOrEqual(MAX_RHYTHMIC_HZ);
  });

  it('el limitador se reinicia tras cada pulso emitido', () => {
    const rec = recorder();
    const h = hub(rec.fn, 180);
    for (let i = 0; i < 4; i++) h.onBeat(ctx());
    expect(rec.emitted()).toBe(2);
  });

  it('un bpm inválido no rompe el limitador (cae a 1 pulso por latido)', () => {
    const rec = recorder();
    const h = createFeedbackHub({ vibrate: () => rec.fn, bpm: Number.NaN });
    h.onBeat(ctx());
    h.onBeat(ctx());
    expect(rec.emitted()).toBe(2);
  });

  it('setBpm ignora valores imposibles y conserva el anterior', () => {
    const rec = recorder();
    const h = hub(rec.fn, 180);
    h.setBpm(0);
    h.setBpm(-5);
    h.setBpm(Number.NaN);
    for (let i = 0; i < 4; i++) h.onBeat(ctx());
    // Sigue usando 180: 4 latidos → 2 pulsos.
    expect(rec.emitted()).toBe(2);
  });

  it('nunca supera el tope de eventos por segundo, sea cual sea el bpm', () => {
    // Barrido exhaustivo: el limitador no puede tener un punto ciego.
    for (let bpm = 30; bpm <= 300; bpm += 5) {
      const rec = recorder();
      const h = hub(rec.fn, bpm);
      const beats = 60; // un minuto de latidos
      for (let i = 0; i < beats; i++) h.onBeat(ctx());
      const hz = rec.emitted() / 60;
      expect(hz, `a ${bpm} lpm emitió ${hz.toFixed(2)} Hz`).toBeLessThanOrEqual(MAX_RHYTHMIC_HZ);
    }
  });
});

describe('feedbackHub — interruptores', () => {
  it('setEnabled(false) silencia todo y cancela el patrón en curso', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    h.setEnabled(false);
    expect(h.onBeat(ctx())).toBe(false);
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(false);
    // El 0 de cancelación es intencional: MDN dice que 0 corta la vibración.
    expect(rec.calls.some((c) => c[0] === 0)).toBe(true);
  });

  it('el interruptor del hub y el del contexto se combinan: cualquiera apaga', () => {
    const rec = recorder();
    const h1 = hub(rec.fn);
    h1.setEnabled(false);
    expect(h1.onBeat(ctx({ enabled: true }))).toBe(false);
    const h2 = hub(rec.fn);
    expect(h2.onBeat(ctx({ enabled: false }))).toBe(false);
    expect(rec.emitted()).toBe(0);
  });

  it('setReducedMotion silencia el pulso pero conserva la confirmación', () => {
    const rec = recorder();
    const h = hub(rec.fn);
    h.setReducedMotion(true);
    expect(h.onBeat(ctx())).toBe(false);
    expect(h.notify('commit', ctx({ phase: 'M0_IDLE' }))).toBe(true);
    expect(rec.emitted()).toBe(1);
  });
});

describe('feedbackHub — no contradice a la política', () => {
  it('misma decisión que la política para los mismos casos', () => {
    // El hub AÑADE deduplicación y limitador de ritmo, pero no puede INVERTIR
    // una decisión de la política. Este test ata las dos capas.
    const cases: Array<[HapticSignature, HapticContext]> = [
      ['arrhythmia', ctx({ phase: 'M0_IDLE' })],
      ['arrhythmia', ctx({ phase: 'M3_MEASURING' })],
      ['degraded', ctx({ phase: 'M4_RESULT' })],
      ['phaseReady', ctx({ phase: 'M2_STABILIZING' })],
      ['commit', ctx({ phase: 'M0_IDLE' })],
      ['error', ctx({ phase: 'M0_IDLE', reducedMotion: true })],
    ];
    for (const [sig, context] of cases) {
      const rec = recorder();
      const hubEmitted = hub(rec.fn).notify(sig, context);
      const policyEmitted = decideHaptic(context, sig).vibrate;
      expect(hubEmitted, `${sig} en ${context.phase}`).toBe(policyEmitted);
      expect(rec.emitted()).toBe(policyEmitted ? 1 : 0);
    }
  });

  it('la paridad de latido también coincide con la política', () => {
    // Con bpm=0 el limitador de ritmo es 1:1, así que el hub NO puede añadir
    // ni quitar emisiones: el resultado debe ser idéntico al de la política,
    // en ambos sentidos (ni un "no" convertido en "sí", ni al revés).
    const cases: Array<HapticContext> = [
      ctx({ hasRealBeat: false }),
      ctx({ sqi: 20 }),
      ctx({ sqi: Number.NaN }),
      ctx({ sqi: 1e9 }),
      ctx({ reducedMotion: true }),
      ctx({ phase: 'M2_STABILIZING' }),
      ctx({ phase: 'M0_IDLE' }),
      ctx(),
    ];
    for (const context of cases) {
      const rec = recorder();
      const hubEmitted = hub(rec.fn).onBeat(context);
      const policyEmitted = decideBeatHaptic(context).vibrate;
      expect(hubEmitted, `latido con sqi=${context.sqi} fase=${context.phase}`).toBe(
        policyEmitted,
      );
      expect(rec.emitted()).toBe(policyEmitted ? 1 : 0);
    }
  });
});

