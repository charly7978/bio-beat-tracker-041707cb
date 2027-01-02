import { describe, expect, it } from 'vitest';
import { PlacementGuide, type PlacementGuideSample } from '../placementGuide';

const sealed: PlacementGuideSample = {
  hasFinger: true, lensOpen: false, verified: false, pressure: 'IDEAL', stillness: 1,
};
const none: PlacementGuideSample = { ...sealed, hasFinger: false };

/** Avanza la guía cada 50 ms con la misma muestra y devuelve la última decisión. */
function run(guide: PlacementGuide, sample: PlacementGuideSample, fromMs: number, toMs: number) {
  let last = guide.update(sample, fromMs);
  for (let t = fromMs + 50; t <= toMs; t += 50) last = guide.update(sample, t);
  return { ...last };
}

describe('PlacementGuide — la guía pide cubrir la cámara una sola vez', () => {
  it('acepta la colocación cuando la lente queda sellada y deja de pedir', () => {
    const g = new PlacementGuide();
    expect(g.update(sealed, 0).stage).toBe('ENTRY');
    expect(run(g, sealed, 50, 400)).toEqual({ stage: 'ACCEPTED', cue: undefined, uncovered: false });
  });

  it('una señal verificada acepta de inmediato aunque el dedo esté de punta', () => {
    const g = new PlacementGuide();
    expect(g.update({ ...sealed, lensOpen: true, verified: true }, 0).stage).toBe('ACCEPTED');
  });

  it('un dedo apoyado que deja entrar luz ajena se acepta a los 4 s: sigue trabajando la app', () => {
    const g = new PlacementGuide();
    const tip = { ...sealed, lensOpen: true };
    expect(run(g, tip, 0, 3900).stage).toBe('ENTRY');
    expect(run(g, tip, 3950, 4050).stage).toBe('ACCEPTED');
  });

  it('con la colocación aceptada no da ninguna indicación antes de 6 s sin señal', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    const heavy = { ...sealed, pressure: 'HEAVY' as const };
    expect(run(g, heavy, 450, 6000).cue).toBeUndefined();
    expect(run(g, heavy, 6050, 6500).cue).toBe('SOFTER');
  });

  it('la indicación desaparece en el instante en que la señal se verifica', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    run(g, { ...sealed, pressure: 'LIGHT' }, 450, 7000);
    expect(g.update({ ...sealed, verified: true }, 7050).cue).toBeUndefined();
  });

  it('mientras hay señal verificada nunca indica nada, aunque el dedo esté corrido', () => {
    const g = new PlacementGuide();
    const offCenter = { ...sealed, lensOpen: true, verified: true, pressure: 'LIGHT' as const, stillness: 0.2 };
    expect(run(g, offCenter, 0, 60000)).toMatchObject({ stage: 'ACCEPTED', cue: undefined });
  });

  it('una indicación se sostiene 4 s aunque la causa probable cambie', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    expect(run(g, { ...sealed, pressure: 'HEAVY' }, 450, 6500).cue).toBe('SOFTER');
    expect(run(g, { ...sealed, stillness: 0.1 }, 6550, 9000).cue).toBe('SOFTER');
    expect(run(g, { ...sealed, stillness: 0.1 }, 9050, 10600).cue).toBe('REST_HAND');
  });

  it('sin causa identificada calla hasta los 14 s y entonces pide volver a apoyar', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    expect(run(g, sealed, 450, 14000).cue).toBeUndefined();
    expect(run(g, sealed, 14050, 14500).cue).toBe('RESEAT');
  });

  it('un microcorte de contacto conserva el acuerdo; retirar el dedo lo deshace', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    expect(run(g, none, 450, 1200).stage).toBe('ACCEPTED');
    expect(run(g, sealed, 1250, 1300).stage).toBe('ACCEPTED');
    expect(run(g, none, 1350, 2300).stage).toBe('ENTRY');
  });

  it('una imagen oscura o roja de un solo lado se acepta igual: sin luz ajena no hay nada que pedir', () => {
    const g = new PlacementGuide();
    // La cantidad de imagen roja no entra en la decisión: sólo la luz ajena.
    const dim = { ...sealed, pressure: 'LIGHT' as const };
    expect(run(g, dim, 0, 400)).toEqual({ stage: 'ACCEPTED', cue: undefined, uncovered: false });
  });

  it('la luz ajena del gesto de apoyar el dedo (menos de 700 ms) no cuenta como lente descubierta', () => {
    const g = new PlacementGuide();
    const landing = { ...sealed, lensOpen: true };
    expect(run(g, landing, 0, 650).uncovered).toBe(false);
    expect(run(g, sealed, 700, 1100)).toEqual({ stage: 'ACCEPTED', cue: undefined, uncovered: false });
  });

  it('la luz ajena sostenida sí descubre la lente, y un cuadro suelto sin ella no reinicia la cuenta', () => {
    const g = new PlacementGuide();
    const open = { ...sealed, lensOpen: true };
    run(g, open, 0, 400);
    g.update(sealed, 450);
    expect(run(g, open, 500, 750).uncovered).toBe(true);
    expect(g.update(open, 800).stage).toBe('ENTRY');
    // Cubierta el tiempo de aceptación: deja de estar descubierta.
    expect(run(g, sealed, 850, 1200)).toEqual({ stage: 'ACCEPTED', cue: undefined, uncovered: false });
  });

  it('tras 6 s sin señal pide cubrir sólo si entra luz ajena sostenida', () => {
    const g = new PlacementGuide();
    run(g, sealed, 0, 400);
    expect(run(g, { ...sealed, lensOpen: true }, 450, 6500).cue).toBe('COVER');
  });

  it('avanza por tiempo: la cadencia de pantalla no cambia la decisión', () => {
    const slow = new PlacementGuide();
    const fast = new PlacementGuide();
    const heavy = { ...sealed, pressure: 'HEAVY' as const };
    let a = slow.update(heavy, 0);
    for (let t = 200; t <= 7000; t += 200) a = slow.update(heavy, t);
    let b = fast.update(heavy, 0);
    for (let t = 8; t <= 7000; t += 8) b = fast.update(heavy, t);
    expect({ ...a }).toEqual({ ...b });
  });
});
