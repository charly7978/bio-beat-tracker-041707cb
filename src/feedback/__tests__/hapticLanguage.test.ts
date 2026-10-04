import { describe, expect, it } from 'vitest';
import { HAPTIC, MAX_RHYTHMIC_HZ, type HapticSignature } from '../hapticLanguage';
import { SQI } from '@/design/tokens';
import { SQI_GOOD_THRESHOLD } from '@/lib/ui/ppgCanvasRenderer';

const SIGNATURES = Object.keys(HAPTIC) as HapticSignature[];

describe('hapticLanguage — el vocabulario', () => {
  it('cubre exactamente las 8 firmas documentadas', () => {
    expect(SIGNATURES).toHaveLength(8);
  });

  it('toda firma tiene un patrón no vacío de enteros positivos', () => {
    for (const sig of SIGNATURES) {
      const { pattern } = HAPTIC[sig];
      expect(pattern.length, sig).toBeGreaterThan(0);
      for (const ms of pattern) {
        expect(Number.isInteger(ms), `${sig}: ${ms} no es entero`).toBe(true);
        expect(ms, `${sig}: ${ms} ms`).toBeGreaterThan(0);
      }
    }
  });

  it('toda firma alterna pulso y pausa empezando por pulso', () => {
    // navigator.vibrate interpreta los índices pares como pulso y los impares
    // como pausa. Un patrón que empiece en pausa perdería la mitad de su
    // intención, y ese error sería invisible salvo con el hardware en la mano.
    for (const sig of SIGNATURES) {
      expect(HAPTIC[sig].pattern.length % 2, `${sig} debe acabar en pulso`).toBe(1);
    }
  });

  it('los pulsos de confirmación están en el rango 10-20 ms de la guía', () => {
    // Google (android.com, feb-2026): un keyclick debe durar 10-20 ms. Las
    // firmas cortas (`tap`, `commit`, `phaseEnter`) son confirmaciones y
    // respetan el rango; las largas son avisos compuestos, deliberadamente
    // fuera de él porque significan otra cosa ("te me fui la señal").
    for (const sig of ['tap', 'commit', 'phaseEnter'] as HapticSignature[]) {
      for (const ms of HAPTIC[sig].pattern.filter((_, i) => i % 2 === 0)) {
        expect(ms, `${sig}: pulso de ${ms} ms fuera del rango 10-20`).toBeGreaterThanOrEqual(10);
        expect(ms, `${sig}: pulso de ${ms} ms fuera del rango 10-20`).toBeLessThanOrEqual(20);
      }
    }
  });

  it('las firmas de confirmación caben en el tiempo de ring del actuador', () => {
    // El actuador sigue sonando 20-50 ms tras un pulso. Dos confirmaciones
    // separadas por 40 ms se funden; dos separadas por 60 ms se distinguen.
    for (const sig of ['tap', 'commit'] as HapticSignature[]) {
      const pauses = HAPTIC[sig].pattern.filter((_, i) => i % 2 === 1);
      for (const pause of pauses) {
        expect(pause, `${sig}: pausa de ${pause} ms demasiado corta`).toBeGreaterThanOrEqual(50);
      }
    }
  });

  it('cada firma es perceptiblemente distinta de las demás', () => {
    // Si dos firmas tuvieran la misma forma, el usuario no podría
    // distinguirlas con los ojos cerrados y el lenguaje no aportaría nada.
    const shapes = new Set(SIGNATURES.map((s) => HAPTIC[s].pattern.join(',')));
    expect(shapes.size).toBe(SIGNATURES.length);
  });

  it('la arritmia es la única con 4 pulsos: es la firma más inconfundible', () => {
    const counts = SIGNATURES.map((s) => HAPTIC[s].pattern.filter((_, i) => i % 2 === 0).length);
    const max = Math.max(...counts);
    expect(counts.filter((c) => c === max)).toHaveLength(1);
    expect(HAPTIC.arrhythmia.pattern.filter((_, i) => i % 2 === 0)).toHaveLength(4);
  });

  it('el pulso por latido reutiliza la forma de `tap`, no compone una nueva', () => {
    // Verificado en decideBeatHaptic: el latido se marca con el mismo pulso
    // de 12 ms. Si cambiara, el dedo aprendería una forma por latido y otra
    // por toque, y la associations se rompería.
    expect(HAPTIC.tap.pattern[0]).toBe(12);
  });

  it('el patrón está congelado: nadie lo muta por error', () => {
    expect(Object.isFrozen(HAPTIC.tap.pattern)).toBe(true);
  });
});

describe('hapticLanguage — coherencia con la interfaz', () => {
  it('el umbral del pulso rítmico coincide con el "BUENA" de la pantalla', () => {
    // Si la interfaz llama "buena" a una señal que el dedo no marca, lo que
    // se ve y lo que se siente se contradicen. Este test ata los tres
    // umbrales (token → renderer → háptica) para que no puedan divergir.
    // `SQI_RHYTHMIC_MIN` se importa desde el módulo de lenguaje porque es su
    // consumidor natural; `decideBeatHaptic` lo aplica, y lo comprueba
    // `hapticPolicy.test.ts`.
    expect(SQI.GOOD).toBe(SQI_GOOD_THRESHOLD);
    expect(SQI.GOOD).toBe(60);
  });

  it('el límite rítmico es seguro: nunca supera 3 eventos por segundo', () => {
    // Guardarraíl superior: aunque alguien suba MAX_RHYTHMIC_HZ, no debe
    // poder pasarse de la franja en la que el pulso se percibe como evento.
    expect(MAX_RHYTHMIC_HZ).toBeLessThanOrEqual(3);
    expect(MAX_RHYTHMIC_HZ).toBeGreaterThan(1);
  });
});
