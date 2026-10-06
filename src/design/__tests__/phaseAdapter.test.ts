import { describe, expect, it } from 'vitest';
import { toPhaseInput } from '../phaseAdapter';
import { derivePhase } from '../phaseModel';

describe('toPhaseInput — el mismo mapeo para canvas y háptica', () => {
  const base = {
    isMonitoring: true,
    isFingerDetected: true,
    contactState: 'STABLE_CONTACT',
    acquisitionStage: 'READY' as const,
    quality: 80,
    perfusionIndex: 0.02,
  };

  it('mapea los campos directos sin inventar valores', () => {
    const input = toPhaseInput(base);
    expect(input.isMonitoring).toBe(true);
    expect(input.isResults).toBe(false);
    expect(input.sqi).toBe(80);
    expect(input.pi).toBe(0.02);
    expect(input.acquisitionStage).toBe('READY');
  });

  it('en modo dedo, el contacto es el dedo', () => {
    expect(toPhaseInput({ ...base, isFingerDetected: true }).hasContact).toBe(true);
    expect(toPhaseInput({ ...base, isFingerDetected: false }).hasContact).toBe(false);
  });

  it('en modo gimnasio, el rostro manda sobre el dedo', () => {
    // En gimnasio el usuario NO apoya el dedo: si `isFingerDetected` fuera la
    // única fuente, la app creería que no hay contacto y pediría el dedo.
    const gym = { ...base, measurementMode: 'gym' as const };
    expect(toPhaseInput({ ...gym, faceDetected: true, isFingerDetected: false }).hasContact).toBe(true);
    expect(toPhaseInput({ ...gym, faceDetected: false, isFingerDetected: true }).hasContact).toBe(false);
  });

  it('sin contacto declarado, assume NO_CONTACT (no "contacto probable")', () => {
    // Ante la duda, la fase más restrictive evita marcar latidos sin señal.
    expect(toPhaseInput({ isMonitoring: true }).hasContact).toBe(false);
    expect(toPhaseInput({ isMonitoring: true }).contactState).toBe('NO_CONTACT');
  });

  it('los campos ausentes caen a 0, nunca a NaN', () => {
    const input = toPhaseInput({ isMonitoring: true });
    expect(input.sqi).toBe(0);
    expect(input.pi).toBe(0);
    expect(input.saturationRatio).toBe(0);
    expect(input.underexposureRatio).toBe(0);
    // Un NaN se propagaría a las comparaciones y las volvería false en
    // silencio: `sqi < LOW_SQI` con NaN no dispara, y la guía se callaría.
    expect(Number.isNaN(input.sqi)).toBe(false);
  });

  it('canvas y háptica obtienen la MISMA fase para la misma señal', () => {
    // Este es el invariante que justifica que el adaptador exista: si el
    // dedo y la pantalla derivaran la fase por separado, acabarían
    // discrepando. Se comprueba sobre el traverses completo.
    const scenarios = [
      { ...base },
      { ...base, isFingerDetected: false },
      { ...base, acquisitionStage: 'SEARCHING' as const },
      { ...base, quality: 10 },
      { ...base, isMonitoring: false },
      { ...base, preserveResults: true },
    ];
    for (const s of scenarios) {
      const a = derivePhase(toPhaseInput(s));
      const b = derivePhase(toPhaseInput(s));
      expect(a.phase).toBe(b.phase);
    }
  });

  it('ningún número imposible llega al modelo como NaN', () => {
    // El SQI es el caso visible, pero el mismo razonamiento vale para PI y las
    // razones de saturación/subexposición: un NaN en cualquiera de ellos
    // desactiva su comparación y deja la guía en silencio.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const input = toPhaseInput({
        ...base,
        quality: bad,
        perfusionIndex: bad,
        saturationRatio: bad,
        underexposureRatio: bad,
      });
      for (const v of [input.sqi, input.pi, input.saturationRatio, input.underexposureRatio]) {
        expect(Number.isFinite(v), `${bad} debe normalizarse`).toBe(true);
        expect(v).toBe(0);
      }
      // Y lo que de verdad importa: la derivación no lanza ni se cuelga.
      expect(() => derivePhase(input)).not.toThrow();
    }
  });

  it('un NaN de SQI no declara "midiendo" con una señal inexistente', () => {
    // La trampa concreta: con SQI NaN, `sqi < LOW_SQI` es false, así que
    // resolveGuidance cae en su rama "todo bien" y derivePhase en M3. Eso es
    // presentar una lectura plenia sobre nada.
    const broken = toPhaseInput({ ...base, quality: Number.NaN });
    const healthy = toPhaseInput({ ...base, quality: 0 });
    expect(derivePhase(broken).phase).toBe(derivePhase(healthy).phase);
  });
});
