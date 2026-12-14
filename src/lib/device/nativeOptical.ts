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
  sessionId:string; sequence:number; elapsedMs:number; receivedElapsedMs?:number; sensorNs:string; clock:string;
  width:number;height:number;yuv:string;cameraId:string;physicalId?:string;revision:number;
  auxiliary?:Array<Record<string,unknown>>;
  lensSamples?:NativeLensBatch[];
  torchRequested?:boolean;
  torchEvidence?:{source:string;ageMs?:number;mode?:number;state?:number;confirmed:boolean};
  metadata?:Record<string,unknown>;
}
export interface NativeLiveStatus {
  elapsedMs:number;
  lenses:LiveLensStatus[];
  torchEvidence?:NativeLiveFrame['torchEvidence'];
}
interface NativeOpticalPlugin {
  startLive(options:{sessionId:string;cameraId:string;torch:boolean;physicalIds?:string[];additionalCameraIds?:string[]}):Promise<{sessionId:string;cameraId:string}>;
  liveClock():Promise<{elapsedMs:number}>;
  liveStatus(options:{sessionId:string}):Promise<NativeLiveStatus>;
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
// The native plugin must close both qualification and live sessions; waiting
// for this promise guarantees that a later WebView/Camera2 open is not racing
// a still-owned camera device.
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

/** Convert actual planar YUV420 camera data without encoding to JPEG. */
export function decodeNativeYuv(frame:NativeLiveFrame):ImageData {
  const {width:w,height:h}=frame;
  if(w!==320||h!==240)throw new Error('Dimensiones Camera2 inválidas');
  const raw=atob(frame.yuv), n=w*h, cw=w/2;
  if(raw.length!==n*3/2)throw new Error('Cuadro Camera2 incompleto');
  const rgba=new Uint8ClampedArray(n*4);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=y*w+x,c=(y>>1)*cw+(x>>1),k=i*4;
    const Y=Math.max(0,raw.charCodeAt(i)-16),U=raw.charCodeAt(n+c)-128,V=raw.charCodeAt(n+n/4+c)-128;
    rgba[k]=(298*Y+409*V+128)>>8;
    rgba[k+1]=(298*Y-100*U-208*V+128)>>8;
    rgba[k+2]=(298*Y+516*U+128)>>8;
    rgba[k+3]=255;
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
    return !!a&&!!b&&before.filter(x=>x.physicalId===id).length===1&&after.filter(x=>x.physicalId===id).length===1&&
      Number.isSafeInteger(a.frames)&&a.frames>=0&&Number.isSafeInteger(b.frames)&&
      Number.isFinite(b.ageMs)&&b.ageMs!>=0&&b.ageMs!<=200&&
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

/**
 * Independent devices come from getConcurrentCameraIds. Physical outputs are
 * streams of a single logical device and do not need to appear in those sets.
 * Keep the largest group, alternatives with the primary lens, and a bare
 * rear camera. Never materialize the powerset of the phone's lenses.
 */
export function concurrentOpticalPlans(
  cameras:readonly NativeCamera[],
  concurrentCameraSets?:readonly (readonly string[])[],
):ConcurrentOpticalPlan[] {
  const inventory=new Map(cameras.filter(c=>!!c.id).map(c=>[c.id,c]));
  const unique=[...inventory.values()];
  const focal=(c:NativeCamera)=>Math.max(0,...(c.focalLengths??[]));
  const aliases=(c:NativeCamera)=>[c.id,...(c.physicalIds??[]),...(c.physicalCameras??[]).map(p=>p.id)];
  const rear=unique.filter(c=>c.facing===1&&c.flash).sort((a,b)=>
    (b.physicalIds?.length??0)-(a.physicalIds?.length??0)||Number(b.fixed30)-Number(a.fixed30)||focal(b)-focal(a));
  const plans=new Map<string,ConcurrentOpticalPlan>();
  for(const candidate of rear){
    const group=[...new Set((candidate.physicalCameras??[])
      .filter((p):p is NativeCamera=>!('unavailable' in p)&&!!p.id&&
        (!candidate.physicalIds||candidate.physicalIds.includes(p.id)))
      .sort((a,b)=>Number(b.flash)-Number(a.flash)||Number(b.fixed30)-Number(a.fixed30)||focal(b)-focal(a))
      .map(p=>p.id))];
    const add=(physicalIds:string[]|undefined,additionalIds:string[]=[])=>{
      const key=JSON.stringify([candidate.id,physicalIds,additionalIds]);
      plans.set(key,{cameraId:candidate.id,physicalIds,additionalIds,
        requiredIds:[...(physicalIds??[candidate.id]),...additionalIds]});
    };
    // A caller without capability metadata can still request a candidate
    // ordering. CameraView always passes the actual sets, including [].
    const sets=concurrentCameraSets??[[candidate.id,...unique.filter(c=>!c.physicalIds?.length).map(c=>c.id)]];
    for(const set of sets){
      if(!set.includes(candidate.id))continue;
      const used=new Set(aliases(candidate));
      const extras:string[]=[];
      for(const id of set){
        const extra=inventory.get(id);
        if(!extra||extra.listed===false||(extra.facing!==0&&extra.facing!==1))continue;
        const ids=aliases(extra);
        if(ids.some(x=>used.has(x)))continue;
        ids.forEach(x=>used.add(x));
        extras.push(id);
      }
      if(!extras.length)continue;
      extras.sort();
      if(group.length>=2)add(group,extras);
      add(undefined,extras);
    }
    if(group.length>=2)add(group);
    if(group.length>2)for(const other of group.slice(1))add([group[0],other]);
    add(undefined);
  }
  return [...plans.values()].sort((a,b)=>b.requiredIds.length-a.requiredIds.length||
    (b.physicalIds?.length??0)-(a.physicalIds?.length??0));
}

const OPTICAL_PLAN_STORAGE_KEY='biobeat-native-optical-plan-v1';
type OpticalPlanStorage=Pick<Storage,'getItem'|'setItem'>;

function sameOpticalPlan(a:ConcurrentOpticalPlan,b:ConcurrentOpticalPlan):boolean {
  return a.cameraId===b.cameraId&&JSON.stringify(a.physicalIds??[])===JSON.stringify(b.physicalIds??[])&&
    JSON.stringify(a.additionalIds)===JSON.stringify(b.additionalIds);
}

/** The WebView storage is local to this app installation/device; stale plans are ignored. */
export function readPreferredOpticalPlan(
  plans:readonly ConcurrentOpticalPlan[],storage?:OpticalPlanStorage,
):ConcurrentOpticalPlan|undefined {
  try {
    const saved=JSON.parse((storage??globalThis.localStorage).getItem(OPTICAL_PLAN_STORAGE_KEY)??'null') as Partial<ConcurrentOpticalPlan>|null;
    if(!saved||typeof saved.cameraId!=='string'||!Array.isArray(saved.additionalIds))return undefined;
    return plans.find(plan=>sameOpticalPlan(plan,saved as ConcurrentOpticalPlan));
  } catch { return undefined; }
}

export function rememberOpticalPlan(plan:ConcurrentOpticalPlan,storage?:OpticalPlanStorage):void {
  try {
    (storage??globalThis.localStorage).setItem(OPTICAL_PLAN_STORAGE_KEY,JSON.stringify({
      cameraId:plan.cameraId,physicalIds:plan.physicalIds??null,additionalIds:plan.additionalIds,
    }));
  } catch { /* Camera acquisition must work even when local storage is unavailable. */ }
}

/** One concurrent attempt at most, then only its primary rear camera. */
export function opticalPlanAttempts(
  plans:readonly ConcurrentOpticalPlan[],preferred?:ConcurrentOpticalPlan,
):ConcurrentOpticalPlan[] {
  if(!plans.length)return [];
  const first=(preferred&&plans.find(plan=>sameOpticalPlan(plan,preferred)))||
    plans.find(plan=>plan.requiredIds.length>1)||plans[0];
  const rearOnly=plans.find(plan=>plan.cameraId===first.cameraId&&plan.requiredIds.length===1&&
    plan.requiredIds[0]===first.cameraId&&!plan.physicalIds?.length&&!plan.additionalIds.length);
  return rearOnly&&!sameOpticalPlan(first,rearOnly)?[first,rearOnly]:[first];
}

/** FLASH_MODE_TORCH and FLASH_STATE_FIRED are CaptureResult values, not requests.
 * Charge the bridge and any subsequent display delay to the age of the result. */
export function nativeTorchConfirmed(
  evidence:NativeLiveFrame['torchEvidence'], elapsedSinceReportMs:number,
):boolean {
  return evidence?.confirmed===true&&evidence.mode===2&&evidence.state===3&&
    typeof evidence.ageMs==='number'&&evidence.ageMs>=0&&Number.isFinite(elapsedSinceReportMs)&&
    elapsedSinceReportMs>=0&&evidence.ageMs+elapsedSinceReportMs<=200;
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

/** Measure both endpoints on Android's elapsed clock. A delayed bridge reply
 * is not a new set of frames, even if status was fresh on the native thread. */
export function observedCameraStreams(
  plan:ConcurrentOpticalPlan, before:NativeLiveStatus, after:NativeLiveStatus, transportMs:number,
) {
  if(!Number.isFinite(transportMs)||transportMs<0||transportMs>200)return [];
  return currentOpticalStreams(plan.requiredIds,before.lenses,
    after.lenses.map(lens=>({...lens,ageMs:lens.ageMs!=null&&lens.ageMs>=0?lens.ageMs+transportMs:undefined})),
    after.elapsedMs-before.elapsedMs,plan.physicalIds);
}
