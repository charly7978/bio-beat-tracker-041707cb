import { useRef, useEffect, useState, forwardRef, useImperativeHandle } from "react";
import { createLogger } from "@/utils/logger";
import { clamp } from "@/utils/math";
import { Camera } from '@capacitor/camera';
import { isNative } from "@/lib/device/platform";
import { opticalInventorySignature, orderOpticalAttempts, recallOpticalPlan, rememberOpticalPlan } from "@/lib/device/opticalPlanMemory";
import { startLensCoLocationScan, type LensScanResult } from "@/lib/device/lensCoLocation";
import { toast } from "@/hooks/use-toast";
import { FingerExposureRecovery, type FingerExposurePhotometry } from '@/lib/device/exposureRecovery';
import type { CameraCaptureState } from '@/types/measurements';
import { ConstraintLedger, deriveSupportFlags, type CameraPhase } from '@/lib/device/constraintLedger';
import { selectTorchCapableStream, type TorchLensSelection } from '@/lib/device/torchLensSelection';
import {
  hasNativeOptical, cancelNativeOptical, readNativeOpticalInventory, startNativeLive, readNativeLive,
  stopNativeLive, nativeLiveClock, setNativeLiveLock, decodeNativeYuv, readNativeLiveStatus,
  concurrentOpticalPlans, observedCameraStreams, nativeTorchConfirmed, OPTICAL_STATUS_EVENT,
  type NativeLiveFrame, type NativeLiveStatus, type OpticalLiveStatus,
} from '@/lib/device/nativeOptical';
import { CAPTURE_TIMING_DEFAULTS } from '@/config/signalProcessing';
import { LensPulseConsensus } from '@/lib/device/lensPulseConsensus';
import { estimateNativeMotionClock } from '@/lib/device/nativeMotionClock';

const log = createLogger("CameraView");

interface NativeCapture {
  image: ImageData;
  timestamp: number;
  state: CameraCaptureState;
  surface: HTMLCanvasElement;
}

export interface CameraViewHandle {
  getVideoElement: () => HTMLVideoElement | null;
  isNativeAcquisition?: () => boolean;
  takeNativeFrame?: () => NativeCapture | null;
  subscribeNativeFrames?: (notify: () => void) => () => void;
  getDiagnostics: () => Record<string, unknown>;
  getAcquisitionState: () => CameraCaptureState;
  /**
   * Fija los valores medidos ya convergidos, una vez en STABLE_CONTACT.
   * El bloqueo no cambia la ganancia hacia un brillo objetivo.
   */
  optimizeForFinger: (redLevel: number) => void;
  /** Restaura AE/AWB continuos al perder el contacto y cancela locks pendientes. */
  resumeFingerAcquisition: () => void;
  /** Compensa recorte sostenido con AE automático, antes de fijar la escena. */
  recoverFingerExposure: (photometry: FingerExposurePhotometry, timestampMs: number) => void;
}

interface CameraViewProps {
  onStreamReady?: (stream: MediaStream) => void;
  isMonitoring: boolean;
  faceDetected?: boolean;
}

type TorchCapableConstraint = MediaTrackConstraintSet & { torch?: boolean };
type AdvancedConstraint = MediaTrackConstraintSet & {
  torch?: boolean;
  exposureMode?: string;
  exposureCompensation?: number;
  exposureTime?: number;
  whiteBalanceMode?: string;
  colorTemperature?: number;
  iso?: number;
  focusMode?: string;
  focusDistance?: number;
  frameRate?: number;
};
/** Vigencia de las capacidades cacheadas por pista. */
const TRACK_STATICS_TTL_MS = 5000;

type ExtendedCapabilities = MediaTrackCapabilities & {
  torch?: boolean;
  exposureMode?: string[];
  exposureCompensation?: { min?: number; max?: number };
  exposureTime?: { min?: number; max?: number };
  whiteBalanceMode?: string[];
  colorTemperature?: { min?: number; max?: number };
  iso?: { min?: number; max?: number };
  focusMode?: string[];
  focusDistance?: { min?: number; max?: number };
  frameRate?: { min?: number; max?: number };
};
type ExtendedSettings = MediaTrackSettings & {
  torch?: boolean;
  exposureMode?: string;
  whiteBalanceMode?: string;
  colorTemperature?: number;
  focusMode?: string;
  iso?: number;
  exposureCompensation?: number;
  exposureTime?: number;
};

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
  | 'unknown';

function classifyCameraError(err: unknown): CameraErrorType {
  if (err instanceof DOMException || (err as Error)?.name) {
    const name = (err as DOMException).name;
    if (name === 'NotAllowedError') return 'permission_denied';
    if (name === 'NotFoundError') return 'not_found';
    if (name === 'NotReadableError') return 'not_readable';
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') return 'overconstrained';
    if (name === 'AbortError') return 'abort';
  }
  return 'unknown';
}

/** Dónde queda registrado lo que la cámara aceptó en este paso. */
interface StepAudit { ledger: ConstraintLedger; phase: CameraPhase }

const BASE_VIDEO_PROFILE: MediaTrackConstraints = {
  width: { ideal: 640, max: 960 },
  height: { ideal: 480, max: 720 },
  frameRate: { ideal: 30, min: 15, max: 30 },
};

async function applyCameraStep(
  track: MediaStreamTrack,
  constraint: AdvancedConstraint,
  what: string,
  isCurrent: () => boolean,
  markChange: () => void,
  audit: StepAudit,
): Promise<boolean> {
  if (!isCurrent()) return false;
  const record = (settings: Record<string, unknown> | undefined, outcome: 'verified' | 'unverified' | 'rejected') => {
    for (const [key, value] of Object.entries(constraint)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        audit.ledger.record(audit.phase, key, value, settings?.[key], outcome);
      }
    }
  };
  try {
    markChange();
    await track.applyConstraints({ advanced: [constraint] });
    if (!isCurrent()) return false;
    const settings = track.getSettings?.() as Record<string, unknown> | undefined;
    const verified = settings && Object.entries(constraint).every(([key, value]) => {
      const actual = settings[key];
      return typeof value === 'number'
        ? typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - value) <= Math.max(1e-6, Math.abs(value) * 1e-6)
        : actual === value;
    });
    if (!verified) log.warn(`${what} no confirmado por settings`);
    record(settings, verified ? 'verified' : 'unverified');
    return !!verified;
  } catch (error) {
    log.warn(`${what} no aceptado (best-effort)`, error);
    record(undefined, 'rejected');
    return false;
  }
}

function measuredValue(value: unknown, range: { min?: number; max?: number } | undefined): number | undefined {
  if (!range || typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const min = typeof range.min === 'number' && Number.isFinite(range.min) ? range.min : value;
  const max = typeof range.max === 'number' && Number.isFinite(range.max) ? range.max : value;
  return min <= max ? clamp(value, min, max) : undefined;
}

async function restoreAutomatic(track: MediaStreamTrack, isCurrent: () => boolean, markChange: () => void, audit: StepAudit): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  // Independent calls: an unsupported optional control must not block AE/AWB.
  if (caps.exposureMode?.includes('continuous')) {
    await applyCameraStep(track, { exposureMode: 'continuous' }, 'AE continuo', isCurrent, markChange, audit);
  }
  if (caps.whiteBalanceMode?.includes('continuous')) {
    await applyCameraStep(track, { whiteBalanceMode: 'continuous' }, 'AWB continuo', isCurrent, markChange, audit);
  }
}

async function stabilizeTrack(track: MediaStreamTrack, isCurrent: () => boolean, markChange: () => void, audit: StepAudit): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  if (caps.frameRate && Number.isFinite(caps.frameRate.max)) {
    const min = caps.frameRate.min ?? 0;
    const target = Math.max(min, Math.min(30, caps.frameRate.max!));
    if (target > 0) await applyCameraStep(track, { frameRate: target }, 'FPS', isCurrent, markChange, audit);
  }
  // AE/AWB remain continuous throughout placement. Only focus can be fixed now.
  await restoreAutomatic(track, isCurrent, markChange, audit);
  if (caps.focusMode?.includes('manual')) {
    if (await applyCameraStep(track, { focusMode: 'manual' }, 'foco manual', isCurrent, markChange, audit)) {
      const near = caps.focusDistance?.min;
      if (typeof near === 'number' && Number.isFinite(near)) {
        await applyCameraStep(track, { focusDistance: near }, 'distancia de foco', isCurrent, markChange, audit);
      }
    }
  } else if (caps.focusMode?.includes('continuous')) {
    await applyCameraStep(track, { focusMode: 'continuous' }, 'foco continuo', isCurrent, markChange, audit);
  }
}

async function lockConvergedTrack(track: MediaStreamTrack, isCurrent: () => boolean, markChange: () => void, audit: StepAudit): Promise<void> {
  const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
  // Read BEFORE changing modes: some drivers replace the measured values with
  // defaults on entering manual. Preserve the scene that earned stable contact.
  const before = (track.getSettings?.() ?? {}) as ExtendedSettings;
  const temperature = measuredValue(before.colorTemperature, caps.colorTemperature);
  const iso = measuredValue(before.iso, caps.iso);
  const exposureTime = measuredValue(before.exposureTime, caps.exposureTime);
  if (caps.whiteBalanceMode?.includes('manual') && temperature !== undefined) {
    if (await applyCameraStep(track, { whiteBalanceMode: 'manual' }, 'WB manual', isCurrent, markChange, audit)) {
      if (!await applyCameraStep(track, { colorTemperature: temperature }, 'temperatura WB', isCurrent, markChange, audit) &&
        caps.whiteBalanceMode.includes('continuous')) {
        await applyCameraStep(track, { whiteBalanceMode: 'continuous' }, 'restaurar AWB', isCurrent, markChange, audit);
      }
    }
  }
  // Without a measured manual value, leave automatic exposure running. A
  // supported manual mode alone cannot reproduce the converged exposure.
  if (caps.exposureMode?.includes('manual') && iso !== undefined && exposureTime !== undefined) {
    if (await applyCameraStep(track, { exposureMode: 'manual' }, 'exposición manual', isCurrent, markChange, audit)) {
      let preserved = true;
      if (iso !== undefined) preserved = await applyCameraStep(track, { iso }, 'ISO convergido', isCurrent, markChange, audit) && preserved;
      if (exposureTime !== undefined) preserved = await applyCameraStep(track, { exposureTime }, 'tiempo convergido', isCurrent, markChange, audit) && preserved;
      if (!preserved && caps.exposureMode.includes('continuous')) {
        await applyCameraStep(track, { exposureMode: 'continuous' }, 'restaurar AE', isCurrent, markChange, audit);
      }
    }
  }
}

const CameraView = forwardRef<CameraViewHandle, CameraViewProps>((
  { onStreamReady, isMonitoring},
  ref
) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [cameraRestartToken, setCameraRestartToken] = useState(0);
  // El efecto de ciclo de vida de la cámara solo debe reaccionar a isMonitoring
  // y al reinicio por pista caída; la identidad del callback puede cambiar en
  // cada render del padre sin desarmar el hardware en plena adquisición.
  const onStreamReadyRef = useRef(onStreamReady);
  useEffect(() => {
    onStreamReadyRef.current = onStreamReady;
  });

  const streamRef = useRef<MediaStream | null>(null);
  const nativeTokenRef=useRef<string|null>(null);
  const nativeLockRef=useRef(false);
  const nativeFrameRef = useRef<NativeCapture | null>(null);
  const notifyFrameRef = useRef<(() => void) | null>(null);
  const nativeDiagnosticsRef=useRef<(Record<string,unknown> & {
    captureAt:number; reportedAt:number; torchEvidence?:NativeLiveFrame['torchEvidence'];
  })|null>(null);
  const nativeStateRef=useRef<CameraCaptureState>({revision:0,settling:false});

  const cameraGenerationRef = useRef(0);
  const retiringRef = useRef<Promise<void>>(Promise.resolve());
  const exposureRecoveryRef = useRef(new FingerExposureRecovery());

  // Último resultado del profiling de co-ubicación lente↔flash (solo diagnóstico).
  const lastLensScanRef = useRef<LensScanResult | null>(null);
  // Qué aceptó realmente la cámara en cada fase y qué lente quedó elegida.
  const ledgerRef = useRef(new ConstraintLedger());
  const lensSelectionRef = useRef<TorchLensSelection | null>(null);
  // Capacidades y flags de soporte no cambian mientras dure la pista: releerlos
  // en cada diagnóstico cruza al proceso de cámara sin aportar nada. Se refrescan
  // cada pocos segundos porque algunos Android publican `torch` con retraso.
  const trackStaticsRef = useRef<{
    track: MediaStreamTrack;
    at: number;
    caps: ExtendedCapabilities;
    supportedConstraints: string[];
    supportFlags: ReturnType<typeof deriveSupportFlags>;
  } | null>(null);


  useImperativeHandle(ref, () => ({
    getVideoElement: () => videoRef.current,
    isNativeAcquisition:()=>nativeTokenRef.current!==null,
    subscribeNativeFrames: notify => {
      notifyFrameRef.current = notify;
      return () => {
        if (notifyFrameRef.current === notify) notifyFrameRef.current = null;
      };
    },
    takeNativeFrame:()=>{const frame=nativeFrameRef.current;nativeFrameRef.current=null;return frame;},
    getAcquisitionState: () => nativeTokenRef.current ? nativeStateRef.current : exposureRecoveryRef.current.getAcquisitionState(),
    getDiagnostics: () => {
      if(nativeTokenRef.current){
        const diag=nativeDiagnosticsRef.current;
        const now=performance.now();
        if(!diag||now-diag.captureAt>CAPTURE_TIMING_DEFAULTS.maxFrameGapMs){
          return {source:'Camera2',active:false,torchSupported:true,torchActive:false,torchApplyVerified:false};
        }
        const verified=nativeTorchConfirmed(diag.torchEvidence,now-diag.reportedAt);
        return {...diag,torchActive:verified,torchApplyVerified:verified,
          torchEvidence:diag.torchEvidence&&{...diag.torchEvidence,confirmed:verified}};
      }
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track) return { active: false };
      try {
        const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
        const staticsNow = performance.now();
        let statics = trackStaticsRef.current;
        if (!statics || statics.track !== track || staticsNow - statics.at >= TRACK_STATICS_TTL_MS) {
          const freshCaps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
          statics = {
            track,
            at: staticsNow,
            caps: freshCaps,
            supportedConstraints: Object.keys(navigator.mediaDevices.getSupportedConstraints()),
            supportFlags: deriveSupportFlags(freshCaps as Record<string, unknown>),
          };
          trackStaticsRef.current = statics;
        }
        const caps = statics.caps;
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
          supportedConstraints: statics.supportedConstraints,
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
          lensCoLocation: lastLensScanRef.current,
          supportFlags: statics.supportFlags,
          constraintLedger: ledgerRef.current.snapshot(),
          lensSelection: lensSelectionRef.current,
          exposureRecovery: exposureRecoveryRef.current.getDiagnostics(),
        };
      } catch {
        log.warn('Camera diagnostics failed');
        return { active: true, error: "caps_unavailable" };
      }
    },
    recoverFingerExposure: (photometry, timestampMs) => {
      if(nativeTokenRef.current)return; // no WebView constraints on native camera
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (track) void exposureRecoveryRef.current.observe(track, photometry, timestampMs);
    },
    resumeFingerAcquisition: () => {
      if(nativeTokenRef.current){if(nativeLockRef.current){nativeLockRef.current=false;void setNativeLiveLock(nativeTokenRef.current,false).catch(()=>undefined);}return;}
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (track) {
        void exposureRecoveryRef.current.resumeAcquisition(track, (isCurrent, markChange) => restoreAutomatic(track, isCurrent, markChange, { ledger: ledgerRef.current, phase: 'resume' }))
          .catch(error => log.warn('No se pudo restaurar adquisición automática', error));
      }
    },
    optimizeForFinger: (redLevel: number) => {
      const nativeToken=nativeTokenRef.current;
      if(nativeToken){
        if(!nativeLockRef.current&&Number.isFinite(redLevel)&&redLevel>0){
          nativeLockRef.current=true;
          void setNativeLiveLock(nativeToken,true).catch(()=>{
            if(nativeTokenRef.current===nativeToken)nativeLockRef.current=false;
          });
        }
        return;
      }
      const track = streamRef.current?.getVideoTracks?.()[0];
      if (!track || !Number.isFinite(redLevel) || redLevel <= 0) return;
      void exposureRecoveryRef.current.lockForFinger(track, (isCurrent, markChange) => lockConvergedTrack(track, isCurrent, markChange, { ledger: ledgerRef.current, phase: 'lock' }))
        .catch(error => log.warn('No se pudo fijar el ISP convergido', error));
    },
  }), []);

  useEffect(() => {
    const mountedVideo = videoRef.current;
    const generation = ++cameraGenerationRef.current;
    const abort = new AbortController();
    const ownsCamera = () => cameraGenerationRef.current === generation && !abort.signal.aborted;
    let detachTrackEnded: () => void = () => undefined;
    let attempted:readonly string[]=[];
    const publishOptical=(phase:OpticalLiveStatus['phase'],active:OpticalLiveStatus['active']=[],detail?:string)=>{
      if(ownsCamera())window.dispatchEvent(new CustomEvent<OpticalLiveStatus>(OPTICAL_STATUS_EVENT,{detail:{phase,attempted,active,at:performance.now(),detail}}));
    };


    const stopCamera = () => {
      const recovery = exposureRecoveryRef.current;
      recovery.clear();
      const stream = streamRef.current;
      // Detach synchronously. An older asynchronous teardown must never erase
      // the reference/video belonging to a later startup.
      streamRef.current = null;
      if (mountedVideo?.srcObject === stream) mountedVideo.srcObject = null;
      const nativeToken=nativeTokenRef.current;
      if(nativeToken){
        nativeTokenRef.current=null;nativeFrameRef.current=null;nativeDiagnosticsRef.current=null;nativeLockRef.current=false;
        stream?.getTracks().forEach(track=>track.stop());
        // Un cierre tardío no puede dejar todos los arranques futuros rechazados.
        // cancelNativeOptical vuelve a confirmar la liberación antes de abrir.
        retiringRef.current=stopNativeLive(nativeToken).catch(error => {
          log.warn('Camera2: cierre pendiente de confirmar', error);
        });
        return retiringRef.current;
      }
      if (!stream) return retiringRef.current;
      const pending = recovery.whenIdle();
      const retirement = (async () => {
        await pending;
        for (const track of stream.getVideoTracks()) {
          try {
            if (track.readyState === 'live') {
              try {
                await track.applyConstraints({ advanced: [{ torch: false } as TorchCapableConstraint] });
              } catch { log.debug('Torch off (advanced) failed — trying direct'); }
              try {
                await track.applyConstraints({ torch: false } as MediaTrackConstraints);
              } catch { log.debug('Torch off (direct) failed — expected if unsupported'); }
            }
          } finally { track.stop(); }
        }
      })();
      retiringRef.current = retirement;
      return retirement;
    };

    const activateTorch = async (
      track: MediaStreamTrack,
      isCurrent: () => boolean,
      markChange: () => void,
    ): Promise<{ active: boolean; verified: boolean }> => {
      const attempts = [
        { advanced: [{ torch: true } as TorchCapableConstraint] },
        { torch: true } as TorchCapableConstraint,
        { advanced: [{ torch: 'on' }] },
        { advanced: [{ torchMode: 'torch' }] },
      ] as MediaTrackConstraints[];
      for (const constraints of attempts) {
        if (!isCurrent()) return { active: false, verified: false };
        try {
          markChange();
          await track.applyConstraints(constraints);
          if (!isCurrent()) return { active: false, verified: false };
          const settings = (track.getSettings?.() ?? {}) as ExtendedSettings;
          if (settings.torch === true) {
            ledgerRef.current.record('torch', 'torch', true, true, 'verified');
            return { active: true, verified: true };
          }
        } catch { log.debug('Torch attempt failed — trying next syntax'); }
      }
      // Safari may report stale torch settings. Preserve the unverified fallback.
      if (!isCurrent()) return { active: false, verified: false };
      try {
        markChange();
        await track.applyConstraints({ advanced: [{ torch: true } as TorchCapableConstraint] });
        ledgerRef.current.record('torch', 'torch', true, undefined, 'unverified');
        return { active: isCurrent(), verified: false };
      } catch { log.debug('Torch not available on this device'); }
      ledgerRef.current.record('torch', 'torch', true, false, 'rejected');
      return { active: false, verified: false };
    };

    const waitForVideo = (video: HTMLVideoElement): Promise<boolean> => new Promise((resolve, reject) => {
      const cleanup = () => {
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('error', onError);
        abort.signal.removeEventListener('abort', onAbort);
      };
      const finish = (ready: boolean) => { cleanup(); resolve(ready); };
      const onReady = () => {
        if (video.readyState >= 2 && video.videoWidth > 0) finish(true);
      };
      const onAbort = () => finish(false);
      const onError = () => { cleanup(); reject(new Error('No se pudo reproducir el stream de cámara')); };
      if (!ownsCamera()) { resolve(false); return; }
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('error', onError);
      abort.signal.addEventListener('abort', onAbort, { once: true });
      try { void video.play().catch(() => log.debug('Video play() rejected (autoplay policy)')); }
      catch { log.debug('Video play() unavailable'); }
      onReady();
    });

    const startCamera = async () => {
      // A previous instance can still be finishing a driver request. Open the
      // next stream only after that instance has released its hardware.
      try {
        await retiringRef.current;
      } catch (error) {
        log.warn('Cierre del visor anterior incompleto', error);
      }
      if (!ownsCamera()) return;
      if(isNative())publishOptical('opening');
      const permitted = await requestCameraPermission();
      if (!ownsCamera()) return;
      if (!permitted) {
        publishOptical('error',[],'Permiso de cámara denegado');
        window.dispatchEvent(new CustomEvent('camera-error', {
          detail: { type: 'permission_denied', message: 'Permiso de cámara denegado' },
        }));
        return;
      }

      const ledger = ledgerRef.current;
      ledger.clear();
      lensSelectionRef.current = null;
      try {
        // A native lab session must actually release Camera2 before WebView opens.
        if (hasNativeOptical()) await cancelNativeOptical();
        if (!ownsCamera()) return;
        if (hasNativeOptical()) {
          const inventory=await readNativeOpticalInventory();
          if(!ownsCamera())return;
          const plans=concurrentOpticalPlans(inventory.cameras,inventory.concurrentCameraSets??[]);
          if(!plans.length)throw new Error('No hay cámara trasera Camera2 con flash');
          // Measure the bridge before the capture thread and WebView compete for
          // CPU. Opening multiple streams can temporarily delay plugin replies.
          let clock:ReturnType<typeof estimateNativeMotionClock>=null;
          for(let i=0;i<8;i++){
            if(!ownsCamera())return;
            const before=performance.now(), time=await nativeLiveClock();
            const sample=estimateNativeMotionClock(before,performance.now(),time.elapsedMs);
            if(sample&&(!clock||sample.uncertaintyMs<clock.uncertaintyMs))clock=sample;
            if(clock&&clock.uncertaintyMs<=5)break;
          }
          if(!clock)throw new Error('Reloj Camera2 no verificado antes de la captura');
          const token='live-'+generation+'-'+performance.now();
          nativeTokenRef.current=token;
          nativeStateRef.current={revision:0,settling:true,streamGeneration:generation};
          nativeLockRef.current=false;
          // El contacto PPG usa la trasera con flash, sin arrancar cámaras auxiliares.
          const planSignature=opticalInventorySignature(inventory);
          const attempts=orderOpticalAttempts(plans,recallOpticalPlan(planSignature,plans),'rear-only');
          let selected:{plan:typeof plans[number];status:NativeLiveStatus;active:OpticalLiveStatus['active']}|undefined;
          const failures:string[]=[];
          for(const plan of attempts){
            if(!ownsCamera())return;
            const multi=plan.requiredIds.length>1;
            try {
              attempted=plan.requiredIds;
              publishOptical('opening');
              await startNativeLive(token,plan.cameraId,plan.physicalIds,plan.additionalIds);
              if(!ownsCamera())return;
              let previousStatus=await readNativeLiveStatus(token);
              // Allow a second window for AE, first frames or a late auxiliary.
              // Current primary frames are sufficient for a degraded session.
              const windows=multi?4:8;
              for(let interval=0;ownsCamera()&&interval<windows;interval++){
                await new Promise<void>(resolve=>window.setTimeout(resolve,300));
                if(!ownsCamera())return;
                const status=await readNativeLiveStatus(token);
                if(!ownsCamera())return;
                const transportMs=performance.now()-status.elapsedMs-clock.offsetMs+clock.uncertaintyMs;
                const active=observedCameraStreams(plan,previousStatus,status,transportMs);
                previousStatus=status;
                const primary=active.find(lens=>lens.id===plan.requiredIds[0]);
                if(!primary)continue;
                // Don't retain optional streams at the cost of the main PPG.
                // A single camera may report no flash metadata. Such frames can
                // be inspected but must never be reported as verified torch.
                const flash=nativeTorchConfirmed(status.torchEvidence,transportMs);
                if(multi&&(!flash||primary.fps<20||active.length!==plan.requiredIds.length))continue;
                if(interval===0&&(!flash||active.length!==plan.requiredIds.length))continue;
                selected={plan,status,active};
                break;
              }
              if(!selected)throw new Error('Sin confirmación de la cámara principal y su iluminación');
              break;
            }catch(error){
              if(!ownsCamera())return;
              failures.push(plan.cameraId+' ['+plan.requiredIds.join(',')+']: '+String(error));
              await stopNativeLive(token);
            }
          }
          if(!selected)throw new Error('No se pudo iniciar la captura: '+failures.join('; '));
          const {plan:selectedPlan,active}=selected;

          let lastStatus=selected.status;
          if(!ownsCamera())return;
          // A delayed post-open reply is not a clock discontinuity. Retain
          // the bounded pre-open calibration; only a reliable contradictory
          // measurement can invalidate it.
          const before=performance.now(), time=await nativeLiveClock();
          const check=estimateNativeMotionClock(before,performance.now(),time.elapsedMs);
          if(check&&Math.abs(check.offsetMs-clock.offsetMs)>75)throw new Error('Discontinuidad de reloj Camera2');
          if(check&&check.uncertaintyMs<clock.uncertaintyMs)clock=check;
          if(!ownsCamera()){await stopNativeLive(token);return;}
          const {offsetMs:offset,uncertaintyMs}=clock;
          const surface=document.createElement('canvas');surface.width=320;surface.height=240;
          const surfaceCtx=surface.getContext('2d',{alpha:false});
          if(!surfaceCtx||!mountedVideo||typeof surface.captureStream!=='function')throw new Error('Previsualización Camera2 no disponible');
          // WebView puede implementar captureStream sin requestFrame.
          // Esta pista es solo del visor. El DSP sigue recibiendo YUV de Camera2.
          const nativeStream=surface.captureStream(30);
          streamRef.current=nativeStream;mountedVideo.srcObject=nativeStream;void mountedVideo.play().catch(()=>undefined);
          let previous=0,lastTime=0,lastFresh=performance.now(),ready=false,settleUntil=performance.now()+250;
          let effectiveFps=0;
          let lensPulse=new LensPulseConsensus();
          let activeIds=new Set(active.map(lens=>lens.id));
          const updateActive=(fresh:OpticalLiveStatus['active'])=>{
            if(activeIds.size!==fresh.length||fresh.some(lens=>!activeIds.has(lens.id))){
              // Clear only the corroborating lens history. A disappearing
              // auxiliary must not reset the primary detector or ISP.
              lensPulse=new LensPulseConsensus();
              activeIds=new Set(fresh.map(lens=>lens.id));
            }
            publishOptical('live',fresh);
          };
          updateActive(active);
          let statusBusy=false,lastStatusRequest=performance.now();
          const poll=async()=>{
            if(!ownsCamera()||nativeTokenRef.current!==token)return;
            try{
              const started=performance.now();
              const {frame,elapsedMs:receivedNow}=await readNativeLive(token,previous);
              if(!ownsCamera()||nativeTokenRef.current!==token)return;
              const now=performance.now();
              if(now-lastStatusRequest>=600&&!statusBusy){
                statusBusy=true;lastStatusRequest=now;
                void readNativeLiveStatus(token).then(status=>{
                  if(!ownsCamera()||nativeTokenRef.current!==token)return;
                  const delay=performance.now()-status.elapsedMs-offset+uncertaintyMs;
                  updateActive(observedCameraStreams(selectedPlan,lastStatus,status,delay));
                  lastStatus=status;
                }).catch(()=>{
                  if(ownsCamera()&&nativeTokenRef.current===token)updateActive([]);
                }).finally(()=>{statusBusy=false;});
              }
              if(frame&&frame.sessionId===token&&Number.isSafeInteger(frame.sequence)&&frame.sequence>previous&&
                frame.cameraId===selectedPlan.cameraId&&(frame.physicalId??undefined)===selectedPlan.physicalIds?.[0]){
                const timestamp=frame.elapsedMs+offset;
                const maxTransportAgeMs=Math.max(CAPTURE_TIMING_DEFAULTS.maxFrameGapMs,1000);
                if(Number.isFinite(timestamp)&&timestamp>lastTime&&timestamp<=now+uncertaintyMs&&
                    now-timestamp<=maxTransportAgeMs){
                  const image=decodeNativeYuv(frame);
                  if(frame.revision!==nativeStateRef.current.revision)settleUntil=now+250;
                  const settling=now<settleUntil;
                  const validStatus=receivedNow>=lastStatus.elapsedMs&&receivedNow-lastStatus.elapsedMs<=1500;
                  const batches=validStatus?frame.lensSamples?.filter(batch=>activeIds.has(batch.id)):[];
                  const lensEvidence=lensPulse.ingest(batches??[],receivedNow,frame.revision,settling||!validStatus);
                  nativeStateRef.current={revision:frame.revision,settling,streamGeneration:generation,lensPulse:lensEvidence};
                  nativeFrameRef.current={image,surface,timestamp:Math.min(now,timestamp),state:nativeStateRef.current};
                  surfaceCtx.putImageData(image,0,0);
                  if(lastTime>0 && timestamp>lastTime){const fps=1000/(timestamp-lastTime);effectiveFps=effectiveFps>0?effectiveFps*.85+fps*.15:fps;}
                  previous=frame.sequence;lastTime=timestamp;lastFresh=now;
                  nativeDiagnosticsRef.current={
                    active:true,source:'Camera2',cameraId:frame.cameraId,physicalId:frame.physicalId,
                    clock:frame.clock,sequence:frame.sequence,auxiliary:frame.auxiliary,lensPulse:lensEvidence,
                    lensSizes:frame.lensSamples?.map(({id,width,height})=>({id,width,height})),
                    torchRequested:frame.torchRequested===true,torchSupported:true,torchEvidence:frame.torchEvidence,
                    reportedAt:(frame.receivedElapsedMs??frame.elapsedMs)+offset-uncertaintyMs,
                    captureAt:timestamp,fpsEffective:effectiveFps,resolution:{width:320,height:240},
                  };
                  // El Worker puede transferir el buffer. Terminar el visor antes de avisar.
                  notifyFrameRef.current?.();
                  if(!ready){
                    ready=true;
                    rememberOpticalPlan(planSignature,selectedPlan);
                    onStreamReadyRef.current?.(nativeStream);
                  }
                }
              }
              if(now-lastFresh>3500)throw new Error('Camera2 no entrega cuadros recientes');
              window.setTimeout(()=>void poll(),Math.max(8,28-(performance.now()-started)));
            }catch(error){
              if(!ownsCamera())return;
              publishOptical('error',[],String(error));
              void stopCamera();
              window.dispatchEvent(new CustomEvent('camera-error',{detail:{type:'unknown',message:String(error)}}));
            }
          };
          void poll();
          return;
        }
        if(isNative())throw new Error('Motor Camera2 no disponible');
        // Fase 1 — stream base: perfil preferido y, si el driver no lo admite, relajado.
        let relaxed = false;
        const openWith = async (selector: MediaTrackConstraints): Promise<MediaStream> => {
          try {
            return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...selector, ...BASE_VIDEO_PROFILE } });
          } catch (error) {
            if (classifyCameraError(error) !== 'overconstrained' || !ownsCamera()) throw error;
            relaxed = true;
            return navigator.mediaDevices.getUserMedia({ audio: false, video: selector });
          }
        };
        const openDefault = () => openWith({ facingMode: { ideal: 'environment' } });
        let stream = await openDefault();
        if (!ownsCamera()) { stream.getTracks().forEach(track => track.stop()); return; }

        // Fase 2 — lente con flash: solo si la lente por defecto declara que no tiene torch.
        const selected = await selectTorchCapableStream(stream, {
          enumerateDevices: navigator.mediaDevices.enumerateDevices?.bind(navigator.mediaDevices),
          openDevice: deviceId => openWith({ deviceId: { exact: deviceId } }),
          reopenDefault: openDefault,
          isCurrent: ownsCamera,
        });
        lensSelectionRef.current = selected.selection;
        if (!selected.stream) return;
        stream = selected.stream;
        if (!ownsCamera()) { stream.getTracks().forEach(track => track.stop()); return; }
        if (selected.selection.switched) log.info('Lente con flash seleccionada por capacidad torch');
        const opened = (stream.getVideoTracks()[0]?.getSettings?.() ?? {}) as MediaTrackSettings;
        ledger.record(
          'stream', 'streamProfile', relaxed ? 'relaxed' : 'preferred',
          `${opened.width ?? 0}x${opened.height ?? 0}@${Math.round(opened.frameRate ?? 0)}`, 'verified',
        );
        streamRef.current = stream;
        const video = mountedVideo;
        if (!video) { void stopCamera(); return; }
        video.srcObject = stream;
        if (!await waitForVideo(video) || !ownsCamera()) return;

        // Publicar el stream apenas el primer cuadro es reproducible. La
        // negociación de FPS, foco y flash continúa detrás de escena; esperar
        // toda esa cola antes de avisar dejaba la guía congelada varios cientos
        // de milisegundos (o segundos en algunos drivers Android) aunque el
        // vídeo ya estuviera disponible. El estado de adquisición informa al
        // procesador cuándo terminan los controles, así que no se adelanta
        // ninguna validación fisiológica.
        onStreamReadyRef.current?.(stream);

        const track = stream.getVideoTracks()[0];
        if (track) {
          const trackWithEvents = track as MediaStreamTrack & {
            addEventListener?: (type: string, listener: EventListener) => void;
            removeEventListener?: (type: string, listener: EventListener) => void;
          };
          const onTrackEnded: EventListener = () => {
            if (!ownsCamera()) return;
            log.warn('La pista de cámara terminó durante la medición; reintentando adquisición');
            setCameraRestartToken(value => value + 1);
          };
          if (typeof trackWithEvents.addEventListener === 'function') {
            trackWithEvents.addEventListener('ended', onTrackEnded);
            detachTrackEnded = () => trackWithEvents.removeEventListener?.('ended', onTrackEnded);
          }
          let torch = { active: false, verified: false };
          await exposureRecoveryRef.current.resumeAcquisition(track, async (isCurrent, markChange) => {
            await stabilizeTrack(track, isCurrent, markChange, { ledger, phase: 'stabilize' });
            if (!isCurrent()) return;
            torch = await activateTorch(track, isCurrent, markChange);
            if (!torch.active && isCurrent()) {
              await new Promise<void>(resolve => {
                // A second immediate attempt handles drivers that apply torch
                // one event-loop turn late without blocking startup for 400 ms.
                const timer = setTimeout(resolve, 0);
                abort.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
              });
              torch = await activateTorch(track, isCurrent, markChange);
            }
            // Torch activation may reset controls on a driver. Verify the
            // acquisition modes again; never impose an arbitrary ISO/EV preset.
            if (isCurrent()) await restoreAutomatic(track, isCurrent, markChange, { ledger, phase: 'stabilize' });
          });
          if (!ownsCamera()) return;
          if (torch.active && torch.verified) log.info('Flash activado (confirmado por settings)');
          else if (torch.active) log.warn('Flash activado sin confirmación de settings');
          else log.warn('Flash no confirmado — se usará perfil de cámara tolerante');

          lastLensScanRef.current = null;
          void startLensCoLocationScan(video, { torchOn: torch.active, torchVerified: torch.verified })
            .then(result => {
              if (!ownsCamera() || streamRef.current !== stream) return;
              lastLensScanRef.current = result;
              if (result.verdict === 'lens-covered-dark') {
                toast({
                  variant: 'destructive',
                  title: 'Lente equivocada detectada',
                  description: 'El flash está activo pero la lente activa queda oscura. Apoya el dedo sobre la lente principal, junto al flash.',
                  duration: 6000,
                });
              }
            })
            .catch(error => log.debug('Escaneo lente/flash no disponible', error));
        }
      } catch (error) {
        if (!ownsCamera()) return;
        const type = classifyCameraError(error);
        publishOptical('error',[],String(error));
        log.error(`Error al inicializar cámara trasera (${type})`, error);
        void stopCamera();
        window.dispatchEvent(new CustomEvent('camera-error', {
          detail: { type, message: (error as Error)?.message || 'Error desconocido' },
        }));
      }
    };

    if (isMonitoring) void startCamera();
    else {publishOptical('idle');void stopCamera();}
    const releaseCamera = () => {
      detachTrackEnded();
      if (cameraGenerationRef.current === generation) {
        cameraGenerationRef.current++;
        void stopCamera();
      }
    };
    return () => {
      abort.abort();
      releaseCamera();
    };
  }, [isMonitoring, cameraRestartToken]);

  return (
    <>
      {/* Cámara trasera principal (fondo completo). Solo se monta mientras hay
           monitoreo activo para evitar un frame negro a pantalla completa al
           abrir la app antes de que el usuario inicie la medición. */}
      {isMonitoring && (
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            imageRendering: "pixelated",
            opacity: 1,
            pointerEvents: "none",
          }}
        />
      )}
    </>
  );
});

CameraView.displayName = "CameraView";

export default CameraView;

