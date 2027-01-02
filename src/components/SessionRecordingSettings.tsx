import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Database, Download, FolderDown, Minus, Table2 } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import {
  downloadLatestRecording,
  flushRecordings,
  isSessionRecordingEnabled,
  keptRecordingCount,
  pendingRecordingCount,
  keptSessionSummaries,
  saveKeptRecordingsToDevice,
  saveSessionSummaryToDevice,
  DEVICE_EXPORT_FOLDER,
  setSessionRecordingEnabled,
  uploadedRecordingCount,
} from '@/lib/recording/recordingUpload';
import { compareSessions, type SessionSummary, type SessionTrend } from '@/lib/recording/sessionSummary';

function Trend({ trend }: { trend: SessionTrend | undefined }) {
  if (trend === 'better') return <ArrowUp aria-label="mejor que la anterior" className="inline h-3 w-3 text-emerald-400" />;
  if (trend === 'worse') return <ArrowDown aria-label="peor que la anterior" className="inline h-3 w-3 text-rose-400" />;
  return <Minus aria-label="igual que la anterior" className="inline h-3 w-3 text-zinc-600" />;
}

function sessionLabel(startedAt: string): string {
  const date = new Date(startedAt);
  return Number.isNaN(date.getTime()) ? startedAt
    : date.toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Interruptor y estado del grabador de sesiones (Ajustes → Historial). */
export function SessionRecordingSettings({ signedIn }: { signedIn: boolean }) {
  const [enabled, setEnabled] = useState(isSessionRecordingEnabled);
  const [pending, setPending] = useState(0);
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(0);
  const [savedNote, setSavedNote] = useState('');
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);

  const refresh = useCallback(async () => {
    if (signedIn) await flushRecordings();
    setPending(await pendingRecordingCount());
    setKept(await keptRecordingCount());
    setUploaded(signedIn ? await uploadedRecordingCount() : null);
  }, [signedIn]);

  useEffect(() => { void refresh(); }, [refresh]);

  const toggle = () => {
    const next = !enabled;
    setSessionRecordingEnabled(next);
    setEnabled(next);
  };

  const download = async () => {
    setBusy(true);
    const ok = await downloadLatestRecording().catch(() => false);
    setBusy(false);
    if (!ok) toast({ title: 'No se pudo descargar la grabación', variant: 'destructive' });
  };

  const saveToDevice = async (scope: 'latest' | 'all') => {
    setBusy(true);
    try {
      const result = await saveKeptRecordingsToDevice(scope);
      // El resultado se muestra en el panel: los avisos flotantes quedan detrás de Ajustes.
      if (result.saved === 0) {
        setSavedNote('Todavía no hay mediciones guardadas en este teléfono.');
      } else {
        const what = result.saved === 1 ? '1 archivo guardado' : `${result.saved} archivos guardados`;
        setSavedNote(result.location === 'documents'
          ? `${what} en Documentos/${DEVICE_EXPORT_FOLDER}.`
          : `${what} en Descargas.`);
      }
    } catch {
      setSavedNote('No se pudo guardar el archivo en el teléfono.');
    } finally {
      setBusy(false);
    }
  };

  const compare = async () => {
    if (sessions) { setSessions(null); return; }
    setBusy(true);
    try { setSessions(await keptSessionSummaries()); } catch { setSessions([]); } finally { setBusy(false); }
  };

  const saveSummary = async () => {
    if (!sessions) return;
    setBusy(true);
    try {
      const result = await saveSessionSummaryToDevice(sessions);
      setSavedNote(result.saved === 0 ? 'Todavía no hay mediciones para resumir.'
        : result.location === 'documents'
          ? `Resumen guardado en Documentos/${DEVICE_EXPORT_FOLDER}.`
          : 'Resumen guardado en Descargas.');
    } catch {
      setSavedNote('No se pudo guardar el resumen en el teléfono.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-panel rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs font-bold text-white">
          <Database className="w-4 h-4 text-amber-300" /> GRABAR SESIONES
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Grabar sesiones"
          onClick={toggle}
          className={`relative h-6 w-11 rounded-full transition-colors ${enabled ? 'bg-emerald-500' : 'bg-zinc-700'}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${enabled ? 'left-[22px]' : 'left-0.5'}`} />
        </button>
      </div>
      <p className="text-[10px] leading-snug text-zinc-500">
        Guarda la señal completa de cada medición (zonas de la imagen, canal, recorte, presión y sensores de movimiento).
        Las últimas quedan en este teléfono y se pueden pasar a un archivo sin iniciar sesión.
        {!signedIn && ' Iniciá sesión para que además se suban solas.'}
      </p>
      <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
        <span data-testid="recording-counts">
          {uploaded !== null ? `${uploaded} subidas · ` : ''}{pending} en espera
        </span>
        {signedIn && !!uploaded && (
          <button
            type="button"
            onClick={download}
            disabled={busy}
            className="flex items-center gap-1 rounded-lg settings-secondary px-2 py-1 font-bold disabled:opacity-50"
          >
            <Download className="w-3 h-3" /> DESCARGAR ÚLTIMA
          </button>
        )}
      </div>
      <div className="space-y-1.5 text-[10px] text-zinc-400">
        <span data-testid="recording-kept" className="block">
          {kept === 1 ? '1 medición guardada' : `${kept} mediciones guardadas`} en este teléfono
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => saveToDevice('latest')}
            disabled={busy || kept === 0}
            className="flex flex-1 items-center justify-center gap-1 rounded-lg settings-secondary px-2 py-1.5 font-bold disabled:opacity-50"
          >
            <FolderDown className="w-3 h-3" /> GUARDAR ÚLTIMA EN ARCHIVO
          </button>
          <button
            type="button"
            onClick={() => saveToDevice('all')}
            disabled={busy || kept < 2}
            className="rounded-lg settings-secondary px-3 py-1.5 font-bold disabled:opacity-50"
          >
            TODAS
          </button>
        </div>
        <button
          type="button"
          onClick={compare}
          disabled={busy || kept === 0}
          aria-expanded={sessions !== null}
          className="flex w-full items-center justify-center gap-1 rounded-lg settings-secondary px-2 py-1.5 font-bold disabled:opacity-50"
        >
          <Table2 className="w-3 h-3" /> {sessions ? 'OCULTAR COMPARACIÓN' : 'COMPARAR SESIONES'}
        </button>
        {sessions && sessions.length === 0 && <p>No se pudo leer ninguna medición guardada.</p>}
        {sessions && sessions.length > 0 && (
          <div className="space-y-1.5">
            <table data-testid="session-comparison" className="w-full text-left tabular-nums">
              <thead>
                <tr className="text-zinc-500">
                  <th className="font-normal">Medición</th>
                  <th className="font-normal text-right">Estable</th>
                  <th className="font-normal text-right">Cortes/min</th>
                  <th className="font-normal text-right">Pulso</th>
                  <th className="font-normal text-right">Calidad</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s, i) => {
                  const trend = i > 0 ? compareSessions(s, sessions[i - 1]) : undefined;
                  return (
                    <tr key={`${s.started_at}-${i}`} className="text-zinc-300">
                      <td>{sessionLabel(s.started_at)}</td>
                      <td className="text-right">{s.stable_pct}% <Trend trend={trend?.stable} /></td>
                      <td className="text-right">{s.cuts_per_min} <Trend trend={trend?.cuts} /></td>
                      <td className="text-right">{s.pulse_pct}% <Trend trend={trend?.pulse} /></td>
                      <td className="text-right">{s.sqi_median ?? '--'} <Trend trend={trend?.quality} /></td>
                    </tr>
                  );
                }).reverse()}
              </tbody>
            </table>
            <p className="text-zinc-500">Flecha: comparada con la medición anterior. Estable y pulso, sobre el tiempo con el dedo apoyado.</p>
            <button
              type="button"
              onClick={saveSummary}
              disabled={busy}
              className="flex w-full items-center justify-center gap-1 rounded-lg settings-secondary px-2 py-1.5 font-bold disabled:opacity-50"
            >
              <FolderDown className="w-3 h-3" /> GUARDAR RESUMEN (PLANILLA)
            </button>
          </div>
        )}
        {savedNote && <p role="status" data-testid="recording-saved" className="text-emerald-300">{savedNote}</p>}
      </div>
    </div>
  );
}
