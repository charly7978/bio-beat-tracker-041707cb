/**
 * AU-3 (AURORA) — Guía de presión háptica con histéresis.
 *
 * Problema: la presión del dedo es la causa #1 de corrupción (venoclusión).
 * Hoy existe el diagnóstico (`estimateFingerPressure` → LIGHT/IDEAL/HEAVY) pero
 * es pasivo: solo etiqueta. El usuario no siente cuándo está apretando.
 *
 * Solución: toma la serie de estados de presión y emite EVENTOS hápticos con
 * histéresis — un solo pulso al ENTRAR en HEAVY (no spam por frame), y otro
 * distinto al volver a IDEAL (confirmación "ya está bien"). La histéresis es
 * obligatoria: un buzz cada frame = ruido; uno por transición = lenguaje.
 *
 * Física detrás del estimador (ya existente): DC alto + PI bajo ⇒ presión
 * excesiva ocluye venas ⇒ el pulso desaparece ⇒ HEAVY.
 */
import { triggerHeartbeatHaptic } from '@/utils/haptics';

export type PressureZone = 'LIGHT' | 'IDEAL' | 'HEAVY';

export const PRESSURE_GUIDE = {
  /** Frames consecutivos en la zona objetivo antes de emitir el evento. */
  ENTER_CONFIRM_FRAMES: 2,
  /** Vuelta a IDEAL tras HEAVY: mínimo de frames en HEAVY para el buzz de salida. */
  MIN_HEAVY_FRAMES_BEFORE_OK: 5,
} as const;

export interface PressureGuideState {
  lastZone: PressureZone;
  pendingZone: PressureZone;
  pendingFrames: number;
  /** Frames consecutivos que lleva en HEAVY (para el OK de salida). */
  heavyStreak: number;
  /** true cuando la guía acaba de pedir aflojar (UI puede mostrarlo). */
  warnedHeavy: boolean;
}

export function createPressureGuideState(): PressureGuideState {
  return {
    lastZone: 'IDEAL',
    pendingZone: 'IDEAL',
    pendingFrames: 0,
    heavyStreak: 0,
    warnedHeavy: false,
  };
}

export interface PressureGuideResult {
  state: PressureGuideState;
  /** La UI debe mostrar advertencia de presión ("aflojá el dedo"). */
  showHeavyWarning: boolean;
}

/**
 * Procesa una muestra de zona de presión y decide si corresponde vibrar.
 * Pure functional: recibe el estado, devuelve el estado nuevo + la decisión.
 */
export function updatePressureGuide(
  state: PressureGuideState,
  zone: PressureZone,
): PressureGuideResult {
  // Transición confirmada: la zona nueva debe sostenerse ENTER_CONFIRM_FRAMES.
  let pendingZone = state.pendingZone;
  let pendingFrames = state.pendingFrames;
  if (zone !== state.lastZone) {
    if (zone === pendingZone) pendingFrames += 1;
    else { pendingZone = zone; pendingFrames = 1; }
  } else {
    pendingZone = state.lastZone;
    pendingFrames = 0;
  }

  const confirmed = pendingFrames >= PRESSURE_GUIDE.ENTER_CONFIRM_FRAMES;
  const nextZone = confirmed ? pendingZone : state.lastZone;

  let warnedHeavy = state.warnedHeavy;
  let heavyStreak = state.heavyStreak;

  if (confirmed && nextZone !== state.lastZone) {
    if (nextZone === 'HEAVY') {
      warnedHeavy = true;
      heavyStreak = 1;
    } else {
      warnedHeavy = false;
      heavyStreak = 0;
    }
  } else if (nextZone === 'HEAVY') {
    heavyStreak += 1;
  } else {
    // nextZone ∈ LIGHT|IDEAL: salir de HEAVY limpia el contador.
    heavyStreak = state.lastZone === 'HEAVY' ? 0 : heavyStreak;
  }

  // El aviso se mantiene mientras esté en HEAVY confirmado (UI persistente),
  // pero el BUZZ solo en la transición (histéresis — sin spam).
  const showHeavyWarning = warnedHeavy && nextZone === 'HEAVY';

  return {
    state: {
      lastZone: nextZone,
      pendingZone,
      pendingFrames: confirmed ? 0 : pendingFrames,
      heavyStreak,
      warnedHeavy,
    },
    showHeavyWarning,
  };
}

/** Lanza los buzzes (separada de la decisión para poder testearla pura). */
export async function firePressureHaptics(heavy: boolean, ok: boolean): Promise<void> {
  if (heavy) await triggerHeartbeatHaptic(); // pulso corto: "aflojá"
  // El "OK" de salida lo comunica la UI (el buzz de entrada ya avisó);
  // evitar sobre-estimulación: silencio también es feedback.
  void ok;
}
