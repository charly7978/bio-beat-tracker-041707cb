import { describe, expect, it } from 'vitest';
import { ConstraintLedger, deriveSupportFlags } from '../constraintLedger';

describe('ConstraintLedger', () => {
  it('guarda el último resultado por control y cuenta los intentos', () => {
    const ledger = new ConstraintLedger();
    ledger.record('stabilize', 'exposureMode', 'continuous', 'continuous', 'verified');
    ledger.record('lock', 'exposureMode', 'manual', 'continuous', 'unverified');
    ledger.record('lock', 'iso', 120, undefined, 'rejected');
    const entries = ledger.snapshot();
    expect(entries).toHaveLength(2);
    expect(entries.find(e => e.control === 'exposureMode')).toEqual({
      phase: 'lock', control: 'exposureMode', requested: 'manual', actual: 'continuous', outcome: 'unverified', attempts: 2,
    });
    expect(entries.find(e => e.control === 'iso')?.actual).toBeNull();
    ledger.clear();
    expect(ledger.snapshot()).toEqual([]);
  });

  it('snapshot devuelve copias: el consumidor no puede alterar el registro', () => {
    const ledger = new ConstraintLedger();
    ledger.record('torch', 'torch', true, true, 'verified');
    ledger.snapshot()[0].outcome = 'rejected';
    expect(ledger.snapshot()[0].outcome).toBe('verified');
  });
});

describe('deriveSupportFlags', () => {
  it('declara soporte solo cuando las capacidades lo publican', () => {
    const flags = deriveSupportFlags({
      torch: true, exposureMode: ['continuous'], iso: { min: 25, max: 800 },
      exposureTime: { min: 10, max: 10 }, focusMode: ['manual', 'continuous'],
    });
    expect(flags).toMatchObject({
      capabilitiesAvailable: true, torch: true, exposureContinuous: true, exposureManual: false,
      iso: true, exposureTime: false, focusManual: true, whiteBalanceManual: false, colorTemperature: false,
    });
  });

  it('una plataforma sin getCapabilities no declara ningún control', () => {
    const flags = deriveSupportFlags(undefined);
    expect(Object.values(flags).every(value => value === false)).toBe(true);
  });
});
