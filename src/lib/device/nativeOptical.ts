import { Capacitor, registerPlugin } from '@capacitor/core';
export interface NativeCamera {
  id: string;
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
}
export interface NativeMotionBatch {
  sessionId:string; elapsedMs:number; dropped:number; samples:NativeMotionSample[];
  environment:{type:number;elapsedMs:number;value:number}[];
}
interface NativeOpticalPlugin {
  inventory(): Promise<NativeOpticalInventory>;
  probe(options:{cameraId:string;torch:boolean}):Promise<NativeOpticalProbe>;
  cancel():Promise<void>;
  startMotion(options:{sessionId:string}):Promise<{sessionId:string;sensorTypes:number[]}>;
  readMotion(options:{sessionId:string}):Promise<NativeMotionBatch>;
  stopMotion(options:{sessionId:string}):Promise<void>;
}
const optical = registerPlugin<NativeOpticalPlugin>('NativeOptical');
export const hasNativeOptical = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('NativeOptical');
export const readNativeOpticalInventory = () => optical.inventory();
export const probeNativeOptical = (cameraId:string,torch:boolean) => optical.probe({cameraId,torch});
let cancelling: Promise<void> | null = null;
// CameraView, sensor startup and lab teardown share one native close barrier.
export const cancelNativeOptical = (): Promise<void> => {
  if (!cancelling) cancelling = optical.cancel().finally(() => { cancelling = null; });
  return cancelling;
};

export const startNativeMotion = (sessionId:string) => optical.startMotion({sessionId});
export const readNativeMotion = (sessionId:string) => optical.readMotion({sessionId});
export const stopNativeMotion = (sessionId:string) => optical.stopMotion({sessionId});
