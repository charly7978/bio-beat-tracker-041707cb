/**
 * Hook de retroalimentación de la previsualización frontal (modo gym / rPPG).
 *
 * Orquesta el dominio puro (`front*`) sobre un ÚNICO loop requestAnimationFrame
 * que usa el timestamp de rAF como reloj de display (reactperf.dev: más fiable
 * que performance.now() dentro del callback; refleja el instante real del frame).
 *
 * Reglas arquitectónicas (decisión A del plan):
 *  - La envolvente de animación se calcula POR FRAME y se escribe de forma
 *    IMPERATIVA sobre `transform`/`opacity` (A-tier, compositor). CERO estado
 *    de React por frame: el snapshot de baja frecuencia (BPM, chip de latencia,
 *    ciclo de vida) se empuja con throttle y solo si cambia.
 *  - El ciclo de vida lo gobierna la FSM (`frontFeedbackMachine`); la envolvente
 *    solo anima en `warming`/`tracking`.
 *  - La latencia se acumula en una ventana rolling (`LatencyWindow`).
 *  - Reloj inyectable vía `clock` (estado inicial y tests).
 */
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { systemClock, type Clock } from '@/lib/gym/frontClock';
import { FrontPulseTracker } from '@/lib/gym/frontPulseTracker';
import { resolveSmartPulseAnim, type SmartPulseOutput } from '@/lib/gym/frontPulseEnvelope';
import {
  LatencyWindow,
  measureFeedbackLatency,
  resolveLatencyWindowChip,
  type LatencyChip,
} from '@/lib/gym/frontLatency';
import {
  createInitialFrontFeedback,
  frontFeedbackReducer,
  type FrontFeedbackState,
} from '@/lib/gym/frontFeedbackMachine';
import { resolveFrontBpmDisplay, type FrontBpmDisplay } from '@/lib/gym/frontPreview';

export interface FrontTelemetry {
  faceDetected: boolean;
  sqi: number;
  coherence?: number;
  coherenceWarm?: boolean;
  kalmanBpm?: number;
  motionScore?: number;
  beatMarker: number;
}

export interface FrontPulseTarget {
  scaleEl: HTMLElement | null;
  glowEl?: HTMLElement | null;
  ringEl?: HTMLElement | null;
}

export interface FrontFeedbackSnapshot {
  lifecycle: FrontFeedbackState;
  bpm: FrontBpmDisplay | null;
  latencyChip: LatencyChip | null;
  trackedBpm: number;
  pulseBeatCount: number;
  beatSeq: number;
}

export interface UseFrontPreviewFeedbackInput {
  measurementMode: 'finger' | 'gym';
  isMonitoring: boolean;
  telemetry: FrontTelemetry;
  clock?: Clock;
}

/** Cadencia de empuje del snapshot de baja frecuencia (ms). */
const SNAPSHOT_THROTTLE_MS = 300;

export function useFrontPreviewFeedback(input: UseFrontPreviewFeedbackInput) {
  const { measurementMode, isMonitoring, telemetry, clock = systemClock } = input;

  const [fsm, dispatch] = useReducer(frontFeedbackReducer, undefined, () =>
    createInitialFrontFeedback(clock()),
  );
  const [snapshot, setSnapshot] = useState<FrontFeedbackSnapshot>(() => ({
    lifecycle: fsm,
    bpm: null,
    latencyChip: null,
    trackedBpm: 0,
    pulseBeatCount: 0,
    beatSeq: 0,
  }));

  const trackerRef = useRef<FrontPulseTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = new FrontPulseTracker();
  const latencyRef = useRef<LatencyWindow | null>(null);
  if (!latencyRef.current) latencyRef.current = new LatencyWindow(8);

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const fsmRef = useRef(fsm);
  fsmRef.current = fsm;

  const targetRef = useRef<FrontPulseTarget | null>(null);
  const reducedRef = useRef(false);
  const prevMarkerRef = useRef(0);
  const pendingDetectMsRef = useRef(0);
  const pendingLatencyRef = useRef(false);
  const beatSeqRef = useRef(0);
  const lastTickRef = useRef(0);
  const lastAppliedRef = useRef<{ on: boolean; s: number; g: number; r: number } | null>(null);
  const rafRef = useRef<number | null>(null);

  // prefers-reduced-motion
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedRef.current = mq.matches;
    const onChange = (e: MediaQueryListEvent) => {
      reducedRef.current = e.matches;
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const registerTarget = useCallback((t: FrontPulseTarget) => {
    targetRef.current = t;
  }, []);

  // Escritura imperativa con dedupe: sin cambio, sin write (idle = cero writes
  // tras el primer reset). Solo `transform`/`opacity` (compositor).
  const applyEnvelope = useCallback((env: SmartPulseOutput | null) => {
    const tgt = targetRef.current;
    if (!tgt) return;
    const on = !!(env && env.shouldAnimate);
    const s = on && env ? env.scale : 1;
    const g = on && env ? env.glowAlpha : 0;
    const r = on && env ? Math.max(0.12, Math.min(0.85, env.pulse)) : 0;
    const ringScale = on && env ? 1 + env.ringPx / 120 : 1;
    const last = lastAppliedRef.current;
    if (last && last.on === on && last.s === s && last.g === g && last.r === r) return;
    lastAppliedRef.current = { on, s, g, r };
    const { scaleEl, glowEl, ringEl } = tgt;
    if (scaleEl) scaleEl.style.transform = `scale(${s.toFixed(4)})`;
    if (glowEl) glowEl.style.opacity = g.toFixed(3);
    if (ringEl) {
      ringEl.style.transform = `scale(${ringScale.toFixed(4)})`;
      ringEl.style.opacity = r.toFixed(3);
    }
  }, []);

  const pushSnapshot = useCallback(() => {
    const t = telemetryRef.current;
    const trackedBpm = trackerRef.current?.getTrackedBpm() ?? 0;
    const pulseBeatCount = trackerRef.current?.getCount() ?? 0;
    const bpm = resolveFrontBpmDisplay(
      typeof t.kalmanBpm === 'number' ? t.kalmanBpm : undefined,
      trackedBpm,
      pulseBeatCount,
    );
    const latencyChip = latencyRef.current ? resolveLatencyWindowChip(latencyRef.current) : null;
    setSnapshot((prev) => {
      const next: FrontFeedbackSnapshot = {
        lifecycle: fsmRef.current,
        bpm,
        latencyChip,
        trackedBpm,
        pulseBeatCount,
        beatSeq: beatSeqRef.current,
      };
      if (
        prev.beatSeq === next.beatSeq &&
        prev.trackedBpm === next.trackedBpm &&
        prev.pulseBeatCount === next.pulseBeatCount &&
        prev.lifecycle.status === next.lifecycle.status &&
        prev.bpm?.bpm === next.bpm?.bpm &&
        prev.bpm?.source === next.bpm?.source &&
        prev.latencyChip?.text === next.latencyChip?.text &&
        prev.latencyChip?.color === next.latencyChip?.color
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  // Loop rAF: solo en gym + monitoring. Usa el timestamp de rAF como reloj.
  useEffect(() => {
    if (measurementMode !== 'gym' || !isMonitoring) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;

    const frame = (nowMs: number) => {
      rafRef.current = window.requestAnimationFrame(frame);
      const t = telemetryRef.current;
      const fsm = fsmRef.current;
      const canAnimate = fsm.status === 'warming' || fsm.status === 'tracking';

      // Envolvente por frame (imperativa, compositor). Sin latido real la FSM
      // está en idle/lost o lastBeatMs=0 ⇒ shouldAnimate false ⇒ reset.
      const env = resolveSmartPulseAnim({
        hasRealBeat: t.beatMarker === 1,
        sqi: t.sqi,
        coherence: t.coherence,
        coherenceWarm: t.coherenceWarm,
        kalmanBpm: t.kalmanBpm,
        reducedMotion: reducedRef.current,
        nowMs,
        lastBeatMs: fsm.lastBeatMs,
      });
      applyEnvelope(canAnimate && env.shouldAnimate ? env : null);

      // Borde de latido REAL → tracker + ventana de latencia + FSM.
      const marker = t.beatMarker ?? 0;
      const prev = prevMarkerRef.current;
      prevMarkerRef.current = marker;
      if (marker === 1 && prev !== 1) {
        const bpm = typeof t.kalmanBpm === 'number' && t.kalmanBpm > 0 ? t.kalmanBpm : 0;
        trackerRef.current?.pushBeat(nowMs, bpm);
        dispatch({ type: 'BEAT', nowMs, bpm });
        beatSeqRef.current += 1;
        pendingDetectMsRef.current = nowMs;
        pendingLatencyRef.current = true;
      } else if (pendingLatencyRef.current && nowMs > pendingDetectMsRef.current) {
        const lat = measureFeedbackLatency(pendingDetectMsRef.current, nowMs);
        if (lat >= 0) latencyRef.current?.push(lat);
        pendingLatencyRef.current = false;
      }

      // Ciclo de vida + snapshot, throttled (baja frecuencia, no por frame).
      if (nowMs - lastTickRef.current >= SNAPSHOT_THROTTLE_MS) {
        lastTickRef.current = nowMs;
        if (t.faceDetected) dispatch({ type: 'FACE_PRESENT', nowMs });
        else dispatch({ type: 'FACE_ABSENT', nowMs });
        if (typeof t.sqi === 'number') dispatch({ type: 'SQI', nowMs, value: t.sqi });
        if (typeof t.motionScore === 'number') dispatch({ type: 'MOTION', nowMs, score: t.motionScore });
        dispatch({ type: 'TICK', nowMs });
        pushSnapshot();
      }
    };

    rafRef.current = window.requestAnimationFrame(frame);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [measurementMode, isMonitoring, applyEnvelope, pushSnapshot]);

  // Transición monitoring → stop: reset completo + SESSION_STOP.
  const wasMonitoringRef = useRef(false);
  useEffect(() => {
    const was = wasMonitoringRef.current;
    wasMonitoringRef.current = isMonitoring;
    if (was && !isMonitoring) {
      trackerRef.current?.reset();
      latencyRef.current?.reset();
      prevMarkerRef.current = 0;
      pendingLatencyRef.current = false;
      beatSeqRef.current = 0;
      lastAppliedRef.current = null;
      dispatch({ type: 'SESSION_STOP', nowMs: clock() });
      applyEnvelope(null);
      setSnapshot({
        lifecycle: createInitialFrontFeedback(clock()),
        bpm: null,
        latencyChip: null,
        trackedBpm: 0,
        pulseBeatCount: 0,
        beatSeq: 0,
      });
    }
  }, [isMonitoring, clock, applyEnvelope]);

  return { snapshot, registerTarget };
}
