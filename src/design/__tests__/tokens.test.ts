import { describe, expect, it } from 'vitest';
import {
  BREAKPOINT,
  COLOR,
  FONT,
  MOTION,
  RADIUS,
  SPACE,
  TOUCH,
  TYPE,
  TYPE_FLOOR_PX,
  Z,
  type SemanticRole,
} from '../tokens';
import { contrastRatio, hexToOklch, isInGamut, rgbToHex } from '../color';

const ROLES = Object.keys(COLOR) as SemanticRole[];

/** Roles que se muestran como texto sobre `bg`. */
const TEXT_ROLES: SemanticRole[] = ['textPrimary', 'textSecondary', 'textDim'];
/**
 * Roles que dibujan líneas o formas con significado (no decorativas), sujetos
 * a WCAG 1.4.11 (3:1). `border` NO está aquí a propósito: es un separador
 * decorativo entre paneles, exento del criterio. El borde de un control
 * interactivo es `borderStrong`, que sí aparece.
 */
const NON_TEXT_ROLES: SemanticRole[] = [
  'signalTrace',
  'vitalsHR',
  'signalArrhythmia',
  'alarmHigh',
  'vitalsSpO2',
  'alarmLow',
  'vitalsBP',
  'vitalsHRV',
  'alarmMedium',
  'borderStrong',
  'focus',
];

describe('tokens — color', () => {
  it('define un token para cada rol, sin huecos', () => {
    for (const role of ROLES) {
      expect(COLOR[role]).toBeDefined();
      expect(COLOR[role].hex).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('ningún color queda fuera del gamut sRGB (un token recortado miente sobre su L)', () => {
    for (const role of ROLES) {
      expect(
        isInGamut(COLOR[role].oklch),
        `${role} (${COLOR[role].hex}) está fuera de gamut`,
      ).toBe(true);
    }
  });

  it('el hex y el rgb de cada token son coherentes entre sí', () => {
    for (const role of ROLES) {
      const [r, g, b] = COLOR[role].rgb;
      expect(rgbToHex({ r, g, b })).toBe(COLOR[role].hex);
    }
  });

  it('el hex coincide con el que se deriva de sus coordenadas oklch', () => {
    for (const role of ROLES) {
      // Puente round-trip: si hex y oklch se desincronizaran, esto lo detecta.
      // Tolerancia 0.005: en colores muy oscuros un solo paso de 8 bits mueve
      // bastante la L, así que exigir 0.0005 daría falsos positivos.
      const back = hexToOklch(COLOR[role].hex);
      expect(back.l, `${role} L desincronizada`).toBeCloseTo(COLOR[role].oklch.l, 2);
      expect(back.c, `${role} C desincronizada`).toBeCloseTo(COLOR[role].oklch.c, 2);
    }
  });

  it('la cadena css es oklch() válido con los tres componentes', () => {
    for (const role of ROLES) {
      expect(COLOR[role].css).toMatch(/^oklch\(-?[\d.]+ [\d.]+ -?[\d.]+\)$/);
    }
  });
});

describe('tokens — accesibilidad WCAG sobre el fondo real', () => {
  it('el fondo es negro puro: la instrumentación no emite luz de fondo', () => {
    expect(COLOR.bg.hex).toBe('#000000');
  });

  it('todo rol de texto alcanza el mínimo AA de 4.5:1 sobre bg', () => {
    for (const role of TEXT_ROLES) {
      const ratio = contrastRatio(COLOR[role].hex, COLOR.bg.hex);
      expect(ratio, `${role} solo alcanza ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('todo rol no textual alcanza 3:1 sobre bg (WCAG 1.4.11)', () => {
    for (const role of NON_TEXT_ROLES) {
      const ratio = contrastRatio(COLOR[role].hex, COLOR.bg.hex);
      expect(ratio, `${role} solo alcanza ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
    }
  });

  it('el texto principal alcanza contraste casi máximo', () => {
    expect(contrastRatio(COLOR.textPrimary.hex, COLOR.bg.hex)).toBeGreaterThanOrEqual(18);
  });

  it('CORRIGE D1: el gris de etiqueta antiguo fallaba AA y el token nuevo cumple', () => {
    // El renderer usaba #64748b para etiquetas de 7–9 px. Medido, da ~3.9:1.
    expect(contrastRatio('#64748b', '#000000')).toBeLessThan(4.5);
    // El token que lo sustituye sí cumple. El test documenta la corrección.
    expect(contrastRatio(COLOR.textDim.hex, COLOR.bg.hex)).toBeGreaterThanOrEqual(4.5);
  });

  it('el texto apagado sigue visible pero jerárquicamente por debajo', () => {
    const primary = contrastRatio(COLOR.textPrimary.hex, COLOR.bg.hex);
    const secondary = contrastRatio(COLOR.textSecondary.hex, COLOR.bg.hex);
    const dim = contrastRatio(COLOR.textDim.hex, COLOR.bg.hex);
    expect(primary).toBeGreaterThan(secondary);
    expect(secondary).toBeGreaterThan(dim);
  });
});

describe('tokens — antiduplicación estructural', () => {
  it('los roles que comparten color son la MISMA instancia, no dos copias', () => {
    // Esto es lo que hace imposible la deriva: son referencias al mismo objeto.
    expect(COLOR.vitalsHR).toBe(COLOR.signalTrace);
    expect(COLOR.vitalsBP).toBe(COLOR.alarmMedium);
    expect(COLOR.vitalsSpO2).toBe(COLOR.alarmLow);
    expect(COLOR.alarmHigh).toBe(COLOR.signalArrhythmia);
  });

  it('las igualdades por convención clínica siguen vigentes', () => {
    // IEC 60601-1-8 + Philips IntelliVue / GE CARESCAPE. Si alguien divide
    // estos roles, este test obliga a documentar el cambio de estándar.
    expect(COLOR.vitalsHR.hex).toBe(COLOR.signalTrace.hex);
    expect(COLOR.vitalsBP.hex).toBe(COLOR.alarmMedium.hex);
    expect(COLOR.vitalsSpO2.hex).toBe(COLOR.alarmLow.hex);
  });

  it('los tres colores de alarma de IEC se distinguen entre sí', () => {
    const hues = [COLOR.alarmHigh, COLOR.alarmMedium, COLOR.alarmLow].map((t) => t.oklch.h);
    // Separación angular suficiente para no confundirse a distancia de brazo.
    for (let i = 0; i < hues.length; i++) {
      for (let j = i + 1; j < hues.length; j++) {
        const d = Math.abs(hues[i] - hues[j]);
        expect(Math.min(d, 360 - d)).toBeGreaterThan(20);
      }
    }
  });
});

describe('tokens — tipografía', () => {
  it('el piso duro es de 11 px', () => {
    expect(TYPE_FLOOR_PX).toBe(11);
  });

  it('ningún tamaño de la escala baja del piso', () => {
    for (const [name, size] of Object.entries(TYPE)) {
      expect(size, `${name} = ${size}px está bajo el piso`).toBeGreaterThanOrEqual(TYPE_FLOOR_PX);
    }
  });

  it('la escala es estrictamente creciente: jerarquía sin ambigüedad', () => {
    const ordered = [
      TYPE.MICRO,
      TYPE.LABEL,
      TYPE.BODY,
      TYPE.TITLE,
      TYPE.METRIC_SM,
      TYPE.METRIC,
      TYPE.HERO_MID,
      TYPE.HERO_MAX,
    ];
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i]).toBeGreaterThan(ordered[i - 1]);
    }
  });

  it('elimina D2: los tamaños sub-11 px que existían ya no son tokens', () => {
    // Ninguno de estos tamaños puede existir en el sistema sin violar el piso.
    for (const legacy of [7, 7.5, 8, 8.5, 9, 10]) {
      expect(legacy).toBeLessThan(TYPE_FLOOR_PX);
    }
    expect(Object.values(TYPE).every((v) => v >= 11)).toBe(true);
  });

  it('la cifra héroe domina con claridad a la métrica secundaria', () => {
    // Criterio de jerarquía: el héroe no puede apenas "resaltar" sobre el
    // secundario, o la pantalla deja de tener un punto de apoyo.
    expect(TYPE.HERO_MAX).toBeGreaterThan(TYPE.METRIC * 1.8);
  });

  it('cada familia tipográfica termina en un fallback de sistema', () => {
    // Sin red la app no puede quedarse sin fuente (D14): todo stack acaba en
    // una familia genética disponible en el dispositivo.
    for (const [name, stack] of Object.entries(FONT)) {
      expect(stack, `${name} sin fallback`).toMatch(/sans-serif|monospace/);
    }
  });
});

describe('tokens — ergonomía y movimiento', () => {
  it('supera el mínimo de target size de WCAG 2.5.8', () => {
    expect(TOUCH.MIN).toBeGreaterThanOrEqual(24);
  });

  it('el objetivo primario del pulgar supera el mínimo cómodo', () => {
    expect(TOUCH.THUMB_PRIMARY_H).toBeGreaterThanOrEqual(TOUCH.COMFORTABLE);
  });

  it('todas las duraciones de movimiento están en un rango usable', () => {
    for (const [name, ms] of Object.entries(MOTION.DURATION)) {
      expect(ms, `${name} = ${ms}ms`).toBeGreaterThanOrEqual(60);
      expect(ms, `${name} = ${ms}ms`).toBeLessThanOrEqual(1000);
    }
  });

  it('la transición de fase es más lenta que un simple feedback', () => {
    expect(MOTION.DURATION.phase).toBeGreaterThan(MOTION.DURATION.fast);
    expect(MOTION.DURATION.settle).toBeGreaterThan(MOTION.DURATION.phase);
  });

  it('cada curva de animación es una función de interpolación válida', () => {
    for (const [name, easing] of Object.entries(MOTION.EASING)) {
      expect(easing, `${name} inválida`).toMatch(/^cubic-bezier\([-\d., ]+\)$/);
    }
  });
});

describe('tokens — layout', () => {
  it('el espaciado es múltiplo de 4 px (alinea con la grilla ECG)', () => {
    for (const [name, v] of Object.entries(SPACE)) {
      expect(v % 4, `${name} = ${v} no es múltiplo de 4`).toBe(0);
    }
  });

  it('el modo compacto se activa por encima del mínimo soportado', () => {
    // 320 es el piso absoluto y 380 activa el compacto. Si se invirtieran, el
    // layout compacto nunca se activaría en el móvil más estrecho.
    expect(BREAKPOINT.MIN).toBe(320);
    expect(BREAKPOINT.NARROW).toBeGreaterThan(BREAKPOINT.MIN);
  });

  it('los breakpoints son redondos y ordenables', () => {
    expect(BREAKPOINT.NARROW % 20).toBe(0);
    expect(BREAKPOINT.SHORT_VIEWPORT).toBeGreaterThan(BREAKPOINT.NARROW);
  });

  it('el apilado de capas es estrictamente creciente', () => {
    const order: Array<[string, number]> = [
      ['lens', Z.lens],
      ['grid', Z.grid],
      ['trace', Z.trace],
      ['overlay', Z.overlay],
      ['chrome', Z.chrome],
      ['deck', Z.deck],
      ['banner', Z.banner],
      ['modal', Z.modal],
      ['toast', Z.toast],
      ['boot', Z.boot],
    ];
    for (let i = 1; i < order.length; i++) {
      expect(order[i][1], `${order[i][0]} debe ir sobre ${order[i - 1][0]}`).toBeGreaterThan(
        order[i - 1][1],
      );
    }
  });

  it('el banner de adquisición queda por encima del deck del pulgar', () => {
    // El banner informa de un problema de captura que requiere actuar: no puede
    // quedar tapado por los botones.
    expect(Z.banner).toBeGreaterThan(Z.deck);
  });

  it('los radios de esquina son coherentes y no negativos', () => {
    for (const v of Object.values(RADIUS)) {
      expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(RADIUS.pill).toBeGreaterThan(RADIUS.xl);
  });
});
describe('tokens — continuidad visual con la paleta heredada', () => {
  // Igualdad ESTRICTA: los colores clínicos se declaran con `fromHex`, así que
  // su hex ES el heredado y no hay redondeo de por medio. Si alguno cambiara,
  // este test lo delata al instante.
  it('conserva el verde fósforo del trazo ECG', () => {
    // #00FF41 es el carácter más reconocible del producto: sin él la app deja
    // de "parecer" un monitor cardíaco.
    expect(COLOR.signalTrace.hex).toBe('#00ff41');
  });

  it('conserva el rojo de arritmia', () => {
    expect(COLOR.signalArrhythmia.hex).toBe('#ff3333');
  });

  it('conserva el ámbar de presión arterial', () => {
    expect(COLOR.vitalsBP.hex).toBe('#fde047');
  });

  it('conserva el cian de SpO₂', () => {
    expect(COLOR.vitalsSpO2.hex).toBe('#67e8f9');
  });

  it('conserva el violeta de HRV del renderer (ahora token vitalsHRV)', () => {
    // #a78bfa era CLINICAL_PALETTE.TEXT_VIOLET en el canvas 2D/3D: el Poincaré y
    // las etiquetas de HRV lo llevaban como literal. Se nombra, no se inventa.
    expect(COLOR.vitalsHRV.hex).toBe('#a78bfa');
  });
});
