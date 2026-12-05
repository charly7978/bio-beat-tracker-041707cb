import { useState } from 'react';
import { Download, FlaskConical } from 'lucide-react';
import type { AcquisitionVariant } from '@/lib/finger/acquisitionLabEvents';
import type { AcquisitionTrace } from '@/lib/finger/acquisitionTrace';
import './AcquisitionLabPanel.css';

interface AcquisitionLabPanelProps {
  isMonitoring: boolean;
  isRecording: boolean;
  completed: AcquisitionTrace | null;
  onStart: (variant: AcquisitionVariant) => void;
  onStop: () => void;
}

const RESULTS: Record<AcquisitionTrace['endReason'], string> = {
  completed: 'Señal verificada',
  stopped: 'Sin confirmación durante el intento',
  camera_error: 'La cámara no abrió',
  timeout: 'Tiempo agotado',
  interrupted: 'Intento interrumpido',
};

const VARIANTS: ReadonlyArray<{ id: AcquisitionVariant; label: string; detail: string }> = [
  { id: 'baseline', label: 'Captura base', detail: 'Usa la búsqueda habitual de la cámara.' },
  { id: 'biomind', label: 'Con asistente', detail: 'BioMind propone regiones y el DSP decide si reubica la búsqueda.' },
];

const seconds = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });

function download(trace: AcquisitionTrace): void {
  const blob = new Blob([JSON.stringify(trace)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const date = new Date().toISOString().replace(/[:.]/g, '-');
  link.download = `bio-beat-${trace.variant}-${date}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AcquisitionLabPanel({ isMonitoring, isRecording, completed, onStart, onStop }: AcquisitionLabPanelProps) {
  const [variant, setVariant] = useState<AcquisitionVariant>('biomind');
  const [exportError, setExportError] = useState(false);
  const afterCamera = completed?.firstSignal && completed.cameraReadyMs !== undefined
    ? Math.max(0, completed.firstSignal.atMs - completed.cameraReadyMs) : undefined;

  return (
    <section className="acquisition-lab" aria-labelledby="acquisition-lab-title">
      <div className="acquisition-lab-header">
        <FlaskConical aria-hidden="true" size={20} />
        <div>
          <h2 id="acquisition-lab-title">BioMind Lab</h2>
          <p>Compará cómo se obtiene la primera señal. El registro incluye tiempos y estadísticas ópticas. Queda en este dispositivo hasta que lo exportes.</p>
        </div>
      </div>
      <fieldset className="acquisition-lab-variants" disabled={isMonitoring}>
        <legend className="sr-only">Modo de prueba</legend>
        {VARIANTS.map(choice => (
          <label className="acquisition-lab-option" key={choice.id}>
            <input
              type="radio"
              name="acquisition-variant"
              value={choice.id}
              checked={choice.id === variant}
              onChange={() => setVariant(choice.id)}
            />
            <span><strong>{choice.label}</strong><small>{choice.detail}</small></span>
          </label>
        ))}
      </fieldset>
      <div className="acquisition-lab-actions">
        <button
          type="button"
          className="instrument-primary-action"
          disabled={isMonitoring && !isRecording}
          onClick={() => {
            setExportError(false);
            if (isRecording) onStop();
            else onStart(variant);
          }}
        >
          {isRecording ? 'Terminar intento' : 'Iniciar prueba'}
        </button>
        {isMonitoring && !isRecording && !completed &&
          <p className="acquisition-lab-help">Terminá la medición activa para iniciar una prueba.</p>}
        {completed && !isRecording && (
          <button
            type="button"
            className="acquisition-lab-export"
            onClick={() => {
              try {
                download(completed);
                setExportError(false);
              } catch {
                setExportError(true);
              }
            }}
          >
            <Download size={16} aria-hidden="true" /> Exportar JSON
          </button>
        )}
      </div>
      {exportError && <p className="acquisition-lab-help" role="alert">El navegador no pudo descargar el archivo.</p>}
      {completed && !isRecording && (
        <div className="acquisition-lab-result" role="status">
          <p><strong>{RESULTS[completed.endReason]}</strong> · {VARIANTS.find(choice => choice.id === completed.variant)?.label}</p>
          <dl>
            <div><dt>Desde cámara lista</dt><dd>{afterCamera === undefined ? '—' : `${seconds.format(afterCamera / 1000)} s`}</dd></div>
            <div><dt>Cuadros procesados</dt><dd>{completed.frames.acked}</dd></div>
            <div><dt>Pausas mayores a 100 ms</dt><dd>{completed.frames.timed > 1 ? completed.frames.gapsOver100Ms : '—'}</dd></div>
          </dl>
          {completed.droppedEvents > 0 && <p>El archivo alcanzó su límite de eventos.</p>}
        </div>
      )}
    </section>
  );
}
