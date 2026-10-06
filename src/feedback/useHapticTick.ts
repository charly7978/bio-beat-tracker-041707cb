import { useCallback, useEffect, useRef } from 'react';
import type { MeasurementPhase } from '@/design/phaseModel';
import { createFeedbackHub, type FeedbackHub } from './feedbackHub';
import type { HapticSignature } from './hapticLanguage';
import type { HapticContext } from './hapticPolicy';
import type { AudioEngine, AudioCue } from './audioEngine';

/**
 * PUENTE ENTRE LA SEÑAL REAL Y LA POLÍTICA HÁPTICA.
 *
 * El hub y la política son puros y no saben de React. Este hook es el único
 * lugar donde se junta lo que el pipeline publica (`isPeak`, SQI, BPM, fase)
 * con lo que la política decide. Sin él, cada componente tendría que montar su
 * propio contexto, y es exactamente así como dos pantallas empiezan a
 * contradecirse sobre cuándo vibrar.
 *
 * DOS DETALLES QUE NO SON ESTÉTICOS:
 *
 * 1. `isPeak` es un FLAG, no un evento. El detector lo mantiene en `true`
 *    durante los frames que cubre un mismo latido. Si se llamara a `onBeat` en
 *    cada frame con `isPeak === true`, se vibraría al ritmo de los FPS (60 Hz),
 *    no al del corazón. Por eso solo se dispara en el FLANCO de subida, que es
 *    cuando el pipeline ha detectado un latido nuevo. El flanco se guarda en un
 *    ref para que un re-render que re-evalúe `isPeak` no vuelva a marcar.
 *
 * 2. El BPM se empuja al hub con un efecto, no se lee del contexto. El
 *    limitador de ritmo necesita conocer la cadencia para decidir cada
 *    cuántos latidos pulsa, y esa cadencia solo existe mientras hay señal
 *    creíble.
 */

export interface UseHapticTickArgs {
  /** Fase publicada por `derivePhase`. */
  phase: MeasurementPhase;
  /** SQI 0–100 tal cual lo publica el pipeline (puede ser inválido). */
  sqi: number;
  /** El pipeline detectó un latido en este frame. */
  isPeak: boolean;
  /** Cadencia mostrada; 0 o `null` si no hay lectura creíble. */
  bpm: number | null | undefined;
  /** Preferencia del usuario. */
  enabled: boolean;
  /** `prefers-reduced-motion`. */
  reducedMotion: boolean;
  /** Modo de captura. No altera la política; se propaga por honestidad. */
  mode?: 'finger' | 'gym';
  /** Motor de audio. Inyectable para tests; sin él, no hay beep. */
  audio?: AudioEngine | null;
  /** Permite inyectar un hub en tests. */
  hub?: FeedbackHub;
}

/**
 * Un solo hub por carga de la app.
 *
 * Que sea global y no uno por componente importa por la DEDUPLICACIÓN: si cada
 * botón tuviera su propio hub, dos toques del mismo dedo en componentes
 * distintos no se podrían silenciar entre sí, y el mismo latido marcado desde
 * dos sitios sonaría doble.
 */
let sharedHub: FeedbackHub | null = null;

export function getSharedFeedbackHub(): FeedbackHub {
  if (!sharedHub) sharedHub = createFeedbackHub();
  return sharedHub;
}

/** Solo para tests: permite inyectar un hub compartido. */
export function setSharedFeedbackHub(hub: FeedbackHub | null): void {
  sharedHub = hub;
}

export interface HapticTickHandle {
  /** Emite una firma puntual. Devuelve `true` si realmente se vibró. */
  notify: (signature: HapticSignature) => boolean;
  /** Reproduce una pista de audio suelta (sin componente táctil). */
  playAudio: (cue: AudioCue) => boolean;
  /** El hub en uso, para diagnóstico o preferencias. */
  hub: FeedbackHub;
  /** Estado de ambos canales, para el log de arranque. */
  channels(): { haptics: string; audio: string };
}

export function useHapticTick(args: UseHapticTickArgs): HapticTickHandle {
  const { phase, sqi, isPeak, bpm, enabled, reducedMotion, mode } = args;
  const hub = args.hub ?? getSharedFeedbackHub();

  // El contexto se lee por callback para no recrearlo 60 veces por segundo.
  const ctxRef = useRef<HapticContext>({
    phase,
    sqi,
    hasRealBeat: false,
    enabled,
    reducedMotion,
    mode,
  });
  ctxRef.current = {
    phase,
    sqi,
    // El flanco se calcula más abajo; aquí va "no" para que un notify suelto
    // nunca se confunda con un latido.
    hasRealBeat: false,
    enabled,
    reducedMotion,
    mode,
  };

  const notify = useCallback(
    (signature: HapticSignature): boolean => hub.notify(signature, ctxRef.current),
    [hub],
  );

  // El audio viaja por un camino PARALELO al háptico, no dentro de él: son
  // canales independientes y el usuario puede tener uno activo y el otro no.
  // Encadenarlos en el hub haría imposible escuchar sin vibrar.
  const audioRef = useRef<AudioEngine | null>(args.audio ?? null);
  audioRef.current = args.audio ?? null;

  const playAudio = useCallback((cue: AudioCue): boolean => {
    const engine = audioRef.current;
    return engine ? engine.play(cue) : false;
  }, []);

  const channels = useCallback(
    () => ({
      haptics: `${hub.backend}${hub.supported ? '' : ' (sin soporte)'}`,
      audio: audioRef.current ? audioRef.current.state : 'sin motor',
    }),
    [hub],
  );

  // Preferencias: se traducen a interruptores del hub, no a condiciones
  // repartidas. Así "apagado" significa lo mismo en botones y en latidos.
  useEffect(() => {
    hub.setEnabled(enabled);
  }, [hub, enabled]);

  useEffect(() => {
    hub.setReducedMotion(reducedMotion);
  }, [hub, reducedMotion]);

  // Cadencia para el limitador de ritmo. Se ignora un BPM no creíble: un 0 o
  // un NaN haría que el limitador no pulse nunca.
  useEffect(() => {
    if (typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0) {
      hub.setBpm(bpm);
    } else {
      hub.setBpm(0);
    }
  }, [hub, bpm]);

  // Pulso por latido, en el FLANCO DE SUBIDA de `isPeak`.
  //
  // Táctil y sonoro comparten flanco pero NO decisión: cada canal aplica la
  // suya. El usuario puede tener el sonido apagado y seguir sintiendo, o al
  // revés. Encadenarlos en un solo booleano haría imposible esa elección.
  const wasPeak = useRef(false);
  useEffect(() => {
    if (isPeak && !wasPeak.current) {
      wasPeak.current = true;
      hub.onBeat({ ...ctxRef.current, hasRealBeat: true });
      // El beep comparte flanco con el pulso y lleva SU PROPIO limitador de
      // ritmo dentro del motor: `play('beat')` se descarta solo si no ha
      // pasado el tiempo mínimo desde el último tono.
      audioRef.current?.play('beat');
    } else if (!isPeak) {
      wasPeak.current = false;
    }
  }, [hub, isPeak, phase, sqi, enabled, reducedMotion]);

  return { notify, playAudio, hub, channels };
}
