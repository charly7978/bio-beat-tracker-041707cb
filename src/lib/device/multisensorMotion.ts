import type { MotionObservation } from '@/types/measurements';
export function multisensorMotionScore(base:number, acoustic:MotionObservation['acousticContext']):number {
  if(!Number.isFinite(base)||base<0)return 0;
  if(!acoustic||base<0.12||![acoustic.rmsDbfs,acoustic.transientRatio,acoustic.clipFraction,acoustic.lowBandFraction].every(Number.isFinite))return base;
  if(acoustic.clipFraction<0||acoustic.clipFraction>0.02||acoustic.rmsDbfs<-55||acoustic.transientRatio<3)return base;
  // No acoustic-only artifact decision: a concurrent IMU event is necessary.
  return base*(1+0.1*Math.min(1,(acoustic.transientRatio-3)/5));
}
