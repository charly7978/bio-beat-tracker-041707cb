import { Capacitor, registerPlugin } from '@capacitor/core';
import type { ProcessedSignal } from '@/types/signal';

export interface BioMindStatus {
  downloaded: boolean;
  ready: boolean;
  busy: boolean;
  /** El engine se inicializó con el ejecutor de visión (GPU). */
  vision?: boolean;
  /** Bytes descargados del modelo hasta el momento (0 si no hay parcial). */
  downloadBytes?: number;
  downloadTotal?: number;
}

export interface BioMindProgress {
  /** Fase del prepare: download | verify | engine | ready. */
  phase: string;
  percent?: number;
  detail?: string;
}

interface BioMindNativePlugin {
  status(): Promise<BioMindStatus>;
  prepare(): Promise<{ ready: boolean; vision?: boolean }>;
  analyze(options: { evidence: string }): Promise<{ text: string }>;
  analyzeFrame(options: { image: string; evidence: string }): Promise<{ text: string }>;
  addListener(event: 'progress', listener: (progress: BioMindProgress) => void): Promise<{ remove(): Promise<void> }>;
}

const plugin = registerPlugin<BioMindNativePlugin>('BioMind');

export function hasNativeBioMind(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('BioMind');
}

export function getBioMindStatus(): Promise<BioMindStatus> {
  return plugin.status();
}

export function prepareBioMind(): Promise<{ ready: boolean; vision?: boolean }> {
  return plugin.prepare();
}

/** Progreso del prepare nativo: descarga %, verificación y carga del engine. */
export function addBioMindProgressListener(
  listener: (progress: BioMindProgress) => void,
): Promise<{ remove(): Promise<void> }> {
  return plugin.addListener('progress', listener);
}

/** Resumen directo del procesador, sin datos de identidad ni vitales calculados. */
export function describeOpticalState(signal: ProcessedSignal): string {
  const optics = signal.diagnostics?.previewOptics;
  const placement = signal.diagnostics?.placementEvidence;
  const continuity = signal.diagnostics?.continuity;
  const cardiac = signal.diagnostics?.cardiacMode;
  return JSON.stringify({
    timestampMs: signal.timestamp,
    contact: signal.contactState,
    fingerDetected: signal.fingerDetected,
    movement: signal.motionArtifact === true,
    quality: signal.quality,
    perfusionIndex: signal.perfusionIndex ?? null,
    hasPulsatility: signal.diagnostics?.hasPulsatility ?? null,
    pulsatilityValue: signal.diagnostics?.pulsatilityValue ?? null,
    captureStatus: signal.diagnostics?.status ?? null,
    acquisitionStage: signal.diagnostics?.acquisitionStage ?? null,
    coverage: signal.diagnostics?.coverageRatio ?? null,
    opticalSeal: signal.diagnostics?.sealRatio ?? null,
    quadrants: optics?.quadrantSeal ?? null,
    luminance: optics?.meanLuma ?? null,
    darkness: optics?.darkRatio ?? null,
    placement: placement?.placement ?? null,
    sampleObserved: continuity?.valid ?? null,
    segmentEpoch: continuity?.epoch ?? null,
    cardiacEvidence: cardiac
      ? {
          state: cardiac.state,
          proven: cardiac.proven,
          phaseCoherence: cardiac.phaseCoherence,
          timeCoherence: cardiac.timeCoherence,
          artifactRejection: cardiac.artifactRejection,
        }
      : null,
    stabilization: signal.diagnostics?.stabilizationFrame
      ? {
          accepted: signal.diagnostics.stabilizationFrame.accepted,
          input: signal.diagnostics.stabilizationFrame.input,
          output: signal.diagnostics.stabilizationFrame.output,
        }
      : null,
  });
}

export function analyzeBioMind(signal: ProcessedSignal): Promise<{ text: string }> {
  return plugin.analyze({ evidence: describeOpticalState(signal) });
}

/**
 * Evaluación con visión: un frame PNG del preview (base64, sin prefijo data:)
 * más el estado óptico estructurado. El modelo responde una directiva JSON
 * que `parseBioMindDirective` valida antes de usar.
 */
export function analyzeBioMindFrame(options: {
  imageBase64: string;
  evidence: string;
}): Promise<{ text: string }> {
  return plugin.analyzeFrame({ image: options.imageBase64, evidence: options.evidence });
}
