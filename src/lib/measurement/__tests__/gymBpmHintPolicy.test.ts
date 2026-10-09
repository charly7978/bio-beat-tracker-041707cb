/**
 * Regla de cadencia del HR real → worker (modo gym): re-envío cada 1 s, no
 * cada 2 s, para que el pasabanda adaptativo se reajuste sin esperar a que
 * cambie el latido redondeado.
 */
import { describe, it, expect } from 'vitest';
import {
  GYM_BPM_HINT_INTERVAL_MS,
  createGymBpmHintState,
  updateGymBpmHintState,
} from '../gymBpmHintPolicy';

describe('gymBpmHintPolicy (cadencia 1 s)', () => {
  it('el intervalo de re-envío es 1000 ms', () => {
    expect(GYM_BPM_HINT_INTERVAL_MS).toBe(1000);
  });

  it('re-envía un pulso estable a los 1000 ms exactos', () => {
    const s = createGymBpmHintState();
    expect(updateGymBpmHintState(s, 72, 0)).toBe(true);
    expect(updateGymBpmHintState(s, 72, 999)).toBe(false);
    expect(updateGymBpmHintState(s, 72, 1000)).toBe(true);
  });

  it('no espera al intervalo cuando cambia el HR', () => {
    const s = createGymBpmHintState();
    updateGymBpmHintState(s, 72, 0);
    expect(updateGymBpmHintState(s, 73, 120)).toBe(true);
    expect(s.bpm).toBe(73);
    expect(s.atMs).toBe(120);
  });

  it('no publica cuando no toca y conserva el último HR', () => {
    const s = createGymBpmHintState();
    updateGymBpmHintState(s, 72, 0);
    expect(updateGymBpmHintState(s, 72, 500)).toBe(false);
    expect(s.atMs).toBe(0);
  });

  it('un estado nuevo re-arma la banda en cuanto hay lectura', () => {
    const s = createGymBpmHintState();
    expect(updateGymBpmHintState(s, 68, 0)).toBe(true);
    expect(s.bpm).toBe(68);
  });
});
