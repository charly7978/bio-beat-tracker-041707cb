import { describe, it, expect } from 'vitest';
import { coachAcquisition, coachWithEvidence, type CoachingResult } from '../acquisitionCoach';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { ContactEvidence, ContactVerdict } from '../contactModel';

const ALL: ContactVerdict[] = ['NO_CONTACT', 'TOO_LIGHT', 'TOO_FIRM', 'OPTIMAL', 'UNKNOWN'];

function evidence(over: Partial<ContactEvidence> = {}): ContactEvidence {
  return {
    dcLevel: 130,
    acRange: 0.1,
    pulsatility: 0.001,
    evidenceFrames: 100,
    saturationRatio: 0,
    ...over,
  };
}

describe('acquisitionCoach — cada estado dice algo accionable', () => {
  it('ningún veredicto devuelve una acción vacía', () => {
    for (const v of ALL) {
      const r = coachAcquisition(v);
      expect(r.action.length).toBeGreaterThan(0);
      expect(r.detail.length).toBeGreaterThan(0);
    }
  });

  it('las dos causas opuestas reciben consejos OPUESTOS', () => {
    // El caso que da sentido a todo el módulo: si "aprieta más" y
    // "suelta un poco"produjeran el mismo texto, el modelo no estaría
    // distinguiendo nada y la app estaría mintiendo con su propio consejo.
    const light = coachAcquisition('TOO_LIGHT');
    const firm = coachAcquisition('TOO_FIRM');
    expect(light.action).not.toBe(firm.action);
    expect(light.action.toLowerCase()).toContain('más');
    expect(firm.action.toLowerCase()).toContain('suelta');
  });

  it('OPTIMAL pide mantener y espera: no hay nada que corregir', () => {
    const r = coachAcquisition('OPTIMAL');
    expect(r.waiting).toBe(true);
    expect(r.tone).toBe('ok');
  });

  it('TOO_FIRM avisa, no espera', () => {
    const r = coachAcquisition('TOO_FIRM');
    expect(r.waiting).toBe(false);
    expect(r.tone).toBe('warn');
  });
});

describe('acquisitionCoach — la honestidad por encima de la utilidad', () => {
  it('UNKNOWN NO da un consejo de presión: no hay evidencia', () => {
    // ESTE es el test más importante del archivo. Con poca historia no se
    // puede decir "aprieta más" ni "suelta": sería inventar un
    // diagnóstico. El texto tiene que pedir esperar, no corregir.
    const r = coachAcquisition('UNKNOWN');
    expect(r.waiting).toBe(true);
    const texto = `${r.action} ${r.detail}`.toLowerCase();
    expect(texto).not.toContain('aprieta');
    expect(texto).not.toContain('más');
    expect(texto).not.toContain('suelta');
  });

  it('NO_CONTACT sí es accionable: cubrir el lente es un hecho', () => {
    const r = coachAcquisition('NO_CONTACT');
    expect(r.waiting).toBe(false);
    expect(r.action.toLowerCase()).toContain('cubre');
  });
});

describe('acquisitionCoach — el coach con evidencia cubre el hueco', () => {
  it('con píxeles quemados avisa aunque el veredicto aún no haya cambiado', () => {
    // La histéresis tarda 12 frames en mover el veredicto. Durante esos
    // frames, el usuario está quemando la imagen y vería "midiendo". Con
    // evidencia directa, el consejo llega antes.
    const r = coachWithEvidence('OPTIMAL', evidence({ saturationRatio: 0.8 }));
    expect(r.action).toBe('Suelta un poco');
    expect(r.detail).toContain('quemando');
  });

  it('sin quemado delega en el veredicto', () => {
    expect(coachWithEvidence('TOO_LIGHT', evidence()).action).toBe(
      coachAcquisition('TOO_LIGHT').action,
    );
  });

  it('sin evidencia delega en el veredicto', () => {
    expect(coachWithEvidence('TOO_FIRM', null).action).toBe('Suelta un poco');
  });

  it('el umbral de quemado es el mismo que usa el modelo', () => {
    // Si el coach y el modelo usaran umbrales distintos, la guía y el
    // diagnóstico podrían contradecirse en pantalla.
    const r = coachWithEvidence('OPTIMAL', evidence({ saturationRatio: VITAL_THRESHOLDS.OPTICS.SATURATION_FORCE_FIRM + 0.01 }));
    expect(r.tone).toBe('warn');
  });
});

describe('acquisitionCoach — contrato de estabilidad', () => {
  it('es una función pura: el mismo veredicto da el mismo resultado', () => {
    const a: CoachingResult = coachAcquisition('TOO_FIRM');
    const b: CoachingResult = coachAcquisition('TOO_FIRM');
    expect(a).toEqual(b);
  });

  it('el texto cabe en una línea de la guía de una mano', () => {
    // Criterio de diseño, verificado: si la instrucción no cabe en la
    // píldora de una mano, hay que acortarla, no agrandarla.
    for (const v of ALL) {
      const r = coachAcquisition(v);
      expect(r.action.length).toBeLessThanOrEqual(24);
      expect(r.detail.length).toBeLessThanOrEqual(48);
    }
  });
});
