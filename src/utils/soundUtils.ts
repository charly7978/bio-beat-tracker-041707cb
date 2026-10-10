// Tono de FINALIZACIÓN de medición usando Web Audio API.
//
// VÍA ÚNICA para el evento discreto "sesión terminada" (llamado solo desde
// `useMeasurementSession.finalizeMeasurement`). Todo lo rítmico (latido,
// fase, arritmia) vive en `src/feedback/audioEngine.ts` y sale por el hub;
// este triple beep ascendente [880, 1100, 1320] es el único sonido fuera del
// hub, exento y auditado en `scripts/check-feedback.mjs` (EXEMPT: no es señal
// rítmica y la preferencia de audio la aplica quien lo llama).
// Si algún día el hub expone un cue terminal con unlock garantizado en este
// punto del flujo, este archivo pasa a delegar en él sin cambiar su firma.
import { createLogger } from './logger';

const log = createLogger('soundUtils');
let audioCtx: AudioContext | null = null;

const getAudioContext = (): AudioContext => {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  }
  return audioCtx;
};

/**
 * Tono de finalización profesional: triple beep ascendente
 */
export const playCompletionSound = () => {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const frequencies = [880, 1100, 1320]; // A5, C#6, E6 (acorde mayor)
    const durations = [0.12, 0.12, 0.25];
    let offset = 0;

    frequencies.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + offset);

      gain.gain.setValueAtTime(0, now + offset);
      gain.gain.linearRampToValueAtTime(0.3, now + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + durations[i]);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + offset);
      osc.stop(now + offset + durations[i] + 0.05);

      offset += durations[i] + 0.06;
    });
  } catch (e) {
    log.warn('Audio no disponible:', e);
  }
};



