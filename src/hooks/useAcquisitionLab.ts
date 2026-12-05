import { useCallback, useRef, useState } from 'react';
import { AcquisitionTraceRecorder, type AcquisitionTrace } from '@/lib/finger/acquisitionTrace';
import type { AcquisitionLabMessage, AcquisitionLabOptions, AcquisitionVariant } from '@/lib/finger/acquisitionLabEvents';

export function useAcquisitionLab() {
  const recorder = useRef<AcquisitionTraceRecorder | null>(null);
  const active = useRef<number | null>(null);
  const nextToken = useRef(0);
  const localCapture = useRef(false);
  const confirmed = useRef(false);
  const [isRecording, setIsRecording] = useState(false);
  const [completed, setCompleted] = useState<AcquisitionTrace | null>(null);

  const start = useCallback((variant: AcquisitionVariant): AcquisitionLabOptions => {
    if (!recorder.current) recorder.current = new AcquisitionTraceRecorder();
    if (recorder.current.isActive) {
      setCompleted(recorder.current.finish('interrupted'));
    }
    const token = ++nextToken.current;
    active.current = token;
    localCapture.current = true;
    confirmed.current = false;
    recorder.current.start(variant);
    setIsRecording(true);
    return { token, variant };
  }, []);

  const startNormal = useCallback(() => {
    if (recorder.current?.isActive) {
      setCompleted(recorder.current.finish('interrupted'));
      setIsRecording(false);
    }
    active.current = null;
    localCapture.current = false;
  }, []);

  const record = useCallback(({ token, event }: AcquisitionLabMessage) => {
    const target = recorder.current;
    if (!target || token !== active.current || !target.isActive) return;
    switch (event.type) {
      case 'frame':
        target.recordFrameAck(event.frameId, event.captureTimestamp);
        break;
      case 'observation':
        target.recordObservation(event.requestId, event.snapshot);
        break;
      case 'proposal':
        target.recordProbe(event.requestId, event.probe);
        break;
      case 'application':
        target.recordApplication(event.requestId, event.probe, event.applied);
        break;
      case 'outcome':
        target.recordOutcome(event.requestId, event.result.probe, event.result.verdict, undefined, event.result.rollback);
        break;
    }
  }, []);

  const finish = useCallback((reason?: 'stopped' | 'camera_error' | 'interrupted') => {
    if (!recorder.current?.isActive) return;
    const trace = recorder.current.finish(reason ?? (confirmed.current ? 'completed' : 'stopped'));
    active.current = null;
    setIsRecording(false);
    if (trace) setCompleted(trace);
  }, []);

  const acknowledgeStop = useCallback((token: number) => {
    if (active.current === token) finish();
  }, [finish]);

  const markCameraReady = useCallback(() => {
    recorder.current?.markCameraReady();
  }, []);

  const markSignalConfirmed = useCallback((epoch?: number) => {
    if (!recorder.current?.isActive || confirmed.current) return;
    confirmed.current = true;
    recorder.current.markSignalConfirmed(epoch);
  }, []);

  const isLocalCapture = useCallback(() => localCapture.current, []);

  return {
    start, startNormal, record, finish, acknowledgeStop, markCameraReady, markSignalConfirmed,
    isLocalCapture, isRecording, completed,
  };
}
