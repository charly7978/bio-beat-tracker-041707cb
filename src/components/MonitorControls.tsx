import { ArrowLeft, ArrowRight, Minus, Plus, Radio, ScanLine, SlidersHorizontal, Tags } from 'lucide-react';
import { useState } from 'react';
import type { useMonitorViewport } from '@/hooks/useMonitorViewport';
import type { PpgLayout } from '@/lib/ui/ppgCanvasRenderer';
import { splitMorphologyPlot } from '@/lib/ui/monitorLayout';

type Props = {
  viewport: ReturnType<typeof useMonitorViewport>;
  layout: PpgLayout;
  isMonitoring: boolean;
  hasSamples: boolean;
  hybrid: boolean;
  onToggleHybrid: () => void;
  analysisMode: 'ecg' | 'derivatives';
  onToggleAnalysisMode: () => void;
};

export function MonitorControls({ viewport: v, layout, isMonitoring, hasSamples, hybrid, onToggleHybrid, analysisMode, onToggleAnalysisMode }: Props) {
  const [toolsOpen, setToolsOpen] = useState(false);
  const hybridAvailable = splitMorphologyPlot(layout, true).morphology.h > 0;
  return <>
    <button type="button" className="app-top-action monitor-view-trigger" aria-expanded={toolsOpen}
      aria-controls="monitor-view-tools" onClick={() => setToolsOpen(open => !open)} title="Vista de la onda" aria-label="Vista de la onda">
      <SlidersHorizontal size={18} />
    </button>
    <div id="monitor-view-tools" className="monitor-view-controls" hidden={!toolsOpen}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        setToolsOpen(false);
        event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.monitor-view-trigger')?.focus();
      }}>
      <div className="monitor-control-group" aria-label="Escala temporal">
        <button className="monitor-icon-button" aria-label="Alejar señal" disabled={v.windowMs >= 8000} onClick={() => v.changeWindow(v.windowMs * 1.5)}><Minus size={16} /></button>
        <output aria-label="Ventana temporal" className="monitor-scale">{(v.windowMs / 1000).toFixed(1)} s</output>
        <button className="monitor-icon-button" aria-label="Acercar señal" disabled={v.windowMs <= 1000} onClick={() => v.changeWindow(v.windowMs / 1.5)}><Plus size={16} /></button>
      </div>
      <button className="monitor-tool" aria-pressed={v.annotations} onClick={v.toggleAnnotations}><Tags size={16} /> Anotaciones</button>
      <button className="monitor-tool" disabled={!hasSamples && !v.inspecting} aria-pressed={v.inspecting} onClick={() => {
        if (v.inspecting) v.returnLive();
        else v.inspect();
        setToolsOpen(false);
      }}>{v.inspecting ? <Radio size={16} /> : <ScanLine size={16} />}{v.inspecting ? 'Volver en vivo' : 'Inspeccionar'}</button>
      <button className="monitor-tool" disabled={!hybridAvailable} aria-pressed={hybrid && hybridAvailable}
        title={hybridAvailable ? 'Mostrar un canal de análisis' : 'Hace falta más altura para mostrar el análisis'}
        onClick={onToggleHybrid}>Canal de análisis</button>
      {hybrid && hybridAvailable && <button className="monitor-tool" onClick={onToggleAnalysisMode}
        aria-label={analysisMode === 'ecg' ? 'Cambiar a derivadas ópticas' : 'Cambiar a ECG estimado'}>
        {analysisMode === 'ecg' ? 'ECG estimado' : 'Derivadas VPG/APG'}
      </button>}
    </div>
    {v.inspecting && <div className="monitor-inspection-nav" style={{ bottom: layout.height - (layout.contentBottom ?? layout.height) + 42 }}>
      <button className="monitor-icon-button" aria-label="Ver señal anterior" onClick={() => v.pan(-v.windowMs / 4)}><ArrowLeft size={16} /></button>
      <span>Inspección 3D<small>{isMonitoring ? 'La captura continúa' : 'Registro de la sesión'}</small></span>
      <button className="monitor-icon-button" aria-label="Ver señal posterior" onClick={() => v.pan(v.windowMs / 4)}><ArrowRight size={16} /></button>
      <button className="monitor-icon-button" aria-label="Volver a señal en vivo" onClick={v.returnLive}><Radio size={17} /></button>
    </div>}
    <p id="monitor-gestures" className="sr-only">Pellizca para cambiar el tiempo visible. Toca para inspeccionar. En inspección, arrastra o usa flechas para explorar. Pulsa Escape para volver en vivo.</p>
  </>;
}
