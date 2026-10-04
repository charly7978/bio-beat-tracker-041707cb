import { afterEach, describe, expect, it } from 'vitest';
import {
  detectRenderBackend,
  peekRenderBackend,
  setRenderBackend,
  type RenderBackendId,
} from '../renderBackend';

/**
 * El entorno de test (jsdom) no trae Worker ni transferControlToOffscreen,
 * así que hay que instalar y retirar los globales a mano para poder recorrer
 * la matriz de capacidades.
 */

type Mutable = Record<string, unknown>;
const g = globalThis as unknown as Mutable;

function installGlobals(opts: { worker: boolean; offscreen: boolean; gpu: unknown }): void {
  if (opts.worker) {
    g.Worker = class {};
  } else {
    delete g.Worker;
  }

  const proto = (
    typeof HTMLCanvasElement !== 'undefined' ? HTMLCanvasElement.prototype : {}
  ) as Mutable;
  if (opts.offscreen) {
    proto.transferControlToOffscreen = function transferControlToOffscreen() {
      return {};
    };
  } else {
    delete proto.transferControlToOffscreen;
  }

  const nav = navigator as unknown as Mutable;
  if (opts.gpu) {
    nav.gpu = opts.gpu;
  } else {
    delete nav.gpu;
  }
}

afterEach(() => {
  setRenderBackend(null);
  installGlobals({ worker: false, offscreen: false, gpu: null });
});

async function expectBackend(expected: RenderBackendId, opts: { worker: boolean; offscreen: boolean; gpu: unknown }) {
  setRenderBackend(null);
  installGlobals(opts);
  const info = await detectRenderBackend();
  expect(info.id).toBe(expected);
  return info;
}

describe('renderBackend (selección de backend de render)', () => {
  it('degrada a hilo principal sin Worker ni OffscreenCanvas (WebView antiguo)', async () => {
    await expectBackend('main-thread-2d', { worker: false, offscreen: false, gpu: null });
  });

  it('degrada a hilo principal si hay Worker pero no transferControlToOffscreen', async () => {
    await expectBackend('main-thread-2d', { worker: true, offscreen: false, gpu: null });
  });

  it('degrada a hilo principal si hay OffscreenCanvas pero no Worker', async () => {
    await expectBackend('main-thread-2d', { worker: false, offscreen: true, gpu: null });
  });

  it('elige worker cuando OffscreenCanvas + Worker existen (caso Android actual)', async () => {
    const info = await expectBackend('offscreen-worker', {
      worker: true,
      offscreen: true,
      gpu: null,
    });
    expect(info.capabilities.offscreenCanvas).toBe(true);
    expect(info.reason).toContain('OffscreenCanvas');
  });

  it('elige webgpu cuando navigator.gpu devuelve adaptador', async () => {
    const info = await expectBackend('webgpu', {
      worker: true,
      offscreen: true,
      gpu: { requestAdapter: () => Promise.resolve({}) },
    });
    expect(info.capabilities.webgpu).toBe(true);
  });

  it('un adaptador null NO activa webgpu: se cae al worker', async () => {
    const info = await expectBackend('offscreen-worker', {
      worker: true,
      offscreen: true,
      gpu: { requestAdapter: () => Promise.resolve(null) },
    });
    expect(info.capabilities.webgpu).toBe(false);
  });

  it('un requestAdapter que rechaza NO tumba el arranque: degrada a worker', async () => {
    const info = await expectBackend('offscreen-worker', {
      worker: true,
      offscreen: true,
      gpu: {
        requestAdapter: () => Promise.reject(new Error('sin adaptador')),
      },
    });
    expect(info.capabilities.webgpu).toBe(false);
  });

  it('un gpu mal formado se ignora en vez de romper', async () => {
    await expectBackend('main-thread-2d', {
      worker: false,
      offscreen: false,
      gpu: { noRequestAdapter: true },
    });
  });

  it('cachea el resultado: la segunda llamada no vuelve a detectar', async () => {
    setRenderBackend(null);
    let calls = 0;
    installGlobals({
      worker: true,
      offscreen: true,
      gpu: {
        requestAdapter: () => {
          calls++;
          return Promise.resolve({});
        },
      },
    });
    const first = await detectRenderBackend();
    const second = await detectRenderBackend();
    expect(calls).toBe(1);
    expect(second).toBe(first);
    expect(peekRenderBackend()).toBe(first);
  });

  it('deduplica detecciones concurrentes', async () => {
    setRenderBackend(null);
    let calls = 0;
    installGlobals({
      worker: true,
      offscreen: true,
      gpu: {
        requestAdapter: () => {
          calls++;
          return Promise.resolve({});
        },
      },
    });
    const [a, b] = await Promise.all([detectRenderBackend(), detectRenderBackend()]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
  });

  it('peekRenderBackend es null antes de detectar', () => {
    setRenderBackend(null);
    expect(peekRenderBackend()).toBeNull();
  });
});
