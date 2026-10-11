import { logWarn } from '@/utils/logger';

/**
 * MOTOR DE AUDIO SINTETIZADO — Todo el sonido de la app, sin un solo archivo.
 *
 * POR QUÉ SINTETIZAR Y NO CARGAR ARCHIVOS. Esta app tiene que funcionar sin red
 * (es lo que llevó a autoalojar las fuentes tipográficas). Un paquete de sonidos
 * sería otro CDN o varios cientos de KB dentro del APK, por algo que son cinco
 * tonos. Con WebAudio, cinco timbres cuestan cero bytes de red y cero de disco.
 *
 * EL FAILURE QUE ESTE MÓDULO ARREGLA. El usuario probó en Android y no oía el
 * beep cardíaco. La causa: `src/feedback/audioEngine.ts` NUNCA SE CREÓ. Yo había
 * eliminado `HeartBeatProcessor.playBeep()` al mover la política de feedback
 * fuera de la capa de señal, y no lo reemplacé. Es una regresión mía, y aquí
 * está la solución que no la repite.
 *
 * LA RESTRICCIÓN QUE MANDA DE TODO: WebAudio exige *sticky user activation*. Un
 * `AudioContext` nace en `suspended` y sin `resume()` DENTRO de un gesto del
 * usuario no produce ni un sonido. Por eso `unlock()` es explícito y se llama
 * desde el `pointerdown` del botón "Iniciar medición": ese gesto ya está
 * ocurriendo, y es el único momento en que el navegador autoriza el audio.
 *
 * DISEÑO ACÚSTICO. El tono de latido NO es un beep cuadrado de hospital: es
 * una nota senoidal muy corta con envolvente exponencial, la misma forma que un
 * latido real produce (ataque rápido, caída). Suena a "pulso", no a "error".
 */
export type AudioCue =
  /** Latido: corto y seco. TODO por encima de lo demás. */
  | 'beat'
  /** Toque/confirmación UI: misma nota del latido, aún más corta. */
  | 'tap'
  /** Acción importante aceptada. */
  | 'commit'
  | 'phaseReady'
  | 'arrhythmia'
  | 'sessionEnd'
  | 'error'
  | 'breathIn'
  | 'breathOut';

export type AudioState =
  | 'uninitialized'  // aún no hubo ningún gesto: no se puede reproducir
  | 'suspended'      // hay contexto pero el navegador lo tiene en pausa
  | 'running'        // listo
  | 'unavailable';   // la plataforma no tiene WebAudio

export interface AudioEngine {
  readonly state: AudioState;
  /** Debe llamarse dentro de un gesto del usuario. Idempotente. */
  unlock(): Promise<boolean>;
  /** Reproduce una pista. `false` = no se emitió (sin contexto, apagado, etc.). */
  play(cue: AudioCue, opts?: { gain?: number }): boolean;
  startBreathCue(periodS?: number): void;
  stopBreathCue(): void;
  setEnabled(on: boolean): void;
  setVolume(v: number): void;
  /** Prueba de vida en dispositivo. */
  stats(): { cues: number; beats: number; lastCue: AudioCue | null };
  dispose(): void;
}

/** Subconjunto de WebAudio que usa este motor. Inyectable en tests. */
export interface AudioContextLike {
  state: 'suspended' | 'running' | 'closed';
  currentTime: number;
  destination: unknown;
  createOscillator(): OscillatorNodeLike;
  createGain(): GainNodeLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface OscillatorNodeLike {
  type: 'sine' | 'triangle' | 'square';
  frequency: { setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void };
  connect(node: unknown): void;
  start(t?: number): void;
  stop(t?: number): void;
}

export interface GainNodeLike {
  gain: {
    value: number;
    setValueAtTime(v: number, t: number): void;
    exponentialRampToValueAtTime(v: number, t: number): void;
  };
  connect(node: unknown): void;
}

export interface AudioEngineDeps {
  /** Fábrica de `AudioContext`. `null` = plataforma sin WebAudio. */
  createContext?: (() => AudioContextLike | null) | null;
  /** Tope de tonos por segundo del latido. Mismo límite que la háptica. */
  maxBeatsPerSecond?: number;
}

/**
 * DISEÑO ACÚSTICO DE CADA PISTA.
 *
 * `freq` Hz · `dur` s · `gain` 0..1 · `wave` forma de onda.
 *
 * El latido (880 Hz, 55 ms) es el más agudo y el más corto: se distingue de
 * cualquier otro sonido en un bolsillo. La arritmia (2 senos casi desafinados)
 * suena irregular POR CONSTRUCCIÓN, igual que el ritmo que representa.
 */
const CUES: Readonly<
  Record<AudioCue, { freq: number; dur: number; gain: number; wave: 'sine' | 'triangle' | 'square' }>
> = Object.freeze({
    // Ataque de 5 ms y caída exponencial: la forma de un latido real.
    beat: { freq: 880, dur: 0.055, gain: 0.05, wave: 'sine' },
    // Toque/confirmación: la misma nota del latido pero aún más corta. Que
    // coincidan a propósito es lo que hace que el dedo "aprenda" la forma: si
    // el toque y el latido sonaran distinto, la correspondencia perdería fuerza.
    tap: { freq: 880, dur: 0.03, gain: 0.03, wave: 'sine' },
    // Acción importante aceptada: dos notas cortas que se distinguen del latido
    // por duración, no por tono.
    commit: { freq: 660, dur: 0.08, gain: 0.05, wave: 'sine' },
    // Dos notas ascendentes: "ya puedes leer esto".
    phaseReady: { freq: 660, dur: 0.09, gain: 0.05, wave: 'sine' },
    sessionEnd: { freq: 880, dur: 0.12, gain: 0.05, wave: 'sine' },
    // Grave y descendente: rechazo.
    error: { freq: 220, dur: 0.2, gain: 0.06, wave: 'triangle' },
    // Se trata aparte por su naturaleza irregular; ver `playArrhythmia`.
    arrhythmia: { freq: 740, dur: 0.5, gain: 0.05, wave: 'sine' },
    breathIn: { freq: 396, dur: 2.4, gain: 0.015, wave: 'sine' },
    breathOut: { freq: 330, dur: 3.6, gain: 0.015, wave: 'sine' },
  });

/** Volumen por defecto: deliberadamente bajo. Es un oído, no un alerting. */
const DEFAULT_VOLUME = 0.6;

/** Tope de latidos por segundo. El mismo límite de carga cognitiva que la háptica. */
const DEFAULT_MAX_BEATS = 2.2;

function realAudioContext(): AudioContextLike | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    (window as unknown as { AudioContext?: new () => AudioContextLike }).AudioContext ??
    (window as unknown as { webkitAudioContext?: new () => AudioContextLike })
      .webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}
class AudioEngineImpl implements AudioEngine {
  private ctx: AudioContextLike | null = null;
  private master: GainNodeLike | null = null;
  /** `null` = plataforma sin WebAudio. La fábrica devuelve null si falla. */
  private factory: (() => AudioContextLike | null) | null;
  private volume = DEFAULT_VOLUME;
  private enabledFlag = true;
  private maxBeats: number;
  private breathTimer: ReturnType<typeof setTimeout> | null = null;
  private breathPeriodS = 10;
  /** 0 = inhalando, 1 = espirando. */
  private breathPhase: 0 | 1 = 0;
  /** La fábrica de contexto falló: no se reintenta. */
  private creationFailed = false;
  /** Instante del último latido emitido, para el limitador de ritmo. */
  private lastBeatMs = 0;
  private cueCount = 0;
  private beatCount = 0;
  private lastCue: AudioCue | null = null;

  constructor(deps: AudioEngineDeps = {}) {
    // `null` explícito = plataforma sin WebAudio. `undefined` = detectar.
    this.factory = deps.createContext === undefined ? realAudioContext : deps.createContext;
    this.maxBeats = deps.maxBeatsPerSecond ?? DEFAULT_MAX_BEATS;
  }

  get state(): AudioState {
    // Una fábrica que lanzó se marca como `null` en el constructor del camino
    // de fallo, así que aquí basta con mirar si sigue existiendo. Un motor que
    // NO tiene fábrica se considera `unavailable` desde el principio.
    if (!this.factory && this.ctx === null && this.creationFailed) return 'unavailable';
    if (!this.factory) return 'unavailable';
    if (!this.ctx) return 'uninitialized';
    return this.ctx.state === 'running' ? 'running' : 'suspended';
  }

  async unlock(): Promise<boolean> {
    if (!this.factory) return false;
    if (!this.ctx) {
      try {
        this.ctx = this.factory();
      } catch {
        // La fábrica lanzó: se marca como caída y NO se reintenta en cada
        // `play()`. Reintentar crearía un contexto nuevo 70 veces por sesión.
        this.factory = null;
        this.creationFailed = true;
        return false;
      }
      if (!this.ctx) {
        this.factory = null;
        this.creationFailed = true;
        return false;
      }
      try {
        const m = this.ctx.createGain();
        this.master = m;
        m.gain.value = this.volume;
        m.connect(this.ctx.destination);
      } catch (err) {
        // Un master nulo NO es motivo para abortar el audio: se puede
        // sintetizar sin él. Antes esto ponía `master = null` y `play()`
        // exigía `!this.master`, así que NUNCA sonaba: el fallo se
        // manifestaba como "el beep no funciona" en vez de como
        // "el master falló". Se registra y se sigue con salida directa.
        logWarn('audioEngine', 'sin nodo master, se conectará directo', err);
        this.master = null;
      }
    }
    // `resume()` SOLO funciona dentro de un gesto. Si se llama después, el
    // navegador lo ignora en silencio y el contexto sigue suspendido: por eso
    // este método solo tiene sentido desde `pointerdown`/`click`.
    try {
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      return this.ctx.state === 'running';
    } catch {
      return false;
    }
  }

  setEnabled(on: boolean): void {
    this.enabledFlag = on;
    if (!on) this.stopBreathCue();
  }

  setVolume(v: number): void {
    // Recorta a [0,1]: un valor fuera de rango hace que WebAudio lance.
    this.volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : DEFAULT_VOLUME));
    if (this.master) this.master.gain.value = this.volume;
  }

  stats(): { cues: number; beats: number; lastCue: AudioCue | null } {
    return { cues: this.cueCount, beats: this.beatCount, lastCue: this.lastCue };
  }

  play(cue: AudioCue, opts?: { gain?: number }): boolean {
    if (!this.enabledFlag) return false;
    // NO se exige `master`: si la creación del master falló, el motor sigue
    // sonando conectando directo a `destination`. Exigirlo convertía un
    // problema menor en un silencio total.
    if (this.state !== 'running' || !this.ctx) return false;

    const nowMs = Date.now();
    if (cue === 'beat') {
      // Limitador de ritmo. Un beep por latido a 180 lpm son 3 tonos/s
      // sostenidos 60 s: no es información, es ruido. Mismo tope que la
      // háptica, porque con los dos canales el usuario sufre el doble.
      if (this.lastBeatMs > 0) {
        const elapsedS = (nowMs - this.lastBeatMs) / 1000;
        if (elapsedS < 1 / this.maxBeats) return false;
      }
      this.lastBeatMs = nowMs;
    }

    try {
      if (cue === 'arrhythmia') this.playArrhythmia(opts?.gain);
      else this.playTone(cue, opts?.gain);
      this.cueCount += 1;
      if (cue === 'beat') this.beatCount += 1;
      this.lastCue = cue;
      return true;
    } catch (err) {
      // Un fallo de audio no puede tumbar la medición ni el bucle de render.
      // El motivo va al log para diagnosticar en dispositivo, pero NO sube el
      // contador: incrementar `cues` por una nota que no se oyó convertiría
      // un sonido ausente en un dato que sí existe.
      logWarn('audioEngine', 'no se pudo reproducir', cue, err);
      return false;
    }
  }

  /**
   * Tono simple con envolvente de latido: ataque de 5 ms y caída exponencial
   * hasta casi silencio. La caída exponencial es lo que lo hace sonar a pulso y
   * no a pitido: un cuadrado con corte seco suena a error del sistema.
   */
  private playTone(cue: AudioCue, gainOverride?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const spec = CUES[cue];
    const t = ctx.currentTime;
    const peak = Math.max(0.0001, gainOverride ?? spec.gain);

    const osc = ctx.createOscillator();
    osc.type = spec.wave;
    osc.frequency.setValueAtTime(spec.freq, t);

    const gain = ctx.createGain();
    // Empieza casi en 0: arrancar en el valor pico produce un "clic" audible en
    // el ataque, que es exactamente el defecto que se quería evitar.
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + spec.dur);

    osc.connect(gain);
    // Destino: el master si existe, si no directo a la salida. Un master
    // ausente degrada el volumen global, nunca el sonido.
    gain.connect(this.master ?? ctx.destination);
    osc.start(t);
    osc.stop(t + spec.dur + 0.02);
  }

  /**
   * Arritmia: dos senos a 740 y 745 Hz. El batido de 5 Hz entre ambos es
   * audible como irregularidad — el sonido ES un ritmo roto, que es lo que la
   * arritmia significa. Un tono simple no habría transmitido el aviso.
   */
  private playArrhythmia(gainOverride?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = CUES.arrhythmia.dur;
    const peak = Math.max(0.0001, gainOverride ?? CUES.arrhythmia.gain);
    const out = this.master ?? ctx.destination;

    for (const f of [740, 745]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(peak, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }
  }

  startBreathCue(periodS = 10): void {
    if (!this.enabledFlag || this.state !== 'running') return;
    this.stopBreathCue();
    this.breathPeriodS = periodS > 0 ? periodS : 10;
    // Reiniciar la fase: el primer tono es siempre inhalación y el timer
    // programa la espiración; sin reset, un reinicio tras stop duplicaba breathIn.
    this.breathPhase = 0;
    this.play('breathIn');
    // Inhalación = 40 % del ciclo, espiración = 60 %: replica `breathCue.ts`.
    // Cada fase programa su propia pausa, que es la mitad de la duración real
    // de esa fase, no el periodo completo.
    this.scheduleBreathPhase(0.4 * this.breathPeriodS);
  }

  private scheduleBreathPhase(seconds: number): void {
    // One-shot: cada fase reprograma la siguiente. Se limpia el timer previo
    // antes de crear el nuevo para no acumular timers huérfanos.
    if (this.breathTimer !== null) {
      clearTimeout(this.breathTimer);
      this.breathTimer = null;
    }
    this.breathTimer = setTimeout(() => {
      this.breathTimer = null;
      if (this.breathPhase === 0) {
        this.breathPhase = 1;
        this.play('breathOut');
        this.scheduleBreathPhase(0.6 * this.breathPeriodS);
      } else {
        this.breathPhase = 0;
        this.play('breathIn');
        this.scheduleBreathPhase(0.4 * this.breathPeriodS);
      }
    }, Math.max(50, seconds * 1000));
  }

  stopBreathCue(): void {
    if (this.breathTimer !== null) {
      clearTimeout(this.breathTimer);
      this.breathTimer = null;
    }
  }

  dispose(): void {
    this.stopBreathCue();
    const ctx = this.ctx;
    this.ctx = null;
    this.master = null;
    if (ctx) {
      try {
        void ctx.close();
      } catch {
        /* el contexto ya estaba cerrado */
      }
    }
  }
}

export function createAudioEngine(deps: AudioEngineDeps = {}): AudioEngine {
  return new AudioEngineImpl(deps);
}

