import { Capacitor, registerPlugin } from '@capacitor/core';
export interface NativeCamera {
  id: string;
  listed?:boolean;
  facing?: number;
  hardwareLevel?: number;
  timestampSource?: number;
  focusCalibration?: number;
  minimumFocusDistance?: number;
  flash: boolean;
  raw: boolean;
  manualSensor: boolean;
  fixed30: boolean;
  physicalIds?: string[];
  physicalCameras?: Array<NativeCamera | {id:string;unavailable:true}>;
  focalLengths?: number[];
  orientation?: number;
  syncType?: number;
}
export interface NativeOpticalInventory {
  model: string;
  cameras: NativeCamera[];
  concurrentCameraSets: string[][];
  sensors: {type:number;name:string;minDelayUs:number}[];
  cameraPermission: boolean;
  fingerprintPresent: boolean;
}
export interface NativeOpticalProbe {
  cameraId: string;
  physicalId?: string;
  observedPhysicalIds?: string[];
  matchedMetadataFrames?: number;
  syncType?: number;
  streams?: Array<Pick<NativeOpticalProbe,'physicalId'|'frameCount'|'fpsMeasured'|'gapsOver100Ms'|'matchedMetadataFrames'|'confirmedLockFrames'|'frames'>>;
  reason: string;
  frameCount: number;
  fpsMeasured: number;
  gapsOver100Ms: number;
  confirmedLockFrames: number;
  frames: Array<Record<string,unknown>>;
  sensors: Array<Record<string,unknown>>;
}
export interface NativeMotionSample {
  elapsedMs:number; x:number; y:number; z:number;
  alpha?:number; beta?:number; gamma?:number;
  linear?:{x:number;y:number;z:number;ageMs:number};
  gravity?:{x:number;y:number;z:number;ageMs:number};
}
export interface NativeAcousticSample {elapsedMs:number;rmsDbfs:number;lowBandFraction:number;transientRatio:number;clipFraction:number;source:string;clock:string}
export interface NativeMotionBatch {
  sessionId:string; elapsedMs:number; dropped:number; samples:NativeMotionSample[];
  environment:{type:number;elapsedMs:number;value:number}[];
  acoustic?:NativeAcousticSample;
}
export interface NativeLensBatch { id:string; width:number; height:number; samples:Array<Record<string,unknown>> }
export interface NativeLiveFrame {
  sessionId:string; sequence:number; elapsedMs:number; sensorNs:string; clock:string;
  width:number;height:number;yuv:string;cameraId:string;physicalId?:string;revision:number;
  auxiliary?:Array<Record<string,unknown>>;
  lensSamples?:NativeLensBatch[];
  torchRequested?:boolean;
  torchEvidence?:{source:string;ageMs?:number;mode?:number;state?:number;confirmed:boolean};
  metadata?:Record<string,unknown>;
}
interface NativeOpticalPlugin {
  startLive(options:{sessionId:string;cameraId:string;torch:boolean;physicalIds?:string[];additionalCameraIds?:string[]}):Promise<{sessionId:string;cameraId:string}>;
  liveClock():Promise<{elapsedMs:number}>;
  liveStatus(options:{sessionId:string}):Promise<{lenses:Array<{physicalId:string;frames:number;fps:number;gaps:number;ageMs?:number;physicalEvidence?:boolean}>}>;
  readLive(options:{sessionId:string;afterSequence:number}):Promise<{frame?:NativeLiveFrame;elapsedMs:number}>;
  stopLive(options:{sessionId:string}):Promise<void>;
  setLiveLock(options:{sessionId:string;lock:boolean}):Promise<void>;
  inventory(): Promise<NativeOpticalInventory>;
  probe(options:{cameraId:string;torch:boolean;physicalId?:string;physicalIds?:string[]}):Promise<NativeOpticalProbe>;
  cancel():Promise<void>;
  startMotion(options:{sessionId:string;acoustic?:boolean}):Promise<{sessionId:string;sensorTypes:number[];acousticActive?:boolean}>;
  requestAcousticPermission():Promise<{granted:boolean}>;
  stopAcoustic():Promise<void>;
  readMotion(options:{sessionId:string}):Promise<NativeMotionBatch>;
  stopMotion(options:{sessionId:string}):Promise<void>;
}
const optical = registerPlugin<NativeOpticalPlugin>('NativeOptical');
export const hasNativeOptical = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('NativeOptical');
export const readNativeOpticalInventory = () => optical.inventory();
export const probeNativeOptical = async (cameraId:string,torch:boolean,physicalId?:string,physicalIds?:string[]) => {
  const result = await optical.probe({cameraId,torch,physicalId,physicalIds});
  await cancelNativeOptical(); // wait for actual HAL close before a subsequent lens
  return result;
};
let cancelling: Promise<void> | null = null;
// CameraView, sensor startup and lab teardown share one native close barrier.
export const cancelNativeOptical = (): Promise<void> => {
  if (!cancelling) cancelling = optical.cancel().finally(() => { cancelling = null; });
  return cancelling;
};

export const startNativeMotion = (sessionId:string,acoustic=false) => optical.startMotion({sessionId,acoustic});
export const requestNativeAcousticPermission = () => optical.requestAcousticPermission();
export const stopNativeAcoustic = () => optical.stopAcoustic();
export const readNativeMotion = (sessionId:string) => optical.readMotion({sessionId});
export const stopNativeMotion = (sessionId:string) => optical.stopMotion({sessionId});

export const startNativeLive = (sessionId:string,cameraId:string,physicalIds?:string[],additionalCameraIds?:string[]) => optical.startLive({sessionId,cameraId,torch:true,physicalIds,additionalCameraIds});
export const nativeLiveClock = () => optical.liveClock();
export const readNativeLive = (sessionId:string,afterSequence:number) => optical.readLive({sessionId,afterSequence});
export const stopNativeLive = (sessionId:string) => optical.stopLive({sessionId});
export const setNativeLiveLock = (sessionId:string,lock:boolean) => optical.setLiveLock({sessionId,lock});

const YUV_Y_SCALE=new Int32Array(256);
const YUV_R_V=new Int32Array(256);
const YUV_G_U=new Int32Array(256);
const YUV_G_V=new Int32Array(256);
const YUV_B_U=new Int32Array(256);
const YUV_BYTE_SCRATCH=new Uint8Array(320*240*3/2);
for(let i=0;i<256;i++){
  YUV_Y_SCALE[i]=298*Math.max(0,i-16);
  YUV_R_V[i]=409*(i-128)+128;
  YUV_G_U[i]=-100*(i-128);
  YUV_G_V[i]=-208*(i-128)+128;
  YUV_B_U[i]=516*(i-128)+128;
}

/** Convert actual planar YUV420 camera data without encoding to JPEG. */
export function decodeNativeYuv(frame:NativeLiveFrame):ImageData {
  const {width:w,height:h}=frame;
  if(w!==320||h!==240)throw new Error('Dimensiones Camera2 inválidas');
  const raw=atob(frame.yuv), n=w*h, cw=w/2;
  if(raw.length!==n*3/2)throw new Error('Cuadro Camera2 incompleto');
  for(let i=0;i<raw.length;i++) YUV_BYTE_SCRATCH[i]=raw.charCodeAt(i);
  const rgba=new Uint8ClampedArray(n*4);
  for(let y=0;y<h;y+=2){
    const top=y*w, bottom=top+w, chromaRow=(y>>1)*cw;
    for(let x=0;x<w;x+=2){
      const c=chromaRow+(x>>1);
      const u=YUV_BYTE_SCRATCH[n+c],v=YUV_BYTE_SCRATCH[n+n/4+c];
      const redChroma=YUV_R_V[v];
      const greenChroma=YUV_G_U[u]+YUV_G_V[v];
      const blueChroma=YUV_B_U[u];
      for(let dy=0;dy<2;dy++){
        const row=dy===0?top:bottom;
        for(let dx=0;dx<2;dx++){
          const i=row+x+dx,k=i*4,yv=YUV_Y_SCALE[YUV_BYTE_SCRATCH[i]];
          let r=(yv+redChroma)>>8;
          let g=(yv+greenChroma)>>8;
          let b=(yv+blueChroma)>>8;
          if(r<0)r=0;else if(r>255)r=255;
          if(g<0)g=0;else if(g>255)g=255;
          if(b<0)b=0;else if(b>255)b=255;
          rgba[k]=r;
          rgba[k+1]=g;
          rgba[k+2]=b;
          rgba[k+3]=255;
        }
      }
    }
  }
  return new ImageData(rgba,w,h);
}

export const readNativeLiveStatus = (sessionId:string) => optical.liveStatus({sessionId});

/** All unique physical groups, largest first, including nonpreferred pairs. */
export function* physicalCameraPlans(ids: readonly string[]): Generator<string[] | undefined> {
  const unique = [...new Set(ids)];
  function* subsets(start:number, count:number, picked:string[]): Generator<string[]> {
    if (count === 0) { yield picked; return; }
    for (let i=start;i<=unique.length-count;i++) yield* subsets(i+1,count-1,[...picked,unique[i]]);
  }
  for(let size=unique.length;size>=1;size--) yield* subsets(0,size,[]);
  yield undefined;
}

export type LiveLensStatus={physicalId:string;frames:number;fps:number;gaps:number;ageMs?:number;physicalEvidence?:boolean};
/** Require new frames from all requested streams over the same observation interval. */
export function qualifiedConcurrentStreams(required:readonly string[],before:readonly LiveLensStatus[],after:readonly LiveLensStatus[],explicit:readonly string[]=[]):boolean {
  if(!required.length||new Set(required).size!==required.length)return false;
  return required.every(id=>{
    const a=before.find(s=>s.physicalId===id),b=after.find(s=>s.physicalId===id);
    return !!a&&!!b&&Number.isFinite(b.ageMs)&&b.ageMs!>=0&&b.ageMs!<=200&&
      Number.isFinite(b.fps)&&b.fps>=8&&b.frames-a.frames>=3&&
      (!explicit.includes(id)||b.physicalEvidence===true);
  });
}

/** Distinct additional devices, largest groups first, including every singleton. */
export function* additionalCameraPlans(ids: readonly string[]): Generator<string[]> {
  const unique=[...new Set(ids)];
  function* subsets(start:number,count:number,selected:string[]):Generator<string[]> {
    if(count===0){yield selected;return;}
    for(let i=start;i<=unique.length-count;i++)yield* subsets(i+1,count-1,[...selected,unique[i]]);
  }
  for(let size=unique.length;size>=0;size--)yield* subsets(0,size,[]);
}

export interface ConcurrentOpticalPlan {
  cameraId:string;
  physicalIds?:string[];
  additionalIds:string[];
  requiredIds:string[];
}

/** Enumerate across all flash-capable primary cameras, then rank globally.
 * A logical camera's own physical members are never opened as extra devices.
 * Cardinality is only a trial priority, never evidence of actual concurrency.
 */
export function concurrentOpticalPlans(cameras:readonly NativeCamera[]):ConcurrentOpticalPlan[] {
  const unique=[...new Map(cameras.map(c=>[c.id,c])).values()];
  const focal=(c:NativeCamera)=>Math.max(0,...(c.focalLengths??[]));
  const rear=unique.filter(c=>c.facing===1&&c.flash).sort((a,b)=>
    (b.physicalIds?.length??0)-(a.physicalIds?.length??0)||focal(b)-focal(a));
  const plans:ConcurrentOpticalPlan[]=[];
  for(const candidate of rear){
    const group=(candidate.physicalCameras??[])
      .filter((p):p is NativeCamera=>!('unavailable' in p))
      .sort((a,b)=>focal(b)-focal(a)).map(p=>p.id);
    const excluded=new Set([candidate.id,...(candidate.physicalIds??[]),...group]);
    const extras=unique.filter(c=>!excluded.has(c.id)&&!c.physicalIds?.length&&
      (c.facing===1||c.facing===0)).map(c=>c.id);
    for(const physicalIds of physicalCameraPlans(group))
      for(const additionalIds of additionalCameraPlans(extras))
        plans.push({cameraId:candidate.id,physicalIds,additionalIds,
          requiredIds:[...(physicalIds??[candidate.id]),...additionalIds]});
  }
  return plans.sort((a,b)=>b.requiredIds.length-a.requiredIds.length||
    (b.physicalIds?.length??0)-(a.physicalIds?.length??0));
}

export type OpticalLiveStatus = {
  phase:'idle'|'opening'|'live'|'error';
  attempted:readonly string[];
  active:readonly {id:string;fps:number}[];
  at:number;
  detail?:string;
};

export const OPTICAL_STATUS_EVENT='biobeat-optical-status';

/** Runtime qualification uses newly received frames, not mere inventory or
 * historical FPS. The caller supplies the same elapsed observation interval. */
export function currentOpticalStreams(required:readonly string[],before:readonly LiveLensStatus[],after:readonly LiveLensStatus[],elapsedMs:number,explicit:readonly string[]=[]){
  if(!Number.isFinite(elapsedMs)||elapsedMs<200||elapsedMs>2500)return [];
  return [...new Set(required)].flatMap(id=>{
    if(!qualifiedConcurrentStreams([id],before,after,explicit))return [];
    const a=before.find(x=>x.physicalId===id)!,b=after.find(x=>x.physicalId===id)!;
    const fps=(b.frames-a.frames)*1000/elapsedMs;
    return Number.isFinite(fps)&&fps>=8&&fps<=240?[{id,fps}]:[];
  });
}
