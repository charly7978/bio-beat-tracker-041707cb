import { useEffect, useState } from 'react';
import { analyzeBioMind, getBioMindStatus, hasNativeBioMind, prepareBioMind } from '@/lib/biomind/nativeBioMind';
import type { ProcessedSignal } from '@/types/signal';
import './AcquisitionLabPanel.css';

interface BioMindAssistantProps {
  signal: ProcessedSignal | null;
}

type Phase = 'checking' | 'download' | 'ready' | 'working' | 'error';

/** El modelo recibe el último estado real y trabaja fuera del hilo de captura. */
export function BioMindAssistant({ signal }: BioMindAssistantProps) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [message, setMessage] = useState('');
  const [answer, setAnswer] = useState('');
  const [downloaded, setDownloaded] = useState(false);
  const [observedAt, setObservedAt] = useState<number | null>(null);
  const supported = hasNativeBioMind();

  useEffect(() => {
    if (!supported) return;
    let active = true;
    void getBioMindStatus().then(status => {
      if (active) {
        setDownloaded(status.downloaded);
        setPhase(status.ready ? 'ready' : 'download');
      }
    }).catch(() => {
      if (active) setPhase('error');
    });
    return () => { active = false; };
  }, [supported]);

  if (!supported) return null;

  const prepare = async () => {
    setPhase('working');
    setMessage('Preparando BioMind en el teléfono…');
    try {
      await prepareBioMind();
      setDownloaded(true);
      setMessage('BioMind está listo para analizar la captura.');
      setPhase('ready');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo preparar BioMind.');
      setPhase('error');
    }
  };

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

  return (
    <section className="acquisition-lab" aria-labelledby="biomind-assistant-heading">
      <div className="acquisition-lab-header">
        <div aria-hidden="true">✦</div>
        <div>
          <h2 id="biomind-assistant-heading">BioMind</h2>
          <p>Analiza en el teléfono las observaciones actuales de la cámara y propone qué comprobar.</p>
        </div>
      </div>
      <div className="acquisition-lab-actions">
        {(phase === 'download' || phase === 'error') && (
          <button type="button" className="instrument-primary-action" onClick={() => void prepare()}>
            Activar BioMind
          </button>
        )}
        {phase === 'ready' && (
          <button type="button" className="instrument-primary-action" onClick={() => void analyze()} disabled={!signal}>
            Analizar captura
          </button>
        )}
        {phase === 'download' && !downloaded && <p className="acquisition-lab-help">La primera activación descarga 343 MB.</p>}
        {phase === 'ready' && !signal && <p className="acquisition-lab-help">Iniciá la cámara para analizar su estado.</p>}
      </div>
      {(message || answer) && <div className="acquisition-lab-result" role="status">
        {message && <p>{message}</p>}
        {answer && <><p><strong>Propuesta de BioMind</strong></p><p>{answer}</p>{observedAt !== null && signal?.timestamp !== observedAt && <p>Corresponde a un cuadro anterior de la cámara.</p>}</>}
      </div>}
    </section>
  );
}
