/* eslint-disable @typescript-eslint/no-unused-vars */
import { describe, expect, it, vi } from 'vitest';
import {
  createAudioEngine,
  type AudioContextLike,
  type AudioCue,
  type GainNodeLike,
  type OscillatorNodeLike,
} from '../audioEngine';

/**
 * Doble de WebAudio que registra lo que el motor hace. Lo que importa no es
 * "suena" (jsdom no tiene audio) sino las DECISIONES del motor: si abre la
 * envolvente en cero, si respeta el limitador de ritmo, si degrada sin lanzar.
 */

interface Recorded {
  oscillators: Array<{ type: string; freq: number; startT: number; stopT: number }>;
  ramps: Array<{ v: number; t: number }>;
}

function fakeContext(startState: 'suspended' | 'running' = 'suspended') {
  const rec: Recorded = { oscillators: [], ramps: [] };
  let t = 0;

  const ctx = {
    state: startState,
    currentTime: 0,
    destination: {},
    advance(sec: number) {
      t += sec;
      this.currentTime = t;
    },
    createOscillator(): OscillatorNodeLike {
      // Cada oscilador se registra al CREARSE, no al fijar la frecuencia: así
      // el test no depende del orden interno de `playTone`.
      const entry = { type: '', freq: 0, startT: 0, stopT: 0 };
      rec.oscillators.push(entry);
      const o = {
        type: 'sine' as const,
        frequency: {
          setValueAtTime: (v: number) => {
            entry.freq = v;
          },
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        start: (tt?: number) => {
          entry.startT = tt ?? 0;
        },
        stop: (tt?: number) => {
          entry.stopT = tt ?? 0;
        },
      };
      return o as unknown as OscillatorNodeLike;
    },
    createGain(): GainNodeLike {
      const g = {
        gain: {
          value: 1,
          setValueAtTime: (v: number, tt: number) => {
            rec.ramps.push({ v, t: tt });
          },
          exponentialRampToValueAtTime: (v: number, tt: number) => {
            rec.ramps.push({ v, t: tt });
          },
        },
        // `connect` devuelve void. Si devolviera `rec.ramps.push(...)` —
        // que devuelve un número — el motor no se rompería por eso, pero el
        // tipolying no lo atrapa por el `as unknown as`.
        connect: (): void => undefined,
      };
      return g as unknown as GainNodeLike;
    },
    resume: () => {
      ctx.state = 'running';
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };

  return { ctx: ctx as unknown as AudioContextLike, rec };
}

describe('audioEngine — degradación sin WebAudio', () => {
  it('sin AudioContext: unavailable, no lanza y no reproduce', () => {
    const engine = createAudioEngine({ createContext: null });
    expect(engine.state).toBe('unavailable');
    expect(engine.play('beat')).toBe(false);
    return expect(engine.unlock()).resolves.toBe(false);
  });

  it('una fábrica que lanza degrada a unavailable tras unlock()', () => {
    // `unlock()` es el primer intento de crear el contexto: es ahí donde se
    // descubre que la plataforma no tiene WebAudio. Antes de ese intento el
    // estado honesto es `uninitialized`, no `unavailable`.
    const engine = createAudioEngine({
      createContext: () => {
        throw new Error('sin soporte');
      },
    });
    expect(engine.state).toBe('uninitialized');
    return expect(engine.unlock()).resolves.toBe(false).then(() => {
      expect(engine.state).toBe('unavailable');
      expect(() => engine.play('beat')).not.toThrow();
      expect(engine.play('beat')).toBe(false);
    });
  });

  it('antes de unlock() no reproduce: el navegador no lo permite', () => {
    // Este es el fallo clásico: crear el AudioContext no basta, hace falta un
    // gesto del usuario. Por eso `uninitialized` bloquea `play()`.
    const { ctx } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    expect(engine.state).toBe('uninitialized');
    expect(engine.play('beat')).toBe(false);
  });
});

describe('audioEngine — reproducción', () => {
  it('unlock() deja el motor running', async () => {
    const { ctx } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    await expect(engine.unlock()).resolves.toBe(true);
    expect(engine.state).toBe('running');
  });

  it('el latido arranca en casi-silencio: sin "clic" en el ataque', async () => {
    const { ctx, rec } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    await engine.unlock();
    expect(engine.play('beat')).toBe(true);
    // La primera rampa DEBE ser 0.0001 y no el pico: empezar en el valor
    // máximo produce un chasquido audible, que es justo lo que se evitaba.
    expect(rec.ramps.length).toBeGreaterThanOrEqual(2);
    expect(rec.ramps[0].v).toBeLessThan(0.001);
    expect(rec.ramps[0].t).toBe(0);
  });

  it('la arritmia usa DOS osciladores casi iguales (latido audible)', async () => {
    const { ctx, rec } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    await engine.unlock();
    engine.play('arrhythmia');
    // 740 y 745 Hz producen un batido de 5 Hz: el sonido ES irregular.
    expect(rec.oscillators.length).toBe(2);
    expect(rec.oscillators[1].freq - rec.oscillators[0].freq).toBe(5);
  });

  it('cada pista cuenta en stats() para diagnóstico en dispositivo', async () => {
    const { ctx } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    await engine.unlock();
    // El limitador de ritmo de `beat` se agota con el primer latido; las
    // firmas discretas NUNCA se descartan por él, porque comparten motor pero
    // no límite. `commit` justo después del beat debe sonar igual.
    expect(engine.play('beat')).toBe(true);
    expect(engine.play('commit')).toBe(true);
    expect(engine.stats().cues).toBe(2);
    expect(engine.stats().beats).toBe(1);
    expect(engine.stats().lastCue).toBe('commit');
  });

  it('toda pista de AudioCue tiene timbre definido', async () => {
    // Regresión del bug real: `CUES` no tenía `tap` ni `commit`, así que
    // CUALQUIER firma de usuario lanzaba dentro de `playTone` (`spec` era
    // `undefined`) y el `catch` lo silenciaba. El síntoma en el dispositivo
    // era "no suena nada", sin pista de por qué.
    const { ctx } = fakeContext();
    const engine = createAudioEngine({ createContext: () => ctx });
    await engine.unlock();
    const cues: AudioCue[] = [
      'beat', 'tap', 'commit', 'phaseReady',
      'arrhythmia', 'sessionEnd', 'error', 'breathIn', 'breathOut',
    ];
    for (const cue of cues) {
      expect(engine.play(cue), `no se reprodujo "${cue}"`).toBe(true);
    }
  });
});
