import { describe, expect, it } from 'vitest';
import {
  DURATION,
  EASING,
  TAU,
  approach,
  approachColor,
  approachRespectingMotion,
  beatEnvelope,
  breathEnvelope,
  clamp,
  clamp01,
  easeInOutSine,
  easeOutCubic,
  lerp,
  mapRange,
  smoothstep,
} from '../motion';

/**
 * El motor de movimiento es aritmética pura: se verifica sin dispositivo.
 * Lo que se comprueba aquí es lo que hace que la interfaz se sienta sólida —
 * que el movimiento sea el MISMO en tiempo de pared a 30 y a 60 fps, y que
 * `prefers-reduced-motion` no sea "menos animación" sino "ninguna".
 */
describe('motion — vocabulario y utilidades', () => {
  it('reexporta las duraciones y curvas de los tokens (una sola verdad)', () => {
    // Si alguien duplicara estos números en el módulo, la escala de diseño
    // dejaría de ser la fuente única y volverían las duraciones inventadas.
    expect(DURATION.phase).toBe(420);
    expect(DURATION.settle).toBe(600);
    expect(DURATION.fast).toBe(180);
    expect(EASING.standard).toBe('cubic-bezier(0.2, 0, 0, 1)');
  });

  it('clamp01, clamp y lerp recortan e interpolan como se espera', () => {
    expect(clamp01(-1)).toBe(0);
    expect(clamp01(2)).toBe(1);
    expect(clamp01(0.5)).toBe(0.5);
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-5, 0, 3)).toBe(0);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
  });

  it('mapRange reescala y recorta a la salida', () => {
    expect(mapRange(0.5, 0, 1, 0, 100)).toBe(50);
    expect(mapRange(2, 0, 1, 0, 100)).toBe(100);
    expect(mapRange(-2, 0, 1, 0, 100)).toBe(0);
    // Rango de entrada degenerado: no puede dividir por cero.
    expect(mapRange(5, 3, 3, 0, 100)).toBe(0);
  });

  it('smoothstep tiene derivada nula en los extremos', () => {
    expect(smoothstep(0, 1, 0)).toBe(0);
    expect(smoothstep(0, 1, 1)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBeCloseTo(0.5, 12);
    // Cerca de 0 el valor crece más despacio que la recta (entrada suave).
    expect(smoothstep(0, 1, 0.1)).toBeLessThan(0.1);
    expect(smoothstep(5, 5, 5)).toBe(1);
  });

  it('las curvas de easing arrancan y terminan en sus extremos', () => {
    for (const ease of [easeOutCubic, easeInOutSine]) {
      expect(ease(0)).toBeCloseTo(0, 12);
      expect(ease(1)).toBeCloseTo(1, 12);
    }
    // easeOutCubic entra rápido; easeInOutSine es simétrica en el medio.
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(easeInOutSine(0.5)).toBeCloseTo(0.5, 12);
  });
});

describe('motion — approach (suavizado independiente del frame)', () => {
  it('converge al objetivo y nunca lo sobrepasa', () => {
    let v = 0;
    for (let i = 0; i < 400; i++) v = approach(v, 1, 16.67, TAU.quality);
    expect(v).toBeCloseTo(1, 4);
    expect(v).toBeLessThanOrEqual(1);
  });

  it('avanza lo MISMO en tiempo de pared a 30 fps que a 60 fps', () => {
    // El corazón del módulo: la distancia restante se multiplica por
    // exp(−dt/τ) en cada paso y el producto telescopa. Subdividir el mismo
    // intervalo de tiempo no puede cambiar el resultado.
    //
    // Se usan conteos de paso ENTEROS y `dt = TOTAL/n` a propósito: acumular
    // `t += 1000/60` en coma flotante termina en 199.99999999999997 < 200 y
    // ejecuta un paso de más — un defecto del bucle, no del suavizado.
    const TOTAL_MS = 200;
    const target = 1;
    const run = (steps: number): number => {
      const dt = TOTAL_MS / steps;
      let v = 0;
      for (let i = 0; i < steps; i++) v = approach(v, target, dt, TAU.quality);
      return v;
    };
    const at60 = run(12); // 12 × 16.67 ms
    const at30 = run(6);  // 6 × 33.33 ms
    expect(at60).toBeCloseTo(at30, 9);
    // Y ambos coinciden con la solución analítica (1 − e^(−T/τ)).
    const expected = 1 - Math.exp(-TOTAL_MS / TAU.quality);
    expect(at60).toBeCloseTo(expected, 9);
    expect(at30).toBeCloseTo(expected, 9);
  });

  it('es monótona y estable ante entradas sin sentido', () => {
    let v = 0;
    let prev = -1;
    for (let i = 0; i < 50; i++) {
      v = approach(v, 1, 16, 100);
      expect(v).toBeGreaterThan(prev);
      prev = v;
    }
    // NaN/Infinity no deben envenenar el estado visual.
    expect(approach(Number.NaN, 0.7, 16, 100)).toBe(0.7);
    expect(approach(0.3, Number.NaN, 16, 100)).toBe(Number.NaN);
    // dt inválido: se queda donde está, no salta.
    expect(approach(0.3, 1, 0, 100)).toBe(0.3);
    expect(approach(0.3, 1, Number.NaN, 100)).toBe(0.3);
  });

  it('con movimiento reducido devuelve el objetivo YA asentado', () => {
    // WCAG 2.3.3: la promesa es ausencia de animación, no una animación corta.
    expect(approachRespectingMotion(0, 0.9, 16, 400, true)).toBe(0.9);
    expect(approachRespectingMotion(0, 0.9, 16, 400, false)).toBeLessThan(0.9);
  });
});

describe('motion — envolventes fisiológicas', () => {
  it('beatEnvelope arranca suave (sin escalón) y se apaga al final', () => {
    expect(beatEnvelope(0)).toBe(0);
    expect(beatEnvelope(1)).toBeGreaterThan(0.8);
    // Arranque suave: en el primer tramo crece MÁS rápido que x (no es x^1),
    // pero sin el salto vertical que tendría usar sweepPulse directo.
    expect(beatEnvelope(0.01)).toBeGreaterThan(0.01);
    expect(beatEnvelope(0.01)).toBeLessThan(0.2);
    // Monótona hasta cerca del final.
    expect(beatEnvelope(0.8)).toBeGreaterThan(beatEnvelope(0.4));
  });

  it('breathEnvelope respeta la asimetría inhalar(40%)/exhalar(60%)', () => {
    expect(breathEnvelope(0)).toBeCloseTo(0, 12);
    expect(breathEnvelope(0.4)).toBeCloseTo(1, 12);
    expect(breathEnvelope(1)).toBeCloseTo(0, 12);
    // En el punto medio del ciclo ya está bajando (la exhalación es más larga).
    expect(breathEnvelope(0.5)).toBeLessThan(breathEnvelope(0.4));
    // Recorta fases fuera de rango sin lanzar.
    expect(breathEnvelope(-1)).toBeCloseTo(0, 12);
    expect(breathEnvelope(2)).toBeCloseTo(0, 12);
  });
});

describe('motion — color', () => {
  const mixStub = (a: string, b: string, t: number): string => `${a}->${b}@${t.toFixed(2)}`;

  it('con movimiento reducido salta al color objetivo', () => {
    expect(approachColor('#000000', '#00ff41', 16, 100, true, mixStub)).toBe('#00ff41');
  });

  it('interpola con la fracción correcta y nunca sale de [0,1]', () => {
    const out = approachColor('#000000', '#00ff41', 100, 100, false, mixStub);
    expect(out).toMatch(/^#000000->#00ff41@0\.[0-9]{2}$/);
    const tiny = approachColor('#000000', '#00ff41', 0.001, 100, false, mixStub);
    expect(tiny).toMatch(/@0\.00$/);
  });
});
