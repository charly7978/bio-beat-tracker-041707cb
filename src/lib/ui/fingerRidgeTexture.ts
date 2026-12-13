/**
 * Local optical texture, not a biometric template. No generated ridges.
 * Only enhances actual samples where repeated, oriented contrast is resolved.
 * Engineering thresholds require validation against real camera recordings.
 */
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

export interface RidgeTextureTile { x: number; y: number; nx: number; ny: number; period: number; confidence: number }
export interface RidgeTexture { width: number; height: number; tiles: RidgeTextureTile[] }
const TILE = 24;
const P = VITAL_THRESHOLDS.PIXEL_ROI;
const clampPixel = (n: number, limit: number) => Math.max(0, Math.min(limit - 1, Math.round(n)));

export function measureFingerRidgeTexture(frame: Pick<ImageData, 'data' | 'width' | 'height'>, tileBudget = Number.POSITIVE_INFINITY, phase = 0): RidgeTexture | null {
  const { data, width, height } = frame;
  if (width < 48 || height < 48 || data.length !== width * height * 4) return null;
  // Green often retains detail when red approaches saturation. No invented RGB.
  const green = (x: number, y: number) => data[(y * width + x) * 4 + 1];
  const profile = new Float64Array(19);
  const tiles: RidgeTextureTile[] = [];
  const columns = Math.max(0, Math.ceil((width - 24) / TILE));
  const rows = Math.max(0, Math.ceil((height - 24) / TILE));
  const total = rows * columns;
  const stride = Math.max(1, Math.ceil(total / Math.max(1, tileBudget)));
  let index = 0;
  for (let y = 12; y < height - 12; y += TILE) {
    for (let x = 12; x < width - 12; x += TILE) {
      if ((index++ + phase) % stride !== 0) continue;
      let xx = 0, xy = 0, yy = 0, tissue = 0, n = 0;
      for (let dy = -9; dy <= 9; dy += 2) for (let dx = -9; dx <= 9; dx += 2) {
        const px = x + dx, py = y + dy;
        const k = (py * width + px) * 4;
        const r = data[k], g = data[k+1], b = data[k+2];
        n++;
        if (r < P.TISSUE_RED_MIN || g < Math.max(12, P.TISSUE_GREEN_MIN) || g > 242 ||
            r - (g + b) * 0.5 < P.TISSUE_DOMINANCE_MIN) continue;
        tissue++;
        const gx = green(px+1, py) - green(px-1, py);
        const gy = green(px, py+1) - green(px, py-1);
        xx += gx*gx; xy += gx*gy; yy += gy*gy;
      }
      const energy = xx+yy;
      if (tissue < n * 0.88 || energy / Math.max(1,tissue) < 12) continue;
      const coherence = Math.hypot(xx-yy,2*xy) / Math.max(1,energy);
      if (coherence < 0.72) continue;
      const angle = 0.5 * Math.atan2(2*xy,xx-yy);
      const nx = Math.cos(angle), ny = Math.sin(angle);
      // Three neighbouring samples along the tangent reduce pixel noise.
      let mean = 0;
      for (let k = -9; k <= 9; k++) {
        let sum = 0;
        for (let j = -1; j <= 1; j++) {
          sum += green(clampPixel(x+k*nx-j*ny,width),clampPixel(y+k*ny+j*nx,height));
        }
        profile[k+9] = sum / 3; mean += profile[k+9];
      }
      mean /= profile.length;
      let variance = 0, slope = 0, denom = 0;
      for (let k=0;k<profile.length;k++) { slope += (k-9)*(profile[k]-mean); denom += (k-9)**2; }
      slope /= denom;
      for (let k=0;k<profile.length;k++) { profile[k] -= mean + slope*(k-9); variance += profile[k]**2; }
      if (variance / profile.length < 7) continue;
      let peaks = 0, troughs = 0;
      for (let k=1;k<profile.length-1;k++) {
        if (profile[k]>2 && profile[k]>=profile[k-1] && profile[k]>profile[k+1]) peaks++;
        if (profile[k]<-2 && profile[k]<=profile[k-1] && profile[k]<profile[k+1]) troughs++;
      }
      if (peaks < 2 || troughs < 2) continue;
      let best = 0, period = 0;
      for (let lag=3;lag<=8;lag++) {
        let cross=0, aa=0, bb=0;
        for (let k=0;k<profile.length-lag;k++) {
          const a=profile[k], b=profile[k+lag]; cross+=a*b; aa+=a*a; bb+=b*b;
        }
        const corr=cross/Math.max(1,Math.sqrt(aa*bb));
        if(corr>best) {best=corr;period=lag;}
      }
      if(best>=0.78) tiles.push({x,y,nx,ny,period,confidence:coherence*best});
    }
  }
  return tiles.length >= 3 ? { width,height,tiles } : null;
}

/** Local high-pass of the same camera frame. No extrapolation between tiles. */
export function renderRidgeContrast(frame: Pick<ImageData,'data'|'width'|'height'>, texture: RidgeTexture, output: Uint8ClampedArray): void {
  output.fill(0);
  const {data,width,height}=frame;
  if(texture.width!==width || texture.height!==height || output.length!==data.length) return;
  for(const tile of texture.tiles) {
    const dx=Math.round(tile.nx*tile.period/2),dy=Math.round(tile.ny*tile.period/2);
    for(let y=tile.y-10;y<=tile.y+10;y++) for(let x=tile.x-10;x<=tile.x+10;x++) {
      if(x<0||x>=width||y<0||y>=height)continue;
      const k=(y*width+x)*4;
      const g=data[k+1],r=data[k],b=data[k+2];
      if(g<12||g>242||r<P.TISSUE_RED_MIN||r-(g+b)*0.5<P.TISSUE_DOMINANCE_MIN)continue;
      const a=data[(clampPixel(y-dy,height)*width+clampPixel(x-dx,width))*4+1];
      const c=data[(clampPixel(y+dy,height)*width+clampPixel(x+dx,width))*4+1];
      const contrast=g-(a+c)*0.5;
      if(Math.abs(contrast)<2)continue;
      const edge=Math.min(1,(11-Math.max(Math.abs(x-tile.x),Math.abs(y-tile.y)))/3);
      const tone=contrast>0?235:12;
      output[k]=output[k+1]=output[k+2]=tone;
      output[k+3]=Math.min(100,Math.abs(contrast)*5)*tile.confidence*edge;
    }
  }
}
