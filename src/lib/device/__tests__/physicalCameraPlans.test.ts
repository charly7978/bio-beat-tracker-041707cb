import {describe,expect,it} from 'vitest';
import {physicalCameraPlans,additionalCameraPlans} from '../nativeOptical';
describe('Selección de cámaras sin duplicados',()=>{
  it('prioriza cuatro lentes',()=>expect(physicalCameraPlans(['0','2','3','5']).next().value).toEqual(['0','2','3','5']));
  it('prueba todos los dispositivos y luego grupos menores',()=>expect([...additionalCameraPlans(['3','1','3'])]).toEqual([['3','1'],['3'],['1'],[]]));
  it('no genera dispositivos duplicados',()=>expect([...additionalCameraPlans([])]).toEqual([[]]));
});
