import { memo } from 'react';
import { Activity, Play, RotateCcw, Square } from 'lucide-react';
import { MONITOR_ACTIONS_H } from '@/lib/ui/monitorLayout';

interface ActionButtonsProps {
  isMonitoring: boolean;
  isLabCapture?: boolean;
  onStartMeasurement: () => void;
  onOpenStabilization: () => void;
  onReset: () => void;
}

function ActionButtonsImpl({ isMonitoring, isLabCapture, onStartMeasurement, onOpenStabilization, onReset }: ActionButtonsProps) {
  const primaryLabel = !isMonitoring ? 'Iniciar medición' : isLabCapture ? 'Terminar prueba' : 'Detener';
  return (
    <div
      className="monitor-actions fixed bottom-0 left-0 right-0 z-10"
      role="group"
      aria-label="Controles de medición"
      style={{
        height: `calc(${MONITOR_ACTIONS_H}px + env(safe-area-inset-bottom, 0px))`,
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
    >
      <button
        type="button"
        aria-label={isMonitoring && !isLabCapture ? 'Detener y guardar medición' : primaryLabel}
        onClick={onStartMeasurement}
        className="monitor-action monitor-action--primary"
        data-state={isMonitoring ? 'recording' : 'idle'}
      >
        {isMonitoring ? <Square size={14} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        <span>{primaryLabel}</span>
      </button>

      <button
        type="button"
        aria-label="Reiniciar medición"
        onClick={onReset}
        className="monitor-action"
      >
        <RotateCcw size={15} aria-hidden="true" />
        <span>Reiniciar</span>
      </button>

      <button
        type="button"
        aria-label="Estabilización y laboratorio"
        aria-haspopup="dialog"
        title="Ver la estabilización y el laboratorio"
        onClick={onOpenStabilization}
        className="monitor-action"
      >
        <Activity size={16} aria-hidden="true" />
        <span>Laboratorio</span>
      </button>
    </div>
  );
}

export const ActionButtons = memo(ActionButtonsImpl);
