import { useState, useEffect, useCallback } from 'react';
import {
  Sliders,
  X,
  User,
  Activity,
  Shield,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { bpCalibrationRejection, buildCalibrationUpdates, checkPulseReference } from '@/lib/measurement/calibrationUpdates';
import { CalibrationManager } from '@/modules/vital-signs/CalibrationManager';
import {
  buildBpPhysicalCalibration,
  buildSpo2OpticalProfile,
  normalizeOpticalEnvironment,
  resolveSpo2OpticalState,
  type BpMorphologyIndices,
  type OpticalEnvironment,
  type SpO2OpticalState,
} from '@/lib/vitals/opticalCalibrationModel';
import { supabase } from '@/integrations/supabase/client';
import { clearLocalMeasurements, decryptLocalMeasurements } from '@/hooks/useSaveMeasurement';
import { toast } from '@/hooks/use-toast';
import { SessionRecordingSettings } from '@/components/SessionRecordingSettings';
import { AcousticContextSettings } from '@/components/AcousticContextSettings';
import { FacePulseSettings } from '@/components/FacePulseSettings';
import { EmailAuthForm } from '@/components/EmailAuthForm';
import { createLogger } from '@/utils/logger';
import { CALIBRATION_CONFIG } from '@/config/vitalThresholds';
import type { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';

const log = createLogger('SettingsModal');
const CALIBRATION_TTL_MS = CALIBRATION_CONFIG.EXPIRATION_DAYS * 24 * 60 * 60 * 1000;

export interface HistoricalMeasurement {
  id: string;
  heart_rate: number;
  spo2: number;
  systolic: number;
  diastolic: number;
  arrhythmia_count: number;
  quality: number;
  measured_at: string;
  isCloud?: boolean;
}

interface ActiveUser {
  id: string;
  email?: string;
}

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  lastValidResults: VitalSignsResult | null;
  onCalibrationUpdated: (updatedSigns: Partial<VitalSignsResult>) => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  lastValidResults,
  onCalibrationUpdated,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<'profile' | 'calibration' | 'history' | 'account'>('profile');

  // Perfil antropométrico
  const [age, setAge] = useState<string>('');
  const [height, setHeight] = useState<string>('');
  const [weight, setWeight] = useState<string>('');
  const [gender, setGender] = useState<'male' | 'female'>('male');

  // Calibración manual
  const [refSys, setRefSys] = useState<string>('');
  const [refDia, setRefDia] = useState<string>('');
  const [refSpo2, setRefSpo2] = useState<string>('');
  const [refPulse, setRefPulse] = useState<string>('');

  // Historial y cuenta
  const [history, setHistory] = useState<HistoricalMeasurement[]>([]);
  const [currentUser, setCurrentUser] = useState<ActiveUser | null>(null);

  // Cargar datos antropométricos iniciales
  useEffect(() => {
    const profile = CalibrationManager.getInstance().getAnthropometric();
    if (profile) {
      setAge(profile.ageYears.toString());
      setHeight(profile.heightCm.toString());
      setWeight(profile.weightKg.toString());
      setGender(profile.isMale ? 'male' : 'female');
    }
  }, []);

  const fetchHistory = useCallback(async () => {
    let formattedLocal: HistoricalMeasurement[] = [];
    try {
      const localData = await decryptLocalMeasurements();
      const typedLocal = localData as HistoricalMeasurement[];
      formattedLocal = typedLocal.map((m: HistoricalMeasurement) => ({
        ...m,
        isCloud: false,
      }));
    } catch (err) {
      log.error('Error fetching local history:', err);
      toast({
        title: 'Historial local no disponible',
        description: 'No se pudo acceder al historial local. Los datos se conservaron.',
        duration: 5000,
      });
    }

    let cloudData: HistoricalMeasurement[] = [];
    let cloudFetchFailed = false;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data, error } = await supabase
          .from('measurements')
          .select('id,heart_rate,spo2,systolic,diastolic,arrhythmia_count,quality,measured_at')
          .eq('user_id', user.id)
          .order('measured_at', { ascending: false });
        if (error) throw error;
        if (data) {
          cloudData = data.map((m: HistoricalMeasurement) => ({
            ...m,
            isCloud: true,
          }));
        }
      }
    } catch (err) {
      cloudFetchFailed = true;
      log.error('Error fetching cloud history:', err);
    }

    if (cloudFetchFailed && formattedLocal.length === 0) return;

    const combined = [...formattedLocal, ...cloudData].sort(
      (a, b) => new Date(b.measured_at).getTime() - new Date(a.measured_at).getTime()
    );
    setHistory(combined);
  }, []);

  useEffect(() => {
    let active = true;
    // Keep the auth listener synchronous: calling Auth again here can lock
    // the session update and leave sign-in/sign-out promises pending.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setCurrentUser(session?.user ?? null);
    });
    void supabase.auth.getUser().then(({ data: { user } }) => {
      if (active) setCurrentUser(user ?? null);
    }).catch(() => { if (active) setCurrentUser(null); });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    if (isOpen) void fetchHistory();
  }, [isOpen, fetchHistory, currentUser?.id]);

  const handleSaveProfile = useCallback(() => {
    const ageVal = parseInt(age, 10);
    const heightVal = parseInt(height, 10);
    const weightVal = parseInt(weight, 10);

    if (isNaN(ageVal) || ageVal < 1 || ageVal > 120) {
      toast({ title: 'Error', description: 'Por favor introduce una edad válida (1-120 años).' });
      return;
    }
    if (isNaN(heightVal) || heightVal < 50 || heightVal > 250) {
      toast({ title: 'Error', description: 'Por favor introduce una altura válida (50-250 cm).' });
      return;
    }
    if (isNaN(weightVal) || weightVal < 10 || weightVal > 300) {
      toast({ title: 'Error', description: 'Por favor introduce un peso válido (10-300 kg).' });
      return;
    }

    const profile = {
      ageYears: ageVal,
      heightCm: heightVal,
      weightKg: weightVal,
      isMale: gender === 'male',
    };
    CalibrationManager.getInstance().setAnthropometric(profile);

    toast({
      title: 'Perfil Guardado',
      description: 'El perfil fisiológico se aplicó al motor de presión arterial.',
      duration: 3000,
    });
  }, [age, height, weight, gender]);

  const handleCalibrateReference = useCallback((bpOnly = false) => {
    const sysVal = refSys.trim() ? Number(refSys) : NaN;
    const diaVal = refDia.trim() ? Number(refDia) : NaN;
    const spo2Val = bpOnly ? NaN : parseInt(refSpo2, 10);
    const calib = CalibrationManager.getInstance();

    if (!lastValidResults) {
      toast({
        title: 'Sin medición',
        description: 'Completa una medición con señal óptica válida antes de calibrar.',
      });
      return;
    }

    const spo2Measurement = lastValidResults.spo2;
    const bpMeasurement = lastValidResults.bloodPressure;
    const environment = normalizeOpticalEnvironment(
      (bpOnly ? bpMeasurement.diagnostics?.opticalEnvironment : bpMeasurement.diagnostics?.opticalEnvironment ??
        spo2Measurement.diagnostics?.opticalEnvironment) as Partial<OpticalEnvironment> | undefined,
    );
    const now = Date.now();

    // El pulso va primero: si la medición no coincide con el instrumento real,
    // tampoco sirve para anclar oxígeno ni presión.
    const pulseVal = bpOnly ? NaN : parseInt(refPulse, 10);
    let pulseCheck: ReturnType<typeof checkPulseReference> = null;
    if (pulseVal) {
      if (pulseVal < CALIBRATION_CONFIG.PULSE_REFERENCE_MIN_BPM || pulseVal > CALIBRATION_CONFIG.PULSE_REFERENCE_MAX_BPM) {
        toast({
          title: 'Valores fuera de rango',
          description: `El pulso de referencia debe situarse entre ${CALIBRATION_CONFIG.PULSE_REFERENCE_MIN_BPM} y ${CALIBRATION_CONFIG.PULSE_REFERENCE_MAX_BPM} lpm.`,
        });
        return;
      }
      pulseCheck = checkPulseReference(lastValidResults.heartRate, pulseVal);
      if (!pulseCheck) {
        toast({
          title: 'Medición no calibrable',
          description: 'No hay un pulso medido válido en esta medición. Repite la medición.',
        });
        return;
      }
      if (!pulseCheck.matches) {
        toast({
          title: 'El pulso no coincide',
          description: `La app midió ${Math.round(lastValidResults.heartRate.value!)} lpm y la referencia indica ${pulseVal} lpm. Mide con ambos al mismo tiempo y repite; no se guardó ninguna calibración.`,
          duration: 6000,
        });
        return;
      }
    }

    let calibratedBP = false;
    let calibratedSpo2 = false;
    let spo2Ratio = NaN;
    let spo2Profile: ReturnType<typeof buildSpo2OpticalProfile> = null;

    if (bpOnly || refSys.trim() || refDia.trim()) {
      if (!Number.isFinite(sysVal) || !Number.isFinite(diaVal) || sysVal < 70 || sysVal > 220 || diaVal < 40 || diaVal > 130) {
        toast({
          title: 'Valores fuera de rango',
          description: 'Sistólica: 70-220 mmHg, Diastólica: 40-130 mmHg.',
        });
        return;
      }
      const rejection = bpCalibrationRejection(bpMeasurement);
      if (rejection) {
        toast({
          title: 'Medición no calibrable',
          description: rejection,
        });
        return;
      }

      const rawIndices = bpMeasurement.diagnostics?.morphologyIndices as
        | Partial<BpMorphologyIndices>
        | undefined;
      const indices: BpMorphologyIndices | null =
        rawIndices &&
        Number.isFinite(rawIndices.resistanceIndex) &&
        Number.isFinite(rawIndices.complianceIndex) &&
        Number.isFinite(rawIndices.reflectionIndex)
          ? {
            resistanceIndex: rawIndices.resistanceIndex!,
            complianceIndex: rawIndices.complianceIndex!,
            reflectionIndex: rawIndices.reflectionIndex!,
          }
          : null;

      if (!indices) {
        toast({
          title: 'Medición no calibrable',
          description: 'No hay índices morfológicos de esta medición. Repite la medición con el dedo bien apoyado.',
        });
        return;
      }

      const optical = buildBpPhysicalCalibration({
        referenceSystolic: sysVal,
        referenceDiastolic: diaVal,
        indices,
        environment,
        createdAt: now,
      });
      if (!optical) {
        toast({
          title: 'Referencia incompatible',
          description: 'La referencia no produce un estado hemodinámico fisiológico coherente.',
        });
        return;
      }

      calib.addProfile({
        id: `bp_${now}`,
        type: 'BP',
        deviceId: 'camera_ppg',
        modelName: 'Windkessel físico (referencia de tensiómetro)',
        coefficients: {},
        referenceValues: { systolic: sysVal, diastolic: diaVal },
        optical,
        createdAt: now,
        expiresAt: now + CALIBRATION_TTL_MS,
        method: 'cuff_reference_windkessel',
      });
      calibratedBP = true;
    }

    if (spo2Val) {
      if (spo2Val < 70 || spo2Val > 100) {
        toast({
          title: 'Valores fuera de rango',
          description: 'El valor de SpO2 debe situarse entre 70% y 100%.',
        });
        return;
      }
      if (spo2Measurement.value === null) {
        toast({
          title: 'Medición no calibrable',
          description: 'No hay una estimación de SpO₂ vigente. Repite la medición.',
        });
        return;
      }
      if ((spo2Measurement.signalQuality?.sqi ?? 0) < 50) {
        toast({
          title: 'Señal insuficiente',
          description: 'La calidad de señal de la medición es baja. Repite la medición antes de calibrar.',
        });
        return;
      }

      const opticalModel = spo2Measurement.diagnostics?.opticalModel as SpO2OpticalState | undefined;
      const rawRatio = opticalModel?.ratio ?? spo2Measurement.diagnostics?.rValue;
      spo2Ratio = typeof rawRatio === 'number' && Number.isFinite(rawRatio) ? rawRatio : NaN;
      if (!Number.isFinite(spo2Ratio)) {
        toast({
          title: 'Medición no calibrable',
          description: 'No hay cociente óptico R de esta medición. Repite la medición con señal estable.',
        });
        return;
      }

      spo2Profile = buildSpo2OpticalProfile({
        referenceSpo2: spo2Val,
        ratio: spo2Ratio,
        environment,
        createdAt: now,
      });
      if (!spo2Profile) {
        toast({
          title: 'Referencia incompatible',
          description: 'La referencia no produce una relación de camino pulsátil físicamente válida.',
        });
        return;
      }

      calib.addProfile({
        id: `spo2_${now}`,
        type: 'SPO2',
        deviceId: 'camera_ppg',
        modelName: 'Beer–Lambert modificada (HbO2/Hb)',
        coefficients: {},
        referenceValues: { spo2: spo2Val },
        optical: spo2Profile,
        createdAt: now,
        expiresAt: now + CALIBRATION_TTL_MS,
        method: 'oximeter_reference_mbll',
      });
      calibratedSpo2 = true;
    }

    if (pulseCheck) {
      calib.addProfile({
        id: `hr_${now}`,
        type: 'HR',
        deviceId: 'camera_ppg',
        modelName: 'Comprobación de pulso contra instrumento',
        coefficients: {},
        referenceValues: { heartRate: pulseVal, differenceBpm: pulseCheck.differenceBpm },
        createdAt: now,
        expiresAt: now + CALIBRATION_TTL_MS,
        method: 'pulse_reference_check',
      });
      setRefPulse('');
    }

    if (calibratedBP || calibratedSpo2) {
      setRefSys('');
      setRefDia('');
      if (!bpOnly) setRefSpo2('');

      const updates: Partial<VitalSignsResult> = {};
      if (calibratedBP) {
        updates.bloodPressure = {
          ...lastValidResults.bloodPressure,
          calibration: calib.getCalibrationInfo('BP'),
        };
      }
      if (calibratedSpo2) {
        const opticalState = spo2Profile
          ? resolveSpo2OpticalState({
            ratio: spo2Ratio,
            environment,
            profile: spo2Profile,
          })
          : null;
        const next = buildCalibrationUpdates(lastValidResults, {
          spo2Value: opticalState?.saturationPct,
        });
        const spo2Update = next.spo2 ?? lastValidResults.spo2;
        updates.spo2 = { ...spo2Update, calibration: calib.getCalibrationInfo('SPO2') };
      }
      if (updates.bloodPressure || updates.spo2) {
        onCalibrationUpdated(updates);
      }

      toast({
        title: bpOnly ? 'Calibración de presión guardada' : 'Calibración física guardada',
        description: bpOnly ? 'Se guardó la referencia del tensiómetro con el apoyo del dedo medido. El pulso no se modificó; la presión sigue siendo una estimación experimental.' : 'El modelo se ajustó con la referencia real y las condiciones ópticas medidas.',
        duration: 3500,
      });
    } else if (pulseCheck) {
      toast({
        title: 'Pulso comprobado',
        description: 'El pulso medido coincide con la referencia. El pulso no se corrige: se cuenta latido a latido.',
        duration: 3500,
      });
    } else {
      toast({
        title: 'Atención',
        description: 'Introduce al menos un valor de referencia para calibrar.',
      });
    }
  }, [refSys, refDia, refSpo2, refPulse, lastValidResults, onCalibrationUpdated]);

  const handleClearHistory = useCallback(async () => {
    if (!window.confirm('¿Deseas vaciar el historial local de este dispositivo?')) return;
    try {
      await clearLocalMeasurements();
      await fetchHistory();
      toast({ title: 'Historial eliminado', description: 'El historial local ha sido limpiado.' });
    } catch (err) {
      log.error('Error clearing local history:', err);
      toast({
        title: 'Error al limpiar',
        description: 'No se pudo vaciar el historial local.',
      });
    }
  }, [fetchHistory]);

  const handleExportCSV = useCallback(() => {
    if (history.length === 0) {
      toast({ title: 'Sin datos', description: 'No hay mediciones para exportar.' });
      return;
    }
    let csvContent = 'data:text/csv;charset=utf-8,';
    csvContent += 'Fecha,Origen,Pulso (bpm),SpO2 (%),Presion Sistolica (mmHg),Presion Diastolica (mmHg),Latidos Irregulares\n';

    history.forEach((m) => {
      const date = new Date(m.measured_at).toISOString();
      const origin = m.isCloud ? 'Nube' : 'Local';
      const hr = m.heart_rate ?? '';
      const spo2 = m.spo2 ?? '';
      const sys = m.systolic ?? '';
      const dia = m.diastolic ?? '';
      const arr = m.arrhythmia_count ?? 0;
      csvContent += `"${date}","${origin}",${hr},${spo2},${sys},${dia},${arr}\n`;
    });

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `historial_bio_beat_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }, [history]);

  const handleSignOut = useCallback(async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      toast({ title: 'Sesión cerrada', description: 'Se ha cerrado la sesión exitosamente.' });
    } catch (error: unknown) {
      const err = error as Error;
      toast({ title: 'Error', description: err.message || 'Error al cerrar sesión.' });
    }
  }, []);

  if (!isOpen) return null;

  return (
    <div className="instrument-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-fade-in">
      <div className="instrument-dialog bg-black/95 border border-zinc-900/80 rounded-2xl max-w-sm w-[92%] shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in zoom-in-95 duration-200">
        
        {/* Header */}
        <div className="instrument-dialog-header px-4 pt-3 bg-gradient-to-r from-slate-900 to-slate-950 border-b border-zinc-900 flex flex-col">
          <div className="flex items-center justify-between pb-2">
            <div className="flex items-center gap-2">
              <Sliders className="w-5 h-5 text-emerald-400" />
              <div>
                <h2 className="text-white text-sm font-bold tracking-wide uppercase">Ajustes del Sistema</h2>
                <p className="text-zinc-500 text-[8px] font-medium tracking-wider uppercase">Calibración y Gestión</p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Cerrar ventana"
              className="settings-close p-1.5 rounded-full"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Tabs */}
          <div className="settings-tabs flex text-[10px] font-bold">
            <button
              onClick={() => setActiveTab('profile')}
              className={`flex-1 py-2 text-center transition-colors border-b-2 ${activeTab === 'profile' ? 'border-emerald-500 text-emerald-400 bg-emerald-500/5' : 'border-transparent text-zinc-500 hover:text-slate-300'}`}
            >
              PERFIL
            </button>
            <button
              onClick={() => setActiveTab('calibration')}
              className={`flex-1 py-2 text-center transition-colors border-b-2 ${activeTab === 'calibration' ? 'border-emerald-500 text-emerald-400 bg-emerald-500/5' : 'border-transparent text-zinc-500 hover:text-slate-300'}`}
            >
              CALIBRACIÓN
            </button>
            <button
              onClick={() => setActiveTab('history')}
              className={`flex-1 py-2 text-center transition-colors border-b-2 ${activeTab === 'history' ? 'border-emerald-500 text-emerald-400 bg-emerald-500/5' : 'border-transparent text-zinc-500 hover:text-slate-300'}`}
            >
              HISTORIAL ({history.length})
            </button>
            <button
              onClick={() => setActiveTab('account')}
              className={`flex-1 py-2 text-center transition-colors border-b-2 ${activeTab === 'account' ? 'border-emerald-500 text-emerald-400 bg-emerald-500/5' : 'border-transparent text-zinc-500 hover:text-slate-300'}`}
            >
              NUBE
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4">

          {/* TAB: PERFIL */}
          {activeTab === 'profile' && (
            <div className="settings-tab-panel space-y-4">
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 text-zinc-400 text-[10px] font-bold uppercase tracking-wider">
                  <User className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Perfil Fisiológico Antropométrico</span>
                </div>

                <div className="settings-panel rounded-xl p-3.5 space-y-3.5">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Edad (años)</label>
                      <input
                        type="number"
                        value={age}
                        onChange={(e) => setAge(e.target.value)}
                        className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                        placeholder="35"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Sexo Biológico</label>
                      <div className="settings-well grid grid-cols-2 gap-1 p-0.5 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setGender('male')}
                          className={`py-1 text-[10px] font-bold rounded ${gender === 'male' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'text-zinc-500 hover:text-white'}`}
                        >
                          MASC
                        </button>
                        <button
                          type="button"
                          onClick={() => setGender('female')}
                          className={`py-1 text-[10px] font-bold rounded ${gender === 'female' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'text-zinc-500 hover:text-white'}`}
                        >
                          FEM
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Altura (cm)</label>
                      <input
                        type="number"
                        value={height}
                        onChange={(e) => setHeight(e.target.value)}
                        className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                        placeholder="172"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Peso (kg)</label>
                      <input
                        type="number"
                        value={weight}
                        onChange={(e) => setWeight(e.target.value)}
                        className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                        placeholder="70"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveProfile}
                    className="settings-primary w-full py-2 rounded-lg font-bold text-[11px] flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" /> GUARDAR PERFIL
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB: CALIBRACIÓN */}
          {activeTab === 'calibration' && (
            <div className="settings-tab-panel space-y-4">
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 text-zinc-400 text-[10px] font-bold uppercase tracking-wider">
                  <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Calibración Cruzada con Dispositivo Clínico</span>
                </div>

                <p className="text-[10px] text-zinc-500 leading-relaxed">
                  Calibración específica de presión arterial con tensiómetro, independiente
                  del pulso. Requiere una medición con apoyo del dedo óptimo. Las estimaciones
                  siguen siendo experimentales, incluso después de calibrar.
                </p>

                <div className="settings-panel rounded-xl p-3.5 space-y-3.5">
                  {lastValidResults ? (
                    <>
                      <div className="settings-well rounded-lg p-2.5 text-[10px] space-y-1">
                        <span className="text-zinc-500 font-semibold block uppercase">Última lectura:</span>
                        <div className="flex flex-wrap justify-between gap-x-3 text-white font-bold">
                          <span>
                            Pulso: {lastValidResults.heartRate.status === 'VALID' && lastValidResults.heartRate.value ? `${Math.round(lastValidResults.heartRate.value)} lpm` : 'No detectado'}
                          </span>
                          <span>
                            PA: {lastValidResults.bloodPressure.value ? `${Math.round(lastValidResults.bloodPressure.value.systolic)}/${Math.round(lastValidResults.bloodPressure.value.diastolic)} mmHg` : 'No detectada'}
                          </span>
                          <span>
                            SpO₂: {lastValidResults.spo2.value ? `${Math.round(lastValidResults.spo2.value)}%` : 'No detectado'}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-2.5">
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label htmlFor="ref-sys" className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Ref. Sistólica (mmHg)</label>
                            <input
                              id="ref-sys"
                              type="number"
                              value={refSys}
                              onChange={(e) => setRefSys(e.target.value)}
                              className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              placeholder="120"
                            />
                          </div>
                          <div className="space-y-1">
                            <label htmlFor="ref-dia" className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Ref. Diastólica (mmHg)</label>
                            <input
                              id="ref-dia"
                              type="number"
                              value={refDia}
                              onChange={(e) => setRefDia(e.target.value)}
                              className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              placeholder="80"
                            />
                          </div>
                        </div>

                        <p className="text-[10px] text-zinc-500 leading-relaxed">
                          Presión arterial: ingresá la lectura de un tensiómetro tomada en el mismo
                          momento, sentado y con el brazo apoyado. Este ajuste es independiente del pulso.
                          Solo se guarda con apoyo del dedo óptimo; no corrige una onda deformada por apretar.
                          No sustituye al tensiómetro ni valida exactitud clínica.
                        </p>
                        <button type="button" onClick={() => handleCalibrateReference(true)}
                          className="settings-primary w-full py-2 rounded-lg font-bold text-[11px]">
                          CALIBRAR SOLO PRESIÓN ARTERIAL
                        </button>

                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label htmlFor="ref-spo2" className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Ref. SpO₂ (%)</label>
                            <input
                              id="ref-spo2"
                              type="number"
                              value={refSpo2}
                              onChange={(e) => setRefSpo2(e.target.value)}
                              className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              placeholder="98"
                            />
                          </div>
                          <div className="space-y-1">
                            <label htmlFor="ref-pulse" className="text-[10px] text-zinc-500 font-bold uppercase tracking-wide">Ref. Pulso (lpm)</label>
                            <input
                              id="ref-pulse"
                              type="number"
                              value={refPulse}
                              onChange={(e) => setRefPulse(e.target.value)}
                              className="settings-input w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                              placeholder="72"
                            />
                          </div>
                        </div>
                        <p className="text-[10px] text-zinc-500 leading-relaxed">
                          En la calibración conjunta, toma las lecturas reales al mismo tiempo.
                          Si ingresás un pulso que no coincide, no se guarda el ajuste conjunto.
                          El botón de solo presión no usa esa referencia de pulso.
                        </p>

                        <button
                          type="button"
                          onClick={() => handleCalibrateReference()}
                          className="settings-primary w-full py-2 rounded-lg font-bold text-[11px] flex items-center justify-center gap-1.5"
                        >
                          <Activity className="w-3.5 h-3.5" /> CALIBRAR DISPOSITIVO
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-4 space-y-2">
                      <AlertTriangle className="w-6 h-6 text-amber-500 mx-auto" />
                      <p className="text-zinc-400 text-[10px] font-semibold leading-relaxed">
                        Completa una medición previa para calibrar con tus valores de referencia.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Estado de Calibraciones */}
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 text-zinc-400 text-[10px] font-bold uppercase tracking-wider">
                  <Shield className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Calibraciones Activas</span>
                </div>

                <div className="settings-panel rounded-xl p-3.5 space-y-2 text-[10px] font-semibold text-zinc-400">
                  <div className="flex justify-between items-center py-1 border-b border-zinc-900/50">
                    <span>Presión Arterial (BP)</span>
                    {CalibrationManager.getInstance().getCalibrationInfo('BP').available ? (
                      <span className="text-emerald-400 font-bold uppercase">Activo (Válido)</span>
                    ) : (
                      <span className="text-slate-600 uppercase">Sin calibrar</span>
                    )}
                  </div>
                  <div className="flex justify-between items-center py-1 border-b border-zinc-900/50">
                    <span>Pulso</span>
                    {(() => {
                      const pulse = CalibrationManager.getInstance().getPulseVerification();
                      return pulse ? (
                        <span className="text-emerald-400 font-bold uppercase">
                          Comprobado ({pulse.differenceBpm >= 0 ? '+' : '−'}{Math.abs(pulse.differenceBpm).toFixed(1)} lpm)
                        </span>
                      ) : (
                        <span className="text-slate-600 uppercase">Sin comprobar</span>
                      );
                    })()}
                  </div>
                  <div className="flex justify-between items-center py-1">
                    <span>Oxígeno en Sangre (SpO2)</span>
                    {CalibrationManager.getInstance().getCalibrationInfo('SPO2').available ? (
                      <span className="text-emerald-400 font-bold uppercase">Activo (Válido)</span>
                    ) : (
                      <span className="text-slate-600 uppercase">Sin calibrar</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB: HISTORIAL */}
          {activeTab === 'history' && (
            <div className="settings-tab-panel space-y-4">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleExportCSV}
                  className="settings-secondary flex-1 py-2 rounded-xl font-bold text-xs flex items-center justify-center gap-2"
                >
                  <Activity className="w-4 h-4 text-amber-300" /> EXPORTAR CSV
                </button>
                <button
                  type="button"
                  onClick={handleClearHistory}
                  className="px-4 py-2 rounded-xl bg-red-950/20 border border-red-900/40 text-red-400 hover:bg-red-950/40 font-bold text-xs transition-all"
                >
                  LIMPIAR
                </button>
              </div>

              <SessionRecordingSettings signedIn={!!currentUser} />

              <FacePulseSettings />
              <AcousticContextSettings />

              <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                {history.length > 0 ? (
                  history.map((m: HistoricalMeasurement) => {
                    const dateStr = new Date(m.measured_at).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    return (
                      <div key={m.id} className="settings-panel rounded-xl p-3 space-y-2 relative">
                        <div className="flex justify-between items-center">
                          <span className="text-[10px] text-zinc-500 font-bold uppercase">{dateStr}</span>
                          {m.isCloud ? (
                            <span className="text-[8px] font-bold px-1.5 py-0.5 rounded-full bg-indigo-500/20 text-indigo-400">NUBE</span>
                          ) : (
                            <span className="text-[8px] font-bold px-1.5 py-0.5 rounded-full bg-zinc-900 text-zinc-400">LOCAL</span>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="settings-well rounded-lg py-1">
                            <span className="text-zinc-500 text-[8px] block font-bold">PULSO</span>
                            <span className="text-white text-xs font-bold">{m.heart_rate || '--'} <span className="text-[8px] text-zinc-400">bpm</span></span>
                          </div>
                          <div className="settings-well rounded-lg py-1">
                            <span className="text-zinc-500 text-[8px] block font-bold">SpO₂</span>
                            <span className="text-white text-xs font-bold">{m.spo2 || '--'}<span className="text-[8px] text-zinc-400">%</span></span>
                          </div>
                          <div className="settings-well rounded-lg py-1">
                            <span className="text-zinc-500 text-[8px] block font-bold">PRESIÓN</span>
                            <span className="text-white text-xs font-bold">
                              {m.systolic && m.diastolic ? `${m.systolic}/${m.diastolic}` : '--'}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="text-center py-10 space-y-2 border border-dashed border-zinc-900 rounded-xl">
                    <Activity className="w-8 h-8 text-slate-700 mx-auto animate-pulse" />
                    <p className="text-zinc-500 text-[10px] font-semibold">No hay mediciones guardadas en este dispositivo.</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB: CUENTA Y SINCRONIZACIÓN */}
          {activeTab === 'account' && (
            <div className="settings-tab-panel space-y-4">
              {currentUser ? (
                <div className="settings-panel rounded-xl p-4 space-y-4 text-center">
                  <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto">
                    <Check className="w-6 h-6 text-emerald-400" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-white text-xs font-bold">SESIÓN ACTIVA</h3>
                    <p className="text-zinc-400 text-[10px] font-mono">{currentUser.email}</p>
                  </div>
                  <p className="text-zinc-500 text-[9px] leading-relaxed">
                    Tus signos vitales se sincronizan de forma segura con tu cuenta de usuario.
                  </p>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="w-full py-2 rounded-xl bg-red-950/20 border border-red-900/40 text-red-400 hover:bg-red-950/40 font-bold text-xs transition-all"
                  >
                    CERRAR SESIÓN
                  </button>
                </div>
              ) : (
                <EmailAuthForm />
              )}
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

