import { useEffect, useRef, useState } from 'react';
import { Network } from '@capacitor/network';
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
import type { BioMindDirective } from '@/lib/biomind/bioMindDirective';
import type { ProcessedSignal } from '@/types/signal';
import type { WellPlacementStatus } from '@/lib/ui/fingerPlacementOverlay';
import './AcquisitionLabPanel.css';

interface BioMindAssistantProps {
  signal: ProcessedSignal | null;
  /** Monitoreo en curso: el director evalúa la escena mientras sea true. */
  active?: boolean;
  /** Frame PNG del preview (dataURL) para la evaluación con visión. */
  captureFrame?: () => string | null;
  /** Estado vigente de la guía de colocación (fase + instrucción). */
  getGuideStatus?: () => WellPlacementStatus | undefined;
}

type Phase = 'checking' | 'download' | 'metered' | 'ready' | 'working' | 'error';

const DIRECTOR_TICK_MS = 1000;
const SIGNAL_FRESH_MS = 2000;

const ACTION_LABEL: Record<BioMindDirective['action'], string> = {
  guidance: 'Guía',
  pressure: 'Presión',
  wait: 'En espera',
};

/** El modelo recibe el último estado real y trabaja fuera del hilo de captura. */
export function BioMindAssistant({ signal, active = false, captureFrame, getGuideStatus }: BioMindAssistantProps) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [message, setMessage] = useState('');
  const [answer, setAnswer] = useState('');
  const [observedAt, setObservedAt] = useState<number | null>(null);
  const [status, setStatus] = useState<BioMindStatus | null>(null);
  const [progress, setProgress] = useState<BioMindProgress | null>(null);
  const [director, setDirector] = useState<BioMindDirectorState>({ phase: 'idle', directive: null, failures: 0 });
  const supported = hasNativeBioMind();

  const signalRef = useRef(signal);
  signalRef.current = signal;
  const captureRef = useRef(captureFrame);
  captureRef.current = captureFrame;
  const guideRef = useRef(getGuideStatus);
  guideRef.current = getGuideStatus;
  // La auto-activación corre una sola vez por montaje del panel.
  const autoStartedRef = useRef(false);
  const autoCheckingRef = useRef(false);

  const prepare = async () => {
    setPhase('working');
    setProgress(null);
    setMessage('');
    try {
      await prepareBioMind();
      setStatus(await getBioMindStatus());
      setProgress(null);
      setMessage('BioMind está listo para analizar la captura.');
      setPhase('ready');
    } catch (error) {
      setProgress(null);
      setMessage(error instanceof Error ? error.message : 'No se pudo preparar BioMind.');
      setPhase('error');
    }
  };
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;

  // Estado del modelo nativo + progreso de descarga (el plugin reporta bytes).
  // Cuando el modelo no está listo ni ocupado, la activación arranca sola:
  // en WiFi/desconocido directo; en datos móviles se pide confirmación
  // porque el modelo pesa ~2.3 GB.
  useEffect(() => {
    if (!supported) return;
    let activeFlag = true;
    const poll = () => {
      void getBioMindStatus().then(next => {
        if (!activeFlag) return;
        setStatus(next);
        setPhase(current => {
          if (current === 'working' || current === 'error' || current === 'metered') return current;
          return next.ready ? 'ready' : 'download';
        });
        if (!next.ready && !next.busy && !autoStartedRef.current && !autoCheckingRef.current) {
          autoCheckingRef.current = true;
          void (async () => {
            try {
              const net = await Network.getStatus();
              if (!activeFlag || autoStartedRef.current || !net.connected) return;
              autoStartedRef.current = true;
              const unmetered = net.connectionType === 'wifi' || net.connectionType === 'unknown';
              if (unmetered) void prepareRef.current();
              else setPhase('metered');
            } catch {
              if (activeFlag && !autoStartedRef.current) {
                autoStartedRef.current = true;
                void prepareRef.current();
              }
            } finally {
              autoCheckingRef.current = false;
            }
          })();
        }
      }).catch(() => {
        if (activeFlag) setPhase('error');
      });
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
      engine.tick(active && fresh);
    }, DIRECTOR_TICK_MS);
    return () => { window.clearInterval(timer); engine.dispose(); };
  }, [supported, status?.ready, status?.vision, active]);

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
        {phase === 'metered' && (
          <>
            <p className="acquisition-lab-help">BioMind se activa solo con WiFi. Con datos móviles, la descarga del modelo (~2.3 GB) queda a tu criterio.</p>
            <button type="button" className="instrument-primary-action" onClick={() => void prepare()}>
              Descargar ahora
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
        </div>
      )}
      {(message || answer) && <div className="acquisition-lab-result" role="status">
        {message && <p>{message}</p>}
        {answer && <><p><strong>Propuesta de BioMind</strong></p><p>{answer}</p>{observedAt !== null && signal?.timestamp !== observedAt && <p>Corresponde a un cuadro anterior de la cámara.</p>}</>}
      </div>}
    </section>
  );
}
