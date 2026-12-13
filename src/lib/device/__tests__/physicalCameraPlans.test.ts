import {describe,expect,it} from 'vitest';
import {physicalCameraPlans,additionalCameraPlans,qualifiedConcurrentStreams} from '../nativeOptical';
describe('Selección de cámaras sin duplicados',()=>{
  it('prioriza cuatro lentes',()=>expect(physicalCameraPlans(['0','2','3','5']).next().value).toEqual(['0','2','3','5']));
  it('prueba todos los dispositivos y luego grupos menores',()=>expect([...additionalCameraPlans(['3','1','3'])]).toEqual([['3','1'],['3'],['1'],[]]));
  it('no genera dispositivos duplicados',()=>expect([...additionalCameraPlans([])]).toEqual([[]]));
});

describe('Concurrent capture must remain live',()=>{
  const before=[{physicalId:'0',frames:10,fps:25,gaps:0},{physicalId:'2',frames:10,fps:25,gaps:0}];
  const after=before.map(x=>({...x,frames:22,ageMs:20,physicalEvidence:true}));
  it('includes all pairs and singleton physical outputs',()=>{
    expect([...physicalCameraPlans(['0','2','3'])]).toEqual([['0','2','3'],['0','2'],['0','3'],['2','3'],['0'],['2'],['3'],undefined]);
  });
  it('accepts fresh independent frames on every stream',()=>expect(qualifiedConcurrentStreams(['0','2'],before,after,['0','2'])).toBe(true));
  it('rejects an inactive auxiliary camera despite historical frame count',()=>expect(qualifiedConcurrentStreams(['0','2'],before,[after[0],{...after[1],frames:10,ageMs:600}],['0','2'])).toBe(false));
  it('rejects missing physical identity evidence and duplicate IDs',()=>{
    expect(qualifiedConcurrentStreams(['0','2'],before,[after[0],{...after[1],physicalEvidence:false}],['0','2'])).toBe(false);
    expect(qualifiedConcurrentStreams(['0','0'],before,after)).toBe(false);
  });
});
