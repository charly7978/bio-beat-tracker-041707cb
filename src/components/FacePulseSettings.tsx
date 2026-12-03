import { useState } from 'react';
import { ScanFace } from 'lucide-react';
import {
  isFacePulseEnabled,
  setFacePulseEnabled,
} from '@/lib/face/facePulsePreference';

/**
 * Interruptor del canal de pulso facial (rPPG). Opt-in: abre la cámara
 * frontal en paralelo a la trasera durante la medición — duplica la carga
 * del sensor y puede reducir el rendimiento en dispositivos de gama media.
 * Solo muestra una etiqueta de referencia; nunca cambia las mediciones.
 */
export function FacePulseSettings() {
  const [enabled, setEnabled] = useState(isFacePulseEnabled);

  const toggle = () => {
    const next = !enabled;
    setFacePulseEnabled(next);
    setEnabled(next);
  };

  return (
    <div className="settings-panel rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-bold text-white">
          <ScanFace className="w-4 h-4 text-sky-300" /> PULSO FACIAL
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Pulso facial"
          onClick={toggle}
          className={`relative h-6 w-11 rounded-full transition-colors ${enabled ? 'bg-emerald-500' : 'bg-zinc-700'}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${enabled ? 'left-[22px]' : 'left-0.5'}`} />
        </button>
      </div>
      <p className="text-[10px] leading-snug text-zinc-500">
        Usa la cámara frontal en paralelo para mostrar el ritmo cardíaco
        estimado desde el rostro. Consume más batería y puede ralentizar la
        app en teléfonos de gama media; déjalo apagado si notas tirones.
      </p>
    </div>
  );
}
