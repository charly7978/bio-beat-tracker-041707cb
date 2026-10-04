import type { AcquisitionStage } from '@/lib/acquisition/AcquisitionStabilizer';
import type { ContactState } from '@/types/signal';
import type { SemanticRole } from './tokens';

/**
 * MODELO DE FASES — La autoridad única de la jerarquía visual.
 *
 * EL PROBLEMA QUE RESUELVE (D5 + D6). Hasta ahora, "¿qué es lo importante ahora
 * mismo?" estaba repartido en heurísticas de cinco funciones distintas:
 *
 *   - `Index.tsx`      `hideGuide = isMonitoring && quality > 60`
 *   - `drawHeader`     `domBannerCovers`, `isNarrowHeader && !detected`
 *   - `drawAcquisitionOverlay`  `traceRevealed`
 *   - `drawPhaseGuidancePill`   `domCovers`
 *   - `drawMetricsBar`          `phaseReady || rhythm.level === 'danger'`
 *
 * Cada una decide por su cuenta con su propio criterio, y no coinciden: la
 * guía DOM desaparece con SQI > 60 mientras el canvas sigue atenuando las
 * métricas hasta `acquisitionStage === 'READY'`. Resultado: una pantalla sin
 * guía y con las cifras al 42 %, que no le dice nada al usuario.
 *
 * AQUÍ hay una sola respuesta a esa pregunta, y toda la superficie de la app
 * la consume. No es una refactorización estética: es el arreglo.
 *
 * INVARIANTES (verificadas en `phaseModel.test.ts`):
 *   1. Exactamente UN héroe por fase. M3 Expressive: dos héroes es ninguno.
 *   2. `dataEmphasis` solo sube cuando la señal está realmente lista.
 *   3. La fase nunca se deduce de un valor derivado: se deduce del estado de
 *      adquisición que el pipeline ya publica.
 *
 * HONESTIDAD: este módulo no inventa, no estima y no suaviza. Traduce telemetría
 * real a decisiones de presentación. `dataEmphasis` atenúa la visibilidad de un
 * dato que YA existe; nunca fabrica ni reinterpreta uno que falta.
 */

/** Fase de la sesión de medición. Determina el héroe y el énfasis de la pantalla. */
export type MeasurementPhase =
  | 'M0_IDLE'
  | 'M1_PLACING'
  | 'M2_STABILIZING'
  | 'M3_MEASURING'
  | 'M4_RESULT';

/** Tono de la guía. `ok` nunca debe robar jerarquía: es "todo bien", no "mira esto". */
export type GuidanceTone = 'ok' | 'warn' | 'danger';

export interface Guidance {
  main: string;
  sub: string;
  tone: GuidanceTone;
}

export interface PhaseInput {
  /** Hay una sesión de medición en curso. */
  isMonitoring: boolean;
  /** Se está mostrando el resultado de una sesión terminada. */
  isResults: boolean;
  /** Dedo o rostro dentro del encuadre. */
  hasContact: boolean;
  contactState: ContactState;
  /** Fase de adquisición publicada por `AcquisitionStabilizer`. */
  acquisitionStage: AcquisitionStage | undefined;
  /** Estado técnico de adquisición publicado por `resolveAcquisitionStatus`. */
  acquisitionStatus: string | undefined;
  mode: 'finger' | 'gym';
  /** SQI 0–100. */
  sqi: number;
  /** Índice de perfusión AC/DC. */
  pi: number;
  saturationRatio: number;
  underexposureRatio: number;
}

export interface PhaseDescriptor {
  phase: MeasurementPhase;
  /** Nombre corto para telemetría y depuración. */
  label: string;
  /** El único elemento que domina la pantalla en esta fase. */
  hero: 'cta' | 'lens' | 'lensWithProgress' | 'bpm' | 'summary';
  /**
   * Opacidad de los datos vivos: 0 = sin datos, 1 = plenos.
   * Un solo valor, gobernado por la fase, sustituye a los umbrales dispersos.
   */
  dataEmphasis: number;
  accent: SemanticRole;
  /** `null` = silencio visual: no hay nada que el usuario deba mirar aún. */
  guidance: Guidance | null;
  /** Acción principal del pulgar. */
  primaryAction: 'start' | 'stop' | 'review';
  /** Si la guía debe montarse en DOM (para lectores de pantalla). */
  domGuide: boolean;
  motion: 'none' | 'breathe' | 'settle' | 'beat';
  showsProgressRing: boolean;
}


/** Umbrales de la guía. Los mismos criterios que aplica el pipeline. */
const GUIDE = {
  /** Por encima: la yema aplasta el lente y satura el sensor. */
  SATURATION: 0.15,
  /** Por encima: entra poca luz, falta presión o la escena está oscura. */
  UNDEREXPOSURE: 0.35,
  /** Por debajo: la perfusión es demasiado baja para una lectura útil. */
  LOW_PI: 0.005,
  /** Por debajo: el SQI no sostiene una lectura. */
  LOW_SQI: 30,
} as const;

/**
 * Resuelve la guía de colocación a partir de telemetría real.
 *
 * Deliberadamente NO infiere: solo traduce saturación, subexposición,
 * perfusión, SQI y estado de contacto en una instrucción accionable. Es la
 * misma lógica que tenía `resolveFingerGuidance` en el renderer, trasladada
 * aquí para que exista una sola copia: el renderer la consumirá, no la repetirá.
 *
 * Matiz importante: la alerta temprana (saturación 0.15) y el estado oficial
 * (0.75 en `resolveAcquisitionStatus`) usan umbrales distintos a propósito. La
 * guía avisa antes de que el pipeline declare la sesión inválida, pero si la
 * adquisición YA es `VALID` se calla: decir "AFLOJA" mientras todo va bien
 * enseña al usuario a ignorar la guía.
 */
export function resolveGuidance(input: PhaseInput): Guidance | null {
  const { mode, contactState, sqi, pi, acquisitionStatus } = input;

  if (mode === 'gym') {
    if (!input.hasContact) {
      return {
        main: 'COLOCA TU ROSTRO EN EL ÓVALO',
        sub: 'A 30–60 cm · luz frontal suave · sin moverte',
        tone: 'warn',
      };
    }
    if (sqi < GUIDE.LOW_SQI) {
      return {
        main: 'QUIETO · MIRA AL FRENTE',
        sub: 'Mejora la luz frontal para subir SQI',
        tone: 'warn',
      };
    }
    return {
      main: 'ROSTRO BLOQUEADO · RESPIRA NORMAL',
      sub: 'Mantén la posición hasta completar',
      tone: 'ok',
    };
  }

  const isValid = acquisitionStatus === 'VALID';

  if (!isValid && input.saturationRatio > GUIDE.SATURATION) {
    return {
      main: 'AFLOJA LA PRESIÓN',
      sub: 'Dedo cubriendo sin apretar · señal saturada',
      tone: 'danger',
    };
  }
  if (!isValid && input.underexposureRatio > GUIDE.UNDEREXPOSURE) {
    return {
      main: 'PRESIONA UN POCO MÁS',
      sub: 'Cubre todo el lente + flash · sin huecos de luz',
      tone: 'warn',
    };
  }
  if (contactState === 'NO_CONTACT') {
    return {
      main: 'CUBRE EL LENTE TRASERO CON LA YEMA',
      sub: 'Sin presionar · tapa también el flash',
      tone: 'warn',
    };
  }
  if (contactState === 'UNSTABLE_CONTACT' || sqi < GUIDE.LOW_SQI) {
    if (pi > 0 && pi < GUIDE.LOW_PI) {
      return {
        main: 'AJUSTA SIN MOVERTE',
        sub: 'Perfusión baja · calienta la yema',
        tone: 'warn',
      };
    }
    return {
      main: 'QUIETO · NO MIRES EL FLASH',
      sub: 'Apoya el brazo · respira suave',
      tone: 'warn',
    };
  }
  return {
    main: 'PERFUSIÓN ÓPTIMA · NO TE MUEVAS',
    sub: 'Lectura en curso · mantén la posición',
    tone: 'ok',
  };
}

/** Instrucción previa a la sesión: qué hacer, en una sola línea. */
const IDLE_GUIDANCE: Guidance = {
  main: '1 Cubre el lente · 2 Sin presionar · 3 Quieto',
  sub: 'Apoya el brazo y respira suave',
  tone: 'warn',
};

/**
 * Deriva la fase y su descriptor de presentación.
 *
 * El orden de las condiciones NO es arbitrario: va de lo más dominante a lo
 * menos. `isResults` gana porque un resultado ya calculado es el último estado
 * de la sesión y nada debe competir con él. `!isMonitoring` va segundo porque
 * sin sesión activa no hay nada que medir. Solo después se mira el contacto.
 */
export function derivePhase(input: PhaseInput): PhaseDescriptor {
  const guidance = resolveGuidance(input);
  const isGym = input.mode === 'gym';

  // ── M4: resultado. El resumen manda; el resto se apaga. ──
  if (input.isResults) {
    return {
      phase: 'M4_RESULT',
      label: 'resultado',
      hero: 'summary',
      dataEmphasis: 1,
      accent: 'vitalsHR',
      guidance: null,
      primaryAction: 'review',
      domGuide: false,
      motion: 'settle',
      showsProgressRing: false,
    };
  }

  // ── M0: en espera. El héroe es la acción, no la lectura. ──
  if (!input.isMonitoring) {
    return {
      phase: 'M0_IDLE',
      label: 'en espera',
      hero: 'cta',
      dataEmphasis: 0,
      accent: isGym ? 'alarmMedium' : 'vitalsHR',
      guidance: IDLE_GUIDANCE,
      primaryAction: 'start',
      // Antes de empezar la guía es lo único que hay que leer: sí va a DOM.
      domGuide: true,
      motion: 'breathe',
      showsProgressRing: false,
    };
  }

  // ── M1: no hay nada en el encuadre. El héroe es la lente. ──
  if (!input.hasContact) {
    return {
      phase: 'M1_PLACING',
      label: isGym ? 'colocar rostro' : 'colocar dedo',
      hero: 'lens',
      dataEmphasis: 0,
      accent: guidance?.tone === 'danger' ? 'alarmHigh' : 'alarmMedium',
      guidance,
      primaryAction: 'stop',
      // La guía DOM es el único texto de la pantalla: debe leerse con lector.
      domGuide: true,
      motion: 'breathe',
      showsProgressRing: true,
    };
  }

  // ── M2: hay contacto pero la adquisición no ha llegado a READY. ──
  // `dataEmphasis` 0.42 y NO 1: las cifras existen pero todavía no significan
  // nada. Enseñar un número a plena opacidad antes de que la señal se estabilice
  // es exactamente la "lectura falsa" que la política del proyecto prohíbe.
  if (input.acquisitionStage !== 'READY') {
    return {
      phase: 'M2_STABILIZING',
      label: 'estabilizando',
      hero: 'lensWithProgress',
      dataEmphasis: 0.42,
      accent: guidance?.tone === 'ok' ? 'vitalsHR' : 'alarmMedium',
      guidance,
      primaryAction: 'stop',
      // El progreso va en el canvas; la guía también, para no duplicar voz.
      domGuide: false,
      motion: 'breathe',
      showsProgressRing: true,
    };
  }

  // ── M3: midiendo. El héroe es el número. ──
  // La guía solo sobrevive si hay algo real que corregir: un "todo bien" en
  // plena lectura es ruido que le roba la pantalla al dato principal.
  const actionable = guidance && guidance.tone !== 'ok';
  return {
    phase: 'M3_MEASURING',
    label: 'midiendo',
    hero: 'bpm',
    dataEmphasis: 1,
    accent: actionable
      ? guidance.tone === 'danger'
        ? 'alarmHigh'
        : 'alarmMedium'
      : 'vitalsHR',
    guidance: actionable ? guidance : null,
    primaryAction: 'stop',
    domGuide: Boolean(actionable),
    motion: 'beat',
    showsProgressRing: true,
  };
}

