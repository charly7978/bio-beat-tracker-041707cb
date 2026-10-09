/**
 * PPG 3D SETTINGS — Estado de la capa de visualización 3D del monitor cardíaco.
 *
 * La profundidad 3D (grilla en perspectiva + onda cardíaca RECOSTADA SOBRE
 * ella: el piso ES el plano de la onda, con amplitud convertida en profundidad
 * y la MISMA pinhole 1/z que la grilla) se dibuja en canvas 2D puro mediante
 * proyección en perspectiva (ver `src/lib/ui/ppg3dProjection.ts`).
 * NO usa Three.js / React-Three-Fiber: es más liviano en móvil, no rompe el build y
 * reusa exactamente las mismas coordenadas honestas de la onda 2D.
 *
 * Este store sólo controla la PRESENTACIÓN. La detección de latidos, la amplitud honesta
 * y el barrido temporal siguen funcionando idénticos al modo 2D.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export interface Ppg3DSettings {
  /** Activa el render en perspectiva 3D (true) o el monitor 2D clásico (false). */
  enabled: boolean;
  /**
   * Intensidad de la profundidad [0.6 .. 1.4]. Escala la PROFUNDIDAD que las
   * crestas de la onda ganan sobre el piso de la grilla (WAVE_DEPTH_SPAN:
   * cuánto se hunden hacia el punto de fuga con encogimiento 1/z real por
   * muestra) y la altura de las columnas fiduciales. 1 = calibración por defecto.
   */
  intensity: number;
  toggle: () => void;
  setEnabled: (v: boolean) => void;
  setIntensity: (v: number) => void;
}

export const usePpg3dSettings = create<Ppg3DSettings>()(
  persist(
    (set) => ({
      enabled: false,
      intensity: 1,
      toggle: () => set((s) => ({ enabled: !s.enabled })),
      setEnabled: (v) => set({ enabled: v }),
      setIntensity: (v) => set({ intensity: Math.max(0.6, Math.min(1.4, v)) }),
    }),
    {
      name: 'ppg-3d-settings',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ enabled: s.enabled, intensity: s.intensity }),
    },
  ),
);
