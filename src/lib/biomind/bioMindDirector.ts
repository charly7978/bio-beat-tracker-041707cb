import {
  BIOMIND_DIRECTIVE_TTL_MS,
  bioMindDirectiveExpired,
  parseBioMindDirective,
  type BioMindDirective,
} from './bioMindDirective';
export { BIOMIND_DIRECTIVE_TTL_MS } from './bioMindDirective';

/**
 * BioMind Director — nivel estratégico del loop de adquisición.
 *
 * El sistema determinista (reasoner + gates) conserva la autoridad en tiempo
 * real; el LLM evalúa el estado cada INTERVAL_MS mientras la colocación está
 * activa y devuelve una directiva validada. Resolución de conflictos:
 *
 *  - `active=false` (sin monitoreo o señal ya verificada) → director en idle,
 *    directiva anterior descartada: la evidencia buena siempre gana.
 *  - Una sola evaluación en vuelo; el modelo nunca bloquea la captura.
 *  - Respuestas inválidas consecutivas → backoff exponencial hasta MAX_INTERVAL.
 *  - La directiva caduca por TTL: el estado de la cámara cambia más rápido.
 */

export const BIOMIND_DIRECTOR_INTERVAL_MS = 12_000;
export const BIOMIND_DIRECTOR_MIN_INTERVAL_MS = 5_000;
export const BIOMIND_DIRECTOR_MAX_INTERVAL_MS = 60_000;
/** Margen sobre la duración real de la última inferencia antes de re-evaluar. */
const BIOMIND_DIRECTOR_INTERVAL_MARGIN_MS = 2_500;
const MIN_DIRECTIVE_CONFIDENCE = 0.35;

export type BioMindDirectorPhase = 'idle' | 'evaluating' | 'ready' | 'error';

export interface BioMindDirectorState {
  phase: BioMindDirectorPhase;
  directive: BioMindDirective | null;
  /** Fallos consecutivos de evaluación (diagnóstico). */
  failures: number;
}

export interface BioMindDirectorDeps {
  /** Frame PNG del preview como dataURL o base64 puro; null si no hay cámara. */
  captureFrame: () => string | null;
  /** Estado óptico estructurado serializado (JSON). */
  buildEvidence: () => string;
  /** Llamada al engine; devuelve el texto crudo del modelo. */
  analyzeFrame: (imageBase64: string, evidence: string) => Promise<string>;
  now?: () => number;
  onChange?: (state: BioMindDirectorState) => void;
}

export class BioMindDirector {
  private phase: BioMindDirectorPhase = 'idle';
  private directive: BioMindDirective | null = null;
  private failures = 0;
  private lastEvalAt = Number.NEGATIVE_INFINITY;
  private lastDurationMs = 0;
  private evaluating = false;
  private disposed = false;

  constructor(private readonly deps: BioMindDirectorDeps) {}

  /**
   * Latido periódico (el componente lo llama ~1 vez por segundo).
   * `active` lo decide el llamador: monitoreo en curso y señal NO verificada.
   */
  tick(active: boolean): void {
    if (this.disposed) return;
    const now = this.deps.now?.() ?? performance.now();

    // Conflicto resuelto a favor de la medición: sin colocación activa no hay
    // directiva vigente ni evaluaciones nuevas.
    if (!active) {
      if (this.phase !== 'idle' || this.directive) {
        this.phase = 'idle';
        this.directive = null;
        this.emit();
      }
      return;
    }

    if (this.directive && bioMindDirectiveExpired(this.directive, now, BIOMIND_DIRECTIVE_TTL_MS)) {
      this.directive = null;
      this.emit();
    }

    if (this.evaluating) return;

    // Intervalo adaptativo: tan rápido como el hardware real lo permite.
    // Sin historial usa el intervalo inicial; con historial, la última
    // inferencia + margen (mínimo 5 s). Los fallos consecutivos duplican.
    const adaptive = this.lastDurationMs > 0
      ? Math.min(
          BIOMIND_DIRECTOR_MAX_INTERVAL_MS,
          Math.max(BIOMIND_DIRECTOR_MIN_INTERVAL_MS, this.lastDurationMs + BIOMIND_DIRECTOR_INTERVAL_MARGIN_MS),
        )
      : BIOMIND_DIRECTOR_INTERVAL_MS;
    const interval = Math.min(
      adaptive * 2 ** Math.min(this.failures, 3),
      BIOMIND_DIRECTOR_MAX_INTERVAL_MS,
    );
    if (now - this.lastEvalAt < interval) return;

    const image = this.deps.captureFrame();
    if (!image) return; // sin frame no hay evaluación con visión
    const evidence = this.deps.buildEvidence();
    if (!evidence) return;

    this.lastEvalAt = now;
    this.evaluating = true;
    this.phase = 'evaluating';
    this.emit();

    const base64 = image.includes(',') ? image.slice(image.indexOf(',') + 1) : image;
    const evalStartedAt = now;
    this.deps.analyzeFrame(base64, evidence)
      .then((text) => {
        if (this.disposed) return;
        const parsed = parseBioMindDirective(text, evalStartedAt);
        if (parsed && parsed.confidence >= MIN_DIRECTIVE_CONFIDENCE) {
          this.directive = parsed;
          this.failures = 0;
          this.phase = 'ready';
        } else {
          this.directive = null;
          this.failures++;
          this.phase = 'ready';
        }
        this.emit();
      })
      .catch(() => {
        if (this.disposed) return;
        this.directive = null;
        this.failures++;
        this.phase = 'error';
        this.emit();
      })
      .finally(() => {
        this.evaluating = false;
        const finishedAt = this.deps.now?.() ?? performance.now();
        const duration = finishedAt - evalStartedAt;
        if (Number.isFinite(duration) && duration > 0) this.lastDurationMs = duration;
      });
  }

  /** Directiva vigente (null si caducada o inexistente). */
  current(): BioMindDirective | null {
    const now = this.deps.now?.() ?? performance.now();
    return this.directive && !bioMindDirectiveExpired(this.directive, now, BIOMIND_DIRECTIVE_TTL_MS)
      ? this.directive
      : null;
  }

  state(): BioMindDirectorState {
    return { phase: this.phase, directive: this.current(), failures: this.failures };
  }

  dispose(): void {
    this.disposed = true;
    this.directive = null;
  }

  private emit(): void {
    this.deps.onChange?.(this.state());
  }
}
