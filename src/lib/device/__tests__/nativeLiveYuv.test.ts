import { describe, it, expect, vi, afterEach } from 'vitest';
import { decodeNativeYuv, type NativeLiveFrame } from '../nativeOptical';
const n=320*240;
function frameFromData(data:Uint8Array):NativeLiveFrame {
  let raw='';for(const value of data)raw+=String.fromCharCode(value);
  return {sessionId:'test',sequence:1,elapsedMs:10,sensorNs:'10000000',clock:'sensor-relative',width:320,height:240,yuv:btoa(raw),cameraId:'0',revision:0};
}
function frame(y:number,u:number,v:number):NativeLiveFrame {
  const data=new Uint8Array(n*3/2);
  data.fill(y,0,n);data.fill(u,n,n+n/4);data.fill(v,n+n/4);
  return frameFromData(data);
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
  it('matches the prior integer YUV formula at representative chroma points',()=>{
    vi.stubGlobal('ImageData',class {constructor(public data:Uint8ClampedArray,public width:number,public height:number){}});
    const cases=[[16,128,128],[81,90,240],[150,196,85],[235,128,128]];
    for(const [y,u,v] of cases){
      const pixels=decodeNativeYuv(frame(y,u,v)).data;
      const Y=Math.max(0,y-16), U=u-128, V=v-128;
      const expected=[
        Math.max(0,Math.min(255,(298*Y+409*V+128)>>8)),
        Math.max(0,Math.min(255,(298*Y-100*U-208*V+128)>>8)),
        Math.max(0,Math.min(255,(298*Y+516*U+128)>>8)),
      ];
      expect(Array.from(pixels.slice(0,3))).toEqual(expected);
    }
  });
  it('preserves every pixel when chroma changes between 2x2 blocks',()=>{
    vi.stubGlobal('ImageData',class {constructor(public data:Uint8ClampedArray,public width:number,public height:number){}});
    const data=new Uint8Array(n*3/2), expected=new Uint8ClampedArray(n*4);
    for(let i=0;i<n;i++)data[i]=16+(i*37)%220;
    for(let y=0;y<120;y++)for(let x=0;x<160;x++){
      const c=y*160+x;
      data[n+c]=(x*29+y*7)%256;
      data[n+n/4+c]=(x*11+y*31)%256;
    }
    const pixels=decodeNativeYuv(frameFromData(data)).data;
    for(let y=0;y<240;y++)for(let x=0;x<320;x++){
      const i=y*320+x,c=(y>>1)*160+(x>>1),k=i*4;
      const Y=Math.max(0,data[i]-16),U=data[n+c]-128,V=data[n+n/4+c]-128;
      expected[k]=Math.max(0,Math.min(255,(298*Y+409*V+128)>>8));
      expected[k+1]=Math.max(0,Math.min(255,(298*Y-100*U-208*V+128)>>8));
      expected[k+2]=Math.max(0,Math.min(255,(298*Y+516*U+128)>>8));
      expected[k+3]=255;
    }
    expect(pixels).toEqual(expected);
  });
});
