/**
 * BANCO DEL CONSENSO — Valida la garantía central del diseño.
 *
 * LA GARANTÍA: la confianza ya no puede validarse a sí misma. El defecto
 * original —`agreement = picos_salidos / picos_del_propio_detector`, que vale
 * 1 por construcción— hacía que UN solo detector produjera confianza
 * máxima. Aquí, con dos detectores, el acuerdo máximo es 0.5, y un latido
 * visto por uno solo se descarta.
 */
import { describe, it, expect } from 'vitest';
import { fuseByConsensus } from '../consensus';
import type { DetectorVerdict } from '../detectorTypes';

function verdict(over: Partial<DetectorVerdict> = {}): DetectorVerdict {
  return {
    id: 'aboy',
    peaks: [],
    selfConfidence: 0.8,
    elapsedMs: 1,
    reason: 'OK',
    ...over,
  };
}

describe('consenso — el acuerdo mide redundancia REAL', () => {
  it('un detector solo NUNCA produce un latido aceptado', () => {
    // ESTE ES EL TEST MÁS IMPORTANTE DEL ARCHIVO. El defecto original era
    // `agreement = picos_salidos / picos_del_propio_detector`, que vale 1
    // siempre: un solo detector se autoavalaba. Aquí un latido visto solo
    // por uno de dos tiene acuerdo 0.5, por debajo de MIN_AGREEMENT = 1.0,
    // y NO entra. Sin dos testigos independientes no hay lectura.
    const solo = verdict({ id: 'aboy', peaks: [10, 20, 30, 40, 50] });
    const r = fuseByConsensus([solo], 2, 25);
    expect(r.beats.length).toBe(0);
    expect(r.reason).toBe('NO_CONSENSUS');
  });

  it('sin redundancia NO se declara convergente', () => {
    // Un solo detector puede producir lecturas válidas, pero el sistema no
    // se presenta como si dos algoritmos estuvieran de acuerdo: no lo
    // están, porque solo hay uno.
    const solo = verdict({ id: 'aboy', peaks: [10, 20, 30, 40, 50] });
    const r = fuseByConsensus([solo], 2, 25);
    expect(r.converged).toBe(false);
  });

  it('un detector que no ve nada NO invalida al otro: no hay lectura', () => {
    // Sin el segundo testigo no se mide. Es el precio de no fabricar
    // lecturas con un solo testigo, y `reason` lo declara en vez de
    // disimularlo.
    const a = verdict({ id: 'aboy', peaks: [10, 20, 30, 40, 50] });
    const b = verdict({ id: 'elgendi', peaks: [] });
    const r = fuseByConsensus([a, b], 2, 25);
    expect(r.beats.length).toBe(0);
    expect(r.participation.aboy).toBe(5);
    expect(r.participation.elgendi).toBe(0);
  });

  it('dos detectores que coinciden SÍ dan redundancia', () => {
    const a = verdict({ id: 'aboy', peaks: [10, 20, 30, 40, 50] });
    const b = verdict({ id: 'elgendi', peaks: [10, 20, 30, 40, 50] });
    const r = fuseByConsensus([a, b], 2, 25);
    expect(r.beats.length).toBe(5);
    expect(r.meanAgreement).toBe(1);
    expect(r.converged).toBe(true);
  });

  it('la confianza máxima NUNCA es 1.0', () => {
    // Aunque todos coincidan, la incertidumbre del sensor es real. Una
    // confianza de 1.000 sería una afirmación que el dato no sostiene.
    const a = verdict({ id: 'aboy', peaks: [10, 20, 30, 40], selfConfidence: 1 });
    const b = verdict({ id: 'elgendi', peaks: [10, 20, 30, 40], selfConfidence: 1 });
    const r = fuseByConsensus([a, b], 2, 25);
    for (const beat of r.beats) {
      expect(beat.confidence).toBeLessThan(1);
      expect(beat.confidence).toBeLessThanOrEqual(0.95);
    }
  });

  it('la redundancia se nota en la confianza', () => {
    // Un solo detector no produce lectura (verificado arriba), asi que la
    // comparacion se hace donde si hay lectura: dos de acuerdo. Su
    // confianza depende del ACUERDO, no de que ellos se-lo-crean.
    const dos = fuseByConsensus(
      [
        verdict({ id: 'aboy', peaks: [10, 20, 30, 40, 50], selfConfidence: 1 }),
        verdict({ id: 'elgendi', peaks: [10, 20, 30, 40, 50], selfConfidence: 1 }),
      ],
      2,
      25,
    );
    // Con dos votos (acuerdo 1) y morfologia 1: 0.95 es el techo.
    expect(dos.beats[0]!.confidence).toBeCloseTo(0.95, 2);
  });
});