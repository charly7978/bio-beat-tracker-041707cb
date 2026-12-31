import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {createBrowserStorageHarness} from '@/lib/__tests__/browserStorageHarness';
import {physicalCameraPlans,additionalCameraPlans,qualifiedConcurrentStreams,concurrentOpticalPlans} from '../nativeOptical';
import {opticalPlanKey,orderOpticalAttempts,recallOpticalPlan,rememberOpticalPlan} from '../opticalPlanMemory';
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

describe('Global ranking without physical aliases',()=>{
  const cam=(id:string,flash=false,facing=1)=>({id,flash,facing,raw:false,manualSensor:false,fixed30:true});
  const cameras=[{...cam('4',true),physicalIds:['0','2'],physicalCameras:[cam('0'),cam('2')]},
    cam('0',true),cam('2'),cam('3'),cam('1',false,0)];
  it('tests the maximum number of distinct streams before reducing it',()=>{
    const plans=concurrentOpticalPlans(cameras);
    expect(plans[0].requiredIds).toHaveLength(4);
    expect(plans.every((p,i)=>i===0||p.requiredIds.length<=plans[i-1].requiredIds.length)).toBe(true);
  });
  it('never reopens physical children of the selected logical camera as extra devices',()=>{
    const plans=concurrentOpticalPlans(cameras).filter(p=>p.cameraId==='4');
    expect(plans.every(p=>!p.additionalIds.includes('0')&&!p.additionalIds.includes('2'))).toBe(true);
    expect(plans.every(p=>new Set(p.requiredIds).size===p.requiredIds.length)).toBe(true);
  });
  it('excludes noncamera and duplicate inventory identities',()=>{
    const plans=concurrentOpticalPlans([...cameras,cam('3'),cam('5',false,2)]);
    expect(plans.every(p=>!p.requiredIds.includes('5')&&new Set(p.requiredIds).size===p.requiredIds.length)).toBe(true);
  });
});

it('limita aperturas independientes a conjuntos declarados y conserva la principal',()=>{
 const cameras=Array.from({length:32},(_,i)=>({id:String(i),flash:i===0,facing:i===0?1:0,raw:false,manualSensor:false,fixed30:true}));
 expect(concurrentOpticalPlans(cameras,[]).map(p=>p.requiredIds)).toEqual([['0']]);
 expect(concurrentOpticalPlans(cameras,[['0','3'],['1','2']]).map(p=>p.requiredIds)).toEqual([['0','3'],['0']]);
});

describe('Intentos y preferencia de plan óptico',()=>{
 const cameras=[{id:'rear',flash:true,facing:1,raw:false,manualSensor:false,fixed30:true},
  {id:'front',flash:false,facing:0,raw:false,manualSensor:false,fixed30:true}];
 const plans=concurrentOpticalPlans(cameras,[['rear','front']]);
 const signature='rear-front';
 const legacyKey='biobeat-native-optical-plan-v1';
 let disposeStorage: () => void;
 beforeEach(()=>{ disposeStorage=createBrowserStorageHarness(); });
 afterEach(()=>disposeStorage());
 it('intenta una combinación y luego la trasera',()=>{
  expect(orderOpticalAttempts(plans).map(p=>p.requiredIds)).toEqual([['rear','front'],['rear']]);
 });
 it('recupera la preferencia anterior si sigue disponible',()=>{
  localStorage.setItem(legacyKey,JSON.stringify(plans[0]));
  const preferred=recallOpticalPlan(signature,plans);
  expect(preferred).toBe(opticalPlanKey(plans[0]));
  expect(orderOpticalAttempts(plans,preferred)).toEqual([plans[0],plans[1]]);
  expect(recallOpticalPlan(signature,[plans[1]])).toBeNull();
 });
 it('prioriza la trasera recién verificada sobre la preferencia anterior',()=>{
  localStorage.setItem(legacyKey,JSON.stringify(plans[0]));
  rememberOpticalPlan(signature,plans[1]);
  expect(orderOpticalAttempts(plans,recallOpticalPlan(signature,plans))).toEqual([plans[1]]);
 });
});
