import { bandLimitedDominantFreq, detrendLinear, resampleToUniformTimeline } from '@/modules/signal-processing/shared/dsp';
import type { NativeLensBatch } from './nativeOptical';

interface Sample { sensorMs:number; receivedMs:number; red:number; green:number; clipped:number }
interface LensResult { id:string; bpm:number|null; quality:number; fps:number; reason:string }
export interface LensPulseResult { bpm:number|null; status:'insufficient'|'single'|'agreement'|'conflict'; lenses:LensResult[] }
const mean=(x:number[])=>x.reduce((a,b)=>a+b,0)/x.length;
const numeric=(x:unknown):number=>typeof x==='number'?x:NaN;

/** Independent optical channels: no averaging of RGB/DC between lenses.
 * Experimental corroboration only; never generates or overwrites clinical vitals. */
export class LensPulseConsensus {
  private samples=new Map<string,Sample[]>();
  private revision:number|undefined;
  private since=-Infinity;
  private lastEvaluation=-Infinity;
  private result:LensPulseResult={bpm:null,status:'insufficient',lenses:[]};

  ingest(batches:NativeLensBatch[], now:number, revision:number, settling=false):LensPulseResult {
    if(!Number.isFinite(now))return {bpm:null,status:'insufficient',lenses:[]};
    if(now<this.lastEvaluation){
      this.samples.clear();this.since=now;this.lastEvaluation=-Infinity;
      this.result={bpm:null,status:'insufficient',lenses:[]};
    }
    if(this.revision!==revision || settling){
      this.samples.clear();this.revision=revision;this.since=now;this.lastEvaluation=-Infinity;
      this.result={bpm:null,status:'insufficient',lenses:[]};
      if(settling)return this.result;
    }
    const seen=new Set<string>();
    for(const batch of batches){
      if(!batch.id || seen.has(batch.id))continue;
      seen.add(batch.id);
      const buffer=this.samples.get(batch.id)??[];
      for(const raw of batch.samples){
        const sensorMs=Number(raw.timestampNs)/1e6,receivedMs=Number(raw.receivedElapsedNs)/1e6;
        const y=numeric(raw.y),u=numeric(raw.u)-128,v=numeric(raw.v)-128;
        const clipped=numeric(raw.yNearBlackFraction)+numeric(raw.yNearWhiteFraction);
        if(![sensorMs,receivedMs,y,u,v,clipped].every(Number.isFinite)||receivedMs<this.since||receivedMs>now+100||now-receivedMs>1000||sensorMs<=(buffer[buffer.length-1]?.sensorMs??-Infinity))continue;
        const red=1.164*(y-16)+1.596*v,green=1.164*(y-16)-0.392*u-0.813*v;
        buffer.push({sensorMs,receivedMs,red,green,clipped});
      }
      while(buffer.length && (now-buffer[0].receivedMs>12000||buffer.length>720))buffer.shift();
      this.samples.set(batch.id,buffer);
    }
    let streamLost=false;
    for(const [id,buffer] of this.samples)if(!buffer.length||now-buffer[buffer.length-1].receivedMs>500){
      this.samples.delete(id);streamLost=true;
    }
    if(!streamLost&&now-this.lastEvaluation<500)return this.result;
    this.lastEvaluation=now;
    const lenses=[...this.samples].map(([id,buffer])=>this.analyze(id,buffer));
    const valid=lenses.filter(l=>l.bpm!==null).sort((a,b)=>b.quality-a.quality);
    const result=(status:LensPulseResult['status'],bpm:number|null):LensPulseResult=>({status,bpm,lenses});
    if(!valid.length)this.result=result('insufficient',null);
    else if(valid.length===1)this.result=result('single',valid[0].bpm);
    else {
      // Every member must agree with every other member, not just a common center.
      const groups:LensResult[][]=[];
      for(const anchor of valid)groups.push(valid.filter(l=>l.bpm!>=anchor.bpm!&&l.bpm!<=anchor.bpm!+5));
      groups.sort((a,b)=>b.length-a.length||b.reduce((v,l)=>v+l.quality,0)-a.reduce((v,l)=>v+l.quality,0));
      const best=groups[0];
      if(best.length<2||groups.some(g=>g.length===best.length&&g.some(l=>!best.includes(l))))this.result=result('conflict',null);
      else this.result=result('agreement',best.reduce((v,l)=>v+l.bpm!*l.quality,0)/best.reduce((v,l)=>v+l.quality,0));
    }
    return this.result;
  }

  private analyze(id:string,s:Sample[]):LensResult{
    const none=(reason:string,fps=0):LensResult=>({id,bpm:null,quality:0,fps,reason});
    if(s.length<80)return none('warmup');
    const times=s.map(v=>v.sensorMs),duration=times[times.length-1]-times[0],fps=(s.length-1)*1000/duration;
    if(duration<8000||fps<10||fps>120||times.some((v,i)=>i>0&&v-times[i-1]>250))return none('cadence',fps);
    const recent=s.filter(v=>s[s.length-1].receivedMs-v.receivedMs<=800);
    if(recent.length<5)return none('recent-contact',fps);
    const rr=mean(recent.map(v=>v.red)),rg=mean(recent.map(v=>v.green));
    if(rr<45||rr>248||rr<1.25*Math.max(1,rg)||mean(recent.map(v=>v.clipped))>0.1)return none('recent-contact',fps);
    const r=mean(s.map(v=>v.red)),g=mean(s.map(v=>v.green));
    if(r<45||r>248||r<1.25*Math.max(1,g)||mean(s.map(v=>v.clipped))>0.1)return none('contact',fps);
    const uniform=resampleToUniformTimeline(s.map(v=>v.red/r),times,s.length);
    const wave=detrendLinear(uniform.y);
    const rms=Math.sqrt(mean(wave.map(v=>v*v)));
    if(rms<0.0003||rms>0.12)return none('amplitude',fps);
    const peak=bandLimitedDominantFreq(wave,uniform.fs,40/60,200/60);
    if(peak.quality<0.5)return none('periodicity',fps);
    return {id,bpm:peak.freqHz*60,quality:peak.quality,fps,reason:'periodic'};
  }
}
