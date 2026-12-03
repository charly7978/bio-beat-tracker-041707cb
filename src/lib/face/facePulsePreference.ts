/**
 * Preferencia del canal de pulso facial (rPPG).
 *
 * El canal abre la cámara frontal en paralelo a la trasera durante la
 * medición y lee cuadros a ~15 fps en el hilo principal. En dispositivos
 * de gama media eso puede saturar el pipeline completo, por eso la
 * función es OPT-IN: apagada por defecto, se activa desde Ajustes.
 * Solo alimenta la etiqueta "CARA:" — nunca incide en las mediciones.
 */
const PREF_KEY = 'bioBeat.facePulse.enabled';
const CHANGE_EVENT = 'bio-beat:face-pulse-pref';

export function isFacePulseEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function setFacePulseEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, enabled ? '1' : '0');
  } catch {
    /* almacenamiento no disponible */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }
}

export function subscribeFacePulsePref(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}
