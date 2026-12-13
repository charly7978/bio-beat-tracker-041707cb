import { useMemo } from 'react';
import { Heart, AlertTriangle, Activity, X, Shield, Clock, CheckCircle2, XCircle, Brain, Loader2, Siren } from 'lucide-react';
import { PoincarePlot } from './PoincarePlot';
import { healthRiskAnalyzer } from '@/lib/ml/riskAnalyzer';
import { interpretMeasurement } from '@/lib/sanity/measurementInterpreter';
import { evaluateEscalation } from '@/lib/sanity/escalationPolicy';
import type { IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

interface MeasurementSummaryData {
  totalBeats: number;
  arrhythmiaBeats: number;
  normalPercent: number;
  usefulMs: number;
}

interface VitalSignsState {
  heartRate: { value: number | null; status: string };
  spo2: { value: number | null; status: string };
  bloodPressure: {
    value: { systolic: number; diastolic: number } | null;
    status: string;
    calibration?: { available: boolean };
    diagnostics?: { featureQuality?: number };
  };
  arrhythmia: { value: { status: string; count: number } | null; status: string };
  respiration?: { value: number | null; status: string };
  isCalibrating?: boolean;
}

interface ResultsModalProps {
  summary: MeasurementSummaryData;
  vitalSigns: VitalSignsState;
  rrIntervals: number[];
  signalQuality: number;
  isAnalyzing: boolean;
  onClose: () => void;
  onAnalyzeAI: () => void;
  /** Snapshot del Integrity Sentinel de la sesión (opcional). */
  integritySnapshot?: IntegritySnapshot;
}

export function ResultsModal(props: ResultsModalProps) {
  if (!(props.summary.usefulMs > 0 && props.summary.totalBeats > 0 && props.vitalSigns.heartRate.status === "VALID" && (props.vitalSigns.heartRate.value ?? 0) > 0)) {
    return <div className="instrument-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80">
      <section role="dialog" aria-modal="true" aria-labelledby="missing-signal" className="instrument-dialog w-[92%] max-w-sm p-6 text-white bg-slate-950 rounded-2xl">
        <h2 id="missing-signal" className="text-xl font-semibold">Sin lectura de pulso</h2>
        <p className="my-4 text-slate-200">La señal no se estabilizó. Para volver a medir, apoyá la mano y cubrí la cámara trasera con la yema sin apretar.</p>
        <button autoFocus className="w-full py-3 rounded-lg bg-emerald-200 text-slate-950 font-semibold" onClick={props.onClose}>Volver al monitor</button>
      </section>
    </div>;
  }
  return <MeasuredResults {...props} />;
}

function MeasuredResults({
  summary,
  vitalSigns,
  rrIntervals,
  signalQuality,
  isAnalyzing,
  onClose,
  onAnalyzeAI,
  integritySnapshot,
}: ResultsModalProps) {
  const { totalBeats, arrhythmiaBeats, normalPercent } = summary;
  const normalBeats = totalBeats - arrhythmiaBeats;
  const avgBpm = (vitalSigns.heartRate.value ?? 0) > 0 ? Math.round(vitalSigns.heartRate.value!) : '--';

  const statusColor = normalPercent >= 95 ? 'emerald' : normalPercent >= 80 ? 'yellow' : 'red';
  const statusText = arrhythmiaBeats > 0 ? 'INTERVALOS IRREGULARES MARCADOS' : 'SIN INTERVALOS MARCADOS';
  const StatusIcon = normalPercent >= 95 ? CheckCircle2 : normalPercent >= 80 ? AlertTriangle : XCircle;

  const riskAssessment = useMemo(() => {
    try {
      if (vitalSigns.heartRate.value == null && vitalSigns.spo2.value == null && vitalSigns.bloodPressure.value == null) return null;
      return healthRiskAnalyzer.analyze(vitalSigns as unknown as VitalSignsResult);
    } catch {
      return null;
    }
  }, [vitalSigns]);

  // Escalamiento determinista: intérprete + política versionada sobre las
  // lecturas visibles. Solo escala sobre mediciones técnicamente válidas.
  const escalation = useMemo(() => {
    const vitalsRecord = {
      heartRate: { status: vitalSigns.heartRate.status, value: vitalSigns.heartRate.value },
      spo2: { status: vitalSigns.spo2.status, value: vitalSigns.spo2.value },
      bloodPressure: { status: vitalSigns.bloodPressure.status, value: vitalSigns.bloodPressure.value },
      respiration: vitalSigns.respiration
        ? { status: vitalSigns.respiration.status, value: vitalSigns.respiration.value }
        : undefined,
      arrhythmia: {
        status: vitalSigns.arrhythmia.status,
        value: vitalSigns.arrhythmia.value,
      },
    };
    const interpretation = interpretMeasurement({
      vitals: vitalsRecord,
      signalQuality,
      integrity: integritySnapshot,
    });
    return evaluateEscalation(vitalsRecord, interpretation);
  }, [vitalSigns, signalQuality, integritySnapshot]);

  const bgClass = statusColor === 'emerald' ? 'bg-emerald-500/10' : statusColor === 'yellow' ? 'bg-yellow-500/10' : 'bg-red-500/10';
  const textClass = statusColor === 'emerald' ? 'text-emerald-400' : statusColor === 'yellow' ? 'text-yellow-400' : 'text-red-400';
  const strokeClass = statusColor === 'emerald' ? 'stroke-emerald-400' : statusColor === 'yellow' ? 'stroke-yellow-400' : 'stroke-red-400';

  return (
    <div className="instrument-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 animate-fade-in">
      <div className="instrument-dialog bg-black border border-slate-700/50 rounded-2xl max-w-sm w-[92%] shadow-2xl flex flex-col max-h-[85vh]">

        {/* Header con estado */}
        <div className={`flex-none px-4 py-3 ${bgClass} border-b border-zinc-900 rounded-t-2xl`}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <StatusIcon className={`w-5 h-5 ${textClass}`} />
              <div>
                <h2 className="text-white text-sm font-bold tracking-wide">MEDICIÓN COMPLETADA</h2>
                <p className={`${textClass} text-[10px] font-semibold tracking-wider`}>{statusText}</p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Cerrar ventana"
              className="p-1.5 rounded-full bg-zinc-900 hover:bg-slate-700 transition-colors"
            >
              <X className="w-4 h-4 text-zinc-400" />
            </button>
          </div>
        </div>

        {/* Métricas principales */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2">

          {/* Banner de escalamiento (política versionada, no diagnóstico) */}
          {escalation.level !== 'NONE' && (() => {
            const urgent = escalation.level === 'URGENT_MEDICAL_EVALUATION' || escalation.level === 'EMERGENCY_SERVICES';
            const label =
              escalation.level === 'REPEAT_MEASUREMENT' ? 'REPETIR MEDICIÓN'
              : escalation.level === 'MONITOR_TREND' ? 'SEGUIMIENTO'
              : escalation.level === 'CONTACT_HEALTHCARE_PROFESSIONAL' ? 'CONSULTAR PROFESIONAL'
              : escalation.level === 'URGENT_MEDICAL_EVALUATION' ? 'EVALUACIÓN URGENTE'
              : 'ATENCIÓN INMEDIATA';
            return (
              <div
                className={`rounded-xl p-3 border ${
                  urgent
                    ? 'bg-red-500/10 border-red-500/40'
                    : 'bg-amber-500/10 border-amber-500/30'
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <Siren className={`w-4 h-4 ${urgent ? 'text-red-400' : 'text-amber-400'}`} />
                  <span className={`text-[10px] font-bold tracking-wider ${urgent ? 'text-red-300' : 'text-amber-300'}`}>
                    {label}
                  </span>
                </div>
                <p className="text-zinc-300 text-[11px] leading-snug">{escalation.message}</p>
                <p className="text-zinc-600 text-[8px] mt-1.5">
                  Política {escalation.policyVersion} · disparadores: {escalation.triggers.join(', ') || '—'}
                </p>
              </div>
            );
          })()}

          {/* BPM y SpO2 */}
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-zinc-950/80 rounded-xl p-3 text-center border border-zinc-900/50">
              <Heart className="w-4 h-4 text-red-400 mx-auto mb-1" fill="currentColor" />
              <div className="text-white text-2xl font-bold leading-none">{avgBpm}</div>
              <div className="text-zinc-500 text-[9px] mt-1 font-medium">BPM PROMEDIO</div>
            </div>
            <div className="bg-zinc-950/80 rounded-xl p-3 text-center border border-zinc-900/50">
              <Activity className="w-4 h-4 text-amber-300 mx-auto mb-1" />
              <div className="text-white text-2xl font-bold leading-none">
                {vitalSigns.spo2.value != null && vitalSigns.spo2.value > 0 ? Math.round(vitalSigns.spo2.value) : '--'}
                <span className="text-sm text-zinc-400">%</span>
              </div>
              <div className="text-zinc-500 text-[9px] mt-1 font-medium">SpO₂</div>
            </div>
          </div>

          {/* Presión arterial */}
          {vitalSigns.bloodPressure.value && vitalSigns.bloodPressure.value.systolic > 0 && (
            <div className="bg-zinc-950/80 rounded-xl p-3 border border-zinc-900/50 flex items-center gap-3">
              <Shield className="w-5 h-5 text-blue-400" />
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <div className="text-zinc-500 text-[9px] font-medium tracking-tight">PRESIÓN ARTERIAL</div>
                  {vitalSigns.bloodPressure.calibration?.available ? (
                    <span className="text-[8px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400">CALIBRADO</span>
                  ) : (
                    <span className="text-[8px] font-bold px-1.5 py-0.5 rounded-full bg-orange-500/20 text-orange-400">SIN CALIBRAR</span>
                  )}
                </div>
                <div className="text-white text-lg font-bold">
                  {Math.round(vitalSigns.bloodPressure.value.systolic)}/{Math.round(vitalSigns.bloodPressure.value.diastolic)}
                  <span className="text-xs text-zinc-500 ml-1">mmHg</span>
                </div>
              </div>
            </div>
          )}

          {/* Barras de ritmo */}
          <div className="bg-zinc-950/80 rounded-xl p-3 border border-zinc-900/50">
            <div className="flex items-center justify-between mb-2">
              <span className="text-zinc-400 text-[10px] font-semibold tracking-wide">ANÁLISIS DE RITMO</span>
              <div className="flex items-center gap-1">
                <Clock className="w-3 h-3 text-zinc-500" />
                <span className="text-zinc-500 text-[9px]">{Math.floor(summary.usefulMs / 1000)} s útiles</span>
              </div>
            </div>

            <div className="mb-2">
              <div className="flex justify-between items-center mb-0.5">
                <span className="text-emerald-400 text-[9px] font-medium">Sin marca</span>
                <span className="text-white text-xs font-bold">{normalBeats}</span>
              </div>
              <div className="w-full h-2 bg-zinc-900 rounded-full overflow-hidden">
                <div className="h-full bg-gradient-to-r from-emerald-600 to-emerald-400 rounded-full transition-all duration-1000 ease-out"
                  style={{ width: `${totalBeats > 0 ? (normalBeats / totalBeats) * 100 : 0}%` }} />
              </div>
            </div>

            <div>
              <div className="flex justify-between items-center mb-0.5">
                <span className="text-red-400 text-[9px] font-medium">Marcados como irregulares</span>
                <span className="text-white text-xs font-bold">{arrhythmiaBeats}</span>
              </div>
              <div className="w-full h-2 bg-zinc-900 rounded-full overflow-hidden">
                <div className={`h-full rounded-full transition-all duration-1000 ease-out ${arrhythmiaBeats > 0 ? 'bg-gradient-to-r from-red-600 to-red-400' : 'bg-slate-700'}`}
                  style={{ width: `${totalBeats > 0 ? (arrhythmiaBeats / totalBeats) * 100 : 0}%` }} />
              </div>
            </div>
          </div>

          {/* Poincaré Plot */}
          {rrIntervals && rrIntervals.length >= 2 && (
            <div className="flex justify-center my-2 animate-in fade-in zoom-in-95 duration-500">
              <PoincarePlot rrIntervals={rrIntervals} width={200} height={200} />
            </div>
          )}

          {/* Porcentaje circular */}
          <div className="flex items-center justify-center gap-4 pt-1">
            <div className="relative w-16 h-16">
              <svg viewBox="0 0 36 36" className="w-full h-full -rotate-90">
                <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  fill="none" stroke="#1e293b" strokeWidth="3" />
                <path d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                  fill="none"
                  className={strokeClass}
                  strokeWidth="3"
                  strokeDasharray={`${normalPercent}, 100`}
                  strokeLinecap="round" />
              </svg>
              <div className="absolute inset-0 flex items-center justify-center">
                <span className={`text-sm font-bold ${textClass}`}>
                  {normalPercent}%
                </span>
              </div>
            </div>
            <div>
              <div className="text-white text-xs font-semibold">Latidos sin marca</div>
              <div className="text-zinc-500 text-[9px]">{totalBeats} latidos analizados</div>
              <div className={`text-[10px] font-semibold mt-0.5 ${textClass}`}>
                {statusText}
              </div>
            </div>
          </div>

          {/* Recomendación preventiva si existe */}
          {riskAssessment && riskAssessment.recommendations.length > 0 && (
            <div className="bg-zinc-950/60 rounded-xl p-2.5 border border-zinc-900/40 text-[10px] text-zinc-400 space-y-1">
              <span className="text-[9px] font-bold uppercase text-zinc-500 block">Observación preventiva:</span>
              <p className="leading-snug">{riskAssessment.recommendations[0]}</p>
            </div>
          )}

          {/* Contexto fisiológico integral: observaciones reales, sin completar datos ausentes */}
          {riskAssessment && (
            <div className="bg-zinc-950/80 rounded-xl p-3 border border-amber-900/30 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-amber-200 text-[10px] font-semibold tracking-wide">
                  LECTURA FISIOLÓGICA INTEGRAL
                </span>
                <span className="text-zinc-400 text-[9px] tabular-nums">
                  {riskAssessment.evidence.observedCount}/5 señales
                </span>
              </div>
              {riskAssessment.evidence.context.length > 0 ? (
                <div className="space-y-1">
                  {riskAssessment.evidence.context.map((context) => (
                    <div key={context} className="text-zinc-300 text-[10px] leading-snug">
                      {context === 'PULSO_ELEVADO_CON_SATURACION_CONSERVADA'
                        ? 'Pulso elevado con saturación óptica conservada.'
                        : context === 'DESCENSO_OPTICO_Y_RESPIRACION_ELEVADA'
                          ? 'Descenso óptico y respiración elevada observados juntos.'
                          : context === 'ACTIVACION_CARDIORRESPIRATORIA'
                            ? 'Pulso y frecuencia respiratoria elevados simultáneamente.'
                            : context === 'PULSO_Y_PRESION_ELEVADOS'
                              ? 'Pulso y presión estimada elevados simultáneamente.'
                              : context}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-zinc-400 text-[10px]">
                  {riskAssessment.evidence.observedCount < 3
                    ? 'Información parcial: el sistema no presupone valores normales.'
                    : 'Sin coincidencias adicionales entre las señales disponibles.'}
                </div>
              )}
              <div className="text-zinc-500 text-[9px] leading-snug">
                La relación entre parámetros aporta contexto y no reemplaza las mediciones ópticas.
              </div>
            </div>
          )}

          {/* Botón Análisis AI */}
          <button
            onClick={onAnalyzeAI}
            disabled={isAnalyzing}
            className="instrument-primary-action w-full mt-2 flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-semibold text-sm transition-all disabled:opacity-50"
          >
            {isAnalyzing ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Analizando...</>
            ) : (
              <><Brain className="w-4 h-4" /> Análisis AI de Salud</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}


