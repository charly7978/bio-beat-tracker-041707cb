import { Capacitor, registerPlugin } from '@capacitor/core';
import type { ProcessedSignal } from '@/types/signal';

export interface BioMindStatus {
  downloaded: boolean;
  ready: boolean;
  busy: boolean;
}

interface BioMindNativePlugin {
  status(): Promise<BioMindStatus>;
  prepare(): Promise<{ ready: boolean }>;
  analyze(options: { evidence: string }): Promise<{ text: string }>;
}

const plugin = registerPlugin<BioMindNativePlugin>('BioMind');

export function hasNativeBioMind(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('BioMind');
}

export function getBioMindStatus(): Promise<BioMindStatus> {
  return plugin.status();
}

export function prepareBioMind(): Promise<{ ready: boolean }> {
  return plugin.prepare();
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
    cardiacEvidence: cardiac?.proven ?? null,
  });
}

export function analyzeBioMind(signal: ProcessedSignal): Promise<{ text: string }> {
  return plugin.analyze({ evidence: describeOpticalState(signal) });
}
