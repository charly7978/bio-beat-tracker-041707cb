import { describe, expect, it } from 'vitest';
import { resolveStatusBadge } from '../acquisitionStatus';
import { resolveFingerPlacementCue } from '../previewWindow';

const GOOD_GEO = { lensCoverage: 0.95, tipOffset: { x: 0, y: 0 }, borderLeak: 0.05, stability: 0.9 };

describe('placementHonesty (conjunción: nunca HOLD/verde con posición mala)', () => {
  it('HOLD imposible con coverage bajo', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, lensCoverage: 0.4 },
      signalLive: true,
    });
    expect(cue.kind).not.toBe('HOLD');
    expect(cue.kind).toBe('COVER_MORE');
  });

  it('HOLD imposible con fuga alta', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, borderLeak: 0.8 },
      signalLive: true,
    });
    expect(cue.kind).not.toBe('HOLD');
  });

  it('HOLD imposible con offset vivo (geometría manda sin landmarks)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, tipOffset: { x: 0.6, y: 0 } },
      signalLive: true,
    });
    expect(cue.kind).toBe('CENTER');
    expect(cue.action).toMatch(/MUEVE EL DEDO/);
  });

  it('HOLD imposible con signalLive false aunque todo lo demás pase', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: GOOD_GEO,
      signalLive: false,
      acquisitionStage: 'STABILIZING',
    });
    expect(cue.kind).toBe('STABILIZE');
  });

  it('HOLD solo cuando todo pasa', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: GOOD_GEO,
      signalLive: true,
    });
    expect(cue.kind).toBe('HOLD');
    expect(cue.tone).toBe('ok');
  });

  it('dirección del offset: dedo a la derecha → flecha de corrección', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, tipOffset: { x: 0.5, y: 0 } },
      signalLive: true,
    });
    expect(cue.kind).toBe('CENTER');
    expect(cue.action.length).toBeGreaterThan('MUEVE EL DEDO'.length);
  });

  it('dedo al sur (y+) ordena subir (↑); al norte (y−) ordena bajar (↓)', () => {
    const south = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, tipOffset: { x: 0, y: 0.6 } },
      signalLive: true,
    });
    expect(south.kind).toBe('CENTER');
    expect(south.action).toContain('↑');
    const north = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, tipOffset: { x: 0, y: -0.6 } },
      signalLive: true,
    });
    expect(north.kind).toBe('CENTER');
    expect(north.action).toContain('↓');
  });

  it('el cue manda sobre contactState ruidoso: HOLD válido + UNSTABLE → verde', () => {
    const badge = resolveStatusBadge('VALID', true, 'UNSTABLE_CONTACT', 45, 0, { kind: 'HOLD', signalLive: true });
    expect(badge.text).toBe('PERFUSIÓN ÓPTIMA');
  });

  it('NaN jamás da HOLD ni verde (peor caso, no centrado)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { lensCoverage: NaN, tipOffset: { x: NaN, y: NaN }, borderLeak: NaN, stability: NaN },
      signalLive: true,
    });
    expect(cue.kind).not.toBe('HOLD');
    const badge = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 90, 0, { kind: cue.kind, signalLive: true });
    expect(badge.text).not.toBe('PERFUSIÓN ÓPTIMA');
  });

  it('inestable aunque centrado → STABILIZE (quietud antes que verde)', () => {
    const cue = resolveFingerPlacementCue({
      detected: true,
      pressureZone: 'IDEAL',
      hasLandmarks: false,
      tipOffset: null,
      placement: { ...GOOD_GEO, stability: 0.1 },
      signalLive: true,
    });
    expect(cue.kind).toBe('STABILIZE');
  });

  it('badge fail-closed: HOLD sin signalLive explícito no da verde', () => {
    const badge = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 90, 0, { kind: 'HOLD' });
    expect(badge.text).not.toBe('PERFUSIÓN ÓPTIMA');
  });

  it('badge verde ⟺ HOLD + live + SQI≥12', () => {
    const green = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 45, 0, { kind: 'HOLD', signalLive: true });
    expect(green.text).toBe('PERFUSIÓN ÓPTIMA');
    const noLive = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 45, 0, { kind: 'HOLD', signalLive: false });
    expect(noLive.text).not.toBe('PERFUSIÓN ÓPTIMA');
    const lowSqi = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 8, 0, { kind: 'HOLD', signalLive: true });
    expect(lowSqi.text).not.toBe('PERFUSIÓN ÓPTIMA');
    const center = resolveStatusBadge('VALID', true, 'STABLE_CONTACT', 80, 0, { kind: 'CENTER', signalLive: true });
    expect(center.text).toBe('CENTRA LA YEMA');
  });

  it('fuzz invariante: 800 casos (presión/detección/campo/stage), verde solo con todo OK', () => {
    let seed = 1234567;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const zones = ['LIGHT', 'IDEAL', 'HEAVY', 'UNKNOWN'] as const;
    const stages = ['SEARCHING', 'STABILIZING', 'READY'] as const;
    for (let i = 0; i < 800; i++) {
      const placement = {
        lensCoverage: rnd(),
        tipOffset: { x: rnd() * 2 - 1, y: rnd() * 2 - 1 },
        borderLeak: rnd(),
        stability: rnd(),
      };
      const live = rnd() > 0.5;
      const q = Math.floor(rnd() * 100);
      const detected = rnd() > 0.2;
      const pressureZone = zones[Math.floor(rnd() * zones.length)];
      const acquisitionStage = stages[Math.floor(rnd() * stages.length)];
      const cue = resolveFingerPlacementCue({
        detected,
        pressureZone,
        hasLandmarks: false,
        tipOffset: null,
        placement,
        signalLive: live,
        acquisitionStage,
      });
      const badge = resolveStatusBadge('VALID', detected, 'STABLE_CONTACT', q, 0, { kind: cue.kind, signalLive: live });
      if (badge.text === 'PERFUSIÓN ÓPTIMA') {
        expect(cue.kind).toBe('HOLD');
        expect(detected).toBe(true);
        expect(pressureZone).toBe('IDEAL');
        expect(live).toBe(true);
        expect(q).toBeGreaterThanOrEqual(12);
        expect(placement.lensCoverage).toBeGreaterThanOrEqual(0.8);
        expect(placement.borderLeak).toBeLessThanOrEqual(0.3);
        expect(placement.stability).toBeGreaterThanOrEqual(0.55);
      }
      // Sin detección jamás hay HOLD.
      if (!detected) expect(cue.kind).not.toBe('HOLD');
    }
  });
});
