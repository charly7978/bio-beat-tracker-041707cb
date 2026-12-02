/**
 * Política de sesión de contacto: qué sobrevive a un microcorte.
 *
 * Un microcorte (deslizamiento, ajuste de exposición, pausa breve de la cámara)
 * interrumpe la SEÑAL, no la medición: los cuadros malos no alimentan ningún
 * estimador, pero los valores ya medidos no se borran por ello. La sesión solo
 * se da por terminada cuando el contacto falta de forma sostenida.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const { SESSION_RESET_MS, HR_DISPLAY_HOLD_MS } = VITAL_THRESHOLDS.CONTACT;

/** La sesión expira tras SESSION_RESET_MS sin contacto usable (reloj, no cuadros). */
export function contactSessionExpired(lastContactMs: number, nowMs: number): boolean {
  if (!(lastContactMs > 0) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastContactMs >= SESSION_RESET_MS;
}

/**
 * Pulso a mostrar cuando este cuadro no trae uno nuevo: el último MEDIDO, y
 * solo mientras el dedo sigue apoyado y esa medición es reciente. No extrapola
 * ni promedia; pasado el plazo devuelve 0 (sin lectura).
 */
export function heldHeartRate(input: {
  lastBpm: number;
  lastBpmAtMs: number;
  nowMs: number;
  hasUsableContact: boolean;
}): number {
  if (!input.hasUsableContact || !(input.lastBpm > 0) || !(input.lastBpmAtMs > 0)) return 0;
  const age = input.nowMs - input.lastBpmAtMs;
  return age >= 0 && age < HR_DISPLAY_HOLD_MS ? input.lastBpm : 0;
}
