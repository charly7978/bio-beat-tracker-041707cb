import React, { useRef, useEffect, forwardRef, useImperativeHandle } from "react";
import { createLogger } from "@/utils/logger";
// `clamp` ya no se importa aquí: su último consumidor era el PID de piel eliminado.
import { Camera } from '@capacitor/camera';
import { isNative } from "@/lib/device/platform";
import {
  createExposureGovernorState,
  decideExposure,
  type ExposureCapability,
} from '@/lib/optics/exposureGovernor';
import { resolveGymGuide, type GymPreviewStatus } from '@/lib/gym/gymGuide';
import { resolveFrontPreviewGeometry } from '@/lib/gym/frontPreview';
import type {
  FrontFeedbackSnapshot,
  FrontPulseTarget,
} from '@/hooks/useFrontPreviewFeedback';

const log = createLogger("CameraView");

export interface CameraViewHandle {
  getVideoElement: () => HTMLVideoElement | null;
  getDiagnostics: () => Record<string, unknown>;
  /**
   * Optimiza ACTIVAMENTE el hardware para el dedo ya colocado: bloquea foco
   * cercano y balance de blancos (anti-deriva), y arranca el LAZO DE
   * EXPOSICIÓN con el objetivo que fija el modelo óptico de contacto.
   *
   * ANTES ERA UN AJUSTE ÚNICO. Ahora es el primer objetivo de un lazo que
   * sigue vivo: la exposición se sigue corrigiendo mientras mides, porque el
   * auto-exposición de la cámara sigue persiguiendo su gris medio mientras
   * el dedo tapa el lente. Ese era el agujero: la app fijaba la exposición
   * una vez y después se olvidaba.
   */
  optimizeForFinger: (redLevel: number) => void;

  /**
   * Aplica una compensación de exposición. **ÚNICO punto del repo que llama a
   * `applyConstraints` con `exposureCompensation`**: el gobernador decide, la
   * cámara aplica. La separación existe porque `applyConstraints` devuelve
   * Promise y la decisión se evalúa a 30-60 fps — encadenar promesas por
   * fotograma acumularía microtareas sin límite.
   *
   * Devuelve `false` si la plataforma no lo soporta. Quien llama debe
   * tratarlo como "sin control de exposición", nunca como un error.
   */
  applyExposureCompensation: (compensation: number) => Promise<boolean>;

  /**
   * Capacidad real de exposición de este dispositivo. Se LEE en runtime
   * porque el soporte varía por teléfono y navegador: asumirlo sería mentir
   * en cuanto fallara.
   */
  readExposureCapability: () => ExposureCapability;

  /**
   * Avanza el lazo de exposición con la reflectancia medida en este
   * fotograma. Lo invoca el pipeline, no un temporizador.
   */
  runExposureLoop: (measuredDc: number, nowMs: number) => void;

  /**
   * Estado del lazo para leer en `chrome://inspect`. `changes` es la cifra
   * que hay que vigilar: si crece sin parar con el dedo quieto, el lazo
   * está oscilando.
   */
  getExposureDiagnostics: () => {
    active: boolean;
    target: number;
    measured: number;
    current: number;
    reason: string;
    changes: number;
    integral: number;
  };

  /**
   * Fija el objetivo de reflectancia del lazo. Lo llama el modelo óptico de
   * contacto, que lo aprende durante la sesión: el óptimo depende de la piel
   * y del dedo, así que no puede ser una constante.
   */
  setExposureTarget: (dc: number) => void;
}

interface CameraViewProps {
  onStreamReady?: (stream: MediaStream) => void;
  isMonitoring: boolean;
  measurementMode?: 'finger' | 'gym';
  faceDetected?: boolean;
  /**
   * Telemetría facial en vivo para la guía de encuadre (modo gym). Todo lo
   * que se muestra sale de aquí: sin datos no hay promesa, solo la guía base.
   */
  gymStatus?: GymPreviewStatus;
  /**
   * Snapshot de baja frecuencia de la retroalimentación frontal (del hook
   * `useFrontPreviewFeedback`): BPM mostrado, chip de latencia, ciclo de vida
   * y contador de latidos. La animación por frame NO viaja por aquí (es
   * imperativa); esto es solo lo que se pinta a baja frecuencia.
   */
  frontFeedback?: FrontFeedbackSnapshot;
  /**
   * Registra los elementos DOM que el hook anima por frame de forma imperativa
   * (escala del óvalo, resplandor y anillo de latido sobre transform/opacity).
   */
  registerPulseTarget?: (t: FrontPulseTarget) => void;
  /**
   * Oculta la guía DOM cuando la señal ya es estable (M3 lista): la guía se
   * retira y el héroe pasa a ser el número de pulso (un solo héroe).
   */
  hideGuide?: boolean;
  /**
   * Se invoca cuando la adquisición se interrumpe por pérdida de visibilidad
   * (pestaña oculta) o descarga de la página: las pistas ya fueron liberadas.
   * El propietario debe resetear buffers/lecturas y no guardar la sesión.
   */
  onInterrupted?: () => void;
}

/** Tiempo máximo de espera a que el <video> presente el primer frame. */
const WAIT_FOR_VIDEO_TIMEOUT_MS = 8000;

type TorchCapableConstraint = MediaTrackConstraintSet & { torch?: boolean };
type AdvancedConstraint = MediaTrackConstraintSet & {
  torch?: boolean;
  exposureMode?: string;
  exposureCompensation?: number;
  exposureTime?: number;
  whiteBalanceMode?: string;
  iso?: number;
  focusMode?: string;
  focusDistance?: number;
  frameRate?: number;
};
type ExtendedCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  exposureMode?: string[];
  exposureCompensation?: { min?: number; max?: number };
  exposureTime?: { min?: number; max?: number };
  whiteBalanceMode?: string[];
  iso?: { min?: number; max?: number };
  focusMode?: string[];
  focusDistance?: { min?: number; max?: number };
  frameRate?: { min?: number; max?: number };
};
type ExtendedSettings = MediaTrackSettings & {
  torch?: boolean;
  exposureMode?: string;
  whiteBalanceMode?: string;
  focusMode?: string;
  iso?: number;
  exposureCompensation?: number;
  exposureTime?: number;
};

/**
 * PID de piel ELIMINADO a propósito (estaba en las líneas 99-126 de este
 * archivo).
 *
 * Existía `computeSkinGuidePID`, con Kp/Ki/Kd y anti-windup, y NUNCA se
 * ejecutaba: `optimizeForFinger` lo leía una sola vez al entrar en
 * STABLE_CONTACT. Era código muerto que además mentía sobre su estado.
 *
 * Lo sustituye `src/lib/optics/exposureGovernor.ts`, que es el mismo PID con
 * tres correcciones que el original necesitaba:
 *   1. Anti-windup por SATURACIÓN: el original acumulaba la integral
 *      aunque la salida estuviera clavada en un tope.
 *   2. Tope de frecuencia: `applyConstraints` es una Promise y el sensor
 *      tarda en responder.
 *   3. Degradación honesta cuando la plataforma no soporta
 *      `exposureCompensation`.
 *
 * Se borra en vez de dejarse commented-out porque el usuario lo pidió
 * explícitamente y porque dos copias de la misma decisión de control
 * acabarían divergiendo.
 */

async function requestCameraPermission(): Promise<boolean> {
  if (!isNative()) return true;
  try {
    const result = await Camera.requestPermissions({ permissions: ['camera'] });
    const granted = result.camera === 'granted';
    if (!granted) log.warn("Permiso de cámara denegado por el usuario en diálogo nativo");
    return granted;
  } catch (err) {
    log.error("Error al solicitar permiso nativo de cámara", err);
    return false;
  }
}

type CameraErrorType =
  | 'permission_denied'
  | 'not_found'
  | 'not_readable'
  | 'overconstrained'
  | 'abort'
  | 'timeout'
  | 'interrupted'
  | 'unknown';

function classifyCameraError(err: unknown): CameraErrorType {
  if (err instanceof DOMException || (err as Error)?.name) {
    const name = (err as DOMException).name;
    if (name === 'NotAllowedError') return 'permission_denied';
    if (name === 'NotFoundError') return 'not_found';
    if (name === 'NotReadableError') return 'not_readable';
    if (name === 'OverconstrainedError') return 'overconstrained';
    if (name === 'AbortError') return 'abort';
    if (name === 'VideoTimeoutError') return 'timeout';
  }
  return 'unknown';
}

function isConstraintSupported(name: string): boolean {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getSupportedConstraints) return true;
  const supported = navigator.mediaDevices.getSupportedConstraints();
  return Boolean(supported[name as keyof MediaTrackSupportedConstraints]);
}

async function stabilizeTrack(track: MediaStreamTrack, isGym = false): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  const constraints: AdvancedConstraint[] = [];

  if (caps.frameRate && isConstraintSupported('frameRate')) {
    const maxFps = caps.frameRate.max ?? 30;
    // Frontal rPPG: mínimo 24 fps para resolución temporal del pulso
    // (Nyquist de 4 Hz exige >8 fps; 24+ da jitter bajo y POS estable).
    const targetFps = isGym ? Math.min(30, Math.max(24, maxFps)) : Math.min(30, maxFps);
    constraints.push({ frameRate: targetFps });
  }

  // Exposición en gym (frontal): la literatura rPPG manda FIJARLA para que el
  // AE no module la señal (Wang 2017: la normalización temporal cancela DC,
  // pero un AE cazando luz mete escalones que ni POS filtra del todo).
  // Best-effort honesto: 'manual' congela el tiempo vigente (sin tocar
  // exposureTime: fijar un valor a ciegas quemaría u oscurecería la escena).
  // La mayoría de móviles no expone 'manual' → se mantiene continuous y la
  // compensación queda en software (baselines + POS por ventana). Se registra
  // el resultado: nunca se promete un lock que no existe.
  if (isGym && caps.exposureMode?.includes("manual") && isConstraintSupported('exposureMode')) {
    constraints.push({ exposureMode: "manual" });
  } else if (caps.exposureMode?.includes("continuous") && isConstraintSupported('exposureMode')) {
    // Exposición y WB en CONTINUO: el AE/AWB deben ADAPTARSE dinámicamente a la iluminación
    constraints.push({ exposureMode: "continuous" });
  }

  // Balance de blancos frontal (CIFA-v2/POS): CHROM y POS viven del tono
  // cromático; un AWB cazando temperatura mete deriva en Cb/Cr que contamina
  // la elipse de piel y la proyección POS. Se intenta 'manual' (congela el WB
  // vigente, sin fijar kelvin a ciegas) y solo si no existe se cae a
  // 'continuous'. Best-effort honesto con fallback registrado.
  const wbModes = caps.whiteBalanceMode ?? [];
  const wbSupported = isConstraintSupported('whiteBalanceMode');
  const wbManual: AdvancedConstraint = { whiteBalanceMode: "manual" };
  const wbContinuous: AdvancedConstraint = { whiteBalanceMode: "continuous" };
  // @ts-expect-error wbModes.includes type issue
  if (wbSupported && wbModes.includes("manual") && isGym) {
    constraints.push(wbManual);
  // @ts-expect-error wbModes.includes type issue
  } else if (wbSupported && wbModes.includes("continuous")) {
    constraints.push(wbContinuous);
  }

  // Ancla neutra de exposición en frontal (CIFA/rPPG): con el rostro a
  // distancia fija, el auto-exposure cazando luz mete escalones de DC que ni
  // POS filtra del todo. Fijar compensación 0 no congela la exposición (sigue
  // en continuous donde no hay 'manual'), pero le da un punto de reposo
  // neutro; las derivas lentas las absorben los baselines + la normalización
  // por ventana POS. Best-effort: si la plataforma no lo expone, el software
  // lo compensa igual (se registra, nunca se promete).
  if (isGym && caps.exposureCompensation && isConstraintSupported('exposureCompensation')) {
    constraints.push({ exposureCompensation: 0 });
  }

  // Foco:
  // En modo finger (trasera), el dedo está pegado al lente -> foco manual a mínima distancia (0).
  // En modo gym (frontal), el rostro está a 30-80 cm -> SIEMPRE foco continuo/automático (NUNCA macro 0).
  if (isGym) {
    if (caps.focusMode?.includes("continuous") && isConstraintSupported('focusMode')) {
      constraints.push({ focusMode: "continuous" });
    }
  } else {
    if (caps.focusMode?.includes("manual") && isConstraintSupported('focusMode')) {
      constraints.push({ focusMode: "manual", focusDistance: 0 });
    } else if (caps.focusMode?.includes("continuous") && isConstraintSupported('focusMode')) {
      constraints.push({ focusMode: "continuous" });
    }
  }

  if (constraints.length > 0) {
    try {
      await track.applyConstraints({ advanced: constraints });
      if (isGym) {
        const locked = constraints.some((c) => c.exposureMode === "manual");
        const wbLocked = constraints.some((c) => c.whiteBalanceMode === "manual");
        log.info(`Cámara frontal estabilizada (exposición ${locked ? "FIJA/manual" : "continua/software"}, WB ${wbLocked ? "FIJO/manual" : "continuo"})`);
      }
    } catch (e) {
      log.warn("No se pudieron estabilizar parámetros de cámara", e);
    }
  }
}

async function applyTorchDependentParams(track: MediaStreamTrack, torchOn: boolean): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  const constraints: AdvancedConstraint[] = [];

  if (torchOn) {
    constraints.push({ torch: true });
    if (caps.iso) {
      const minISO = caps.iso.min ?? 50;
      const maxISO = caps.iso.max ?? 400;
      const targetISO = Math.max(minISO, Math.min(maxISO, 140));
      constraints.push({ iso: targetISO });
    }
    if (caps.exposureCompensation) {
      const minExp = caps.exposureCompensation.min ?? -2;
      const maxExp = caps.exposureCompensation.max ?? 2;
      const targetExp = Math.max(minExp, Math.min(maxExp, -0.35));
      constraints.push({ exposureCompensation: targetExp });
    }
  } else {
    if (caps.iso) {
      const minISO = caps.iso.min ?? 50;
      const maxISO = caps.iso.max ?? 800;
      const targetISO = Math.max(minISO, Math.min(maxISO, 400));
      constraints.push({ iso: targetISO });
    }
    if (caps.exposureCompensation) {
      const minExp = caps.exposureCompensation.min ?? -2;
      const maxExp = caps.exposureCompensation.max ?? 2;
      const targetExp = Math.max(minExp, Math.min(maxExp, 0));
      constraints.push({ exposureCompensation: targetExp });
    }
  }

  if (constraints.length > 0) {
    try {
      await track.applyConstraints({ advanced: constraints });
    } catch (e) {
      log.warn("No se pudieron aplicar parámetros post-torch", e);
    }
  }
}


async function getBestEnvironmentCameraDeviceId(): Promise<string | undefined> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return undefined;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoDevices = devices.filter(d => d.kind === 'videoinput');
    if (videoDevices.length <= 1) return undefined;

    const backCameras = videoDevices.filter(d =>
      /back|rear|environment|trasera|posterior|0/i.test(d.label) ||
      (!/front|user|delantera|selfie|1/i.test(d.label) && !/macro|wide/i.test(d.label))
    );
    return backCameras[0]?.deviceId ?? videoDevices[0]?.deviceId;
  } catch {
    return undefined;
  }
}

const CameraView = forwardRef<CameraViewHandle, CameraViewProps>((
  { onStreamReady, isMonitoring, measurementMode = 'finger', faceDetected, gymStatus, frontFeedback, registerPulseTarget, hideGuide = false, onInterrupted },
  ref
) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isStartingRef = useRef(false);
  const torchActiveRef = useRef(false);
  // (ref del PID eliminado — el lazo real usa exposureGovernorRef, más abajo)
  /**
   * Lazo de exposición. El objetivo lo fija el modelo óptico de contacto
   * (`exposureTargetRef`), no un constante: el objetivo óptimo depende de la
   * piel y del dedo, y se aprende durante la sesión.
   */
  const exposureGovernorRef = useRef(createExposureGovernorState());
  /** Objetivo de reflectancia actual. Lo actualiza el motor de contacto. */
  const exposureTargetRef = useRef(0);
  /** Compensación aplicada, para no pedir el mismo cambio dos veces. */
  const exposureAppliedRef = useRef(0);
  /** Evita aplicar cambios mientras la anterior sigue en vuelo. */
  const exposureBusyRef = useRef(false);
  /**
   * Las tres funciones del handle, guardadas en refs para que el lazo pueda
   * llamarlas sin capturar el objeto del handle — que cambiaría en cada
   * render y provocaría dependencias inestables en el pipeline.
   */
  const readExposureCapabilityRef = useRef<() => ExposureCapability>(() => ({
    compensation: false,
    min: 0,
    max: 0,
    step: 0,
    manualMode: false,
    currentCompensation: 0,
  }));
  const applyExposureRef = useRef<(c: number) => Promise<boolean>>(async () => false);
  /** Marcado una sola vez para no llenar el log a 30 fps. */
  const exposureUnsupportedRef = useRef(false);
  /** Último estado del lazo, para el diagnóstico en dispositivo. */
  const exposureDiagRef = useRef<{
    target: number;
    measured: number;
    current: number;
    reason: string;
    changes: number;
  } | null>(null);
  const onStreamReadyRef = useRef(onStreamReady);
  onStreamReadyRef.current = onStreamReady;
  const onInterruptedRef = useRef(onInterrupted);
  onInterruptedRef.current = onInterrupted;
  // Elementos que el hook de retroalimentación anima por frame (imperativo):
  // escala del óvalo, resplandor y anillo de latido sobre transform/opacity.
  const scaleElRef = useRef<HTMLDivElement>(null);
  const glowElRef = useRef<HTMLDivElement>(null);
  const ringElRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    registerPulseTarget?.({
      scaleEl: scaleElRef.current,
      glowEl: glowElRef.current,
      ringEl: ringElRef.current,
    });
  }, [registerPulseTarget, measurementMode]);
  /**
   * Generación de arranque: cada start/stop/desmontaje la incrementa. Los
   * `await` intermedios capturan su generación y abortan si cambió, de modo
   * que dos arranques concurrentes (toggle rápido, remontaje) nunca dejan
   * dos streams vivos ni entregan un stream rancio como listo. O(1).
   */
  const startGenerationRef = useRef(0);

  /**
   * Conecta las refs del lazo con las funciones reales del handle.
   *
   * POR QUÉ NO SE LLAMAN DIRECTAMENTE. `runExposureLoop` vive dentro del
   * objeto del handle, que React recrea en cada render. Si el lazo lo
   * capturara, el pipeline vería una referencia distinta por fotograma y sus
   * dependencias serían inestables. Con refs, el lazo siempre llama a la
   * versión vigente sin depender de cuándo se renderizó.
   */
  useEffect(() => {
    const h = ref as React.MutableRefObject<CameraViewHandle | null> | null;
    const sync = () => {
      const current = h?.current;
      if (!current) return;
      readExposureCapabilityRef.current = current.readExposureCapability;
      applyExposureRef.current = current.applyExposureCompensation;
    };
    sync();
    // `ref` es estable en React, pero se sincroniza también tras cada render
    // para cubrir el caso de que el handle aún no estuviera montado al inicio.
    const id = setInterval(sync, 1000);
    return () => clearInterval(id);
  }, [ref]);

  useImperativeHandle(ref, () => ({
    getVideoElement: () => videoRef.current,
    getDiagnostics: () => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) return { active: false };
      try {
        const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
        const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
        let applied: MediaTrackConstraints | undefined;
        const torchVerified = settings.torch === true;
        try {
          applied = track.getConstraints?.();
        } catch {
          log.debug('getConstraints not available');
          applied = undefined;
        }
        return {
          active: true,
          label: track.label,
          readyState: track.readyState,
          browser: navigator.userAgent,
          userAgent: navigator.userAgent,
          supportedConstraints: Object.keys(navigator.mediaDevices.getSupportedConstraints()),
          capabilities: caps,
          settings: settings,
          appliedConstraints: applied,
          torchSupported: !!caps.torch,
          torchActive: settings.torch === true,
          torchApplyVerified: torchVerified,
          fpsRequested: 30,
          fpsEffective: settings.frameRate || 0,
          resolution: { width: settings.width || 0, height: settings.height || 0 },
          exposureMode: settings.exposureMode,
          whiteBalanceMode: settings.whiteBalanceMode,
          focusMode: settings.focusMode,
        };
      } catch {
        log.warn('Camera diagnostics failed');
        return { active: true, error: "caps_unavailable" };
      }
    },
    /**
     * Capacidad REAL de exposición, leída del track vivo.
     *
     * POR QUÉ SE LEE Y NO SE ASUME. `exposureCompensation` es parte de
     * MediaTrackConstraints, pero su soporte varía por teléfono, por
     * navegador y por WebView. Un `true` fijo sería una mentira que
     * aparecería justo en el dispositivo del usuario, que es donde no se
     * puede depurar a distancia.
     */
    readExposureCapability: (): ExposureCapability => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) {
        return {
          compensation: false,
          min: 0,
          max: 0,
          step: 0,
          manualMode: false,
          currentCompensation: 0,
        };
      }
      try {
        const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
        const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
        const range = caps.exposureCompensation;
        return {
          compensation: Boolean(range && typeof range.max === 'number'),
          min: range?.min ?? 0,
          max: range?.max ?? 0,
          step: 1,
          manualMode: Boolean(caps.exposureMode?.includes('manual')),
          currentCompensation:
            typeof settings.exposureCompensation === 'number' ? settings.exposureCompensation : 0,
        };
      } catch {
        return {
          compensation: false,
          min: 0,
          max: 0,
          step: 0,
          manualMode: false,
          currentCompensation: 0,
        };
      }
    },

    /**
     * Aplica un cambio de compensación de exposición.
     *
     * ESTA ES LA FRONTERA ASÍNCRONA DEL LAZO. Aquí, y solo aquí, se toca el
     * hardware. Tres salvaguardas, todas necesarias:
     *
     *   1. `exposureBusyRef`: si la llamada anterior sigue en vuelo, esta se
     *      descarta. Sin eso, a 30 fps se acumularían promesas pendientes.
     *   2. Se devuelve `false` cuando no hay soporte o la aplicación falla.
     *      Nunca se lanza: quien llama está en el bucle de render y una
     *      excepción ahí tumba la sesión de medición.
     *   3. Se guarda el valor APLICADO, no el pedido, para que la siguiente
     *      decisión parta de la realidad y no de la intención.
     */
    applyExposureCompensation: async (compensation: number): Promise<boolean> => {
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) return false;
      if (exposureBusyRef.current) return false;
      exposureBusyRef.current = true;
      try {
        await track.applyConstraints({
          advanced: [{ exposureCompensation: compensation } as AdvancedConstraint],
        });
        exposureAppliedRef.current = compensation;
        return true;
      } catch (err) {
        // Un rechazo del navegador significa que la plataforma no acepta el
        // control. Se registra y se sigue: el resto del motor funciona igual.
        log.warn(`applyExposureCompensation rechazado: ${String(err)}`);
        return false;
      } finally {
        exposureBusyRef.current = false;
      }
    },

    /**
     * Avanza el lazo de exposición con la medida REAL de este fotograma.
     *
     * Se llama desde el pipeline, no desde un temporizador: la decisión
     * depende de una medida, y un lazo que corre a otro ritmo que la señal
     * está controlling algo que no controla.
     *
     * LA SEPARACIÓN. `decideExposure` es puro y sincrónico: decide aquí, con
     * los números delante. Aplicar el cambio es asíncrono y lo hace
     * `applyExposureCompensation`. Si se metieran las dos cosas juntas, cada
     * fotograma dejaría una promesa pendiente.
     */
    runExposureLoop: (measuredDc: number, nowMs: number): void => {
      if (measurementMode === 'gym') return;
      const target = exposureTargetRef.current;
      if (target <= 0) return;
      if (exposureBusyRef.current) return;

      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) return;
      const cap = readExposureCapabilityRef.current();
      if (!cap.compensation) {
        // Sin control de exposición el lazo no puede hacer nada. Se marca
        // una sola vez para no llenar el log a 30 fps.
        if (!exposureUnsupportedRef.current) {
          exposureUnsupportedRef.current = true;
          log.info('Lazo de exposición inactivo: la plataforma no expone exposureCompensation');
        }
        return;
      }

      const decision = decideExposure(
        exposureGovernorRef.current,
        measuredDc,
        target,
        cap,
        nowMs,
      );
      // El diagnóstico va en el log: si `changes` crece sin parar en el
      // dispositivo, el lazo está oscilando y hay que verlo.
      exposureDiagRef.current = {
        target,
        measured: measuredDc,
        current: cap.currentCompensation,
        reason: decision.reason,
        changes: exposureGovernorRef.current.changes,
      };
      if (decision.delta === 0) return;
      void applyExposureRef.current(decision.nextCompensation);
    },

    /**
     * Diagnóstico del lazo, para leer en `chrome://inspect`. Es lo que
     * permite juzgar en el dispositivo si el lazo converge u oscila — la
     * única forma honesta de evaluarlo sin estar delante.
     */
    getExposureDiagnostics: () => {
      const d = exposureDiagRef.current;
      return {
        // `d !== null` en vez de `Boolean(d)`: TypeScript no estrecha el
        // tipo con Boolean(), y el acceso posterior a `d.reason` fallaría.
        active: d !== null && d.reason !== 'UNSUPPORTED',
        target: d?.target ?? 0,
        measured: d?.measured ?? 0,
        current: d?.current ?? 0,
        reason: d?.reason ?? 'UNSUPPORTED',
        changes: d?.changes ?? 0,
        integral: exposureGovernorRef.current.integral,
      };
    },

    /** Fija el objetivo de reflectancia, aprendido por el modelo de contacto. */
    setExposureTarget: (dc: number) => {
      if (dc > 0) exposureTargetRef.current = dc;
    },

    optimizeForFinger: (redLevel: number) => {
      if (measurementMode === 'gym') return;
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) return;
      void (async () => {
        try {
          // (el PID local se eliminó: el lazo vive en exposureGovernor)
          const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
          const constraints: AdvancedConstraint[] = [];

          // Preservar SIEMPRE el flash si estaba activo o soportado para evitar el bucle de desconexión
          if (torchActiveRef.current || caps.torch) {
            constraints.push({ torch: true });
          }

          if (caps.focusMode?.includes("manual")) {
            const near = typeof caps.focusDistance?.min === "number" ? caps.focusDistance.min : 0;
            constraints.push({ focusMode: "manual", focusDistance: near });
          }
          if (caps.whiteBalanceMode?.includes("manual")) {
            constraints.push({ whiteBalanceMode: "manual" });
          }
          // La exposición NO se ajusta aquí. Este es el punto de ENCENDIDO del
          // lazo: se registra el objetivo que fija el modelo óptico de
          // contacto y el lazo corrige a partir de ahora, fotograma a
          // fotograma.
          //
          // Lo que hace la app antes era fijar la exposición UNA vez contra un
          // objetivo fijo (TARGET=180) y olvidarse. Mientras tanto la cámara
          // sigue con su auto-exposición, que persigue un gris medio: cuando
          // el dedo tapa el lente la escena entera cambia de luminancia y el
          // gris medio se va con ella. De ahí venía la deriva.
          if (caps.exposureMode?.includes("manual") && redLevel > 0) {
            constraints.push({ exposureMode: "manual" });
            // Objetivo inicial: el nominal, o el punto bueno que la sesión ya
            // haya encontrado si lo hay. `targetDcFor` hace esa elección.
            exposureTargetRef.current = exposureTargetRef.current || 132;
            exposureGovernorRef.current.framesSinceChange = 0;
            log.debug(`Lazo de exposición armado, objetivo inicial DC=${exposureTargetRef.current}`);
          }

          if (constraints.length > 0) {
            await track.applyConstraints({ advanced: constraints });
            // Re-verificar el estado real del torch tras re-aplicar: si el
            // hardware lo apagó, el ref debe reflejarlo (nunca asumir).
            try {
              const post = (track.getSettings?.() ?? {}) as ExtendedSettings;
              torchActiveRef.current = post.torch === true;
            } catch {
              log.debug('Torch re-verification unavailable after optimizeForFinger');
            }
            log.info(`Camera optimizada al dedo (red=${redLevel.toFixed(0)}, ${constraints.length} ajustes; lazo de exposición armado)`);
          }
        } catch (e) {
          log.warn("optimizeForFinger falló (best-effort)", e);
        }
      })();
    },
  }), [measurementMode]);

  useEffect(() => {
    const mountedRef = { current: true };

    /**
     * Liberación SÍNCRONA de pistas (sin await): usada en visibilitychange /
     * pagehide, donde los await pueden no completarse. Apaga el torch de forma
     * best-effort (sin esperar) y detiene cada track de inmediato. O(n_tracks).
     */
    const releaseTracksSync = () => {
      torchActiveRef.current = false;
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getVideoTracks()) {
          try {
            track.applyConstraints({
              advanced: [{ torch: false } as TorchCapableConstraint],
            }).catch(() => undefined);
          } catch { log.debug('Torch off sync failed (expected if unsupported)'); }
          try { track.stop(); } catch { log.debug('track.stop() failed'); }
        }
      }
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const stopCamera = async () => {
      // Invalidar arranques en vuelo: ningún `await` pendiente entregará stream.
      startGenerationRef.current += 1;
      torchActiveRef.current = false;
      const stream = streamRef.current;
      if (stream) {
        for (const track of stream.getVideoTracks()) {
          try {
            await track.applyConstraints({
              advanced: [{ torch: false } as TorchCapableConstraint],
            });
          } catch { log.debug('Torch off (advanced) failed — trying direct'); }
          try {
            await track.applyConstraints({ torch: false } as MediaTrackConstraints);
          } catch { log.debug('Torch off (direct) failed — expected if unsupported'); }
          track.stop();
        }
        streamRef.current = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;

      isStartingRef.current = false;
    };

    const activateTorch = async (track: MediaStreamTrack): Promise<boolean> => {
      const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
      if (caps.torch === false) {
        log.warn("Torch capability is explicitly false on this track");
        return false;
      }
      const attempts = [
        { advanced: [{ torch: true } as TorchCapableConstraint] },
        { torch: true } as TorchCapableConstraint,
        { advanced: [{ torch: 'on' }] },
        { advanced: [{ torchMode: 'torch' }] },
      ] as MediaTrackConstraints[];
      for (const constraints of attempts) {
        try {
          await track.applyConstraints(constraints);
          const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
          if (settings.torch === true) {
            torchActiveRef.current = true;
            return true;
          }
        } catch { log.debug('Torch attempt failed — trying next syntax'); }
      }
      // Sin confirmación de `getSettings()` NO se declara éxito: un
      // `applyConstraints` resuelto no garantiza que el LED esté encendido
      // (MDN: el estado real solo lo confirma `track.getSettings()`).
      log.warn("Torch no confirmado por getSettings() en este dispositivo");
      torchActiveRef.current = false;
      return false;
    };

    /**
     * Espera al primer frame con TIMEOUT y cancelación por generación.
     * Rechaza con `VideoTimeoutError` si el vídeo no presenta frame en
     * WAIT_FOR_VIDEO_TIMEOUT_MS, o con `AbortError` si un stop/desmontaje/
     * nuevo arranque invalidó la generación en curso. Nunca espera
     * indefinidamente (el `loadedmetadata` puede no llegar con la cámara
     * bloqueada por otra app).
     */
    const waitForVideo = (video: HTMLVideoElement, generation: number): Promise<void> => {
      return new Promise((resolve, reject) => {
        if (video.readyState >= 2 && video.videoWidth > 0) { resolve(); return; }
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          video.removeEventListener("loadedmetadata", onMeta);
          video.removeEventListener("canplay", onMeta);
          const err = new DOMException("Video frame timeout", "VideoTimeoutError");
          reject(err);
        }, WAIT_FOR_VIDEO_TIMEOUT_MS);
        const onMeta = async () => {
          if (settled) return;
          if (generation !== startGenerationRef.current || !mountedRef.current) {
            settled = true;
            window.clearTimeout(timer);
            video.removeEventListener("loadedmetadata", onMeta);
            video.removeEventListener("canplay", onMeta);
            reject(new DOMException("Camera start superseded", "AbortError"));
            return;
          }
          settled = true;
          window.clearTimeout(timer);
          video.removeEventListener("loadedmetadata", onMeta);
          video.removeEventListener("canplay", onMeta);
          try { await video.play(); } catch { log.debug('Video play() rejected (autoplay policy)'); }
          resolve();
        };
        video.addEventListener("loadedmetadata", onMeta);
        video.addEventListener("canplay", onMeta);
      });
    };

    const startCamera = async () => {
      if (isStartingRef.current) return;
      isStartingRef.current = true;

      await stopCamera();
      if (!mountedRef.current) { isStartingRef.current = false; return; }
      // Generación propia: cualquier stop/desmontaje/re-arranque posterior
      // la invalida y este arranque aborta sin entregar streams rancios.
      const generation = startGenerationRef.current + 1;
      startGenerationRef.current = generation;
      const alive = () => mountedRef.current && generation === startGenerationRef.current;

      // 1. Solicitar permiso nativo en APK antes de getUserMedia
      const permitted = await requestCameraPermission();
      if (!alive()) {
        isStartingRef.current = false;
        return;
      }
      if (!permitted) {
        log.error("Permiso de cámara denegado");
        window.dispatchEvent(new CustomEvent('camera-error', {
          detail: { type: 'permission_denied', message: 'Permiso de cámara denegado' },
        }));
        isStartingRef.current = false;
        return;
      }

      const isGym = measurementMode === 'gym';

      try {
        let stream: MediaStream;
        if (isGym) {
          // Cámara Frontal para rPPG en Modo Gimnasio.
          // 1280×720 en frontal (vs 640×480 en trasera): a 30–80 cm el rostro
          // ocupa una fracción pequeña del cuadro y las 5 sub-ROIs CIFA
          // (frente/glabela/pómulos) necesitan píxeles de piel de sobra para
          // promediar con SNR (la SNR del promedio espacial crece con √N).
          // El coste no sube: el worker procesa el canvas fijo de 320×240
          // (el downsample lo hace drawImage en GPU, no la CPU).
          const videoConstraints: MediaTrackConstraints = {
            facingMode: { ideal: "user" },
            width: { ideal: 1280, max: 1280 },
            height: { ideal: 720, max: 720 },
            frameRate: { ideal: 30, min: 15, max: 30 },
          };

          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: videoConstraints,
          });
        } else {
          // 2. Cámara Trasera con preferencia a sensor principal con flash
          const preferredDeviceId = await getBestEnvironmentCameraDeviceId();
          if (!alive()) { isStartingRef.current = false; return; }
          const videoConstraints: MediaTrackConstraints = {
            facingMode: preferredDeviceId ? undefined : { ideal: "environment" },
            deviceId: preferredDeviceId ? { ideal: preferredDeviceId } : undefined,
            width: { ideal: 640, max: 960 },
            height: { ideal: 480, max: 720 },
            frameRate: { ideal: 30, min: 15, max: 30 },
          };

          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: videoConstraints,
          });
        }

        if (!alive()) {
          stream.getTracks().forEach(t => { try { t.stop(); } catch { log.debug('late stream track stop failed'); } });
          isStartingRef.current = false;
          return;
        }

        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await waitForVideo(videoRef.current, generation);
        }
        if (!alive()) {
          await stopCamera();
          return;
        }

        const track = stream.getVideoTracks()[0];
        if (track && !isGym) {
          await stabilizeTrack(track, false);
          if (!alive()) { await stopCamera(); return; }
          let torchOn = await activateTorch(track);
          if (!torchOn) {
            await new Promise(r => setTimeout(r, 400));
            if (!alive()) { await stopCamera(); return; }
            torchOn = await activateTorch(track);
          }
          if (torchOn) log.info("Flash activado y verificado por getSettings()");
          else log.warn("Flash no confirmado — se usará perfil de cámara tolerante");
          await applyTorchDependentParams(track, torchOn);
        } else if (track && isGym) {
          await stabilizeTrack(track, true);
          log.info("Cámara frontal lista para rPPG deportivo");
        }
        if (!alive()) { await stopCamera(); return; }

        log.info(`Cámara ${isGym ? 'frontal (GYM)' : 'trasera'} lista ${videoRef.current?.videoWidth ?? "?"}x${videoRef.current?.videoHeight ?? "?"}`);

        onStreamReadyRef.current?.(stream);

      } catch (err) {
        if (!alive()) {
          // Arranque superado por otro: silenciar el error rancio.
          isStartingRef.current = false;
          return;
        }
        const errType = classifyCameraError(err);
        log.error(`Error al inicializar cámara (${errType})`, err);

        // Reintentar con constraints relajados si es OverconstrainedError
        if (errType === 'overconstrained' && alive()) {
          log.warn("Reintentando con constraints relajados...");
          try {
            const fallbackStream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: { facingMode: isGym ? { ideal: "user" } : { ideal: "environment" } },
            });
            if (alive()) {
              streamRef.current = fallbackStream;
              if (videoRef.current) {
                videoRef.current.srcObject = fallbackStream;
                await waitForVideo(videoRef.current, generation);
              }
              if (!alive()) { await stopCamera(); return; }
              const track = fallbackStream.getVideoTracks()[0];
              if (track) await stabilizeTrack(track, isGym);
              log.info("Cámara iniciada con constraints relajados");
              onStreamReadyRef.current?.(fallbackStream);
              isStartingRef.current = false;
              return;
            }
            fallbackStream.getTracks().forEach(t => { try { t.stop(); } catch { log.debug('fallback late stop failed'); } });
          } catch (fallbackErr) {
            log.error("Reintento con constraints relajados también falló", fallbackErr);
          }
        }

        window.dispatchEvent(new CustomEvent('camera-error', {
          detail: { type: errType, message: (err as Error)?.message || 'Error desconocido' },
        }));
      } finally {
        isStartingRef.current = false;
      }
    };

    const handleInterrupted = (reason: 'hidden' | 'pagehide') => {
      if (!streamRef.current) return;
      log.warn(`Adquisición interrumpida (${reason}): liberando pistas y torch`);
      // Bump de generación: invalida el arranque en vuelo.
      startGenerationRef.current += 1;
      releaseTracksSync();
      isStartingRef.current = false;
      window.dispatchEvent(new CustomEvent('camera-interrupted', {
        detail: { reason },
      }));
      onInterruptedRef.current?.();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') handleInterrupted('hidden');
    };
    const onPageHide = () => handleInterrupted('pagehide');
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    if (isMonitoring) {
      startCamera();
    } else {
      stopCamera();
    }

    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stopCamera();
    };
  }, [isMonitoring, measurementMode]);


  return (
    <>
      {/* Video de cámara (trasera directa o frontal espejada para rPPG).
          El canvas de instrumentación lo ocluye por completo: se mantiene a
          2×2 px para eliminar el composite fullscreen de la GPU (los frames
          intrínsecos para captura/RVFC y la lente previsualizadora no dependen
          del tamaño CSS). La previsualización visible es la lente óptica. */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        style={{
          position: "absolute",
          right: 0,
          bottom: 0,
          width: "2px",
          height: "2px",
          objectFit: "cover",
          opacity: 1,
          pointerEvents: "none",
          transform: measurementMode === 'gym' ? "scaleX(-1)" : "none",
        }}
      />
      {measurementMode === 'gym' && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 10,
          }}
        >
          {/* Retícula facial con guía viva: el óvalo encuadra; el color y el
              texto salen de la telemetría real (resolveGymGuide). La barra de
              coherencia CIFA es la prueba de perfusión a simple vista. */}
          {(() => {
            const guide = resolveGymGuide(faceDetected, gymStatus);
            // Previsualización PREMIUM (280×356): más píxeles de piel por ROI
            // CIFA → la SNR del promedio espacial crece con √N y el bloqueo
            // llega antes. En viewports <320px encoge proporcional sin recorte.
            const geo = resolveFrontPreviewGeometry(
              typeof window !== 'undefined' ? window.innerWidth : undefined,
            );
            const coh = typeof gymStatus?.coherence === 'number' ? gymStatus.coherence : 0;
            const cohWarm = gymStatus?.coherenceWarm === true;
            const cohPct = Math.max(0, Math.min(100, Math.round(coh * 100)));
            // PPM mostradas: las resuelve el hook (mediana de RR con latidos
            // suficientes > Kalman; fuera de 30–220 se rechaza). Baja frecuencia.
            const bpmDisplay = frontFeedback?.bpm ?? null;
            const illum = (gymStatus?.illuminationStatus ?? 'OPTIMAL').toUpperCase();
            const illumWord = illum === 'OPTIMAL' ? 'LUZ ÓPTIMA'
              : illum === 'LOW_LIGHT' ? 'POCA LUZ'
              : illum === 'OVEREXPOSED' ? 'EXCESO DE LUZ'
              : illum === 'COOL_LIGHT' ? 'LUZ FRÍA'
              : illum === 'WARM_LIGHT' ? 'LUZ CÁLIDA' : 'ALTO CONTRASTE';
            const frameColor = guide.locked
              ? "rgba(16, 185, 129, 0.9)"
              : "rgba(245, 158, 11, 0.85)";
            // La animación de pulso (escala del óvalo, resplandor y anillo) la
            // escribe el hook de forma IMPERATIVA por frame sobre scaleEl/glowEl/
            // ringEl. Aquí solo queda el color de resplandor según el bloqueo
            // (baja frecuencia); su OPACIDAD la anima el hook.
            const glowColor = guide.locked
              ? "0 0 28px rgba(16, 185, 129, 0.6), inset 0 0 22px rgba(16, 185, 129, 0.18)"
              : "0 0 24px rgba(245, 158, 11, 0.30)";
            // Chip de latencia con veredicto y color (lo resuelve el hook).
            const latencyChip = frontFeedback?.latencyChip ?? null;
            const searching = !guide.locked && cohWarm;
            return (
            <>
            {/* Halo ambiental premium: capa HERMANA del óvalo (no descendiente),
                así que la animación CSS NO compite con el transform imperativo
                que el hook escribe por frame sobre el latido. Estados:
                bloqueado = deriva serena esmeralda · buscando con dato tibio =
                ciclo más vivo · aún sin dato = calma tenue. Todo en el
                compositor (transform/opacity de wrapper + pseudo-elemento),
                cero layout. Congelado con prefers-reduced-motion. */}
            <div
              aria-hidden="true"
              className="front-oval-halo"
              data-locked={guide.locked ? "true" : "false"}
              data-searching={searching ? "true" : "false"}
              style={{ zIndex: 0 }}
            />
            <div
              ref={scaleElRef}
              role="status"
              aria-live="polite"
              data-beat-seq={frontFeedback?.beatSeq ?? 0}
              style={{
                width: `${geo.ovalW}px`,
                height: `${geo.ovalH}px`,
                borderRadius: `${Math.round(geo.ovalW / 2)}px`,
                border: `2px solid ${frameColor}`,
                transition: "border-color 0.3s ease",
                position: "relative",
                zIndex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "flex-start",
                paddingTop: "24px",
              }}
            >
              {/* Resplandor de pulso: el hook anima su OPACIDAD por frame
                  (compositor). Color fijo según el bloqueo (baja frecuencia). */}
              <div
                ref={glowElRef}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: `${Math.round(geo.ovalW / 2)}px`,
                  boxShadow: glowColor,
                  opacity: 0,
                  pointerEvents: "none",
                }}
              />
              {/* Anillo de latido REAL: el hook anima su transform scale +
                  opacity por frame (compositor). Existe siempre; en reposo queda
                  en opacity 0. Sin latido no se ve, nunca un anillo decorativo. */}
              <div
                ref={ringElRef}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: "-4px",
                  borderRadius: `${Math.round(geo.ovalW / 2) + 8}px`,
                  border: `1.5px solid ${guide.locked ? "rgba(16, 185, 129, 0.75)" : "rgba(245, 158, 11, 0.6)"}`,
                  opacity: 0,
                  pointerEvents: "none",
                }}
              />
              {/* Esquinas de encuadre (lenguaje visor): el óvalo guía, las
                  esquinas confirman el bloqueo sin tapar la cara. */}
              {(['tl', 'tr', 'bl', 'br'] as const).map((corner) => (
                <div
                  key={corner}
                  style={{
                    position: "absolute",
                    width: "22px",
                    height: "22px",
                    borderColor: frameColor,
                    borderStyle: "solid",
                    borderWidth: 0,
                    ...(corner === 'tl' ? { top: "-4px", left: "-4px", borderTopWidth: "3px", borderLeftWidth: "3px", borderTopLeftRadius: "12px" } : {}),
                    ...(corner === 'tr' ? { top: "-4px", right: "-4px", borderTopWidth: "3px", borderRightWidth: "3px", borderTopRightRadius: "12px" } : {}),
                    ...(corner === 'bl' ? { bottom: "-4px", left: "-4px", borderBottomWidth: "3px", borderLeftWidth: "3px", borderBottomLeftRadius: "12px" } : {}),
                    ...(corner === 'br' ? { bottom: "-4px", right: "-4px", borderBottomWidth: "3px", borderRightWidth: "3px", borderBottomRightRadius: "12px" } : {}),
                  }}
                />
              ))}
              {/* Área objetivo de frente (ROI rPPG de alta vascularización). */}
              <div
                style={{
                  width: "96px",
                  height: "36px",
                  borderRadius: "8px",
                  border: `1.5px solid ${guide.locked ? "rgba(59, 130, 246, 0.9)" : "rgba(148, 163, 184, 0.45)"}`,
                  background: guide.locked ? "rgba(59, 130, 246, 0.22)" : "rgba(15, 23, 42, 0.45)",
                  backdropFilter: "blur(4px)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "10px",
                  fontWeight: 700,
                  letterSpacing: "0.08em",
                  color: guide.locked ? "#93c5fd" : "#94a3b8",
                  textTransform: "uppercase",
                }}
              >
                ROI rPPG
              </div>
              {/* Barra de coherencia CIFA en vivo (solo con dato tibio). */}
              {cohWarm && (
                <div
                  style={{
                    marginTop: "10px",
                    width: "120px",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: "3px",
                  }}
                >
                  <div
                    style={{
                      width: "100%",
                      height: "5px",
                      borderRadius: "3px",
                      background: "rgba(0, 0, 0, 0.55)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        width: `${cohPct}%`,
                        height: "100%",
                        borderRadius: "3px",
                        background: cohPct >= 60 ? "#10b981" : cohPct >= 35 ? "#f59e0b" : "#ef4444",
                        transition: "width 0.25s ease",
                      }}
                    />
                  </div>
                  <div
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      letterSpacing: "0.1em",
                      color: "rgba(226, 232, 240, 0.85)",
                    }}
                  >
                    COHERENCIA {cohPct}%
                  </div>
                </div>
              )}
              {/* Píldora de estado + consejo accionable. */}
              <div
                style={{
                  position: "absolute",
                  bottom: "-58px",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: "4px",
                  width: "max-content",
                  maxWidth: "260px",
                }}
              >
                <div
                  style={{
                    padding: "4px 12px",
                    borderRadius: "12px",
                    background: guide.locked ? "rgba(16, 185, 129, 0.92)" : "rgba(245, 158, 11, 0.92)",
                    color: "#ffffff",
                    fontSize: "10px",
                    fontWeight: 700,
                    letterSpacing: "0.05em",
                    boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
                    textTransform: "uppercase",
                    textAlign: "center",
                  }}
                >
                  {guide.title}
                </div>
                <div
                  style={{
                    padding: "3px 10px",
                    borderRadius: "10px",
                    background: "rgba(0, 0, 0, 0.62)",
                    color: "rgba(226, 232, 240, 0.95)",
                    fontSize: "10px",
                    lineHeight: 1.35,
                    textAlign: "center",
                  }}
                >
                  {guide.hint}
                  {(bpmDisplay !== null || cohWarm) && (
                    <span style={{ color: "rgba(147, 197, 253, 0.95)", fontWeight: 700 }}>
                      {`${bpmDisplay !== null ? `${bpmDisplay.bpm} BPM` : ''}${bpmDisplay !== null && cohWarm ? ' · ' : ''}${cohWarm ? illumWord : ''}`}
                    </span>
                  )}
                  {latencyChip !== null && (
                    <span
                      title={latencyChip.ariaLabel}
                      style={{ color: latencyChip.color, fontWeight: latencyChip.ok ? 400 : 700 }}
                    >
                      {` · ${latencyChip.text}`}
                    </span>
                  )}
                </div>
              </div>
            </div>
            </>
            );
          })()}
        </div>
      )}
      {measurementMode !== 'gym' && !hideGuide && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-end",
            // Por encima del deck del pulgar (124px + safe-area): antes en 18px
            // quedaba tapada por el botón (falla P14). zIndex 30 > deck z-20.
            paddingBottom: "calc(148px + env(safe-area-inset-bottom, 0px))",
            zIndex: 30,
          }}
        >
          {/* Guía de colocación del dedo sobre la cámara trasera — héroe
              tipográfico para una mano: píldora grande de alto contraste con
              respiración sutil (respeta reduced-motion por CSS global).
              3 pasos legibles a distancia de brazo, sin jerga. */}
          <div
            role="status"
            aria-live="polite"
            className="glass-phase animate-phase-breathe animate-comfort-fade"
            style={{
              padding: "12px 20px",
              borderRadius: "18px",
              color: "#ffffff",
              fontSize: "14px",
              fontWeight: 800,
              lineHeight: 1.35,
              letterSpacing: "0.04em",
              textAlign: "center",
              maxWidth: "90%",
              fontFamily: '"Outfit", "Inter", system-ui, sans-serif',
            }}
          >
            <span aria-hidden="true">👆 </span>
            1 Cubre el lente · 2 Sin presionar · 3 Quieto
          </div>
          <div
            style={{
              marginTop: "8px",
              padding: "7px 14px",
              borderRadius: "12px",
              background: "rgba(0, 0, 0, 0.62)",
              fontSize: "12px",
              lineHeight: 1.4,
              color: "rgba(226,232,240,0.95)",
              letterSpacing: "0.02em",
              textAlign: "center",
              maxWidth: "90%",
            }}
          >
            Apoya el brazo y respira suave. Sin flash se usa luz ambiental.
          </div>
        </div>
      )}
    </>
  );
});

CameraView.displayName = "CameraView";

export default CameraView;
