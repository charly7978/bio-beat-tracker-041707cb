import { describe, it, expect, vi } from 'vitest';
import {
  createPressureGuideState,
  updatePressureGuide,
  PRESSURE_GUIDE,
  firePressureHaptics,
} from '@/lib/finger/pressureGuide';
import * as haptics from '@/utils/haptics';

describe('AU-3 pressureGuide — guía de presión con histéresis', () => {
  it('no vibra con muestras aisladas (anti-parpadeo)', () => {
    let s = createPressureGuideState();
    const r1 = updatePressureGuide(s, 'HEAVY');
    expect(r1.showHeavyWarning).toBe(false);
    s = r1.state;
    // una sola muestra más no confirma (se necesitan ENTER_CONFIRM_FRAMES desde zona distinta)
    const r2 = updatePressureGuide(s, 'IDEAL');
    expect(r2.showHeavyWarning).toBe(false);
    void r2;
  });

  it('confirma HEAVY tras 2 frames consecutivos y emite warning una vez', () => {
    let s = createPressureGuideState();
    s = updatePressureGuide(s, 'HEAVY').state;      // 1/2
    const r2 = updatePressureGuide(s, 'HEAVY');     // 2/2 → confirmado
    expect(r2.showHeavyWarning).toBe(true);
    s = r2.state;
    // sigue en HEAVY: warning persistente pero sin nuevo evento de buzz
    const r3 = updatePressureGuide(s, 'HEAVY');
    expect(r3.showHeavyWarning).toBe(true);
    void r3;
  });

  it('histéresis: volver a IDEAL limpia el warning', () => {
    let s = createPressureGuideState();
    s = updatePressureGuide(s, 'HEAVY').state;
    s = updatePressureGuide(s, 'HEAVY').state;
    expect(s.lastZone).toBe('HEAVY');
    // 2 frames en IDEAL para confirmar la salida
    const r1 = updatePressureGuide(s, 'IDEAL');
    const r2 = updatePressureGuide(r1.state, 'IDEAL');
    expect(r2.showHeavyWarning).toBe(false);
    expect(r2.state.lastZone).toBe('IDEAL');
    expect(r2.state.heavyStreak).toBe(0);
  });

  it('alternancia rápida LIGHT↔IDEAL nunca confirma transición espuria', () => {
    let s = createPressureGuideState();
    // empieza desde HEAVY para que ambas alternancias cuenten como transición
    s = updatePressureGuide(s, 'HEAVY').state;
    s = updatePressureGuide(s, 'HEAVY').state;
    for (let i = 0; i < 10; i++) {
      s = updatePressureGuide(s, i % 2 === 0 ? 'LIGHT' : 'IDEAL').state;
    }
    // nunca debió confirmar LIGHT (max pending = 1 por alternancia) ni salir de HEAVY
    expect(s.lastZone).toBe('HEAVY');
  });

  it('warnedHeavy se limpia al confirmar salida de HEAVY', () => {
    let s = createPressureGuideState();
    s = updatePressureGuide(s, 'HEAVY').state;
    s = updatePressureGuide(s, 'HEAVY').state;
    expect(s.warnedHeavy).toBe(true);
    s = updatePressureGuide(s, 'IDEAL').state;
    s = updatePressureGuide(s, 'IDEAL').state;
    expect(s.warnedHeavy).toBe(false);
  });

  it('firePressureHaptics llama al háptico solo cuando heavy', async () => {
    const spy = vi.spyOn(haptics, 'triggerHeartbeatHaptic').mockResolvedValue();
    await firePressureHaptics(true, false);
    expect(spy).toHaveBeenCalledTimes(1);
    await firePressureHaptics(false, true);
    expect(spy).toHaveBeenCalledTimes(1); // sin buzz extra
    spy.mockRestore();
  });

  it('constantes saneadas', () => {
    expect(PRESSURE_GUIDE.ENTER_CONFIRM_FRAMES).toBe(2);
    expect(PRESSURE_GUIDE.MIN_HEAVY_FRAMES_BEFORE_OK).toBeGreaterThanOrEqual(1);
  });
});
