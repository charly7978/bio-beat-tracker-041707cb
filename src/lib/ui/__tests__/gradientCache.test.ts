import { describe, expect, it, beforeEach } from 'vitest';
import {
  clearGradientCache,
  getGradient,
  gradientCacheSize,
  quantize,
} from '../gradientCache';

/** Gradiente falso: solo necesita existir como objeto opaco. */
function fakeGradient(tag: string): CanvasGradient {
  return { __tag: tag, addColorStop: () => undefined } as unknown as CanvasGradient;
}

describe('gradientCache — cero create*Gradient en régimen estable', () => {
  beforeEach(() => {
    clearGradientCache();
  });

  it('reutiliza el mismo objeto para la misma clave (el builder corre una vez)', () => {
    let builds = 0;
    const a = getGradient('bg:0:0:360:640', () => {
      builds++;
      return fakeGradient('a');
    });
    const b = getGradient('bg:0:0:360:640', () => {
      builds++;
      return fakeGradient('b');
    });
    expect(builds).toBe(1);
    expect(b).toBe(a);
  });

  it('reconstruye al cambiar la clave (geometría o color distintos)', () => {
    let builds = 0;
    const build = (tag: string) => () => {
      builds++;
      return fakeGradient(tag);
    };
    const a = getGradient('col:k=3', build('a'));
    const b = getGradient('col:k=4', build('b'));
    expect(builds).toBe(2);
    expect(b).not.toBe(a);
    // Y la primera clave sigue cacheada.
    expect(getGradient('col:k=3', build('c'))).toBe(a);
    expect(builds).toBe(2);
  });

  it('el tamaño está acotado (LRU con holgura, sin crecimiento infinito)', () => {
    for (let i = 0; i < 400; i++) {
      getGradient(`k:${i}`, () => fakeGradient(`g${i}`));
    }
    // 128 * 1.12 = 144 (techo con holgura de evicción).
    expect(gradientCacheSize()).toBeLessThanOrEqual(144);
    expect(gradientCacheSize()).toBeGreaterThan(0);
  });

  it('evicta lo más viejo: una clave desalojada reconstruye', () => {
    let builds = 0;
    const build = () => () => {
      builds++;
      return fakeGradient('x');
    };
    getGradient('vieja', build());
    for (let i = 0; i < 400; i++) {
      getGradient(`relleno:${i}`, build());
    }
    const before = builds;
    getGradient('vieja', build());
    expect(builds).toBe(before + 1);
  });

  it('clear vacía la caché (siguiente acceso reconstruye)', () => {
    let builds = 0;
    getGradient('k', () => {
      builds++;
      return fakeGradient('a');
    });
    clearGradientCache();
    expect(gradientCacheSize()).toBe(0);
    getGradient('k', () => {
      builds++;
      return fakeGradient('b');
    });
    expect(builds).toBe(2);
  });

  it('quantize estabiliza valores continuos (pulso/respiración) en pasos', () => {
    expect(quantize(0.051, 0.05)).toBe(quantize(0.049, 0.05));
    expect(quantize(0.051, 0.05)).not.toBe(quantize(0.101, 0.05));
    expect(quantize(123.7, 1)).toBe(124);
    // Entradas inválidas no rompen la clave: devuelven 0 determinista.
    expect(quantize(Number.NaN, 1)).toBe(0);
    expect(quantize(Number.POSITIVE_INFINITY, 1)).toBe(0);
    expect(quantize(1, 0)).toBe(0);
  });
});
