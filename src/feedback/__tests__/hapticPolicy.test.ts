import { describe, expect, it } from 'vitest';
import {
  beatsPerPulse,
  decideBeatHaptic,
  decideHaptic,
  type HapticContext,
} from '../hapticPolicy';
import { HAPTIC, MAX_RHYTHMIC_HZ, type HapticSignature } from '../hapticLanguage';

function ctx(over: Partial<HapticContext> = {}): HapticContext {
  return {
    phase: 'M3_MEASURING',
    sqi: 80,
    hasRealBeat: true,
    enabled: true,
    reducedMotion: false,
    ...over,
  };
}

const ALL: HapticSignature[] = Object.keys(HAPTIC) as HapticSignature[];

describe('decideHaptic — la app nunca vibra sola en reposo', () => {
  it('en M0 (en espera) solo vibran las firmas del usuario', () => {
    for (const sig of ALL) {
      const d = decideHaptic(ctx({ phase: 'M0_IDLE' }), sig);
      if (sig === 'tap' || sig === 'commit' || sig === 'error' || sig === 'sessionEnd') {
        expect(d.vibrate, `${sig} debería permitirse en M0`).toBe(true);
      } else {
        expect(d.vibrate, `${sig} NO debe sonar en reposo`).toBe(false);
        expect(d.reason).toContain('fuera de medición');
      }
    }
  });

  it('en M4 (resultado) solo vibran las firmas del usuario', () => {
    const d = decideHaptic(ctx({ phase: 'M4_RESULT' }), 'arrhythmia');
    expect(d.vibrate).toBe(false);
  });

  it('una arritmia solo se marca con la medición EN MARCHA', () => {
    // M0 (en espera) y M4 (resultado cerrado) no admiten eventos de señal: un
    // "ARRITMIA" ahí no significaría nada. M1/M2 sí, porque ya se está midiendo.
    for (const phase of ['M0_IDLE', 'M4_RESULT'] as const) {
      expect(decideHaptic(ctx({ phase }), 'arrhythmia').vibrate, `sonó en ${phase}`).toBe(false);
    }
    for (const phase of ['M1_PLACING', 'M2_STABILIZING', 'M3_MEASURING'] as const) {
      expect(decideHaptic(ctx({ phase }), 'arrhythmia').vibrate, `NO sonó en ${phase}`).toBe(true);
    }
  });

  it('nunca vibra si el usuario lo desactivó, sea cual sea la firma', () => {
    for (const sig of ALL) {
      const d = decideHaptic(ctx({ enabled: false }), sig);
      expect(d.vibrate, `${sig} vibró con la háptica desactivada`).toBe(false);
      expect(d.reason).toContain('desactivada');
    }
  });
});

describe('decideHaptic — coherencia entre lo que se ve y lo que se siente', () => {
  it('reduced-motion silencia lo repetitivo pero conserva el "hecho"', () => {
    const rm = { reducedMotion: true };
    // Se apaga lo que se repite 60 s.
    expect(decideHaptic(ctx(rm), 'arrhythmia').vibrate).toBe(false);
    expect(decideHaptic(ctx(rm), 'degraded').vibrate).toBe(false);
    // Sobrevive la confirmación: quien pide menos movimiento no pide no saber.
    expect(decideHaptic(ctx(rm), 'commit').vibrate).toBe(true);
    expect(decideHaptic(ctx(rm), 'tap').vibrate).toBe(true);
    expect(decideHaptic(ctx(rm), 'error').vibrate).toBe(true);
  });

  it('toda decisión explica su motivo', () => {
    for (const sig of ALL) {
      for (const phase of ['M0_IDLE', 'M3_MEASURING', 'M4_RESULT'] as const) {
        expect(decideHaptic(ctx({ phase }), sig).reason.length, sig).toBeGreaterThan(0);
      }
    }
  });

  it('el patrón emitido coincide con el del vocabulario', () => {
    const d = decideHaptic(ctx(), 'commit');
    expect(d.pattern).toEqual([...HAPTIC.commit.pattern]);
  });

  it('no emite un patrón vacío cuando dice que vibra', () => {
    for (const sig of ALL) {
      const d = decideHaptic(ctx(), sig);
      if (d.vibrate) expect(d.pattern.length, sig).toBeGreaterThan(0);
    }
  });
});

describe('decideBeatHaptic — el latido real es la única puerta', () => {
  it('suena solo en M3: antes la pantalla guía, el dedo no marca', () => {
    for (const phase of ['M0_IDLE', 'M1_PLACING', 'M2_STABILIZING', 'M4_RESULT'] as const) {
      expect(decideBeatHaptic(ctx({ phase })).vibrate, `sonó en ${phase}`).toBe(false);
    }
  });

  it('NO suena sin un latido real: esta es la frontera con la lectura falsa', () => {
    // El test más importante del módulo. Si el pulso se emitiera sin que el
    // pipeline hubiera detectado un pico, la app estaría inventando latidos
    // hápticos: exactamente lo que prohíbe la política del proyecto.
    const d = decideBeatHaptic(ctx({ hasRealBeat: false }));
    expect(d.vibrate).toBe(false);
    expect(d.reason).toContain('sin latido real');
  });

  it('NO suena con señal pobre: el dedo no valida una lectura que no vale', () => {
    expect(decideBeatHaptic(ctx({ sqi: 59 })).vibrate).toBe(false);
    expect(decideBeatHaptic(ctx({ sqi: 60 })).vibrate).toBe(true);
  });

  it('el pulso es el mismo de `tap`: una sola forma de latido', () => {
    expect(decideBeatHaptic(ctx()).pattern).toEqual([HAPTIC.tap.pattern[0]]);
  });

  it('respeta reduced-motion y el interruptor del usuario', () => {
    expect(decideBeatHaptic(ctx({ reducedMotion: true })).vibrate).toBe(false);
    expect(decideBeatHaptic(ctx({ enabled: false })).vibrate).toBe(false);
  });
});

describe('beatsPerPulse — límite de carga cognitiva', () => {
  it('pulsa en cada latido mientras la frecuencia es baja', () => {
    expect(beatsPerPulse(60)).toBe(1);
    expect(beatsPerPulse(100)).toBe(1);
  });

  it('espacia los pulsos cuando la frecuencia sube demasiado', () => {
    // 180 lpm = 3 Hz, por encima del tope de 2.2 Hz → 1 pulso cada 2 latidos.
    expect(beatsPerPulse(180)).toBe(2);
  });

  it('el resultado NUNCA deja pasar la frecuencia por encima del tope', () => {
    for (let bpm = 30; bpm <= 240; bpm += 5) {
      const n = beatsPerPulse(bpm);
      const effectiveHz = bpm / 60 / n;
      expect(
        effectiveHz,
        `a ${bpm} lpm con 1 pulso cada ${n} quedan ${effectiveHz.toFixed(2)} Hz`,
      ).toBeLessThanOrEqual(MAX_RHYTHMIC_HZ + 1e-9);
    }
  });

  it('tolera entradas inválidas sin romperse', () => {
    for (const bad of [0, -30, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(beatsPerPulse(bad), String(bad)).toBe(1);
    }
  });

describe('ATAQUE — casos que un test ingenuo dejaría pasar', () => {
  it('A1: el pulso por latido no depende del modo (dedo ni gym facial)', () => {
    // M3 existe en ambos modos. Si la política mirara `measurementMode`, el
    // pulso se rompería en uno de los dos y no se vería sin probar ambos.
    for (const mode of ['finger', 'gym'] as const) {
      const d = decideBeatHaptic({ ...ctx(), mode } as HapticContext);
      expect(d.vibrate, `no vibró en modo ${mode}`).toBe(true);
    }
  });

  it('A2: el umbral de SQI usa el valor real, no el redondeado', () => {
    // Math.round(59.6) es 60. Si alguien comparara contra el SQI redondeado,
    // una señal de 59.6 —que la pantalla mostraría como 60— pasaría el filtro.
    expect(decideBeatHaptic(ctx({ sqi: 59.6 })).vibrate).toBe(false);
    expect(decideBeatHaptic(ctx({ sqi: 60.0 })).vibrate).toBe(true);
  });

  it('A3: un SQI NaN NO abre la puerta (NaN < 60 es false en JS)', () => {
    // Trampa clásica de JS: sin un guard explícito, `if (sqi < MIN) return no()`
    // deja pasar NaN porque toda comparación con NaN es falsa. Un SQI
    // inválido debe tratarse como "no hay señal", nunca como "señal buena".
    expect(decideBeatHaptic(ctx({ sqi: Number.NaN })).vibrate).toBe(false);
  });

  it('A4: SQI negativo o absurdo no vibra', () => {
    for (const sqi of [-1, -100, 1e9]) {
      expect(decideBeatHaptic(ctx({ sqi })).vibrate, `sqi=${sqi} vibró`).toBe(false);
    }
  });

  it('A5: la pausa de `commit` sigue separando dos clics', () => {
    // Regresión directa del defecto que encontró el test de ring: con 40 ms
    // los dos pulsos se fundían en uno largo. Este test ata el mínimo para que
    // nadie lo baje "porque suena más seco".
    for (const p of HAPTIC.commit.pattern.filter((_, i) => i % 2 === 1)) {
      expect(p).toBeGreaterThanOrEqual(50);
    }
  });

  it('A6: las cuatro firmas de pipeline callan en reposo, una por una', () => {
    // Enumera las firmas explícitamente en vez de "todas menos las de
    // usuario": así un cambio en los conjuntos no abre un hueco en silencio.
    for (const phase of ['M0_IDLE', 'M4_RESULT'] as const) {
      for (const sig of ['phaseEnter', 'phaseReady', 'arrhythmia', 'degraded'] as const) {
        expect(decideHaptic(ctx({ phase }), sig).vibrate, `${sig} sonó en ${phase}`).toBe(false);
      }
    }
  });

  it('A7: reducedMotion corta el pulso por latido en su propio camino', () => {
    // `decideBeatHaptic` no consulta a `decideHaptic`: son dos rutas
    // independientes, así que reducedMotion debe comprobarse en las dos.
    expect(decideBeatHaptic(ctx({ reducedMotion: true })).vibrate).toBe(false);
  });

  it('A8: beatsPerPulse nunca devuelve 0 ni decimales', () => {
    for (const bpm of [30, 60, 120, 180, 240, 300, 1000]) {
      const n = beatsPerPulse(bpm);
      expect(n, `bpm=${bpm} devolvió ${n}`).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(n), `bpm=${bpm} devolvió un decimal`).toBe(true);
    }
  });

  it('A9: hasRealBeat manda incluso con SQI perfecto', () => {
    // Orden de las guardas: aunque la señal sea excelente, sin un latido real
    // del pipeline no hay pulso. Esta es la frontera con la lectura falsa.
    const d = decideBeatHaptic(ctx({ hasRealBeat: false, sqi: 100 }));
    expect(d.vibrate).toBe(false);
    expect(d.reason).toContain('sin latido real');
  });
});

});
