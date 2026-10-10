import { describe, it, expect } from 'vitest';
import { resolveGymGuide } from '../gymGuide';

describe('resolveGymGuide', () => {
  it('sin rostro ni datos: pide encuadrar', () => {
    const g = resolveGymGuide(false, undefined);
    expect(g.title).toBe('COLOCA TU ROSTRO EN EL ENCUADRE');
    expect(g.locked).toBe(false);
  });

  it('sin rostro con poca luz: la luz manda sobre el encuadre', () => {
    const g = resolveGymGuide(false, { illuminationStatus: 'LOW_LIGHT' });
    expect(g.title).toBe('BUSCA MÁS LUZ');
    expect(g.hint).toMatch(/ventana/i);
  });

  it('sin rostro con exceso de luz: pide evitarla', () => {
    const g = resolveGymGuide(false, { illuminationStatus: 'OVEREXPOSED' });
    expect(g.title).toBe('EVITA LA LUZ DIRECTA');
  });

  it('rostro con poca luz: sigue mandando la luz', () => {
    const g = resolveGymGuide(true, { illuminationStatus: 'LOW_LIGHT' });
    expect(g.title).toBe('BUSCA MÁS LUZ');
    expect(g.locked).toBe(false);
  });

  it('rostro lejos (poca piel): pide acercar', () => {
    const g = resolveGymGuide(true, { illuminationStatus: 'OPTIMAL', skinPixels: 400 });
    expect(g.title).toBe('ACERCA EL ROSTRO');
  });

  it('rostro con movimiento: pide quietud', () => {
    const g = resolveGymGuide(true, { illuminationStatus: 'OPTIMAL', skinPixels: 5000, motionScore: 0.8 });
    expect(g.title).toBe('MANTÉN EL MÓVIL QUIETO');
  });

  it('rostro incoherente tibio: pide fijar la mirada', () => {
    const g = resolveGymGuide(true, {
      illuminationStatus: 'OPTIMAL',
      skinPixels: 5000,
      motionScore: 0.1,
      coherence: 0.2,
      coherenceWarm: true,
    });
    expect(g.title).toBe('FIJA LA MIRADA AL FRENTE');
  });

  it('coherencia fría no bloquea el bloqueo: rostro estable se declara', () => {
    const g = resolveGymGuide(true, {
      illuminationStatus: 'OPTIMAL',
      skinPixels: 5000,
      motionScore: 0.1,
      coherence: 0,
      coherenceWarm: false,
    });
    expect(g.title).toBe('ROSTRO BLOQUEADO');
    expect(g.locked).toBe(true);
  });

  it('todo óptimo: rostro bloqueado', () => {
    const g = resolveGymGuide(true, {
      illuminationStatus: 'OPTIMAL',
      skinPixels: 5000,
      motionScore: 0.1,
      coherence: 0.8,
      coherenceWarm: true,
      kalmanBpm: 72,
    });
    expect(g.locked).toBe(true);
    expect(g.hint).toMatch(/pulso/i);
  });
});
