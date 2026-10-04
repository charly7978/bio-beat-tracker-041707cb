import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { createElement, type ReactElement } from 'react';
import { useHapticTick, setSharedFeedbackHub } from '../useHapticTick';
import {
  createFeedbackHub,
  setFeedbackClock,
  type FeedbackHub,
} from '../feedbackHub';
import type { HapticSignature, VibrateFn } from '../hapticLanguage';
import type { UseHapticTickArgs } from '../useHapticTick';

/**
 * Estos tests no miden "suena o no suena": verifican el FLANCO.
 *
 * `isPeak` es un flag que el detector mantiene en `true` durante los frames
 * que cubre un mismo latido. Si el hook actuara en cada frame con `isPeak`
 * activo, la app vibraría al ritmo de los FPS (60 Hz) en vez de al del
 * corazón, y el limitador de 2.2 Hz del hub no lo detectaría: recibiría 60
 * "latidos" por segundo y emitiría 26 pulsos por segundo.
 *
 * Se usa `react-dom/client` + `act` directamente en vez de
 * `@testing-library/react` para no añadir una dependencia al proyecto por un
 * arnés de seis líneas.
 */

/**
 * React 18 exige declarar que el árbol se renderiza dentro de `act()`. Sin
 * esto, `act` no vacía los `useEffect` y el hook parecería no hacer nada:
 * los tests pasarían "en verde" sin haber ejecutado nunca el código.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Vibración registrada. Devuelve la FUNCIÓN además de los contadores: sin
 * exponerla, `createFeedbackHub({ vibrate: () => rec.fn })` recibiría
 * `undefined` y el hub caería — correctamente — en "sin soporte". Es la razón
 * por la que el arnés expone `fn` y no solo `calls`.
 */
function recorder() {
  const calls: number[][] = [];
  const fn: VibrateFn = (p) => {
    calls.push(p === 0 ? [0] : [...p]);
    return true;
  };
  return { calls, fn, emitted: () => calls.filter((c) => c[0] !== 0).length };
}

let clockMs = 2_000_000;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  clockMs = 2_000_000;
  setFeedbackClock(() => clockMs);
  setSharedFeedbackHub(null);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
function args(over: Partial<UseHapticTickArgs> = {}): UseHapticTickArgs {
  return {
    phase: 'M3_MEASURING',
    sqi: 80,
    isPeak: false,
    bpm: 72,
    enabled: true,
    reducedMotion: false,
    ...over,
  };
}

interface Handle {
  rec: ReturnType<typeof recorder>;
  hub: FeedbackHub;
  /** Re-renderiza con props nuevas: es un "frame" del pipeline. */
  frame: (next: Partial<UseHapticTickArgs>) => void;
  notify: (signature: HapticSignature) => boolean;
  emitted: () => number;
}

/** Monta el hook con un hub compartido instrumentado. */
function setup(initial: Partial<UseHapticTickArgs> = {}): Handle {
  const rec = recorder();
  const hub = createFeedbackHub({ vibrate: () => rec.fn, bpm: 0 });
  setSharedFeedbackHub(hub);

  let latest: { notify: (s: HapticSignature) => boolean } | null = null;
  function Probe(p: UseHapticTickArgs): null {
    latest = useHapticTick(p);
    return null;
  }

  const el: ReactElement = createElement(Probe, args(initial));
  act(() => {
    root.render(el);
  });

  return {
    rec,
    hub,
    emitted: () => rec.emitted(),
    notify: (s) => latest!.notify(s),
    frame: (next) => {
      const merged = args({ ...initial, ...next });
      act(() => {
        root.render(createElement(Probe, merged));
      });
    },
  };
}

describe('useHapticTick — flanco de latido', () => {
  it('marca en el flanco de subida, no en cada frame con isPeak=true', () => {
    const h = setup();
    h.frame({ isPeak: true });
    expect(h.emitted()).toBe(1);
    // 30 frames más con el MISMO latido todavía marcado: no deben sonar.
    for (let i = 0; i < 30; i++) h.frame({ isPeak: true });
    expect(h.emitted()).toBe(1);
  });

  it('marca de nuevo cuando llega el siguiente latido', () => {
    const h = setup();
    for (let beat = 0; beat < 5; beat++) {
      h.frame({ isPeak: true });
      h.frame({ isPeak: false });
    }
    expect(h.emitted()).toBe(5);
  });

  it('nunca emite sin latido, por muchos frames que corran', () => {
    const h = setup();
    for (let i = 0; i < 100; i++) h.frame({ isPeak: false });
    expect(h.emitted()).toBe(0);
  });

  it('si isPeak vuelve a subir, ES un latido nuevo (no recupera el anterior)', () => {
    const h = setup();
    h.frame({ isPeak: true });
    h.frame({ isPeak: false });
    h.frame({ isPeak: true });
    expect(h.emitted()).toBe(2);
  });

  it('el flag se reinicia si el componente vuelve a M1 y regresa a M3', () => {
    // Sesión que se corta y se reanuda: el primer latido de la nueva sesión
    // debe sonar, y no quedar "colgado" por un flanco que nunca bajó.
    const h = setup();
    h.frame({ isPeak: true });
    h.frame({ isPeak: false });
    h.frame({ phase: 'M0_IDLE', isPeak: false });
    h.frame({ phase: 'M1_PLACING', isPeak: false });
    h.frame({ phase: 'M2_STABILIZING', isPeak: false });
    h.frame({ phase: 'M3_MEASURING', isPeak: true });
    expect(h.emitted()).toBe(2);
  });

  it('el limitador de ritmo del hub sigue vigente con BPM real', () => {
    // 20 latidos a 180 lpm: con el limitador, 10 pulsos. Si el hook emitiera
    // por frame en vez de por latido, saldrían 20 (o muchos más).
    const h = setup({ bpm: 180 });
    for (let i = 0; i < 20; i++) {
      h.frame({ isPeak: true });
      h.frame({ isPeak: false });
    }
    expect(h.emitted()).toBe(10);
  });
});

describe('useHapticTick — respeta el contexto real', () => {
  it('no marca fuera de M3 aunque el pipeline emita picos', () => {
    // M0/M1/M2 significan que el usuario aún no está midiendo. Marcar ahí es
    // sentir un corazón sobre una mano que no produce nada.
    for (const phase of ['M0_IDLE', 'M1_PLACING', 'M2_STABILIZING', 'M4_RESULT'] as const) {
      const h = setup({ phase });
      h.frame({ phase, isPeak: true });
      expect(h.emitted(), `no debe marcar en ${phase}`).toBe(0);
    }
  });

  it('no marca con SQI por debajo del mínimo, aunque haya pico', () => {
    const h = setup();
    h.frame({ isPeak: true, sqi: 20 });
    expect(h.emitted()).toBe(0);
  });

  it('no marca con SQI absurdo (NaN, negativo, 1e9)', () => {
    for (const sqi of [Number.NaN, -1, 1e9]) {
      const h = setup();
      h.frame({ isPeak: true, sqi });
      expect(h.emitted(), `SQI ${sqi} no habilita pulso`).toBe(0);
    }
  });

  it('apagar la preferencia detiene el pulso en el siguiente latido', () => {
    const h = setup();
    h.frame({ isPeak: true });
    expect(h.emitted()).toBe(1);
    h.frame({ isPeak: false, enabled: false });
    h.frame({ isPeak: true, enabled: false });
    expect(h.emitted()).toBe(1);
  });

  it('reduced-motion apaga el rítmico pero no la confirmación', () => {
    // Pedir menos movimiento no es pedir menos información: la pantalla le
    // confirmó que existe y que su dedo respondió.
    const h = setup({ reducedMotion: true });
    h.frame({ isPeak: true, reducedMotion: true });
    expect(h.emitted()).toBe(0);
    expect(h.notify('commit')).toBe(true);
  });

  it('activar reduced-motion con la app abierta corta el pulso', () => {
    // Regresión de un fallo real: la preferencia se leía de un ref, así que
    // cambiarla en el sistema no llegaba a la retroalimentación hasta recargar.
    const h = setup();
    h.frame({ isPeak: true, reducedMotion: false });
    expect(h.emitted()).toBe(1);
    h.frame({ isPeak: false, reducedMotion: true });
    h.frame({ isPeak: true, reducedMotion: true });
    expect(h.emitted()).toBe(1);
  });

  it('sin soporte de hardware no rompe el render ni lanza', () => {
    // El hub se inyecta SIN soporte ANTES de montar; `setup()` lo
    // sobreescribiría con uno instrumentado.
    const hub = createFeedbackHub({ vibrate: () => null });
    setSharedFeedbackHub(hub);

    let renders = 0;
    function Probe(p: UseHapticTickArgs): null {
      renders += 1;
      useHapticTick(p);
      return null;
    }
    expect(() =>
      act(() => {
        root.render(createElement(Probe, args({ isPeak: true })));
      }),
    ).not.toThrow();
    expect(renders).toBeGreaterThan(0);
    expect(hub.supported).toBe(false);
    // Ni un error, ni un latido emitido, ni una excepción en el bucle.
    expect(hub.stats().emitted).toBe(0);
  });

  it('una vibración que lanza desactiva el canal sin tumbar el render', () => {
    // El rechazo del puente es ASÍNCRONO (`.catch()` sobre una promesa), así que
    // el test debe ceder un microtask antes de mirar el estado. Comprobarlo de
    // forma síncrona daría un falso verde: el error aún no habría llegado.
    const hub = createFeedbackHub({
      vibrate: () => () => {
        throw new Error('actuador caído');
      },
    });
    setSharedFeedbackHub(hub);

    function Probe(p: UseHapticTickArgs): null {
      useHapticTick(p);
      return null;
    }
    expect(() =>
      act(() => {
        root.render(createElement(Probe, args({ isPeak: true })));
      }),
    ).not.toThrow();
    // Primer latido: lanza, el driver se cierra y lo reporta con honestidad.
    expect(hub.supported).toBe(false);
    return Promise.resolve().then(() => {
      expect(hub.lastReason()).toContain('actuador caído');
    });
  });
});

