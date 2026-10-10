/* eslint-disable @typescript-eslint/no-unused-vars */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import {
  useFrontPreviewFeedback,
  type FrontPulseTarget,
  type FrontTelemetry,
} from '../useFrontPreviewFeedback';

// ── rAF controllable ──
interface Queued { id: number; cb: (t: number) => void }
let queue: Queued[] = [];
let nextId = 1;
const cancelled = new Set<number>();

function raf(cb: (t: number) => void): number {
  const id = nextId++;
  queue.push({ id, cb });
  return id;
}
function caf(id: number): void {
  cancelled.add(id);
}
function drive(nowMs: number): void {
  const current = queue;
  queue = [];
  act(() => {
    for (const { id, cb } of current) if (!cancelled.has(id)) cb(nowMs);
  });
}

function fakeEl(): HTMLElement {
  return { style: {} as CSSStyleDeclaration } as unknown as HTMLElement;
}

let root: Root | null = null;
let latest: ReturnType<typeof useFrontPreviewFeedback> | null = null;

function Harness(props: { telemetry: FrontTelemetry; isMonitoring: boolean; mode: 'finger' | 'gym' }) {
  latest = useFrontPreviewFeedback({
    measurementMode: props.mode,
    isMonitoring: props.isMonitoring,
    telemetry: props.telemetry,
  });
  return null;
}

function mount(telemetry: FrontTelemetry, isMonitoring: boolean, mode: 'finger' | 'gym' = 'gym') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(createElement(Harness, { telemetry, isMonitoring, mode })); });
}
function update(telemetry: FrontTelemetry, isMonitoring: boolean, mode: 'finger' | 'gym' = 'gym') {
  act(() => { root!.render(createElement(Harness, { telemetry, isMonitoring, mode })); });
}

beforeEach(() => {
  queue = [];
  nextId = 1;
  cancelled.clear();
  latest = null;
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', caf);
});
afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  vi.unstubAllGlobals();
});

const baseTelemetry: FrontTelemetry = { faceDetected: true, sqi: 75, kalmanBpm: 72, beatMarker: 0 };

describe('useFrontPreviewFeedback — animación imperativa por latido real', () => {
  it('con un latido real el target recibe scale > 1 (envolvente imperativa)', () => {
    mount(baseTelemetry, true);
    const scaleEl = fakeEl();
    const glowEl = fakeEl();
    const ringEl = fakeEl();
    act(() => { latest!.registerTarget({ scaleEl, glowEl, ringEl }); });

    drive(16);
    drive(316); // tick → FACE_PRESENT → warming
    expect(scaleEl.style.transform).toBe('scale(1.0000)');

    update({ ...baseTelemetry, beatMarker: 1 }, true);
    drive(332); // borde → BEAT → tracking
    drive(348); // envolvente animada
    const m = /scale\(([\d.]+)\)/.exec(scaleEl.style.transform);
    expect(m).not.toBeNull();
    expect(parseFloat(m![1])).toBeGreaterThan(1);
    expect(parseFloat(glowEl.style.opacity)).toBeGreaterThan(0);
  });

  it('el contador de latidos y el BPM aparecen en el snapshot tras el throttle', () => {
    mount(baseTelemetry, true);
    act(() => { latest!.registerTarget({ scaleEl: fakeEl() }); });
    drive(16);
    drive(316);
    update({ ...baseTelemetry, beatMarker: 1 }, true);
    drive(332); // borde
    drive(648); // pasado el siguiente throttle → pushSnapshot
    expect(latest!.snapshot.pulseBeatCount).toBe(1);
    expect(latest!.snapshot.bpm).not.toBeNull();
    expect(latest!.snapshot.beatSeq).toBe(1);
  });
});

describe('useFrontPreviewFeedback — reduced-motion y modo', () => {
  it('con reduced-motion la escala queda en reposo (scale 1)', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('reduce'),
      addEventListener() {},
      removeEventListener() {},
    }));
    mount(baseTelemetry, true);
    const scaleEl = fakeEl();
    act(() => { latest!.registerTarget({ scaleEl }); });
    drive(16);
    drive(316);
    update({ ...baseTelemetry, beatMarker: 1 }, true);
    drive(332);
    drive(348);
    expect(scaleEl.style.transform).toBe('scale(1.0000)');
  });

  it('en modo finger NO arranca el loop (sin writes imperativas)', () => {
    mount(baseTelemetry, true, 'finger');
    const scaleEl = fakeEl();
    act(() => { latest!.registerTarget({ scaleEl }); });
    drive(16);
    drive(316);
    expect(scaleEl.style.transform).toBeUndefined();
  });
});

describe('useFrontPreviewFeedback — cleanup', () => {
  it('unmount cancela el requestAnimationFrame', () => {
    mount(baseTelemetry, true);
    drive(16);
    expect(queue.length).toBeGreaterThan(0);
    act(() => { root!.unmount(); root = null; });
    expect(cancelled.size).toBeGreaterThan(0);
  });
});
