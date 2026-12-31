import { useState, useEffect, useRef } from 'react';
import { hasNativeOptical, readNativeOpticalInventory, probeNativeOptical, cancelNativeOptical, type NativeOpticalInventory, type NativeOpticalProbe } from '@/lib/device/nativeOptical';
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

function download(trace: AcquisitionTrace | NativeOpticalProbe): void {
  const blob = new Blob([JSON.stringify(trace)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const date = new Date().toISOString().replace(/[:.]/g, '-');
  link.download = `bio-beat-${'variant' in trace ? trace.variant : 'camera2'}-${date}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AcquisitionLabPanel({ isMonitoring, isRecording, completed, onStart, onStop }: AcquisitionLabPanelProps) {
  const [variant, setVariant] = useState<AcquisitionVariant>('biomind');
  const [exportError, setExportError] = useState(false);
  const [inventory, setInventory] = useState<NativeOpticalInventory | null>(null);
  const [cameraId, setCameraId] = useState('');
  const [physicalId, setPhysicalId] = useState('');
  const [torch, setTorch] = useState(false);
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeResult, setNativeResult] = useState<NativeOpticalProbe | null>(null);
  const [nativeError, setNativeError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; if (hasNativeOptical()) void cancelNativeOptical().catch(() => undefined); };
  }, []);
  useEffect(() => { if (isMonitoring && hasNativeOptical()) void cancelNativeOptical().catch(() => undefined); }, [isMonitoring]);
  const nativeAvailable = hasNativeOptical();
  const selectedCamera = inventory?.cameras.find(c=>c.id===cameraId);
  const availablePhysicalIds = selectedCamera?.physicalCameras?.filter(c=>!('unavailable' in c)).map(c=>c.id) ?? [];
  const testCamera = (group = false) => {
    setNativeBusy(true); setNativeError(''); setNativeResult(null);
    void probeNativeOptical(cameraId,torch,group ? undefined : physicalId || undefined,group ? availablePhysicalIds : undefined)
      .then(result=>{if(alive.current)setNativeResult(result);}).catch(e=>{if(alive.current)setNativeError(String(e));}).finally(()=>{if(alive.current)setNativeBusy(false);});
  };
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
          disabled={nativeBusy || (isMonitoring && !isRecording)}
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
      {nativeAvailable && <div className="acquisition-lab-result">
        <p><strong>Camera2 · prueba nativa</strong></p>
        <p>Prueba de tres segundos: lente individual o grupo físico en una única sesión Camera2. Sin estimaciones clínicas ni almacenamiento de imágenes.</p>
        <button type="button" className="acquisition-lab-export" disabled={isMonitoring || nativeBusy} onClick={() => {
          setNativeError(''); setNativeBusy(true);
          void readNativeOpticalInventory().then(result => { if (!alive.current) return; setInventory(result); setCameraId(result.cameras.find(c => c.facing === 1 && c.flash)?.id ?? result.cameras[0]?.id ?? ''); setPhysicalId(''); setTorch(false); }).catch(e => { if (alive.current) setNativeError(String(e)); }).finally(() => { if (alive.current) setNativeBusy(false); });
        }}>Consultar hardware nativo</button>
        {inventory && <>
          <p>{inventory.model} · {inventory.cameras.length} cámaras públicas · {inventory.sensors.length} sensores auxiliares</p>
          <label>Cámara <select aria-label="Cámara nativa" value={cameraId} disabled={isMonitoring || nativeBusy} onChange={e => {setCameraId(e.target.value);setPhysicalId('');setTorch(false);setNativeResult(null);}}>{inventory.cameras.map(c => <option key={c.id} value={c.id}>ID {c.id} · {c.facing === 1 ? 'trasera' : 'frontal/otra'}</option>)}</select></label>
          {selectedCamera?.physicalCameras?.length ? <label>Lente física <select aria-label="Lente física" value={physicalId} disabled={isMonitoring || nativeBusy} onChange={e=>{setPhysicalId(e.target.value);setNativeResult(null);}}><option value="">Selección lógica automática</option>{selectedCamera.physicalCameras.map(c=><option key={c.id} value={c.id} disabled={'unavailable' in c}>ID {c.id}{'unavailable' in c ? ' · no expuesta' : ` · ${c.focalLengths?.join('/') || '—'} mm`}</option>)}</select></label> : null}
          <label><input type="checkbox" checked={torch} disabled={isMonitoring || nativeBusy || !inventory.cameras.find(c=>c.id===cameraId)?.flash} onChange={e=>setTorch(e.target.checked)}/> Flash durante la prueba</label>
          <button type="button" className="acquisition-lab-export" disabled={isMonitoring || nativeBusy || !cameraId} onClick={() => testCamera()}>Probar adquisición nativa</button>
          {availablePhysicalIds.length >= 2 && availablePhysicalIds.length <= 3 && <button type="button" className="acquisition-lab-export" disabled={isMonitoring || nativeBusy} onClick={()=>testCamera(true)}>Probar {availablePhysicalIds.length} lentes simultáneas</button>}
        </>}
        {nativeBusy && <p role="status">Consultando el hardware…</p>}
        {nativeError && <p role="alert">{nativeError}</p>}
        {nativeResult && <><p role="status">{nativeResult.reason === 'complete' ? 'Prueba terminada' : `Prueba interrumpida: ${nativeResult.reason}`} · {nativeResult.frameCount} cuadros · {seconds.format(nativeResult.fpsMeasured)} FPS · {nativeResult.confirmedLockFrames} cuadros con bloqueo confirmado. {nativeResult.matchedMetadataFrames ?? 0} cuadros con metadatos del sensor coincidentes.</p>{(nativeResult.streams?.length ?? 0)>1 && <dl>{nativeResult.streams?.map((stream,i)=><div key={stream.physicalId ?? i}><dt>Lente {stream.physicalId ?? 'lógica'}</dt><dd>{stream.frameCount} cuadros · {seconds.format(stream.fpsMeasured)} FPS · {stream.matchedMetadataFrames ?? 0} metadatos coincidentes</dd></div>)}</dl>}<button type="button" className="acquisition-lab-export" onClick={()=>{try{download(nativeResult);setExportError(false);}catch{setExportError(true);}}}>Exportar prueba Camera2</button></>}
      </div>}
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
