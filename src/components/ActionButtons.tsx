import React from 'react';
import { Play, Square, RotateCcw } from 'lucide-react';

interface ActionButtonsProps {
  isMonitoring: boolean;
  onStartMeasurement: () => void;
  onReset: () => void;
}

export function ActionButtons({ isMonitoring, onStartMeasurement, onReset }: ActionButtonsProps) {
  return (
    <div
      className="monitor-actions fixed bottom-0 left-0 right-0 z-10"
      style={{
        height: 'calc(64px + env(safe-area-inset-bottom, 0px))',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
    >
      <div className="monitor-session-state" aria-hidden="true"><span className={isMonitoring ? 'signal-dot active' : 'signal-dot'} /><div><strong>{isMonitoring ? 'SESIÓN EN CURSO' : 'TODO EMPIEZA CON UNA BUENA SEÑAL'}</strong><span>{isMonitoring ? 'Mantén un apoyo suave y estable' : 'Captura óptica · análisis de morfología'}</span></div></div>
      <button
        type="button"
        aria-label={isMonitoring ? 'Detener y guardar medición' : 'Iniciar medición'}
        onClick={onStartMeasurement}
        className={`monitor-primary-control group flex items-center justify-center gap-2 font-bold text-xs tracking-widest uppercase ${isMonitoring ? 'is-stopping' : 'is-starting'}`}
      >
        {isMonitoring ? (
          <>
            <Square className="w-3.5 h-3.5 fill-current text-red-400" />
            <span>DETENER</span>
          </>
        ) : (
          <>
            <Play className="w-3.5 h-3.5 fill-current text-emerald-400" />
            <span>INICIAR</span>
          </>
        )}
      </button>

      <button
        type="button"
        aria-label="Reiniciar medición"
        onClick={onReset}
        className="monitor-reset-control flex items-center justify-center gap-2 font-semibold text-xs tracking-wider uppercase"
      >
        <RotateCcw className="w-3.5 h-3.5 text-zinc-400 group-hover:text-white" />
        <span>REINICIAR</span>
      </button>
    </div>
  );
}

