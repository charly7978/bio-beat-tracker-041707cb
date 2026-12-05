/**
 * PPG 3D SETTINGS — Estado de la capa de visualización 3D del monitor cardíaco.
 *
 * La profundidad 3D (grilla en perspectiva + cinta de onda extruida) se dibuja en
 * canvas 2D puro mediante proyección en perspectiva (ver `src/lib/ui/ppg3dProjection.ts`).
 * NO usa Three.js / React-Three-Fiber: es más liviano en móvil, no rompe el build y
 * reusa exactamente las mismas coordenadas honestas de la onda.
 *
 * El monitor es 3D nativo: ya no existe modo 2D. Este store sólo controla la
 * intensidad de la profundidad. La detección de latidos, la amplitud honesta y
 * el barrido temporal no dependen de la presentación.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export interface Ppg3DSettings {
  /**
   * Intensidad de la profundidad [0.6 .. 1.4]. Escala la inclinación del piso y la
   * altura máxima de la cinta de onda. 1 = calibración por defecto.
   */
  intensity: number;
  setIntensity: (v: number) => void;
}

export const usePpg3dSettings = create<Ppg3DSettings>()(
  persist(
    (set) => ({
      intensity: 1,
      setIntensity: (v) => set({ intensity: Math.max(0.6, Math.min(1.4, v)) }),
    }),
    {
      name: 'ppg-3d-settings',
      version: 3,
      // El monitor es 3D nativo: se descarta cualquier `enabled` persistido.
      migrate: (persistedState) => {
        const saved = (persistedState ?? {}) as Partial<Ppg3DSettings>;
        return {
          intensity: typeof saved.intensity === 'number' ? saved.intensity : 1,
        } as Ppg3DSettings;
      },
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ intensity: s.intensity }),
    },
  ),
);
