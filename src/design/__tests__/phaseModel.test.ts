import { describe, expect, it } from 'vitest';
import { derivePhase, resolveGuidance, type PhaseInput } from '../phaseModel';
import { COLOR, type SemanticRole } from '../tokens';

function base(overrides: Partial<PhaseInput> = {}): PhaseInput {
  return {
    isMonitoring: true,
    isResults: false,
    hasContact: true,
    contactState: 'STABLE_CONTACT',
    acquisitionStage: 'READY',
    acquisitionStatus: 'VALID',
    mode: 'finger',
    sqi: 80,
    pi: 0.02,
    saturationRatio: 0,
    underexposureRatio: 0,
    ...overrides,
  };
}

describe('derivePhase — la matriz de las 5 fases', () => {
  it('M0 en espera: sin sesión activa el héroe es la acción', () => {
    const d = derivePhase(base({ isMonitoring: false }));
    expect(d.phase).toBe('M0_IDLE');
    expect(d.hero).toBe('cta');
    expect(d.primaryAction).toBe('start');
    expect(d.dataEmphasis).toBe(0);
  });

  it('M1 sin contacto: el héroe es la lente y no hay datos', () => {
    const d = derivePhase(base({ hasContact: false, contactState: 'NO_CONTACT' }));
    expect(d.phase).toBe('M1_PLACING');
    expect(d.hero).toBe('lens');
    expect(d.dataEmphasis).toBe(0);
  });

  it('M2 estabilizando: la lente con progreso, datos atenuados', () => {
    const d = derivePhase(
      base({ acquisitionStage: 'STABILIZING', acquisitionStatus: 'WARMUP' }),
    );
    expect(d.phase).toBe('M2_STABILIZING');
    expect(d.hero).toBe('lensWithProgress');
    // No 1: las cifras existen pero aún no significan nada.
    expect(d.dataEmphasis).toBeLessThan(1);
  });

  it('M3 midiendo: el héroe es el número y los datos van plenos', () => {
    const d = derivePhase(base());
    expect(d.phase).toBe('M3_MEASURING');
    expect(d.hero).toBe('bpm');
    expect(d.dataEmphasis).toBe(1);
  });

  it('M4 resultado: el resumen manda por encima de todo', () => {
    // Incluso con la sesión activa y la señal lista, el resultado domina.
    const d = derivePhase(base({ isResults: true }));
    expect(d.phase).toBe('M4_RESULT');
    expect(d.hero).toBe('summary');
    expect(d.primaryAction).toBe('review');
  });

  it('un acquisitionStage ausente NO se interpreta como listo', () => {
    // Fallo hacia el lado conservador: sin dato de adquisición, se atenúa.
    const d = derivePhase(base({ acquisitionStage: undefined }));
    expect(d.phase).toBe('M2_STABILIZING');
    expect(d.dataEmphasis).toBeLessThan(1);
  });
});

describe('derivePhase — invariantes de jerarquía', () => {
  const CASES: Array<[string, PhaseInput]> = [
    ['M0', base({ isMonitoring: false })],
    ['M1', base({ hasContact: false, contactState: 'NO_CONTACT' })],
    ['M2', base({ acquisitionStage: 'SEARCHING' })],
    ['M3', base()],
    ['M4', base({ isResults: true })],
    ['gym sin rostro', base({ mode: 'gym', hasContact: false, contactState: 'NO_CONTACT' })],
    ['gym midiendo', base({ mode: 'gym' })],
  ];

  it('toda fase declara un héroe, un movimiento y una etiqueta', () => {
    for (const [name, input] of CASES) {
      const d = derivePhase(input);
      expect(d.hero, name).toBeTruthy();
      expect(d.motion, name).toBeTruthy();
      expect(d.label.length, name).toBeGreaterThan(0);
    }
  });

  it('dataEmphasis solo toma valores del conjunto declarado', () => {
    // Un valor arbitrario rompería el fundido: el renderer transiciona entre
    // fases y un alfa no previsto produce un salto visible.
    for (const [name, input] of CASES) {
      const v = derivePhase(input).dataEmphasis;
      expect([0, 0.42, 1], `${name} usa dataEmphasis=${v}`).toContain(v);
    }
  });

  it('el énfasis crece de forma monótona con la adquisición', () => {
    const idle = derivePhase(base({ isMonitoring: false })).dataEmphasis;
    const placing = derivePhase(base({ hasContact: false })).dataEmphasis;
    const stabilizing = derivePhase(base({ acquisitionStage: 'STABILIZING' })).dataEmphasis;
    const measuring = derivePhase(base()).dataEmphasis;
    expect(idle).toBeLessThanOrEqual(placing);
    expect(placing).toBeLessThan(stabilizing);
    expect(stabilizing).toBeLessThan(measuring);
  });

  it('el acento es siempre un rol de color que existe', () => {
    for (const [name, input] of CASES) {
      const accent = derivePhase(input).accent as SemanticRole;
      expect(COLOR[accent], `${name} usa un acento inexistente`).toBeDefined();
      expect(COLOR[accent].hex, name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('el acento pasa a rojo solo ante una guía de peligro', () => {
    expect(derivePhase(base()).accent).not.toBe('alarmHigh');
    const danger = derivePhase(
      base({
        acquisitionStatus: 'SATURATED',
        saturationRatio: 0.5,
        contactState: 'UNSTABLE_CONTACT',
      }),
    );
    expect(danger.accent).toBe('alarmHigh');
  });

  it('la acción primaria cambia con la fase', () => {
    expect(derivePhase(base({ isMonitoring: false })).primaryAction).toBe('start');
    expect(derivePhase(base()).primaryAction).toBe('stop');
    expect(derivePhase(base({ isResults: true })).primaryAction).toBe('review');
  });
});

describe('derivePhase — silencio visual (D6)', () => {
  it('en M3 con todo correcto NO hay guía: el número es el héroe', () => {
    // Antes esta pantalla competía consigo misma: guía "todo bien" + cifra
    // grande. Un "todo bien" que roba jerarquía enseña a ignorar la guía.
    const d = derivePhase(base());
    expect(d.guidance).toBeNull();
    expect(d.domGuide).toBe(false);
  });

  it('en M3 con un aviso real la guía SÍ aparece', () => {
    const d = derivePhase(base({ contactState: 'UNSTABLE_CONTACT', sqi: 20, pi: 0.001 }));
    expect(d.guidance).not.toBeNull();
    expect(d.guidance?.tone).not.toBe('ok');
    expect(d.domGuide).toBe(true);
  });

  it('en M0 y M1 la guía va a DOM: es el único texto de la pantalla', () => {
    expect(derivePhase(base({ isMonitoring: false })).domGuide).toBe(true);
    expect(derivePhase(base({ hasContact: false })).domGuide).toBe(true);
  });

  it('en M4 no hay guía: el resultado ya está', () => {
    expect(derivePhase(base({ isResults: true })).guidance).toBeNull();
  });
});

/**
 * MIGRACIÓN DE COBERTURA — estas cinco aserciones vivían en
 * `src/lib/ui/__tests__/phaseGuidance.test.ts` contra `resolveFingerGuidance`.
 * Se conservan literalmente: la lógica se mudó de módulo, no se perdió ni una
 * sola rama de decisión.
 */
describe('resolveGuidance — cobertura heredada sin pérdidas', () => {
  it('pide cubrir el lente cuando no hay contacto', () => {
    const g = resolveGuidance(base({ hasContact: false, contactState: 'NO_CONTACT' }));
    expect(g?.main).toContain('CUBRE EL LENTE');
    expect(g?.tone).toBe('warn');
  });

  it('pide aflojar ante saturación real (sobrepresión)', () => {
    const g = resolveGuidance(base({ acquisitionStatus: 'WARMUP', saturationRatio: 0.3 }));
    expect(g?.main).toContain('AFLOJA');
    expect(g?.tone).toBe('danger');
  });

  it('pide ajustar ante subexposición real (dedo flojo o poca luz)', () => {
    // `WARMUP` y no `VALID` a propósito: el escenario original no fijaba estado
    // de adquisición, es decir, la alerta temprana estaba activa. Con `VALID` la
    // guía se calla por diseño (no se contradice al pipeline), y ese
    // comportamiento tiene su propio test más abajo.
    const g = resolveGuidance(
      base({
        acquisitionStatus: 'WARMUP',
        contactState: 'UNSTABLE_CONTACT',
        sqi: 20,
        underexposureRatio: 0.5,
      }),
    );
    expect(g?.main).toContain('PRESIONA');
    expect(g?.tone).toBe('warn');
  });

  it('confirma lectura óptima con contacto estable y buena calidad', () => {
    const g = resolveGuidance(base());
    expect(g?.tone).toBe('ok');
  });

  it('guía facial en modo gym sin rostro', () => {
    const g = resolveGuidance(
      base({ mode: 'gym', hasContact: false, contactState: 'NO_CONTACT' }),
    );
    expect(g?.main).toContain('ROSTRO');
  });
});

describe('resolveGuidance — coherencia de umbrales', () => {
  it('VALID silencia la alerta temprana en vez de contradecir al pipeline', () => {
    // Con la adquisición declarada válida la guía no debe seguir avisando de
    // saturación: era la contradicción "VALID + píldora roja" que se corrigió.
    const g = resolveGuidance(base({ acquisitionStatus: 'VALID', saturationRatio: 0.2 }));
    expect(g?.tone).toBe('ok');
  });

  it('sin VALID la alerta temprana sí avisa de saturación', () => {
    const g = resolveGuidance(base({ acquisitionStatus: 'WARMUP', saturationRatio: 0.2 }));
    expect(g?.main).toContain('AFLOJA');
  });

  it('la perfusión baja con contacto inestable pide ajustar', () => {
    const g = resolveGuidance(
      base({ acquisitionStatus: 'WARMUP', contactState: 'UNSTABLE_CONTACT', pi: 0.001 }),
    );
    expect(g?.main).toContain('AJUSTA');
  });

  it('en modo gym pide quietud si la luz frontal no sostiene el SQI', () => {
    const g = resolveGuidance(base({ mode: 'gym', sqi: 20 }));
    expect(g?.main).toContain('QUIETO');
  });
});
