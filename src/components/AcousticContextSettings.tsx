import { useState } from 'react';
import { Mic } from 'lucide-react';
import { hasNativeOptical, requestNativeAcousticPermission, stopNativeAcoustic } from '@/lib/device/nativeOptical';
import { isAcousticContextEnabled, setAcousticContextEnabled } from '@/lib/device/acousticPreference';

export function AcousticContextSettings(){
  const [enabled,setEnabled]=useState(isAcousticContextEnabled);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  if(!hasNativeOptical())return null;
  const toggle=async()=>{
    if(enabled){setAcousticContextEnabled(false);setEnabled(false);setMessage('Contexto acústico desactivado.');await stopNativeAcoustic().catch(()=>undefined);return;}
    setBusy(true);
    try{
      const r=await requestNativeAcousticPermission();
      if(r.granted){setAcousticContextEnabled(true);setEnabled(true);setMessage('Activo desde la próxima medición.');}
      else setMessage('Permiso no otorgado.');
    }catch{setMessage('No se pudo activar el micrófono.');}
    finally{setBusy(false);}
  };
  return <div className="settings-panel rounded-xl p-3 space-y-2">
    <div className="flex items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-xs font-bold text-white"><Mic className="w-4 h-4 text-sky-300"/> CONTEXTO ACÚSTICO</div>
      <button type="button" role="switch" aria-label="Contexto acústico" aria-checked={enabled} disabled={busy} onClick={()=>void toggle()} className={`relative h-6 w-11 rounded-full transition-colors ${enabled?'bg-emerald-500':'bg-zinc-700'}`}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white ${enabled?'left-[22px]':'left-0.5'}`}/>
      </button>
    </div>
    <p className="text-[10px] leading-snug text-zinc-400">Canal experimental de ruido y vibración durante la medición. Solo extrae energía acústica local; no conserva conversaciones, no guarda audio ni estima signos vitales desde el micrófono.</p>
    {message&&<p role="status" className="text-xs text-zinc-300">{message}</p>}
  </div>;
}
