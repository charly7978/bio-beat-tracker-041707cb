import { useEffect, useRef, useState } from 'react';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { LiveAlertTracker, type LiveVitalAlert } from '@/lib/measurement/liveVitalAlerts';
import type { HealthAnalysisInput } from './useHealthAnalysis';

interface UseLiveVitalAlertsInput {
  vitalSigns: VitalSignsResult;
  quality: number;
  active: boolean;
  analyzeAlert: (input: HealthAnalysisInput) => Promise<string | null>;
}

export function useLiveVitalAlerts({ vitalSigns, quality, active, analyzeAlert }: UseLiveVitalAlertsInput) {
  const trackerRef = useRef<LiveAlertTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = new LiveAlertTracker();
  const lastEvaluationRef = useRef(Number.NEGATIVE_INFINITY);
  const alertRef = useRef<LiveVitalAlert | null>(null);
  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const [alert, setAlert] = useState<LiveVitalAlert | null>(null);
  const [advice, setAdvice] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    generationRef.current++;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!active) {
      generationRef.current++;
      trackerRef.current!.reset();
      alertRef.current = null;
      lastEvaluationRef.current = Number.NEGATIVE_INFINITY;
      setAlert(null);
      setAdvice(null);
      setIsAnalyzing(false);
      return;
    }

    const now = performance.now();
    if (now - lastEvaluationRef.current < VITAL_THRESHOLDS.ESCALATION.LIVE_EVALUATE_EVERY_MS) return;
    lastEvaluationRef.current = now;
    const observation = trackerRef.current!.observe(vitalSigns, quality, now);
    if (observation.alert !== alertRef.current) {
      alertRef.current = observation.alert;
      setAlert(observation.alert);
      if (!observation.alert) {
        setAdvice(null);
        setIsAnalyzing(false);
      }
    }
    const request = observation.request;
    if (!request) return;

    const signature = request.signature;
    const generation = generationRef.current;
    const isCurrent = () => mountedRef.current && generationRef.current === generation && alertRef.current?.signature === signature;
    setAdvice(null);
    setIsAnalyzing(true);
    void analyzeAlert({ vitalSigns, quality }).then(text => {
      if (!isCurrent()) return;
      setAdvice(text);
    }).catch(() => {
      if (isCurrent()) setAdvice(null);
    }).finally(() => {
      if (isCurrent()) setIsAnalyzing(false);
    });
  }, [active, vitalSigns, quality, analyzeAlert]);

  return { alert, advice, isAnalyzing };
}
