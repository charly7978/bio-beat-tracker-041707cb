import { describe, expect, it } from 'vitest';
import {
  LatencyWindow,
  measureFeedbackLatency,
  resolveLatencyVerdict,
  resolveLatencyWindowChip,
} from '../frontLatency';

describe('LatencyWindow — ventana rolling de latencia', () => {
  it('vacía devuelve -1 en median/p95/worst y count 0', () => {
    const w = new LatencyWindow();
    expect(w.count()).toBe(0);
    expect(w.median()).toBe(-1);
    expect(w.p95()).toBe(-1);
    expect(w.worst()).toBe(-1);
  });

  it('la mediana tolera un outlier aislado; el p95 sí lo refleja', () => {
    const w = new LatencyWindow(8);
    for (const v of [80, 82, 79, 81, 80, 83, 78, 400]) w.push(v);
    expect(w.median()).toBeCloseTo(80.5, 5); // (80+81)/2
    expect(w.p95()).toBe(400);
    expect(w.worst()).toBe(400);
    expect(w.count()).toBe(8);
  });

  it('un frame perdido aislado NO ensucia la mediana (objetivo del rediseño)', () => {
    const w = new LatencyWindow(8);
    for (const v of [80, 81, 80, 82, 79, 81, 80, 81]) w.push(v);
    const before = w.median();
    expect(before).toBeCloseTo(80.5, 5);
    w.push(500); // frame perdido único
    expect(w.median()).toBeGreaterThanOrEqual(79);
    expect(w.median()).toBeLessThanOrEqual(100);
    expect(w.p95()).toBe(500); // pero el p95 ya avisa del pico
  });

  it('push ignora valores no creíbles (<0 / NaN / Infinity)', () => {
    const w = new LatencyWindow(4);
    w.push(-1);
    w.push(Number.NaN);
    w.push(Number.POSITIVE_INFINITY);
    expect(w.count()).toBe(0);
    w.push(90);
    expect(w.count()).toBe(1);
    expect(w.median()).toBe(90);
  });

  it('respeta la capacidad (expulsa el más antiguo)', () => {
    const w = new LatencyWindow(3);
    w.push(10);
    w.push(20);
    w.push(30);
    w.push(40);
    expect(w.count()).toBe(3);
    expect(w.worst()).toBe(40);
    expect(w.median()).toBe(30); // mediana de [20,30,40]
  });

  it('reset vacía la ventana', () => {
    const w = new LatencyWindow(4);
    w.push(80);
    w.push(90);
    w.reset();
    expect(w.count()).toBe(0);
    expect(w.median()).toBe(-1);
  });
});

describe('resolveLatencyWindowChip — mediana en texto, p95 en color', () => {
  it('sin medición devuelve null (sin dato no hay promesa)', () => {
    expect(resolveLatencyWindowChip(new LatencyWindow())).toBeNull();
  });

  it('mediana y p95 buenos → OK en verde con la mediana como texto', () => {
    const w = new LatencyWindow(8);
    for (const v of [80, 82, 79, 81, 80, 83, 78, 85]) w.push(v);
    const chip = resolveLatencyWindowChip(w)!;
    expect(chip.ok).toBe(true);
    expect(chip.text).toBe('81 ms');
    expect(chip.color).toContain('16, 185, 129');
  });

  it('mediana buena pero p95 > 200 → CRÍTICA en rojo (el móvil avisa)', () => {
    const w = new LatencyWindow(8);
    for (const v of [80, 82, 79, 81, 80, 83, 78, 260]) w.push(v);
    const chip = resolveLatencyWindowChip(w)!;
    expect(chip.ok).toBe(false);
    expect(chip.text).toContain('CRÍTICA');
    expect(chip.text).toContain('81'); // sigue mostrando la mediana
    expect(chip.color).toContain('239, 68, 68');
  });

  it('mediana en zona ALTA (101–200) → ALTA en ámbar', () => {
    const w = new LatencyWindow(8);
    for (const v of [150, 152, 149, 151, 150, 153, 148, 155]) w.push(v);
    const chip = resolveLatencyWindowChip(w)!;
    expect(chip.ok).toBe(false);
    expect(chip.text).toContain('ALTA');
    expect(chip.color).toContain('245, 158, 11');
  });
});

describe('measureFeedbackLatency — robustez del reloj', () => {
  it('restas válidas devuelven el delta', () => {
    expect(measureFeedbackLatency(1000, 1087)).toBe(87);
  });
  it('relojes no creíbles devuelven -1', () => {
    expect(measureFeedbackLatency(-1, 100)).toBe(-1);
    expect(measureFeedbackLatency(Number.NaN, 100)).toBe(-1);
    expect(measureFeedbackLatency(200, 100)).toBe(-1);
    expect(measureFeedbackLatency(0, 100)).toBe(-1);
    expect(measureFeedbackLatency(0, 20000)).toBe(-1);
  });
});

describe('resolveLatencyVerdict — bordes del presupuesto', () => {
  it('100 OK, 101 ALTA, 201 CRÍTICA', () => {
    expect(resolveLatencyVerdict(100).ok).toBe(true);
    expect(resolveLatencyVerdict(101).label).toContain('ALTA');
    expect(resolveLatencyVerdict(201).label).toContain('CRÍTICA');
  });
});
