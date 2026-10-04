import { describe, it, expect } from 'vitest';
import {
  createExposureGovernorState,
  resetExposureGovernorState,
  decideExposure,
  type ExposureCapability,
  type ExposureGovernorState,
} from '../exposureGovernor';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const E = VITAL_THRESHOLDS.OPTICS.EXPOSURE;

function cap(over: Partial<ExposureCapability> = {}): ExposureCapability {
  return {
    compensation: true,
    min: -3,
    max: 3,
    step: 1,
    manualMode: true,
    currentCompensation: 0,
    ...over,
  };
}

/**
 * Deja al gobernador en condiciones de actuar: frames de asentamiento
 * cumplidos y reloj frío. Sin esto, casi todas las llamadas devolverían
 * RATE_LIMIT y la lógica real nunca se ejercitaría.
 */
function ready(s: ExposureGovernorState): void {
  s.framesSinceChange = E.SETTLE_FRAMES + 1;
  s.lastChangeMs = -Infinity;
}

describe('exposureGovernor — el PID que estaba muerto, ahora vivo', () => {
  it('una escena oscura pide SUBIR la exposición', () => {
    const s = createExposureGovernorState();
    ready(s);
    const d = decideExposure(s, 60, 132, cap(), 10_000);
    expect(d.delta).toBeGreaterThan(0);
    expect(d.reason).toBe('SEEK_TARGET');
    expect(d.nextCompensation).toBeGreaterThan(0);
  });

  it('una escena clara pide BAJAR la exposición', () => {
    // Este test es el que justifica haber eliminado el parámetro `sign`:
    // con él, la decisión se invertía y la app pedía más luz cuando ya
    // sobraba, empeorando la saturación.
    const s = createExposureGovernorState();
    ready(s);
    const d = decideExposure(s, 210, 132, cap(), 10_000);
    expect(d.delta).toBeLessThan(0);
    expect(d.reason).toBe('SEEK_TARGET');
  });

  it('cerca del objetivo NO se toca nada: HOLD es el estado por defecto', () => {
    const s = createExposureGovernorState();
    ready(s);
    const d = decideExposure(s, 133, 132, cap(), 10_000);
    expect(d.delta).toBe(0);
    expect(d.reason).toBe('HOLD');
  });

  it('el delta nunca supera MAX_STEP en un solo paso', () => {
    const s = createExposureGovernorState();
    ready(s);
    // Error enorme: un lazo sin tope daría un salto de decenas de pasos.
    const d = decideExposure(s, 0, 255, cap(), 10_000);
    expect(Math.abs(d.delta)).toBeLessThanOrEqual(E.MAX_STEP);
  });
});

describe('exposureGovernor — honestidad con el hardware', () => {
  it('sin soporte NO inventa una acción', () => {
    const s = createExposureGovernorState();
    ready(s);
    const d = decideExposure(s, 60, 132, cap({ compensation: false }), 10_000);
    expect(d.delta).toBe(0);
    expect(d.reason).toBe('UNSUPPORTED');
  });

  it('avisa de saturación en vez de pedir cambios que no existen', () => {
    const s = createExposureGovernorState();
    ready(s);
    // Ya está en el tope de +3 y la escena sigue oscura.
    const d = decideExposure(s, 20, 132, cap({ currentCompensation: 3 }), 10_000);
    expect(d.delta).toBe(0);
    expect(d.reason).toBe('SATURATED');
  });

  it('avisa de subiluminación en el tope inferior', () => {
    const s = createExposureGovernorState();
    ready(s);
    const d = decideExposure(s, 250, 132, cap({ currentCompensation: -3 }), 10_000);
    expect(d.delta).toBe(0);
    expect(d.reason).toBe('UNDERSHOOT');
  });
});

describe('exposureGovernor — el lazo NO puede oscilar', () => {
  it('respeta el periodo mínimo entre cambios', () => {
    const s = createExposureGovernorState();
    ready(s);
    const first = decideExposure(s, 60, 132, cap(), 10_000);
    expect(first.reason).toBe('SEEK_TARGET');
    // Inmediatamente después, aunque la escena siga oscura: el sensor
    // necesita tiempo para responder.
    s.framesSinceChange = E.SETTLE_FRAMES + 1;
    const next = decideExposure(s, 60, 132, cap(), 10_100);
    expect(next.delta).toBe(0);
    expect(next.reason).toBe('RATE_LIMIT');
  });

  it('respeta el mínimo de frames de asentamiento', () => {
    const s = createExposureGovernorState();
    s.lastChangeMs = -Infinity;
    s.framesSinceChange = 0;
    const d = decideExposure(s, 60, 132, cap(), 10_000);
    expect(d.reason).toBe('RATE_LIMIT');
  });

  it('el anti-windup detiene la integral en saturación', () => {
    const s = createExposureGovernorState();
    // 60 intentos con la cámara clavada arriba y la escena oscura: la
    // integral DEJARÍA de crecer. Sin el anti-windup, al desaturar la
    // cámara daría un salto que arruinaría la señal.
    for (let i = 0; i < 60; i++) {
      ready(s);
      decideExposure(s, 10, 132, cap({ currentCompensation: 3 }), i * 1000);
    }
    expect(s.integral).toBe(0);
  });

  it('la integral SÍ acumula cuando la salida no está saturada', () => {
    const s = createExposureGovernorState();
    ready(s);
    decideExposure(s, 60, 132, cap(), 10_000);
    expect(s.integral).toBeGreaterThan(0);
  });

  it('el reset deja el gobernador limpio', () => {
    const s = createExposureGovernorState();
    ready(s);
    decideExposure(s, 60, 132, cap(), 10_000);
    resetExposureGovernorState(s);
    expect(s.integral).toBe(0);
    expect(s.changes).toBe(0);
    expect(s.lastChangeMs).toBe(-Infinity);
  });
});

describe('exposureGovernor — diagnóstico en dispositivo', () => {
  it('cuenta los cambios para poder detectar oscilación', () => {
    const s = createExposureGovernorState();
    for (let i = 0; i < 5; i++) {
      ready(s);
      decideExposure(s, 60, 132, cap(), i * 10_000);
    }
    expect(s.changes).toBe(5);
  });
});
