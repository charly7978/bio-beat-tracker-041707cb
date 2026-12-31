import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeNativeYuv, type NativeLiveFrame } from '../nativeOptical';
const n=320*240;
function frame(y:number,u:number,v:number):NativeLiveFrame {
  const data=new Uint8Array(n*3/2);
  data.fill(y,0,n);data.fill(u,n,n+n/4);data.fill(v,n+n/4);
  let raw='';for(const value of data)raw+=String.fromCharCode(value);
  return {sessionId:'test',sequence:1,elapsedMs:10,sensorNs:'10000000',clock:'sensor-relative',width:320,height:240,yuv:btoa(raw),cameraId:'0',revision:0};
}
afterEach(()=>vi.unstubAllGlobals());
describe('Native Camera2 YUV bridge',()=>{
  it('converts limited-range black and white without inventing color',()=>{
    vi.stubGlobal('ImageData',class {constructor(public data:Uint8ClampedArray,public width:number,public height:number){}});
    expect(Array.from(decodeNativeYuv(frame(16,128,128)).data.slice(0,4))).toEqual([0,0,0,255]);
    expect(Array.from(decodeNativeYuv(frame(235,128,128)).data.slice(0,4))).toEqual([255,255,255,255]);
  });
  it('preserves red chroma and rejects malformed buffers',()=>{
    vi.stubGlobal('ImageData',class {constructor(public data:Uint8ClampedArray,public width:number,public height:number){}});
    const pixels=decodeNativeYuv(frame(81,90,240)).data;
    expect(pixels[0]).toBeGreaterThan(240);expect(pixels[1]).toBeLessThan(10);expect(pixels[2]).toBeLessThan(10);
    expect(()=>decodeNativeYuv({...frame(16,128,128),yuv:'AA=='})).toThrow();
    expect(()=>decodeNativeYuv({...frame(16,128,128),width:640})).toThrow();
  });
});
