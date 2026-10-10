import { useCallback, useRef } from "react";

/**
 * Microfísica de presión por integrador de muelle amortiguado.
 *
 * Modelo: oscilador armónico lineal (rigidez k, amortiguación c, masa m=1),
 * integrado con Euler semi-implícito por fotograma de pantalla. Es el mismo
 * modelo que usan los sistemas de animación por muelle de las plataformas
 * móviles (M3 Expressive / UIKit spring): la respuesta nace de la física,
 * no de una curva pregrabada.
 *
 * Parámetros por defecto: k=320, c=22 — asentamiento ~0.45 s con una
 * sobreoscilación contenida (~8%), legible en el pulgar sin mareo.
 * Respeta `prefers-reduced-motion` (sin desplazamiento, solo atenuación).
 */

export interface SpringParams {
  stiffness?: number;
  damping?: number;
  pressScale?: number;
}

export interface SpringState {
  x: number;
  v: number;
}

/** Un paso del integrador. Puro y testeable. */
export function springStep(
  state: SpringState,
  target: number,
  dtSec: number,
  stiffness = 320,
  damping = 22,
): SpringState {
  const dt = Math.min(0.064, Math.max(0.0005, dtSec));
  const accel = -stiffness * (state.x - target) - damping * state.v;
  const v = state.v + accel * dt;
  const x = state.x + v * dt;
  return { x, v };
}

export function useSpringPress(params: SpringParams = {}) {
  const { stiffness = 320, damping = 22, pressScale = 0.94 } = params;
  const targetRef = useRef(1);
  const stateRef = useRef<SpringState>({ x: 1, v: 0 });
  const rafRef = useRef(0);
  const elRef = useRef<HTMLElement | null>(null);
  const reduceMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const attach = useCallback((el: HTMLElement | null) => {
    elRef.current = el;
  }, []);

  const tick = useCallback(() => {
    const el = elRef.current;
    if (!el) return;
    const target = targetRef.current;
    const step = (now: number, prev: number): void => {
      rafRef.current = requestAnimationFrame((t) => step(t, now));
      const dt = (now - prev) / 1000;
      stateRef.current = springStep(stateRef.current, target, dt, stiffness, damping);
      const { x } = stateRef.current;
      if (reduceMotion) {
        el.style.transform = "";
        el.style.opacity = target < 1 ? "0.86" : "";
        if (Math.abs(x - target) < 0.002) cancelAnimationFrame(rafRef.current);
        return;
      }
      el.style.transform = `scale(${x.toFixed(4)})`;
      el.style.opacity = x < 0.985 ? "0.94" : "";
      if (Math.abs(x - target) < 0.0015 && Math.abs(stateRef.current.v) < 0.01) {
        el.style.transform = target === 1 ? "" : `scale(${target})`;
        el.style.opacity = "";
        cancelAnimationFrame(rafRef.current);
      }
    };
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame((t) => step(t, t));
  }, [stiffness, damping, reduceMotion]);

  const onPressStart = useCallback(() => {
    targetRef.current = pressScale;
    tick();
  }, [pressScale, tick]);

  const onPressEnd = useCallback(() => {
    targetRef.current = 1;
    tick();
  }, [tick]);

  return { attach, onPressStart, onPressEnd };
}
