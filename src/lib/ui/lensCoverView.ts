/**
 * VISTA DE COBERTURA — lo que la ventana muestra sobre el dedo.
 *
 * Reemplaza al seguidor de "silueta": con la yema apoyada la cámara no ve el
 * contorno del dedo sino la mancha de luz del flash, y dibujar esa mancha como
 * si fuera el dedo lo mostraba corrido hacia el lado del flash aunque
 * estuviera bien puesto. Aquí se mide, sobre el mismo cuadro que se va a
 * dibujar, el campo de cobertura (`lensCoverField.ts`, fuente única) y se
 * arma una capa: donde la lente está cubierta, el color medio real de la luz
 * de tejido; donde entra luz ajena, transparente, para que se vea por dónde.
 *
 * Es presentación: no toca ninguna medida. Lee ≤ 32×32 puntos de la copia del
 * cuadro que la ventana ya hizo, sin volver a convertir el vídeo.
 */
import {
  createLensCoverField, measureLensCover, paintCoverLayer, type LensCoverField,
} from '@/lib/finger/lensCoverField';

/** Lado mayor de la grilla de cobertura: el cuadro en contacto no tiene detalle fino. */
export const COVER_VIEW_MAX_SIDE = 32;

export function coverViewSize(width: number, height: number): { width: number; height: number } {
  const scale = COVER_VIEW_MAX_SIDE / Math.max(1, width, height);
  return {
    width: Math.max(4, Math.round(width * scale)),
    height: Math.max(4, Math.round(height * scale)),
  };
}

export class LensCoverView {
  private readCanvas: HTMLCanvasElement | null = null;
  private readCtx: CanvasRenderingContext2D | null = null;
  private layerCanvas: HTMLCanvasElement | null = null;
  private layerCtx: CanvasRenderingContext2D | null = null;
  private layerImage: ImageData | null = null;
  private classes = new Uint8Array(0);
  private width = 0;
  private height = 0;
  private painted = false;
  private readonly field = createLensCoverField();

  reset(): void {
    this.painted = false;
  }

  /** Capa de cobertura del último cuadro medido; `null` si no hay dedo apoyado. */
  get layer(): HTMLCanvasElement | null {
    return this.painted ? this.layerCanvas : null;
  }

  private ensure(width: number, height: number): boolean {
    if (typeof document === 'undefined') return false;
    if (!this.readCanvas || !this.layerCanvas) {
      const read = document.createElement('canvas');
      const layer = document.createElement('canvas');
      let readCtx: CanvasRenderingContext2D | null = null;
      let layerCtx: CanvasRenderingContext2D | null = null;
      try {
        readCtx = read.getContext('2d', { willReadFrequently: true });
        layerCtx = layer.getContext('2d');
      } catch {
        readCtx = layerCtx = null;
      }
      if (!readCtx || !layerCtx) return false;
      this.readCanvas = read; this.readCtx = readCtx;
      this.layerCanvas = layer; this.layerCtx = layerCtx;
    }
    if (this.width !== width || this.height !== height) {
      this.width = width; this.height = height;
      this.readCanvas.width = this.layerCanvas.width = width;
      this.readCanvas.height = this.layerCanvas.height = height;
      this.classes = new Uint8Array(width * height);
      this.layerImage = this.layerCtx!.createImageData(width, height);
      this.painted = false;
    }
    return true;
  }

  /**
   * Mide la cobertura del cuadro ya copiado y arma la capa. Devuelve el campo
   * (objeto reutilizado) o `null` si el navegador no permite leer el cuadro.
   */
  measure(frame: CanvasImageSource, frameWidth: number, frameHeight: number): LensCoverField | null {
    const size = coverViewSize(frameWidth, frameHeight);
    if (!this.ensure(size.width, size.height)) return null;
    const readCtx = this.readCtx!, layerCtx = this.layerCtx!, layerImage = this.layerImage!;
    let data: Uint8ClampedArray;
    try {
      readCtx.drawImage(frame, 0, 0, size.width, size.height);
      data = readCtx.getImageData(0, 0, size.width, size.height).data;
    } catch {
      this.painted = false;
      return null;
    }
    const field = measureLensCover(data, size.width, size.height, 1, this.field, this.classes);
    if (field.contact) {
      paintCoverLayer(this.classes, size.width * size.height, field, layerImage.data);
      layerCtx.putImageData(layerImage, 0, 0);
    }
    this.painted = field.contact;
    return field;
  }
}
