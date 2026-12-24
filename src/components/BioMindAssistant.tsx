import { useEffect, useRef, useState } from 'react';
import {
  addBioMindProgressListener,
  analyzeBioMind,
  analyzeBioMindFrame,
  describeOpticalState,
  getBioMindStatus,
  hasNativeBioMind,
  prepareBioMind,
  type BioMindProgress,
  type BioMindStatus,
} from '@/lib/biomind/nativeBioMind';
import { BioMindDirector, type BioMindDirectorState } from '@/lib/biomind/bioMindDirector';
import { BIOMIND_MIN_CONFIDENCE, type BioMindDirective } from '@/lib/biomind/bioMindDirective';
import type { ProcessedSignal } from '@/types/signal';
import type { WellPlacementStatus } from '@/lib/ui/fingerPlacementOverlay';
import type { BioMindAcquisitionResult } from '@/lib/finger/acquisitionBroker';
import './AcquisitionLabPanel.css';

interface BioMindAssistantProps {
  signal: ProcessedSignal | null;
  /** Monitoreo en curso: el director evalúa la escena mientras sea true. */
  active?: boolean;
  /** Frame PNG del preview (dataURL) para la evaluación con visión. */
  captureFrame?: () => string | null;
  /** Estado vigente de la guía de colocación (fase + instrucción). */
  getGuideStatus?: () => WellPlacementStatus | undefined;
  /** Envía una sugerencia de cuadrante al árbitro determinista del DSP. */
  submitAcquisitionRegion?: (region: number, observedAtMs: number) => number | null;
  /** Resultado de la última propuesta que el worker recibió. */
  actionResult?: BioMindAcquisitionResult | null;
}

type Phase = 'checking' | 'consent' | 'download' | 'ready' | 'working' | 'error';

const DIRECTOR_TICK_MS = 1000;
const SIGNAL_FRESH_MS = 2000;

const ACTION_LABEL: Record<BioMindDirective['action'], string> = {
  guidance: 'Guía',
  pressure: 'Presión',
  wait: 'En espera',
};

/** El modelo recibe el último estado real y trabaja fuera del hilo de captura. */
export function BioMindAssistant({
  signal,
  active = false,
  captureFrame,
  getGuideStatus,
  submitAcquisitionRegion,
  actionResult,
}: BioMindAssistantProps) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [message, setMessage] = useState('');
  const [answer, setAnswer] = useState('');
  const [observedAt, setObservedAt] = useState<number | null>(null);
  const [status, setStatus] = useState<BioMindStatus | null>(null);
  const [progress, setProgress] = useState<BioMindProgress | null>(null);
  const [director, setDirector] = useState<BioMindDirectorState>({ phase: 'idle', directive: null, failures: 0 });
  const [actionStatus, setActionStatus] = useState('');
  const supported = hasNativeBioMind();

  const signalRef = useRef(signal);
  signalRef.current = signal;
  const captureRef = useRef(captureFrame);
  captureRef.current = captureFrame;
  const guideRef = useRef(getGuideStatus);
  guideRef.current = getGuideStatus;
  const submittedObservationRef = useRef<number | null>(null);
  const pendingActionRequestRef = useRef<number | null>(null);

  const preparing = useRef(false);
  const statusPoll = useRef<Promise<void> | null>(null);

  const prepare = async () => {
    if (preparing.current) return;
    preparing.current = true;
    setPhase('working');
    setProgress(null);
    setMessage('');
    try {
      await statusPoll.current;
      await prepareBioMind();
      setStatus(await getBioMindStatus());
      setProgress(null);
      setMessage('BioMind está listo para analizar la captura.');
      setPhase('ready');
    } catch (error) {
      setProgress(null);
      setMessage(error instanceof Error ? error.message : 'No se pudo preparar BioMind.');
      setPhase('error');
    } finally {
      preparing.current = false;
    }
  };
  // La descarga del modelo (~2.34 GB) siempre requiere una acción explícita.
  useEffect(() => {
    if (!supported) return;
    let activeFlag = true;
    const poll = () => {
      if (preparing.current || statusPoll.current) return;
      statusPoll.current = getBioMindStatus().then(next => {
        if (!activeFlag || preparing.current) return;
        setStatus(next);
        setPhase(current => {
          if (current === 'working' || current === 'error') return current;
          if (next.ready) return 'ready';
          return next.downloaded ? 'download' : 'consent';
        });
      }).catch(() => {
        if (activeFlag && !preparing.current) setPhase('error');
      }).finally(() => { statusPoll.current = null; });
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => { activeFlag = false; window.clearInterval(timer); };
  }, [supported]);

  // Progreso del prepare nativo (descarga %, verificación, carga del engine).
  useEffect(() => {
    if (!supported) return;
    let handle: { remove(): Promise<void> } | null = null;
    let activeFlag = true;
    void addBioMindProgressListener(next => {
      if (activeFlag) setProgress(next);
    }).then(subscription => {
      if (activeFlag) handle = subscription;
      else void subscription.remove();
    }).catch(() => { /* El plugin puede no emitir progreso en builds antiguas. */ });
    return () => {
      activeFlag = false;
      if (handle) void handle.remove();
    };
  }, [supported]);

  // Director: evalúa la escena con visión cada ~12 s mientras la colocación
  // está activa y la señal aún no está verificada. Las directivas las valida
  // `bioMindDirective` y caducan solas; el sistema determinista siempre manda.
  useEffect(() => {
    if (!supported || !status?.ready || status.vision !== true) return;
    const engine = new BioMindDirector({
      captureFrame: () => captureRef.current?.() ?? null,
      buildEvidence: () => {
        const current = signalRef.current;
        if (!current) return '';
        try {
          const base = JSON.parse(describeOpticalState(current)) as Record<string, unknown>;
          const guide = guideRef.current?.();
          if (guide) base.guide = { phase: guide.phase, instruction: guide.instruction, detail: guide.detail };
          return JSON.stringify(base);
        } catch {
          return '';
        }
      },
      analyzeFrame: async (imageBase64, evidence) => (await analyzeBioMindFrame({ imageBase64, evidence })).text,
      onChange: setDirector,
    });
    const timer = window.setInterval(() => {
      const current = signalRef.current;
      const fresh = !!current && Number.isFinite(current.timestamp) &&
        Math.abs(performance.now() - current.timestamp) < SIGNAL_FRESH_MS;
      const verified = current?.contactState === 'STABLE_CONTACT' ||
        current?.diagnostics?.cardiacMode?.proven === true;
      engine.tick(active && fresh && !verified);
    }, DIRECTOR_TICK_MS);
    return () => { window.clearInterval(timer); engine.dispose(); };
  }, [supported, status?.ready, status?.vision, active]);

  useEffect(() => {
    const directive = director.directive;
    const current = signalRef.current;
    const verified = current?.contactState === 'STABLE_CONTACT' ||
      current?.diagnostics?.cardiacMode?.proven === true;
    if (!active || verified || !directive || directive.action !== 'guidance' ||
        directive.region === null || directive.confidence < BIOMIND_MIN_CONFIDENCE ||
        submittedObservationRef.current === directive.observedAtMs) return;

    submittedObservationRef.current = directive.observedAtMs;
    const requestId = submitAcquisitionRegion?.(directive.region, directive.observedAtMs) ?? null;
    if (requestId === null) {
      setActionStatus('La adquisición local continúa; no se pudo enviar esta sugerencia al DSP.');
      return;
    }
    pendingActionRequestRef.current = requestId;
    setActionStatus('Sugerencia enviada; el DSP verificará la zona antes de mover el ROI.');
  }, [active, director.directive, submitAcquisitionRegion]);

  useEffect(() => {
    if (!actionResult || pendingActionRequestRef.current !== actionResult.requestId) return;
    pendingActionRequestRef.current = null;
    setActionStatus(actionResult.applied
      ? 'El DSP aplicó la sonda de ROI; la señal aún debe verificarse.'
      : actionResult.reason === 'busy'
        ? 'El DSP ya está verificando otra acción; esta sugerencia se descartó.'
        : actionResult.reason === 'inactive'
          ? 'La adquisición ya no está activa; la sugerencia se descartó.'
          : actionResult.reason === 'stopped'
            ? 'La adquisición terminó antes de aplicar la sugerencia.'
                : actionResult.reason === 'cooldown'
                  ? 'El DSP limita la frecuencia de cambios; mantiene la zona actual y volverá a evaluar después.'
                  : actionResult.reason === 'limit'
                    ? 'Se alcanzó el límite de propuestas aplicadas en esta sesión; el DSP sigue funcionando.'
            : 'La evidencia actual no autorizó el movimiento; el rastreador continúa sin cambios.');
  }, [actionResult]);

  if (!supported) return null;

  const analyze = async () => {
    if (!signal || !Number.isFinite(signal.timestamp) || performance.now() - signal.timestamp > 1000) {
      setMessage('Esperando una observación reciente de la cámara.');
      return;
    }
    setPhase('working');
    setMessage('Analizando el estado de la cámara…');
    setAnswer('');
    try {
      const result = await analyzeBioMind(signal);
      setAnswer(result.text);
      setObservedAt(signal.timestamp);
      setMessage('');
      setPhase('ready');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo analizar el estado.');
      setPhase('ready');
    }
  };

  const downloadTotal = status?.downloadTotal ?? 0;
  const downloadBytes = status?.downloadBytes ?? 0;
  const downloadPct = downloadTotal > 0 ? Math.min(100, Math.round((downloadBytes / downloadTotal) * 100)) : 0;
  const directive = director.directive;

  return (
    <section className="acquisition-lab" aria-labelledby="biomind-assistant-heading">
      <div className="acquisition-lab-header">
        <div aria-hidden="true">✦</div>
        <div>
          <h2 id="biomind-assistant-heading">BioMind</h2>
          <p>Director local con visión: evalúa la escena y guía la colocación del dedo.</p>
        </div>
      </div>
      <div className="acquisition-lab-actions">
        {phase === 'error' && (
          <button type="button" className="instrument-primary-action" onClick={() => void prepare()}>
            Reintentar activación
          </button>
        )}
        {phase === 'consent' && (
          <>
            <p className="acquisition-lab-help">
              El modelo ocupa aproximadamente 2.34 GB. No se descargará hasta que lo autorices; revisá tu conexión y almacenamiento.
            </p>
            <button type="button" className="instrument-primary-action" onClick={() => void prepare()}>
              Descargar y activar BioMind
            </button>
          </>
        )}
        {phase === 'download' && (
          <>
            <p className="acquisition-lab-help">El modelo ya está descargado y verificado, pero todavía no está cargado en memoria.</p>
            <button type="button" className="instrument-primary-action" onClick={() => void prepare()}>
              Activar BioMind
            </button>
          </>
        )}
        {phase === 'ready' && (
          <button type="button" className="instrument-primary-action" onClick={() => void analyze()} disabled={!signal}>
            Analizar captura
          </button>
        )}
        {phase === 'working' && progress?.phase === 'download' && progress.percent !== undefined && (
          <p className="acquisition-lab-help" role="status">Descargando modelo: {progress.percent}%</p>
        )}
        {phase === 'working' && progress?.phase === 'verify' && (
          <p className="acquisition-lab-help" role="status">{progress.detail ?? 'Verificando el modelo…'}</p>
        )}
        {phase === 'working' && progress?.phase === 'engine' && (
          <p className="acquisition-lab-help" role="status">{progress.detail ?? 'Cargando BioMind…'}</p>
        )}
        {(phase === 'download' || phase === 'working') && !status?.downloaded && downloadBytes > 0 && !(phase === 'working' && progress?.phase === 'download') && (
          <p className="acquisition-lab-help">Descargando modelo: {downloadPct}% ({(downloadBytes / 1e9).toFixed(2)} / {(downloadTotal / 1e9).toFixed(2)} GB)</p>
        )}
        {(phase === 'checking' || phase === 'download') && !status?.downloaded && downloadBytes === 0 && (
          <p className="acquisition-lab-help">BioMind se está preparando en este teléfono…</p>
        )}
        {phase === 'ready' && status?.vision === false && (
          <p className="acquisition-lab-help">Este teléfono ejecuta BioMind sin visión: el director automático no está disponible.</p>
        )}
        {phase === 'ready' && !signal && <p className="acquisition-lab-help">Iniciá la cámara para analizar su estado.</p>}
      </div>
      {director.phase === 'evaluating' && (
        <p className="acquisition-lab-help" role="status">BioMind está evaluando la escena…</p>
      )}
      {directive && (
        <div className="acquisition-lab-result" role="status">
          <p><strong>BioMind · {ACTION_LABEL[directive.action]}</strong></p>
          <p>{directive.instruction}</p>
          {directive.rationale && <p><em>{directive.rationale}</em></p>}
          {actionStatus && <p>{actionStatus}</p>}
        </div>
      )}
      {(message || answer) && <div className="acquisition-lab-result" role="status">
        {message && <p>{message}</p>}
        {answer && <><p><strong>Propuesta de BioMind</strong></p><p>{answer}</p>{observedAt !== null && signal?.timestamp !== observedAt && <p>Corresponde a un cuadro anterior de la cámara.</p>}</>}
      </div>}
    </section>
  );
}
