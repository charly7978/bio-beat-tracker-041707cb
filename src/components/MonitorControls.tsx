import { memo } from 'react';
import { Focus, Minus, Plus, ScanLine, ArrowLeft, ArrowRight, Radio, Minimize2, Tags, Wind, Flag } from 'lucide-react';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { useMonitorViewport } from '@/hooks/useMonitorViewport';
import type { PpgLayout } from '@/lib/ui/ppgCanvasRenderer';
import type { AnalysisMode } from '@/lib/ui/monitorViewport';
import { computeMonitorViewControls, hasInlineMonitorControls, splitMorphologyPlot } from '@/lib/ui/monitorLayout';

type Props = { viewport: ReturnType<typeof useMonitorViewport>; layout: PpgLayout; quality: number; signalVerified: boolean; isMonitoring: boolean; hasSamples: boolean; hybrid: boolean; onToggleHybrid: () => void; analysisMode: AnalysisMode; onToggleAnalysisMode: () => void; onMarkEvent?: () => void };

const ANALYSIS_LABEL = { derivatives: 'VPG/APG', beats: 'LATIDOS', ecg: 'ECG IA', poincare: 'RITMO' } as const;
const ANALYSIS_NEXT = {
  derivatives: 'Mostrar latidos superpuestos',
  beats: 'Mostrar ECG estimado por modelo entrenado',
  ecg: 'Mostrar Poincaré y tacograma RR en vivo',
  poincare: 'Mostrar derivadas ópticas VPG y APG',
} as const;

function MonitorControlsImpl({ viewport: v, layout, quality, signalVerified, isMonitoring, hasSamples, hybrid, onToggleHybrid, analysisMode, onToggleAnalysisMode, onMarkEvent }: Props) {
  const wide = layout.width >= 1024 && layout.height >= 600;
  const inline = hasInlineMonitorControls(layout.width, layout.height);
  const hybridAvailable = splitMorphologyPlot(layout.plot, true, layout.contentBottom).morphology.h > 0;
  const showHybrid = hybrid && hybridAvailable;
  const showQuality = isMonitoring && Number.isFinite(quality) && (quality > 0 || hasSamples);
  const qualityTone = !showQuality ? '' : quality < VITAL_THRESHOLDS.QUALITY.MIN_FOR_HR ? 'quality-low'
    : signalVerified && quality >= VITAL_THRESHOLDS.QUALITY.MIN_FOR_CLINICAL ? 'quality-strong' : 'quality-usable';
  const controlWidth = inline ? layout.width - layout.plot.x * 2 : layout.plot.w;
  const toolbarTop = wide ? layout.header.h : layout.metrics.y + layout.metrics.h;
  const toolbarStyle = layout.toolbar
    ? { top: layout.toolbar.y, left: layout.toolbar.x, right: 'auto', width: layout.toolbar.w, height: layout.toolbar.h }
    : { top: toolbarTop, left: layout.plot.x, right: 'auto', width: controlWidth * (inline ? .55 : 1) };
  // Los controles de vista tienen fila propia bajo la onda: no tapan canales.
  const { top: viewTop, left: viewLeft, width: viewWidth } = computeMonitorViewControls(layout);
  return <>
    <div className="monitor-toolbar" style={toolbarStyle}>
      <div className="monitor-channel"><span className={`signal-dot ${qualityTone}`} aria-hidden="true" />
        <strong>PPG</strong>
        <span
          className={`monitor-quality ${qualityTone}`}
          aria-label={showQuality ? `Índice de calidad de señal ${Math.round(quality)} por ciento` : 'Calidad de señal no disponible'}
        >SQI {showQuality ? `${Math.round(quality)}%` : '—'}</span>
      </div>
      <div className="monitor-modes">
        <button type="button" className="monitor-hybrid-toggle" disabled={!hybridAvailable} aria-pressed={showHybrid} onClick={onToggleHybrid} title={hybridAvailable ? 'Combinar PPG con el modelo entrenado o las derivadas ópticas' : 'La vista híbrida necesita más altura; gira el dispositivo'}>
          <span className={!showHybrid ? 'active' : ''}>PPG</span><span className={showHybrid ? 'active' : ''}>HÍBRIDO</span>
        </button>
      </div>
    </div>
    <div className="monitor-view-controls" style={{ top: viewTop, left: viewLeft, right: 'auto', width: viewWidth }}>
      <div className="monitor-control-group" aria-label="Escala temporal">
        <button className="monitor-icon-button" aria-label="Alejar señal" disabled={v.windowMs >= 8000} onClick={() => v.changeWindow(v.windowMs * 1.5)}><Minus size={16} /></button>
        <output aria-label="Ventana temporal" className="monitor-scale">{(v.windowMs / 1000).toFixed(1)}<small> s</small></output>
        <button className="monitor-icon-button" aria-label="Acercar señal" disabled={v.windowMs <= 1000} onClick={() => v.changeWindow(v.windowMs / 1.5)}><Plus size={16} /></button>
      </div>
      <div className="monitor-control-group">
        {isMonitoring && onMarkEvent && <button className="monitor-icon-button" aria-label="Marcar hito en la línea de tiempo" title="Fijar marca de evento en la línea de tiempo" onClick={onMarkEvent}><Flag size={15}/></button>}
        <button className={`monitor-icon-button ${v.respOverlay ? 'selected' : ''}`} aria-label="Superponer envolvente respiratoria" aria-pressed={v.respOverlay} title="Envolvente respiratoria sobre PPG" onClick={v.toggleRespOverlay}><Wind size={15}/></button>
        {showHybrid && hasSamples ? <button className="monitor-analysis-mode" aria-label={ANALYSIS_NEXT[analysisMode]} onClick={onToggleAnalysisMode} title="Cambiar el canal de análisis: derivadas, latidos superpuestos, ECG estimado o ritmo en vivo">{ANALYSIS_LABEL[analysisMode]}</button> : <button className={`monitor-icon-button ${v.annotations ? 'selected' : ''}`} aria-label="Mostrar u ocultar anotaciones de onda" aria-pressed={v.annotations} onClick={v.toggleAnnotations}><Tags size={16}/></button>}
        <button className={`monitor-icon-button ${v.inspecting ? 'selected' : ''}`} disabled={!hasSamples && !v.inspecting} aria-label={v.inspecting ? 'Volver a señal en vivo' : 'Inspeccionar señal sin detener captura'} aria-pressed={v.inspecting} onClick={v.inspecting ? v.returnLive : v.inspect}>{v.inspecting ? <Radio size={17}/> : <ScanLine size={17}/>}</button>
        <button className="monitor-icon-button" disabled={layout.height < 650} aria-label={v.focus ? 'Restaurar panel completo' : 'Ampliar área del monitor'} aria-pressed={v.focus} onClick={v.toggleFocus}>{v.focus ? <Minimize2 size={17}/> : <Focus size={17}/>}</button>
      </div>
    </div>
    {v.inspecting && <div className="monitor-inspection-nav" style={{ top: layout.plot.y + 8 }}>
      <button className="monitor-icon-button" aria-label="Ver señal anterior" onClick={() => v.pan(-v.windowMs / 4)}><ArrowLeft size={16}/></button>
      <span>INSPECCIÓN<small>{isMonitoring ? 'La captura continúa' : 'Registro de la sesión'}</small></span>
      <button className="monitor-icon-button" aria-label="Ver señal posterior" onClick={() => v.pan(v.windowMs / 4)}><ArrowRight size={16}/></button>
    </div>}
    <p id="monitor-gestures" className="sr-only">Pellizca para cambiar el tiempo visible. Toca para inspeccionar. En inspección, arrastra o usa flechas para explorar; pulsa Escape para volver en vivo. También puedes usar los botones de zoom.</p>
  </>;
}

export const MonitorControls = memo(MonitorControlsImpl);
