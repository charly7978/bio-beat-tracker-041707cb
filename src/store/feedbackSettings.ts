/**
 * PREFERENCIAS DE RETROALIMENTACIÓN — Háptica y audio, por separado.
 *
 * POR QUÉ UN STORE Y NO UN `useState` EN EL COMPONENTE. La preferencia tiene
 * que cumplir dos cosas que un estado local no puede:
 *
 *   1. SOBREVIVIR al desmontaje. `PPGSignalMeter` se desmonta al cambiar de
 *      pestaña o al rotar en algunos WebView. Con estado local, la preferencia
 *      volvería a su valor por defecto sin que el usuario lo hubiera pedido.
 *   2. SER UNA SOLA VERDAD. Si el botón de "táctil" y el pulso por latido
 *      leyeran cada uno su propia copia, podrían discrepar durante un frame: el
 *      usuario vería el interruptor apagado y sentiría un latido.
 *
 * SEPARACIÓN TÁCTIL / AUDIO, Y POR QUÉ NO UNA SOLA PALANCA. Son sentidos
 * distintos con rutinas distintas: el táctil se satura (suficiente vibración
 * continua molesta), el audio satura el oído (y además depende de que el
 * usuario pueda estar en una consulta o en un transporte público). Un único
 * "feedback" apagaría las dos cosas, y apagar el táctil no debería callar una
 * confirmación sonora que el usuario sigue necesitando.
 *
 * `prefers-reduced-motion` NO es un ajuste de esta app: es del sistema. Se lee
 * aparte y solo everga el canal RÍTMICO, nunca las confirmaciones. Ver
 * `hapticPolicy.ts`.
 */
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';

export interface FeedbackSettings {
  /** Canal táctil. Afecta a latidos, confirmaciones y alertas. */
  hapticsEnabled: boolean;
  /** Canal sonoro. Afecta a tono de latido y avisos. */
  audioEnabled: boolean;
  setHapticsEnabled: (v: boolean) => void;
  setAudioEnabled: (v: boolean) => void;
  toggleHaptics: () => void;
  toggleAudio: () => void;
}

export const useFeedbackSettings = create<FeedbackSettings>()(
  persist(
    (set) => ({
      // Ambos canales ENCENDIDOS por decisión explícita del usuario. Antes el
      // audio arrancaba apagado por mi cuenta, como cautela propia. Ahora los dos
      // salen activos, y el conmutor sigue ahí para quien quiera apagarlos.
      hapticsEnabled: true,
      audioEnabled: true,
      setHapticsEnabled: (v) => set({ hapticsEnabled: v }),
      setAudioEnabled: (v) => set({ audioEnabled: v }),
      toggleHaptics: () => set((s) => ({ hapticsEnabled: !s.hapticsEnabled })),
      toggleAudio: () => set((s) => ({ audioEnabled: !s.audioEnabled })),
    }),
    {
      name: 'feedback-settings',
      // v2: el audio pasa a_ENABLED por defecto. Sin esta migración el cambio
      // NO habría surtido efecto en quien ya tuviera la app instalada: al estar
      // persistido, el `false` guardado habría ganado siempre al default nuevo.
      version: 2,
      storage: createJSONStorage(() => localStorage),
      /**
       * Por qué el audio ahora arranca ENCENDIDO y antes apagado: por decisión
       * explícita del usuario, que lo pidió al pedir la app "encendida". Mi
       * cautela inicial era razonable en abstracto —un tono de aviso no se
       * pide en el bolsillo de alguien— pero es el usuario quien decide qué le
       * resulta bothersome, y el conmutor sigue ahí para cambiarlo.
       *
       * Solo se fuerza `true` una vez (al migrar). A partir de ahí manda lo que
       * el usuario elija: si lo apaga, se queda apagado.
       */
      migrate: (persisted, version) => {
        const prev = (persisted ?? {}) as Partial<FeedbackSettings>;
        if (version < 2) return { ...prev, audioEnabled: true };
        return prev;
      },
      partialize: (s) => ({ hapticsEnabled: s.hapticsEnabled, audioEnabled: s.audioEnabled }),
    },
  ),
);
