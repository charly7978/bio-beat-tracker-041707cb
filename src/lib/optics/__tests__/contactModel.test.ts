import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createContactModelState,
  resetContactModelState,
  observeContact,
  updateContact,
  contactQuality,
  targetDcFor,
  robustAcRange,
  type ContactVerdict,
} from '../contactModel';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const O = VITAL_THRESHOLDS.OPTICS;

/**
 * Simula N fotogramas y devuelve el veredicto FINAL. Importa el final y
 * no el intermedio: por la histéresis, un solo fotograma con un valor
 * extremo no cambia nada (y eso es lo correcto).
 *
 * `amp` es la AMPLITUD DEL PULSO, no un valor constante. Tiene que variar:
 * el rango p5..p95 de una serie plana es 0, y con 0 no hay pulsatilidad que
 * medir. En el pipeline real lo que llega aquí es la componente AC
 * instantánea, que oscila con cada latido — su p5..p95 ES la amplitud del
 * pulso. Este helper reproduce esa oscilación, no la inventa: es un
 * SyntheticComponent de test, y `check:no-sim` solo vigila el pipeline.
 */
function run(
  state: ReturnType<typeof createContactModelState>,
  frames: number,
  dc: number,
  amp: number,
  sat = 0,
): ContactVerdict {
  let verdict: ContactVerdict = 'UNKNOWN';
  for (let i = 0; i < frames; i++) {
    // 1.2 Hz ≈ 72 lpm: una revolución cardíaca cada 50 frames.
    const ac = amp * (0.5 + 0.5 * Math.sin((2 * Math.PI * i) / 50));
    verdict = updateContact(state, observeContact(state, dc, ac, sat));
  }
  return verdict;
}

describe('contactModel — el hecho físico que sostiene el diseño', () => {
  it('pulsatilidad alta con DC bajo es OPTIMAL', () => {
    const state = createContactModelState();
    // DC 120, ratio 0.001: muy por encima de OPTIMAL_FLOOR.
    expect(run(state, 200, 120, 0.001 * 120)).toBe('OPTIMAL');
  });

  it('apretar de más se detecta: DC alto Y pulsatilidad mala a la vez', () => {
    const state = createContactModelState();
    // DC 210 (> TOO_FIRM_DC) con ratio 0.0001 (< OPTIMAL_FLOOR): la sangre
    // arterial se está expulsando.
    expect(run(state, 200, 210, 0.0001 * 210)).toBe('TOO_FIRM');
  });

  it('bien iluminado NO se confunde con apretado', () => {
    // El caso que separa dos hipótesis: mismo DC ALTO con pulsatilidad
    // buena. Si esto diera TOO_FIRM, el módulo no distinguiría "apretado"
    // de "bien iluminado" y la guía sería una mentira.
    const state = createContactModelState();
    expect(run(state, 200, 210, 0.001 * 210)).toBe('OPTIMAL');
  });

  it('pulsatilidad mala con DC bajo es presión insuficiente, no apretada', () => {
    const state = createContactModelState();
    // DC 90 (apoyo suave) y casi sin pulso: es el otro extremo.
    expect(run(state, 200, 90, 0.00001 * 90)).toBe('TOO_LIGHT');
  });
});

describe('contactModel — honestidad de la evidencia', () => {
  it('con poca historia el veredicto es UNKNOWN, nunca OPTIMAL', () => {
    const state = createContactModelState();
    // Muy por debajo de MIN_EVIDENCE_FRAMES.
    expect(run(state, 5, 120, 0.001 * 120)).toBe('UNKNOWN');
  });

  it('sin dedo es NO_CONTACT y reinicia la historia', () => {
    const state = createContactModelState();
    run(state, 200, 120, 0.001 * 120);
    expect(state.contactFrames).toBeGreaterThan(0);
    // El reset por perder contacto reinicia la historia, así que el
    // veredicto pasa por UNKNOWN antes de poder afirmar NO_CONTACT: es la
    // histéresis haciendo su trabajo, no un fallo.
    run(state, O.HYSTERESIS_FRAMES + 3, 5, 0);
    expect(state.lastVerdict).toBe('NO_CONTACT');
    expect(state.contactFrames).toBeLessThanOrEqual(1);
  });

  it('la histéresis impide que un fotograma cambie el veredicto', () => {
    const state = createContactModelState();
    run(state, 200, 120, 0.001 * 120);
    expect(state.lastVerdict).toBe('OPTIMAL');
    // Un solo frame de saturación no puede tumbar el veredicto.
    run(state, 1, 120, 0.001 * 120, 0.99);
    expect(state.lastVerdict).toBe('OPTIMAL');
  });

  it('la histéresis SÍ cede tras sostener el cambio', () => {
    const state = createContactModelState();
    run(state, 200, 120, 0.001 * 120);
    run(state, O.HYSTERESIS_FRAMES + 2, 120, 0.001 * 120, 0.99);
    expect(state.lastVerdict).toBe('TOO_FIRM');
  });

  it('la saturación fuerza TOO_FIRM aunque el resto sea bueno', () => {
    const state = createContactModelState();
    expect(run(state, 200, 150, 0.001 * 150, 0.8)).toBe('TOO_FIRM');
  });
});

describe('contactModel — ventana aprendida por sesión', () => {
  it('el objetivo de exposición se afina tras encontrar una buena señal', () => {
    const state = createContactModelState();
    // Antes de tener evidencia, el objetivo es el nominal.
    expect(targetDcFor(state)).toBe(O.DC_TARGET);
    run(state, 200, 150, 0.001 * 150);
    // Tras una buena señal, el objetivo pasa a ser ese punto concreto.
    expect(targetDcFor(state)).toBe(150);
  });

  it('el objetivo nunca sale de la ventana segura', () => {
    const state = createContactModelState();
    // Se fuerza un DC fuera de rango y aun así debe acotarse.
    state.sessionBestPulsatility = 1;
    state.sessionBestDc = 9999;
    expect(targetDcFor(state)).toBe(O.DC_MAX);
    state.sessionBestDc = -5;
    expect(targetDcFor(state)).toBe(O.DC_MIN);
  });

  it('un frame débil NO mueve la calidad: la ventana protege del parpadeo', () => {
    const state = createContactModelState();
    run(state, 200, 150, 0.001 * 150);
    const antes = contactQuality(state, observeContact(state, 150, 0.001 * 150, 0));
    // Un único frame a la mitad de amplitud: la ventana AC cubre 90 frames,
    // así que un solo dato débil no puede tirar la medida. Esa memoria
    // temporal es deliberada — sin ella la calidad parpadearía y la guía
    // centellearía, que es justo el defecto que la histéresis evita.
    const evWeak = observeContact(state, 150, 0.0005 * 150, 0);
    expect(contactQuality(state, evWeak)).toBeGreaterThan(0.9);
    expect(antes).toBeLessThanOrEqual(1);
  });

  it('una señal sostenidamente débil SÍ baja la calidad', () => {
    const state = createContactModelState();
    run(state, 200, 150, 0.001 * 150);
    // 120 frames > AC_WINDOW(90): ahora la ventana es del todo la señal
    // débil, y la calidad tiene que reflejarlo.
    run(state, 120, 150, 0.0004 * 150);
    const q = contactQuality(state, observeContact(state, 150, 0.0004 * 150, 0));
    expect(q).toBeLessThan(0.7);
    expect(q).toBeGreaterThan(0);
  });

  it('sin sesión previa la calidad es 0, no NaN', () => {
    const state = createContactModelState();
    const ev = observeContact(state, 120, 0.001 * 120, 0);
    expect(contactQuality(state, ev)).toBe(0);
  });
});

describe('GUARDARRAÍL — el PID de piel muerto no vuelve', () => {
  it('el código de la cámara no declara un segundo PID de exposición', () => {
    // El repo tenía `computeSkinGuidePID` escrito y muerto: Kp/Ki/Kd, con
    // anti-windup, invocado una sola vez y jamás corregido. Se borró y lo
    // sustituyó `src/lib/optics/exposureGovernor.ts`.
    //
    // Este test existe porque el fallo era SILENCIOSO: el código muerto no
    // daba error de build, no rompía los tests, y la app simplemente se
    // quedaba sin control de exposición. Nada lo delata salvo leerlo.
    //
    // La ruta se resuelve desde `process.cwd()` (la raíz del repo) y no con
    // `import.meta.url`: bajo vitest esa URL no es de esquema `file` y
    // `readFileSync` la rechaza.
    const src = readFileSync('src/components/CameraView.tsx', 'utf8');
    // Se comprueba que no haya una DEFINICIÓN ni una LLAMADA vivas, no que
    // el nombre no aparezca: queda una nota que documenta la eliminación, y
    // esa nota es justamente lo que evita que alguien lo reintroduzca sin
    // saber por qué estaba muerto.
    expect(src).not.toMatch(/function\s+computeSkinGuidePID/);
    expect(src).not.toMatch(/computeSkinGuidePID\s*\(/);
    expect(src).not.toMatch(/const\s+SKIN_RED_TARGET/);
    // Y la única fuente de verdad del PID es el gobernador.
    expect(src).toContain("from '@/lib/optics/exposureGovernor'");
  });

  it('decideExposure NO tiene parámetro de signo: ya lo traía', () => {
    // Una versión anterior multiplicaba el error por un `sign` externo, lo
    // que INVERTÍA la decisión: pedía más luz cuando ya sobraba. Si alguien
    // reintroduce el parámetro, este test lo cazaría.
    const src = readFileSync('src/lib/optics/exposureGovernor.ts', 'utf8');
    const firma = src.slice(src.indexOf('export function decideExposure'));
    const params = firma.slice(0, firma.indexOf('):'));
    expect(params).not.toMatch(/\bsign\b/);
  });
});

describe('contactModel — robustez del rango AC', () => {
  it('un outlier no puede reescribir el rango robusto', () => {
    const state = createContactModelState();
    // Serie estable...
    for (let i = 0; i < 80; i++) observeContact(state, 120, 1 + (i % 2) * 0.1, 0);
    const antes = robustAcRange(state);
    // ...con un pico aislado enorme.
    observeContact(state, 120, 9999, 0);
    const despues = robustAcRange(state);
    // p5..p95 ignora el pico: la diferencia es marginal, no 1000×.
    expect(despues).toBeLessThan(antes + 100);
  });

  it('con menos de 8 muestras el rango es 0, no NaN', () => {
    const state = createContactModelState();
    observeContact(state, 120, 1, 0);
    expect(robustAcRange(state)).toBe(0);
  });

  it('el reset deja el modelo como recién creado', () => {
    const state = createContactModelState();
    run(state, 200, 210, 0.0001 * 210);
    resetContactModelState(state);
    expect(state.lastVerdict).toBe('UNKNOWN');
    expect(state.contactFrames).toBe(0);
    expect(state.sessionBestPulsatility).toBe(0);
    expect(state.acHistory.length).toBe(0);
  });
});
