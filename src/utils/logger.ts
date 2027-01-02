/**
 * Logger con niveles + métricas de rendimiento.
 * - Niveles configurables vía VITE_LOG_LEVEL ('debug' | 'info' | 'warn' | 'error' | 'silent').
 * - PerfTracker mide latencia por etapa, fps efectivo y jitter de
 *   requestVideoFrameCallback usando metadata.mediaTime cuando está disponible.
 * - No introduce overhead notable: contadores y buffers ring de tamaño fijo.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 99,
};

function resolveLevel(): LogLevel {
  try {
    const env = import.meta.env.VITE_LOG_LEVEL as LogLevel | undefined;
    if (env && env in ORDER) return env;
  } catch {
    // Ignore environment variable resolution failures
  }
  return 'info';
}

let currentLevel: LogLevel = resolveLevel();

export function setLogLevel(level: LogLevel) {
  currentLevel = level;
}

export function getLogLevel(): LogLevel {
  return currentLevel;
}

/** Consultar antes de preparar estadísticas o textos costosos para un registro. */
export function isLogLevelEnabled(level: LogLevel): boolean {
  return level !== 'silent' && ORDER[level] >= ORDER[currentLevel];
}

function emit(level: LogLevel, scope: string, args: unknown[]) {
  if (!isLogLevelEnabled(level)) return;
  const tag = `[${level.toUpperCase()}][${scope}]`;
  const fn = level === 'error' ? console.error
    : level === 'warn' ? console.warn
    : level === 'debug' ? console.debug
    : console.log;
  fn(tag, ...args);
}

/** Lightweight one-shot warning without creating a logger instance. */
export function logWarn(scope: string, ...args: unknown[]) {
  emit('warn', scope, args);
}

/** Lightweight one-shot error without creating a logger instance. */
export function logError(scope: string, ...args: unknown[]) {
  emit('error', scope, args);
}

/** Lightweight one-shot debug without creating a logger instance. */
export function logDebug(scope: string, ...args: unknown[]) {
  emit('debug', scope, args);
}

export function createLogger(scope: string) {
  return {
    debug: (...a: unknown[]) => emit('debug', scope, a),
    info: (...a: unknown[]) => emit('info', scope, a),
    warn: (...a: unknown[]) => emit('warn', scope, a),
    error: (...a: unknown[]) => emit('error', scope, a),
  };
}

/* ---------------- Performance metrics ---------------- */

const RING = 120;

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export type RingStats = {
  mean: number;
  p50: number;
  p95: number;
  max: number;
  n: number;
};

const EMPTY_RING_STATS: RingStats = { mean: 0, p50: 0, p95: 0, max: 0, n: 0 };

class Ring {
  private buf = new Float32Array(RING);
  /** Scratch prealocado: evita `slice`/`Array.from` (y su basura) en cada stats(). */
  private scratch = new Float32Array(RING);
  private idx = 0;
  private filled = 0;
  /** `snapshot()` se llama varias veces por frame; sin caché se re-ordenaba el
   *  ring en cada llamada. Se invalida sólo cuando entra una muestra nueva. */
  private cache: RingStats | null = null;

  push(v: number) {
    this.buf[this.idx] = v;
    this.idx = (this.idx + 1) % RING;
    if (this.filled < RING) this.filled++;
    this.cache = null;
  }

  stats(): RingStats {
    if (this.cache) return this.cache;
    const n = this.filled;
    if (n === 0) return { ...EMPTY_RING_STATS };

    // Los stats son independientes del orden: copiar las `n` muestras válidas al
    // scratch y ordenar un view evita asignar un Array por llamada.
    const view = this.scratch.subarray(0, n);
    for (let i = 0; i < n; i++) view[i] = this.buf[i];
    view.sort();
    let sum = 0;
    for (let i = 0; i < n; i++) sum += view[i];
    this.cache = {
      mean: sum / n,
      p50: view[Math.floor(n * 0.5)],
      p95: view[Math.floor(n * 0.95)],
      max: view[n - 1],
      n,
    };
    return this.cache;
  }

  reset() { this.filled = 0; this.idx = 0; this.cache = null; }
}

export class PerfTracker {
  private stages = new Map<string, Ring>();
  private frameDeltas = new Ring();
  private lastFrameT = 0;
  private lastMediaTime = 0;
  private lastPresentedFrames = 0;
  private droppedEstimate = 0;
  private frames = 0;

  /** Inicia un span; retorna función para cerrarlo y registrar la latencia. */
  start(stage: string): () => number {
    const t0 = now();
    return () => {
      const dt = now() - t0;
      this.recordStage(stage, dt);
      return dt;
    };
  }

  /** Registra una duración medida sin crear un cierre por cuadro. */
  recordStage(stage: string, durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    let ring = this.stages.get(stage);
    if (!ring) { ring = new Ring(); this.stages.set(stage, ring); }
    ring.push(durationMs);
  }

  /**
   * Registra un frame de cámara. metadata es el VideoFrameCallbackMetadata si
   * existe. `frameTs` (opcional) debe ser el MISMO timestamp usado para la muestra
   * (el reloj resuelto por `resolveFrameClock`: `captureTime` o
   * `presentationTime`) para que los deltas midan la cadencia real del sensor y
   * no el ritmo del event loop.
   */
  markFrame(metadata?: { mediaTime?: number; presentationTime?: number; presentedFrames?: number }, frameTs?: number) {
    this.frames++;
    const t = typeof frameTs === 'number' && frameTs > 0 ? frameTs : now();
    if (this.lastFrameT > 0) {
      this.frameDeltas.push(t - this.lastFrameT);
    }
    this.lastFrameT = t;

    // Frames perdidos. `presentedFrames` cuenta los cuadros que el compositor
    // presentó: un salto mayor que 1 son cuadros que el callback nunca vio, sin
    // suponer ninguna cadencia. `mediaTime` queda solo como respaldo.
    const presented = metadata?.presentedFrames;
    const mt = metadata?.mediaTime;
    if (typeof presented === 'number' && Number.isFinite(presented) && presented > 0) {
      const gap = presented - this.lastPresentedFrames;
      if (this.lastPresentedFrames > 0 && gap > 1 && gap < 1000) this.droppedEstimate += gap - 1;
      this.lastPresentedFrames = presented;
    } else if (typeof mt === 'number' && this.lastMediaTime > 0) {
      const expectedDelta = 1 / 30; // baseline; estimador conservador
      const realDelta = mt - this.lastMediaTime;
      if (realDelta > expectedDelta * 1.8) {
        this.droppedEstimate += Math.round(realDelta / expectedDelta) - 1;
      }
    }
    if (typeof mt === 'number') this.lastMediaTime = mt;
  }

  snapshot() {
    const fd = this.frameDeltas.stats();
    const fps = fd.mean > 0 ? 1000 / fd.mean : 0;
    const jitter = fd.p95 - fd.p50;
    const stages: Record<string, ReturnType<Ring['stats']>> = {};
    this.stages.forEach((r, k) => { stages[k] = r.stats(); });
    return {
      frames: this.frames,
      fps,
      frameDeltaMs: fd,
      jitterMs: jitter,
      droppedEstimate: this.droppedEstimate,
      stages,
    };
  }

  reset() {
    this.stages.clear();
    this.frameDeltas.reset();
    this.lastFrameT = 0;
    this.lastMediaTime = 0;
    this.lastPresentedFrames = 0;
    this.droppedEstimate = 0;
    this.frames = 0;
  }

  /** Devuelve un snapshot y resetea atómicamente. Útil para flush periódico. */
  drainSnapshot() {
    const s = this.snapshot();
    this.reset();
    return s;
  }
}

/** Singleton compartido para el pipeline PPG. */
export const ppgPerf = new PerfTracker();