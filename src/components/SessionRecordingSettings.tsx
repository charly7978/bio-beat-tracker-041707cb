import { useCallback, useEffect, useState } from 'react';
import { Database, Download } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import {
  downloadLatestRecording,
  flushRecordings,
  isSessionRecordingEnabled,
  pendingRecordingCount,
  setSessionRecordingEnabled,
  uploadedRecordingCount,
} from '@/lib/recording/recordingUpload';

/** Interruptor y estado del grabador de sesiones (Ajustes → Historial). */
export function SessionRecordingSettings({ signedIn }: { signedIn: boolean }) {
  const [enabled, setEnabled] = useState(isSessionRecordingEnabled);
  const [pending, setPending] = useState(0);
  const [uploaded, setUploaded] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (signedIn) await flushRecordings();
    setPending(await pendingRecordingCount());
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

  return (
    <div className="rounded-xl bg-zinc-950 border border-zinc-900 p-3 space-y-2">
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
        Guarda la señal completa de cada medición (canal, recorte, presión y movimiento) para entrenar el modelo.
        {!signedIn && ' Iniciá sesión para subirlas; mientras tanto quedan en este teléfono.'}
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
            className="flex items-center gap-1 rounded-lg border border-zinc-800 px-2 py-1 font-bold text-white hover:bg-zinc-900 disabled:opacity-50"
          >
            <Download className="w-3 h-3" /> DESCARGAR ÚLTIMA
          </button>
        )}
      </div>
    </div>
  );
}
