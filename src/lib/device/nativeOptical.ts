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
interface NativeOpticalPlugin {
  inventory(): Promise<NativeOpticalInventory>;
  probe(options:{cameraId:string;torch:boolean}):Promise<NativeOpticalProbe>;
  cancel():Promise<void>;
}
const optical = registerPlugin<NativeOpticalPlugin>('NativeOptical');
export const hasNativeOptical = () => Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('NativeOptical');
export const readNativeOpticalInventory = () => optical.inventory();
export const probeNativeOptical = (cameraId:string,torch:boolean) => optical.probe({cameraId,torch});
export const cancelNativeOptical = () => optical.cancel();
