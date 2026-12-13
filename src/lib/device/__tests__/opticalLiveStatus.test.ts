import { describe,it,expect } from 'vitest';
import { currentOpticalStreams,type LiveLensStatus } from '../nativeOptical';
const lens=(id:string,frames:number,ageMs=20,physicalEvidence=true):LiveLensStatus=>({physicalId:id,frames,fps:25,gaps:0,ageMs,physicalEvidence});
describe('runtime multi-camera evidence',()=>{
 it('counts only independent, fresh streams with actual new frames',()=>{
  expect(currentOpticalStreams(['0','2'],[lens('0',10),lens('2',10)],[lens('0',25),lens('2',25)],600,['0','2'])).toEqual([{id:'0',fps:25},{id:'2',fps:25}]);
 });
 it('drops stopped and stale streams even if their historical fps stays high',()=>{
  expect(currentOpticalStreams(['0','2','3'],[lens('0',10),lens('2',10),lens('3',10)],[lens('0',25),lens('2',10),lens('3',25,900)],600)).toEqual([{id:'0',fps:25}]);
 });
 it('rejects stale timing and missing physical identity',()=>{
  expect(currentOpticalStreams(['0'],[lens('0',10)],[lens('0',25,20,false)],600,['0'])).toEqual([]);
  expect(currentOpticalStreams(['0'],[lens('0',10)],[lens('0',25)],4000)).toEqual([]);
 });
});
