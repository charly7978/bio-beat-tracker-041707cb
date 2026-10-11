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
import { getVisionStatus, loadVisionAssets } from '@/lib/vision/visionLoader';
import { pumpHandVideo, resetHandTracker } from '@/lib/vision/handTracker';
import { pumpFaceVideo, resetFaceTracker } from '@/lib/vision/faceTracker';
import type { FaceVisionFrame, HandVisionFrame, VisionStatus } from '@/lib/vision/visionTypes';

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
   * y del dedo, y se aprende durante la sesión.
   */
  setExposureTarget: (dc: number) => void;

  /** Estado del loader MediaPipe (UNLOADED/LOADING/READY/DEGRADED/DISABLED). */
  getVisionStatus: () => VisionStatus;
  /** Último frame de mano (throttle 100ms). null = sin inferencia aún. */
  getLastHandFrame: () => HandVisionFrame | null;
  /** Último frame facial (throttle 150ms). null = sin inferencia aún. */
  getLastFaceFrame: () => FaceVisionFrame | null;
}

interface CameraViewProps {
  onStreamReady?: (stream: MediaStream) => void;
  isMonitoring: boolean;
  measurementMode?: 'finger' | 'gym';
  faceDetected?: boolean;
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
    const targetFps = Math.min(30, maxFps);
    constraints.push({ frameRate: targetFps });
  }

  // Exposición y WB en CONTINUO: el AE/AWB deben ADAPTARSE dinámicamente a la iluminación
  if (caps.exposureMode?.includes("continuous") && isConstraintSupported('exposureMode')) {
    constraints.push({ exposureMode: "continuous" });
  }

  if (caps.whiteBalanceMode?.includes("continuous") && isConstraintSupported('whiteBalanceMode')) {
    constraints.push({ whiteBalanceMode: "continuous" });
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
  { onStreamReady, isMonitoring, measurementMode = 'finger', faceDetected, hideGuide = false, onInterrupted },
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
  /**
   * Generación de arranque: cada start/stop/desmontaje la incrementa. Los
   * `await` intermedios capturan su generación y abortan si cambió, de modo
   * que dos arranques concurrentes (toggle rápido, remontaje) nunca dejan
   * dos streams vivos ni entregan un stream rancio como listo. O(1).
   */
  const startGenerationRef = useRef(0);
  /** Últimos frames MediaPipe (fuera del hot-path PPG: el pump trota a 100/150ms). */
  const lastHandFrameRef = useRef<HandVisionFrame | null>(null);
  const lastFaceFrameRef = useRef<FaceVisionFrame | null>(null);
  const visionLoadingRef = useRef(false);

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
    getVisionStatus: () => getVisionStatus(),
    getLastHandFrame: () => lastHandFrameRef.current,
    getLastFaceFrame: () => lastFaceFrameRef.current,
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
     * Apaga el torch de UN track (best-effort, nunca lanza). ÚNICO lugar del
     * repo con esta lógica: sync y async comparten el helper, solo cambia
     * si se espera o no la promesa.
     */
    const torchOff = async (track: MediaStreamTrack, awaited: boolean): Promise<void> => {
      let attempt: Promise<void> | undefined;
      try {
        attempt = track.applyConstraints({
          advanced: [{ torch: false } as TorchCapableConstraint],
        }).catch(() => undefined);
      } catch { log.debug('Torch off sync failed (expected if unsupported)'); return; }
      if (!awaited || !attempt) return;
      try { await attempt; }
      catch { log.debug('Torch off (advanced) failed — trying direct'); }
      try {
        await track.applyConstraints({ torch: false } as MediaTrackConstraints);
      } catch { log.debug('Torch off (direct) failed — expected if unsupported'); }
    };

    /**
     * Liberación SÍNCRONA de pistas (sin await): usada en visibilitychange /
     * pagehide, donde los await pueden no completarse. O(n_tracks).
     */
    const releaseTracksSync = () => {
      torchActiveRef.current = false;
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getVideoTracks()) {
          void torchOff(track, false);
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
          await torchOff(track, true);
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
          // Cámara Frontal para rPPG en Modo Gimnasio
          const videoConstraints: MediaTrackConstraints = {
            facingMode: { ideal: "user" },
            width: { ideal: 640, max: 1280 },
            height: { ideal: 480, max: 720 },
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

  /**
   * Bomba de visión MediaPipe (Hand/Face) en intervalo propio, FUERA del
   * hot-path del PPG: el worker de señal nunca espera a la inferencia.
   * El throttle vive dentro de cada pump (100ms mano / 150ms rostro);
   * el intervalo de 120ms es solo el planificador. Salta el tick si la
   * pestaña está oculta o el video aún no tiene frames.
   */
  useEffect(() => {
    if (!isMonitoring) {
      lastHandFrameRef.current = null;
      lastFaceFrameRef.current = null;
      return;
    }
    resetHandTracker();
    resetFaceTracker();
    if (!visionLoadingRef.current && getVisionStatus() === 'UNLOADED') {
      visionLoadingRef.current = true;
      void loadVisionAssets().finally(() => { visionLoadingRef.current = false; });
    }
    let stopped = false;
    const id = setInterval(() => {
      if (stopped || document.hidden) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return;
      const nowMs = performance.now();
      try {
        if (measurementMode === 'gym') {
          const f = pumpFaceVideo(video, nowMs);
          if (f) lastFaceFrameRef.current = f;
        } else {
          const h = pumpHandVideo(video, nowMs);
          if (h) lastHandFrameRef.current = h;
        }
      } catch {
        /* El ML nunca rompe la medición: la señal clásica sigue mandando. */
      }
    }, 120);
    return () => { stopped = true; clearInterval(id); };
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
          {/* Facial Reticle / Face framing guide */}
          <div
            style={{
              width: "220px",
              height: "280px",
              borderRadius: "110px",
              border: `2px dashed ${faceDetected ? "rgba(16, 185, 129, 0.85)" : "rgba(239, 68, 68, 0.7)"}`,
              boxShadow: faceDetected
                ? "0 0 24px rgba(16, 185, 129, 0.35), inset 0 0 20px rgba(16, 185, 129, 0.15)"
                : "0 0 24px rgba(239, 68, 68, 0.25)",
              transition: "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)",
              position: "relative",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "flex-start",
              paddingTop: "24px",
            }}
          >
            {/* Forehead Target Area Indicator */}
            <div
              style={{
                width: "96px",
                height: "36px",
                borderRadius: "8px",
                border: `1.5px solid ${faceDetected ? "rgba(59, 130, 246, 0.85)" : "rgba(148, 163, 184, 0.4)"}`,
                background: faceDetected ? "rgba(59, 130, 246, 0.2)" : "rgba(15, 23, 42, 0.4)",
                backdropFilter: "blur(4px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "10px",
                fontWeight: 700,
                letterSpacing: "0.08em",
                color: faceDetected ? "#93c5fd" : "#94a3b8",
                textTransform: "uppercase",
              }}
            >
              ROI rPPG
            </div>
            {/* Status Pill at Bottom of Reticle */}
            <div
              style={{
                position: "absolute",
                bottom: "-32px",
                padding: "4px 12px",
                borderRadius: "12px",
                background: faceDetected ? "rgba(16, 185, 129, 0.9)" : "rgba(239, 68, 68, 0.9)",
                color: "#ffffff",
                fontSize: "10px",
                fontWeight: 700,
                letterSpacing: "0.05em",
                boxShadow: "0 4px 12px rgba(0,0,0,0.5)",
                textTransform: "uppercase",
              }}
            >
              {faceDetected ? "ROSTRO BLOQUEADO" : "COLOCA TU ROSTRO EN EL ENCUADRE"}
            </div>
          </div>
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
