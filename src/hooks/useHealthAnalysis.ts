import { useState, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { createLogger } from '@/utils/logger';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { createHealthAnalysisPayload } from '@/lib/measurement/healthAnalysisPayload';
import { toast } from '@/hooks/use-toast';

const log = createLogger('useHealthAnalysis');

export interface HealthAnalysisInput {
  vitalSigns: VitalSignsResult;
  quality: number;
}

export const useHealthAnalysis = () => {
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const analysisInFlightRef = useRef(false);

  const requestAnalysis = useCallback(async (payload: Record<string, unknown>): Promise<string> => {
    const { data: result, error } = await supabase.functions.invoke('analyze-vitals', { body: payload });
    if (error) throw new Error(error.message || 'Error al analizar');
    if (typeof result?.analysis !== 'string' || !result.analysis.trim()) {
      throw new Error('La IA no devolvió un consejo utilizable.');
    }
    return result.analysis.trim();
  }, []);

  const analyzeVitals = useCallback(async (data: HealthAnalysisInput) => {
    if (analysisInFlightRef.current) return;
    const payload = createHealthAnalysisPayload(data.vitalSigns, data.quality, 'full');
    if (!payload) {
      toast({
        title: 'Datos insuficientes',
        description: 'Se necesita al menos una lectura válida y señal suficiente para el análisis.',
        variant: 'destructive',
        duration: 3500,
      });
      return;
    }

    analysisInFlightRef.current = true;
    setIsAnalyzing(true);
    setAnalysis(null);
    try {
      setAnalysis(await requestAnalysis(payload));
    } catch (err: unknown) {
      log.error('Error análisis AI:', err);
      const msg = err instanceof Error ? err.message : 'Error desconocido';
      if (msg.includes('429') || msg.includes('rate')) {
        toast({ title: 'Demasiadas solicitudes', description: 'Intenta de nuevo en unos segundos.', variant: 'destructive', duration: 4000 });
      } else if (msg.includes('402') || msg.includes('payment') || msg.includes('créditos')) {
        toast({ title: 'Créditos agotados', description: 'Añade créditos para usar el análisis AI.', variant: 'destructive', duration: 4000 });
      } else {
        toast({ title: 'Error de análisis', description: msg, variant: 'destructive', duration: 4000 });
      }
    } finally {
      analysisInFlightRef.current = false;
      setIsAnalyzing(false);
    }
  }, [requestAnalysis]);

  /** Vía silenciosa para alertas en vivo: el panel conserva su consejo clínico si falla. */
  const analyzeAlert = useCallback(async (data: HealthAnalysisInput): Promise<string | null> => {
    const payload = createHealthAnalysisPayload(data.vitalSigns, data.quality, 'alert');
    if (!payload) return null;
    try {
      return await requestAnalysis(payload);
    } catch (err: unknown) {
      log.warn('Consejo IA de alerta no disponible', err);
      return null;
    }
  }, [requestAnalysis]);

  const clearAnalysis = useCallback(() => setAnalysis(null), []);
  return { analysis, isAnalyzing, analyzeVitals, analyzeAlert, clearAnalysis };
};
