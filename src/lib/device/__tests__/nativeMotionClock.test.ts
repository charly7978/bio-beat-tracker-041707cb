import {describe,it,expect} from 'vitest';
import {estimateNativeMotionClock,mapNativeMotionSample} from '../nativeMotionClock';
describe('native IMU clock bridge',()=>{
  it('maps hardware elapsed time with measured round-trip uncertainty',()=>{
    expect(estimateNativeMotionClock(100,110,10005)).toEqual({offsetMs:-9900,uncertaintyMs:5});
    expect(estimateNativeMotionClock(100,151,10005)).toBeNull();
    expect(estimateNativeMotionClock(110,100,10005)).toBeNull();
  });
  it('rejects stale, future, duplicate and nonfinite samples without inventing motion',()=>{
    const s={elapsedMs:10010,x:0,y:0,z:9.81,alpha:0,beta:0,gamma:0};
    expect(mapNativeMotionSample(s,-9900,120,1700000000000,0)?.timestampMs).toBe(110);
    expect(mapNativeMotionSample(s,-9900,109,1700000000000,0)).toBeNull();
    expect(mapNativeMotionSample(s,-9900,500,1700000000000,0)).toBeNull();
    expect(mapNativeMotionSample(s,-9900,120,1700000000000,110)).toBeNull();
    expect(mapNativeMotionSample({...s,x:NaN},-9900,120,1700000000000,0)).toBeNull();
    expect(mapNativeMotionSample({...s,alpha:undefined},-9900,120,1700000000000,0)?.rotationRate).toBeNull();
  });
});
