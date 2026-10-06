/**
 * BACKEND DE RENDER — Selección de la ruta de dibujo según capacidades reales.
 *
 * CONTEXTO DE PLATAFORMA (verificado en caniuse, marzo 2026): WebGPU está
 * soportado en Chrome 113+ de escritorio y en Chrome para Android, pero
 * **Android WebView no figura como plataforma soportada**, y esta app corre
 * dentro del WebView de Capacitor, no en Chrome. Por eso WebGPU NO es la ruta
 * por defecto: es un acelerador opcional que solo se carga si la plataforma
 * realmente lo ofrece.
 *
 * Las tres rutas, de mayor a menor capacidad:
 * - `webgpu`        — polilínea de la onda en GPU. Solo escritorio por ahora.
 * - `offscreen-worker` — cromo (header/métricas/tendencia/footer) pintado en un
 *   worker vía `transferControlToOffscreen`. Baseline desde marzo 2023, sí
 *   soportado en WebView. Es la ruta que aporta beneficio en Android.
 * - `main-thread-2d` — todo en el hilo principal. Siempre disponible; es el
 *   piso de seguridad, nunca una ausencia de funcionalidad.
 *
 * La detección es PURA y cacheada: se llama una vez al arrancar y su resultado
 * se reutiliza. Sin esto, cada frame pagaría una detección async.
 */

/** Identificadores de backend, ordenados de mayor a menor capacidad. */
export type RenderBackendId = 'webgpu' | 'offscreen-worker' | 'main-thread-2d';

export interface RenderBackendInfo {
  id: RenderBackendId;
  /** Motivo legible de la elección (telemetría y badge de diagnóstico). */
  reason: string;
  /** Capacidades individuales detectadas. */
  capabilities: {
    worker: boolean;
    offscreenCanvas: boolean;
    webgpu: boolean;
  };
}

/** Forma mínima de `navigator.gpu` que nos interesa. `navigator.gpu` no está
 *  en las typings de TS con `lib: DOM` de ES2020, así que se encapsula aquí en
 *  lugar de ensuciar el código con casts dispersos. */
interface GpuLike {
  requestAdapter(): Promise<unknown>;
}
interface GpuCarrier {
  gpu?: GpuLike;
}

function hasWorker(): boolean {
  return typeof Worker === 'function';
}

function hasOffscreenCanvas(): boolean {
  if (typeof HTMLCanvasElement === 'undefined') return false;
  return typeof HTMLCanvasElement.prototype.transferControlToOffscreen === 'function';
}

function getGpu(): GpuLike | null {
  if (typeof navigator === 'undefined') return null;
  const carrier = navigator as unknown as GpuCarrier;
  const gpu = carrier.gpu;
  return typeof gpu === 'object' && gpu !== null && typeof gpu.requestAdapter === 'function'
    ? gpu
    : null;
}

/**
 * Detecta el backend una vez y cachea el resultado.
 *
 * `inFlight` deduplica llamadas concurrentes: dos consumidores que piden el
 * backend en el mismo tick comparten la misma promesa en vez de disparar dos
 * detecciones (y en el caso de WebGPU, dos `requestAdapter`).
 */
let cached: RenderBackendInfo | null = null;
let inFlight: Promise<RenderBackendInfo> | null = null;

export function detectRenderBackend(): Promise<RenderBackendInfo> {
  if (cached) return Promise.resolve(cached);
  if (inFlight) return inFlight;

  // OJO: la deduplicación exige que `inFlight` se asigne ANTES de cualquier
  // `await`. Por eso esto NO es una función `async`: en una `async`, el cuerpo
  // no llega al primer `await` hasta que ya se evalúa la primera línea, y
  // dos llamadas concurrentes dispararían dos detecciones (y dos
  // `requestAdapter`). Aquí la asignación es síncrona y por tanto efectiva.
  const pending = probeCapabilities().then(
    (info) => {
      cached = info;
      inFlight = null;
      return info;
    },
    (err: unknown) => {
      inFlight = null;
      throw err;
    },
  );
  inFlight = pending;
  return pending;
}

/** Sondea las capacidades del plataforma. Nunca lanza: degrada siempre. */
async function probeCapabilities(): Promise<RenderBackendInfo> {
  const worker = hasWorker();
  const offscreenCanvas = hasOffscreenCanvas();
  const gpu = getGpu();

  // requestAdapter puede rechazar (sin adaptador, contexto perdido, política de
  // permisos). Cualquier fallo equivale a "no hay GPU": nunca debe tumbar el
  // arranque de la app.
  let webgpu = false;
  if (gpu) {
    try {
      webgpu = (await gpu.requestAdapter()) != null;
    } catch {
      webgpu = false;
    }
  }

  const capabilities = { worker, offscreenCanvas, webgpu };
  if (webgpu) {
    return {
      id: 'webgpu',
      reason: 'navigator.gpu resolvió un adaptador',
      capabilities,
    };
  }
  if (offscreenCanvas && worker) {
    return {
      id: 'offscreen-worker',
      reason: 'OffscreenCanvas + Worker disponibles; sin adaptador WebGPU',
      capabilities,
    };
  }
  return {
    id: 'main-thread-2d',
    reason: !worker
      ? 'Worker no disponible; dibujo en hilo principal'
      : 'transferControlToOffscreen no disponible; dibujo en hilo principal',
    capabilities,
  };
}

declare global {
  interface Window {
    /**
     * Diagnóstico en dispositivo: backend de render activo y por qué se eligió.
     * En Android WebView se espera `main-thread-2d` o `offscreen-worker`;
     * `webgpu` solo si la plataforma realmente ofrece un adaptador.
     */
    __ppgBackend?: RenderBackendInfo | null;
  }
}

/** Variante síncrona: devuelve el backend si ya se resolvió, o `null`. */
export function peekRenderBackend(): RenderBackendInfo | null {
  return cached;
}

/** Inyecta un resultado (tests) o limpia el cache (re-detección). */
export function setRenderBackend(info: RenderBackendInfo | null): void {
  cached = info;
  inFlight = null;
}
