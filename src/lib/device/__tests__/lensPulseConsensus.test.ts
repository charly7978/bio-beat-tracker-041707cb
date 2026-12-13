import { describe,it,expect } from 'vitest';
import { LensPulseConsensus } from '../lensPulseConsensus';
import type { NativeLensBatch } from '../nativeOptical';

const frame=(i:number,bpm:number,contact=true,clipped=0)=>{
  const ms=1000+i*40;
  return {timestampNs:String(ms*1e6),receivedElapsedNs:String(ms*1e6),y:90+2*Math.sin(2*Math.PI*bpm*i/1500),u:110,v:contact?198:128,yNearBlackFraction:0,yNearWhiteFraction:clipped};
};
function run(c:LensPulseConsensus,rates:number[],last=300,contact=true){
  let result;
  for(let i=0;i<=last;i++){
    const batches:NativeLensBatch[]=rates.map((bpm,l)=>({id:String(l),width:160,height:96,samples:Array.from({length:Math.min(i+1,12)},(_,j)=>frame(Math.max(0,i-11)+j,bpm,contact))}));
    result=c.ingest(batches,1000+i*40,0);
  }
  return result!;
}
describe('live multi-lens optical corroboration',()=>{
  it('uses timestamped unique samples and confirms agreeing physical lenses',()=>{
    const r=run(new LensPulseConsensus(),[72,73]);
    expect(r.status).toBe('agreement');expect(r.bpm).toBeGreaterThan(70);expect(r.bpm).toBeLessThan(75);
    expect(r.lenses.every(l=>Math.abs(l.fps-25)<0.1)).toBe(true);
  });
  it('does not average contradictory heart rates',()=>{
    expect(run(new LensPulseConsensus(),[60,110]).status).toBe('conflict');
  });
  it('rejects uncovered lenses and nonpulsatile samples',()=>{
    expect(run(new LensPulseConsensus(),[72,73],300,false).bpm).toBeNull();
    expect(run(new LensPulseConsensus(),[0,0]).bpm).toBeNull();
  });
  it('does not bridge exposure changes or reuse samples after a session boundary',()=>{
    const c=new LensPulseConsensus();expect(run(c,[72,73]).status).toBe('agreement');
    expect(c.ingest([],13200,1,true).bpm).toBeNull();
    expect(c.ingest([],14000,1).bpm).toBeNull();
  });
  it('does not claim two distinct cameras when only one is present',()=>{
    expect(run(new LensPulseConsensus(),[72]).status).toBe('single');
  });
  it('drops a stopped stream rather than counting stale evidence',()=>{
    const c=new LensPulseConsensus();run(c,[72,73]);
    expect(c.ingest([],15000,0).bpm).toBeNull();
  });
});
