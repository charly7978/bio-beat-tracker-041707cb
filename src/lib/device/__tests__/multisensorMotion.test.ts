import {describe,it,expect} from 'vitest';
import {multisensorMotionScore} from '../multisensorMotion';
import {mapNativeMotionSample} from '../nativeMotionClock';
const acoustic={rmsDbfs:-35,transientRatio:8,clipFraction:0,lowBandFraction:0.5};
describe('independent motion corroboration',()=>{
  it('does not let sound alone reject a pulse',()=>expect(multisensorMotionScore(0.05,acoustic)).toBe(0.05));
  it('bounds concurrent acoustic and inertial artifacts',()=>expect(multisensorMotionScore(1,acoustic)).toBeCloseTo(1.1));
  it('rejects clipped or absent audio',()=>{expect(multisensorMotionScore(1,{...acoustic,clipFraction:.1})).toBe(1);expect(multisensorMotionScore(1,undefined)).toBe(1);});
  it('does not use audio from the future',()=>{
    const s={elapsedMs:1000,x:0,y:0,z:9.81};
    expect(mapNativeMotionSample(s,0,1020,1,0,{...acoustic,elapsedMs:1001,source:'test',clock:'received-elapsed'})?.acousticContext).toBeUndefined();
    expect(mapNativeMotionSample(s,0,1020,1,0,{...acoustic,elapsedMs:990,source:'test',clock:'received-elapsed'})?.acousticContext).toEqual(acoustic);
  });
  it('accepts only fresh causal gravity-compensated vectors',()=>{
    const s={elapsedMs:1000,x:0,y:0,z:9.81,linear:{x:0,y:0,z:0,ageMs:12},gravity:{x:0,y:0,z:9.81,ageMs:65}};
    const result=mapNativeMotionSample(s,0,1020,1,0);
    expect(result?.linearAcceleration).toEqual({x:0,y:0,z:0});expect(result?.gravityVector).toBeUndefined();
  });
});
