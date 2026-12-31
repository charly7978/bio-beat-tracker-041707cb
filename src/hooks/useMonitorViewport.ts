import { useCallback, useMemo, useRef, useState } from 'react';
import type { MutableRefObject, PointerEvent, KeyboardEvent } from 'react';
import { CircularBuffer } from '@/utils/CircularBuffer';
import type { AmplitudeStats, PpgLayout, PpgRenderState } from '@/lib/ui/ppgCanvasRenderer';
import { clampInspectionEnd, clampWindowMs, MONITOR_VIEW } from '@/lib/ui/monitorViewport';

type Inspection = NonNullable<PpgRenderState['inspection']>;

export interface EventMarker {
  time: number;
  label: string;
}

/** Gestos sobre una copia visual. Captura y estimadores siguen recibiendo datos. */
export function useMonitorViewport(buffer: MutableRefObject<CircularBuffer | null>, stats: MutableRefObject<AmplitudeStats>, layout: MutableRefObject<PpgLayout>, visibility: MutableRefObject<{ strength: number; traceRevealed: boolean }>) {
  const [windowMs, setWindowMs] = useState<number>(MONITOR_VIEW.defaultWindowMs);
  const [inspecting, setInspecting] = useState(false);
  const [annotations, setAnnotations] = useState(true);
  const [respOverlay, setRespOverlay] = useState(false);
  const [focus, setFocus] = useState(false);
  const [eventMarkers, setEventMarkers] = useState<EventMarker[]>([]);
  const view = useRef({
    windowMs: MONITOR_VIEW.defaultWindowMs as number,
    inspection: undefined as Inspection | undefined,
    focus: false,
    annotations: true,
    respOverlay: false,
    eventMarkers: [] as EventMarker[],
  });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef({ x: 0, endMs: 0, distance: 0, windowMs: 4000, moved: false, draggingCaliper: null as 'a' | 'b' | null });

  const changeWindow = useCallback((ms: number) => {
    const next = clampWindowMs(ms);
    view.current.windowMs = next;
    const i = view.current.inspection;
    if (i) {
      const points = i.buffer.getPoints();
      if (points.length) i.endMs = clampInspectionEnd(i.endMs, points[0].time, points[points.length - 1].time, next);
    }
    setWindowMs(next);
  }, []);
  const returnLive = useCallback(() => { view.current.inspection = undefined; setInspecting(false); }, []);
  const inspect = useCallback(() => {
    const points = buffer.current?.getPoints() ?? [];
    if (!points.length) return;
    const copy = new CircularBuffer(points.length);
    for (const point of points) copy.push({ ...point });
    view.current.inspection = { buffer: copy, endMs: points[points.length - 1].time, stats: { ...stats.current }, strength: visibility.current.strength, traceRevealed: visibility.current.traceRevealed, cursorFraction: 0.5, calipers: { a: 0.35, b: 0.65 } };
    setInspecting(true);
  }, [buffer, stats, visibility]);
  const pan = useCallback((deltaMs: number) => {
    const i = view.current.inspection;
    if (!i) return;
    const points = i.buffer.getPoints();
    i.endMs = clampInspectionEnd(i.endMs + deltaMs, points[0].time, points[points.length - 1].time, view.current.windowMs);
  }, []);
  const toggleAnnotations = useCallback(() => { view.current.annotations = !view.current.annotations; setAnnotations(view.current.annotations); }, []);
  const toggleRespOverlay = useCallback(() => { view.current.respOverlay = !view.current.respOverlay; setRespOverlay(view.current.respOverlay); }, []);
  const addEventMarker = useCallback((timeMs: number, label: string) => {
    const next = [...view.current.eventMarkers.slice(-29), { time: timeMs, label }];
    view.current.eventMarkers = next;
    setEventMarkers(next);
  }, []);
  const clearEventMarkers = useCallback(() => {
    view.current.eventMarkers = [];
    setEventMarkers([]);
  }, []);
  const toggleFocus = useCallback(() => {
    view.current.focus = !view.current.focus;
    setFocus(view.current.focus);
  }, []);
  const pointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const plot = layout.current.plot;
    if (x < plot.x || x > plot.x + plot.w || y < plot.y || y > plot.y + plot.h) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      let draggingCaliper: 'a' | 'b' | null = null;
      const i = view.current.inspection;
      if (i?.calipers) {
        const xA = plot.x + i.calipers.a * plot.w;
        const xB = plot.x + i.calipers.b * plot.w;
        const dA = Math.abs(x - xA);
        const dB = Math.abs(x - xB);
        if (dA <= 22 || dB <= 22) draggingCaliper = dA <= dB ? 'a' : 'b';
      }
      gesture.current = { x: e.clientX, endMs: view.current.inspection?.endMs ?? 0, distance: 0, windowMs: view.current.windowMs, moved: false, draggingCaliper };
      if (i && !draggingCaliper) i.cursorFraction = Math.max(0, Math.min(1, (x - plot.x) / plot.w));
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current.distance = Math.hypot(a.x - b.x, a.y - b.y);
      gesture.current.windowMs = view.current.windowMs;
      gesture.current.moved = true;
      gesture.current.draggingCaliper = null;
    }
  };
  const pointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (g.distance > 8 && distance > 8) changeWindow(g.windowMs * g.distance / distance);
    } else if (pointers.current.size === 1 && g.distance === 0 && view.current.inspection) {
      const i = view.current.inspection;
      if (g.draggingCaliper && i.calipers) {
        const rect = e.currentTarget.getBoundingClientRect();
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left - layout.current.plot.x) / layout.current.plot.w));
        i.calipers[g.draggingCaliper] = frac;
        g.moved = true;
        return;
      }
      const dx = e.clientX - g.x;
      if (Math.abs(dx) > 6) g.moved = true;
      const target = g.endMs - dx / layout.current.plot.w * view.current.windowMs;
      pan(target - i.endMs);
    }
  };
  const pointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    if (pointers.current.size === 1 && !gesture.current.moved && !view.current.inspection) inspect();
    pointers.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const cancelPointer = (e: PointerEvent<HTMLCanvasElement>) => { pointers.current.delete(e.pointerId); gesture.current.moved = true; };
  const keyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (e.key === '+' || e.key === '=') { e.preventDefault(); changeWindow(view.current.windowMs / 1.5); }
    if (e.key === '-') { e.preventDefault(); changeWindow(view.current.windowMs * 1.5); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); pan(-view.current.windowMs / 4); }
    if (e.key === 'ArrowRight') { e.preventDefault(); pan(view.current.windowMs / 4); }
    if (e.key === 'Escape') returnLive();
    if (e.key === 'Enter') { e.preventDefault(); if (view.current.inspection) returnLive(); else inspect(); }
  };
  // Los manejadores solo leen refs y callbacks estables: el objeto se conserva
  // entre renders para que los controles memorizados no se rehagan sin cambios.
  return useMemo(() => ({ windowMs, inspecting, focus, annotations, respOverlay, eventMarkers, toggleAnnotations, toggleRespOverlay, addEventMarker, clearEventMarkers, view, changeWindow, inspect, returnLive, pan, toggleFocus,
    canvasHandlers: { onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: pointerUp, onPointerCancel: cancelPointer, onLostPointerCapture: cancelPointer, onKeyDown: keyDown } }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowMs, inspecting, focus, annotations, respOverlay, eventMarkers, toggleAnnotations, toggleRespOverlay, addEventMarker, clearEventMarkers, changeWindow, inspect, returnLive, pan, toggleFocus]);
}
