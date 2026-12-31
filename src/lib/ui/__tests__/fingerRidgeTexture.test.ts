import { describe,it,expect } from 'vitest';
import { measureFingerRidgeTexture,renderRidgeContrast } from '../fingerRidgeTexture';
const W=120,H=96;
function frame(fn:(x:number,y:number)=>number) {
  const data=new Uint8ClampedArray(W*H*4);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++)data.set([190,fn(x,y),50,255],(y*W+x)*4);
  return {width:W,height:H,data};
}
describe('textura del cuadro observado',()=>{
  it('no inventa crestas en tejido uniforme, desenfocado ni en un borde único',()=>{
    expect(measureFingerRidgeTexture(frame(()=>85))).toBeNull();
    expect(measureFingerRidgeTexture(frame(x=>85+0.15*x))).toBeNull();
    expect(measureFingerRidgeTexture(frame(x=>x<60?60:100))).toBeNull();
  });
  it('recupera contraste periódico realmente presente y conserva las coordenadas de píxel',()=>{
    const f=frame(x=>80+15*Math.cos(2*Math.PI*x/6));
    const result=measureFingerRidgeTexture(f)!;
    expect(result).not.toBeNull();
    expect(result.tiles.length).toBeGreaterThan(3);
    expect(result.tiles.every(t=>t.period===6)).toBe(true);
    const bounded=measureFingerRidgeTexture(f, 8);
    expect(bounded).not.toBeNull();
    expect(bounded!.tiles.length).toBeLessThanOrEqual(8);
    const output=new Uint8ClampedArray(f.data.length);
    renderRidgeContrast(f,result,output);
    const k=(12*W+12)*4;
    expect(output[k+3]).toBeGreaterThan(0);
    expect(output[3]).toBe(0);
    const flat=frame(()=>85);
    renderRidgeContrast(flat,result,output);
    expect(output.every(x=>x===0)).toBe(true);
  });
});
