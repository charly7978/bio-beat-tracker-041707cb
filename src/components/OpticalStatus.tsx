import { useEffect,useState } from 'react';
import { OPTICAL_STATUS_EVENT,type OpticalLiveStatus } from '@/lib/device/nativeOptical';

export function OpticalStatus({enabled}:{enabled:boolean}){
  const [snapshot,setSnapshot]=useState<OpticalLiveStatus|null>(null);
  const [now,setNow]=useState(0);
  useEffect(()=>{
    if(!enabled)return;
    const receive=(e:Event)=>{const data=(e as CustomEvent<OpticalLiveStatus>).detail;setSnapshot(data);setNow(performance.now());};
    window.addEventListener(OPTICAL_STATUS_EVENT,receive);
    const timer=window.setInterval(()=>setNow(performance.now()),500);
    return()=>{window.removeEventListener(OPTICAL_STATUS_EVENT,receive);window.clearInterval(timer);};
  },[enabled]);
  if(!enabled)return null;
  const live=snapshot?.phase==='live'&&now-snapshot.at<=1500?snapshot.active:[];
  const phase=snapshot?.phase;
  const label=phase==='error'?'Cámaras: error':live.length?'Cámaras activas: '+live.length:phase==='live'?'Cámaras: sin cuadros recientes':'Cámaras: verificando';
  return <div role="status" aria-live="polite" className="absolute top-1 left-2 z-30 pointer-events-none rounded-md px-2 py-1 bg-black/80 text-white text-[10px] leading-tight max-w-[52%]" style={{fontVariantNumeric:'tabular-nums'}}>
    <div className="font-semibold">{label}</div>
    {!!live.length&&<div>{live.map(l=>`ID ${l.id} · ${Math.round(l.fps)} FPS`).join(' / ')}</div>}
    {phase==='error'&&<div className="truncate">{snapshot?.detail}</div>}
  </div>;
}
