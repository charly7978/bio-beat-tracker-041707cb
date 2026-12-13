import type { MotionObservation } from '@/types/measurements';
import type { NativeMotionSample } from './nativeOptical';

/** Bridge clock mapping is bounded by round-trip time, not a camera hardware timestamp. */
export function estimateNativeMotionClock(before:number, after:number, elapsedMs:number): {offsetMs:number;uncertaintyMs:number} | null {
  if (![before,after,elapsedMs].every(Number.isFinite) || before < 0 || elapsedMs <= 0 || after < before || after-before > 50) return null;
  return {offsetMs:(before+after)*0.5-elapsedMs,uncertaintyMs:(after-before)*0.5};
}
export function mapNativeMotionSample(sample:NativeMotionSample, offsetMs:number, now:number, timeOriginMs:number, previous:number): MotionObservation|null {
  const timestampMs=sample.elapsedMs+offsetMs;
  if (![sample.elapsedMs,sample.x,sample.y,sample.z,offsetMs,now,timeOriginMs,previous,timestampMs].every(Number.isFinite) ||
      timeOriginMs<=0 || timestampMs<=0 || timestampMs<=previous || timestampMs>now || now-timestampMs>300) return null;
  const rot=[sample.alpha,sample.beta,sample.gamma].every(v=>typeof v==='number'&&Number.isFinite(v))
    ? {alpha:sample.alpha!,beta:sample.beta!,gamma:sample.gamma!}:null;
  return {timestampMs,timeOriginMs,clockDomain:'page-performance',accelerationIncludingGravity:{x:sample.x,y:sample.y,z:sample.z},rotationRate:rot};
}
