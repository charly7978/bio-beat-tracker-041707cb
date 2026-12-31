interface PPGDataPoint {
  time: number;
  value: number;
  isArrhythmia: boolean;
  /** Este punto inicia un tramo observado nuevo; no unirlo con el anterior. */
  breakBefore?: boolean;
  /** Canal óptico lineal anterior al AGC, para representar derivadas observadas. */
  sourceValue?: number;
  /** Canal óptico activo de procedencia ('R' | 'G' | 'RG'). */
  channel?: 'R' | 'G' | 'RG';
  /** Estado de integridad óptica en este instante. */
  integrity?: 'ok' | 'clip' | 'motion' | 'pressure';
}

/**
 * Ring buffer real O(1) por push.
 * No usa shift(), evita GC churn y latencia en hot path.
 * Internamente mantiene un buffer pre-asignado con cabeza y cola.
 */
export class CircularBuffer {
  private buffer: (PPGDataPoint | null)[];
  private readonly capacity: number;
  private head = 0;
  private size = 0;

  constructor(size: number) {
    this.capacity = size;
    this.buffer = new Array<PPGDataPoint | null>(size).fill(null);
  }

  push(point: PPGDataPoint): void {
    const idx = (this.head + this.size) % this.capacity;
    if (this.size === this.capacity) {
      this.buffer[this.head] = point;
      this.head = (this.head + 1) % this.capacity;
    } else {
      this.buffer[idx] = point;
      this.size++;
    }
  }

  /**
   * Devuelve los puntos en orden cronológico.
   * Asigna un Array nuevo solo si es necesario (cuando hay wrap-around).
   */
  getPoints(): readonly PPGDataPoint[] {
    if (this.size === 0) return [];
    if (this.head === 0) {
      return this.buffer.slice(0, this.size) as PPGDataPoint[];
    }
    const out: PPGDataPoint[] = new Array(this.size);
    for (let i = 0; i < this.size; i++) {
      out[i] = this.buffer[(this.head + i) % this.capacity] as PPGDataPoint;
    }
    return out;
  }

  getPointsCount(): number {
    return this.size;
  }

  /**
   * Devuelve solo las muestras desde cutoffTime hasta la más reciente,
   * en orden cronológico. El escaneo comienza en la cola y se detiene al salir
   * de la ventana visible: evita copiar miles de puntos en cada frame del Canvas.
   */
  getRecentPointsSince(cutoffTime: number): readonly PPGDataPoint[] {
    if (this.size === 0 || !Number.isFinite(cutoffTime)) return [];

    const recent: PPGDataPoint[] = [];
    for (let i = this.size - 1; i >= 0; i--) {
      const idx = (this.head + i) % this.capacity;
      const point = this.buffer[idx];
      if (!point) continue;
      if (point.time < cutoffTime) break;
      recent.push(point);
    }

    recent.reverse();
    return recent;
  }

  /**
   * Igual que `getRecentPointsSince` + filtro `time <= endTime`, pero escribe
   * en un array del caller (sin asignar): el canvas lo llama por frame y el
   * array scratch conserva su capacidad entre llamadas. Devuelve el count.
   */
  getRecentPointsSinceInto(cutoffTime: number, endTime: number, out: PPGDataPoint[]): number {
    let n = 0;
    if (this.size === 0 || !Number.isFinite(cutoffTime)) {
      out.length = 0;
      return 0;
    }
    for (let i = this.size - 1; i >= 0; i--) {
      const point = this.buffer[(this.head + i) % this.capacity];
      if (!point) continue;
      if (point.time > endTime) continue;
      if (point.time < cutoffTime) break;
      out[n++] = point;
    }
    for (let i = 0; i < (n >> 1); i++) {
      const t = out[i];
      out[i] = out[n - 1 - i];
      out[n - 1 - i] = t;
    }
    out.length = n;
    return n;
  }

  /**
   * Marca retroactivamente como arritmia todos los puntos
   * desde hace `durationMs` milisegundos hasta el presente.
   * Itera al revés desde la cola sin crear copia.
   */
  markArrhythmiaBack(durationMs: number): void {
    if (this.size === 0) return;
    const cutoff = Date.now() - durationMs;
    for (let i = this.size - 1; i >= 0; i--) {
      const idx = (this.head + i) % this.capacity;
      const pt = this.buffer[idx];
      if (!pt || pt.time < cutoff) break;
      pt.isArrhythmia = true;
    }
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
    this.buffer.fill(null);
  }
}

export type { PPGDataPoint };
