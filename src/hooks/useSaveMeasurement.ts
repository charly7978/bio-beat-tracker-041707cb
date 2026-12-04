import { useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { Json, TablesInsert } from '@/integrations/supabase/types';
import { VitalSignsResult } from '@/modules/vital-signs/VitalSignsProcessor';
import { toast } from '@/hooks/use-toast';
import {
  buildAttemptDiagnostics,
  evaluateFinalMeasurementSave,
  type ArtifactMetrics,
} from '@/lib/measurements/savePolicy';
import { ValidationDataset } from '@/modules/vital-signs/ValidationDataset';
import { CalibrationManager } from '@/modules/vital-signs/CalibrationManager';
import { createLogger } from '@/utils/logger';
import type { IntegritySnapshot } from '@/lib/sanity/integritySentinel';
import { evaluateIntegrity } from '@/lib/sanity/integrityPolicy';
import { interpretMeasurement } from '@/lib/sanity/measurementInterpreter';
import { evaluateEscalation } from '@/lib/sanity/escalationPolicy';
import { buildMeasurementWorld, worldHash } from '@/lib/sanity/measurementWorld';

const log = createLogger('useSaveMeasurement');

interface MeasurementData {
  vitalSigns: VitalSignsResult;
  signalQuality: number;
  artifactMetrics?: ArtifactMetrics;
  integritySnapshot?: IntegritySnapshot;
}

const LOCAL_STORAGE_KEY = 'local_measurements';
const LOCAL_HISTORY_LOCK_NAME = 'bio-beat-local-history';

/**
 * Codificación Base64 por bloques. `String.fromCharCode(...bytes)` sobre el
 * buffer completo desborda la pila en cuanto el historial crece (miles de
 * mediciones), así que se procesa en chunks de 32 KiB.
 */
function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** UUID v4 cuando el contexto es seguro; id aleatorio equivalente si no lo es. */
function newMeasurementId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function withLocalHistoryLock<T>(operation: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) {
    throw new Error('Cross-tab local history coordination is unavailable.');
  }
  return locks.request(LOCAL_HISTORY_LOCK_NAME, operation);
}

async function getEncryptionKey(): Promise<CryptoKey> {
  const raw = localStorage.getItem('bb-crypto-key');
  if (raw) {
    const keyData = base64ToBytes(raw);
    return crypto.subtle.importKey('raw', keyData, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const keyData = new Uint8Array(await crypto.subtle.exportKey('raw', key));
  localStorage.setItem('bb-crypto-key', bytesToBase64(keyData));
  return key;
}

async function encryptLocalMeasurements(data: unknown): Promise<string> {
  const key = await getEncryptionKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const combined = new Uint8Array(iv.length + ciphertext.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(ciphertext), iv.length);
  return bytesToBase64(combined);
}

export async function appendLocalMeasurement(measurement: Record<string, unknown>): Promise<void> {
  await withLocalHistoryLock(async () => {
    const localMeasurements = await decryptLocalMeasurementsUnlocked();
    localMeasurements.push({ ...measurement, id: `local_${newMeasurementId()}` });
    localStorage.setItem(LOCAL_STORAGE_KEY, await encryptLocalMeasurements(localMeasurements));
  });
}

function parseLegacyMeasurements(raw: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function decryptLocalMeasurementsUnlocked(): Promise<unknown[]> {
  const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
  if (!raw) return [];
  const encodedKey = localStorage.getItem('bb-crypto-key');
  if (!encodedKey) {
    const legacy = parseLegacyMeasurements(raw);
    if (legacy) return legacy;
    throw new Error('Unable to decrypt local measurements; stored data was left unchanged.');
  }

  try {
    const keyData = base64ToBytes(encodedKey);
    const key = await crypto.subtle.importKey('raw', keyData, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const combined = base64ToBytes(raw);
    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(decrypted));
    if (!Array.isArray(parsed)) throw new Error('Encrypted measurement data is not an array.');
    return parsed;
  } catch {
    const legacy = parseLegacyMeasurements(raw);
    if (legacy) return legacy;
    throw new Error('Unable to decrypt local measurements; stored data was left unchanged.');
  }
}

export async function decryptLocalMeasurements(): Promise<unknown[]> {
  return withLocalHistoryLock(decryptLocalMeasurementsUnlocked);
}

export async function clearLocalMeasurements(): Promise<void> {
  await withLocalHistoryLock(async () => {
    localStorage.removeItem(LOCAL_STORAGE_KEY);
    localStorage.removeItem('bb-crypto-key');
  });
}

async function insertMeasurementAttempt(
  userId: string,
  outcome: string,
  signalQuality: number,
  diagnostics: Record<string, unknown>
): Promise<void> {
  const row: TablesInsert<'measurement_attempts'> = {
    user_id: userId,
    outcome,
    signal_quality: Math.round(signalQuality),
    diagnostics: diagnostics as NonNullable<Json>,
  };
  const { error } = await supabase.from('measurement_attempts').insert(row);
  if (error) {
    log.warn('[measurement_attempts]', error.message);
  }
}

/**
 * Guarda intentos siempre que haya sesión (auditoría) y solo escribe en `measurements`
 * cuando la política clínica/técnica permite una fila final válida.
 */
export const useSaveMeasurement = () => {
  const saveMeasurement = useCallback(async (data: MeasurementData): Promise<boolean> => {
    try {
      const sq = Math.round(data.signalQuality);
      const artifactMetrics = data.artifactMetrics;
      let { canSaveFinal, outcome, reasons } = evaluateFinalMeasurementSave(
        data.vitalSigns,
        sq,
        artifactMetrics,
      );
      const diagnostics = buildAttemptDiagnostics(data.vitalSigns, sq, reasons, artifactMetrics);
      const vsInterp = data.vitalSigns;
      const vitalsRecord = {
        heartRate: vsInterp.heartRate,
        spo2: vsInterp.spo2,
        bloodPressure: vsInterp.bloodPressure,
        respiration: vsInterp.respiration,
        arrhythmia: {
          status: vsInterp.arrhythmia.value?.status ?? 'MISSING',
          value: vsInterp.arrhythmia.value,
        },
      };
      const interpretation = interpretMeasurement({
        vitals: vitalsRecord,
        signalQuality: sq,
        integrity: data.integritySnapshot,
      });
      diagnostics.interpretation = interpretation;
      const escalation = evaluateEscalation(vitalsRecord, interpretation);
      diagnostics.escalation = escalation;
      const world = buildMeasurementWorld({
        vitals: vitalsRecord,
        perVitalUsable: Object.fromEntries(
          interpretation.perVital.map((v) => [v.name, v.usable]),
        ),
        signalQuality: sq,
        integrity: data.integritySnapshot,
        interpretation,
        escalation,
        timestampMs: performance.now(),
      });
      diagnostics.world = world;
      diagnostics.worldHash = worldHash(world);
      if (data.integritySnapshot) {
        diagnostics.integrity = data.integritySnapshot;
        // Política de integridad: incidentes bloqueantes recientes vetan la
        // fila final. El intento se audita igual (rejected_integrity).
        const verdict = evaluateIntegrity(data.integritySnapshot, performance.now());
        if (verdict.blockSave) {
          if (canSaveFinal) {
            canSaveFinal = false;
            outcome = 'rejected_integrity';
          }
          reasons = [...reasons, ...verdict.blockReasons];
          diagnostics.reasons = reasons;
        }
      }

      if (!canSaveFinal) {
        // Guardar intento si el usuario tiene sesión (auditoría en la nube)
        try {
          const { data: { user } } = await supabase.auth.getUser();
          if (user) {
            await insertMeasurementAttempt(user.id, outcome, sq, diagnostics);
          }
        } catch {
          log.debug('Offline — measurement attempt skipped');
        }

        log.warn('Medición no válida como final — solo intento registrado:', reasons.join(', '));
        toast({
          title: 'Medición no guardada en historial',
          description: 'La señal o los estados no cumplen criterios para una fila clínica final.',
          duration: 4500,
        });
        return false;
      }

      // Preparar valores
      const vs = data.vitalSigns;
      const hr = Math.round(vs.heartRate.value ?? 0);
      const spo2 = Math.round(vs.spo2.value ?? 0);
      const sys = Math.round(vs.bloodPressure.value?.systolic ?? 0);
      const dia = Math.round(vs.bloodPressure.value?.diastolic ?? 0);

      // Add to Validation Dataset
      try {
        const calib = CalibrationManager.getInstance();
        const bpProfile = calib.getActiveProfile('BP');
        const spo2Profile = calib.getActiveProfile('SPO2');

        ValidationDataset.addEntry({
          timestamp: new Date().toISOString(),
          device: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
          quality: {
            sqi: sq,
            pi: vs.heartRate.signalQuality?.perfusionIndex ?? 0,
            fps: vs.heartRate.signalQuality?.fpsEffective ?? 30,
            jitter: vs.heartRate.signalQuality?.timestampJitterMs ?? 0,
          },
          rr: [],
          vitals: vs,
          reference: {
            bpm: null,
            spo2: (spo2Profile?.referenceValues as Record<string, number | undefined>)?.spo2 ?? null,
            systolic: bpProfile?.referenceValues?.systolic ?? null,
            diastolic: bpProfile?.referenceValues?.diastolic ?? null,
          }
        });
      } catch (e) {
        log.warn('Failed to add to validation dataset:', e);
      }

      // Intentar obtener usuario
      let user = null;
      let authError = null;
      try {
        const authRes = await supabase.auth.getUser();
        user = authRes.data.user;
        authError = authRes.error;
      } catch (e) {
        authError = e;
      }

      let savedLocally = false;

      if (authError || !user) {
        console.log('⚠️ Guardando medición localmente (cifrado AES-GCM)...');
        await appendLocalMeasurement({
          heart_rate: hr, spo2, systolic: sys, diastolic: dia,
          arrhythmia_count: vs.arrhythmia.value?.count ?? 0,
          quality: sq, measured_at: new Date().toISOString(),
        });
        savedLocally = true;

        toast({
          title: '✅ Guardado localmente (cifrado)',
          description: 'Medición cifrada AES-256 guardada en este dispositivo.',
          duration: 3000,
        });
      }

      if (!savedLocally && user) {
        const measurementRecord = {
          user_id: user.id,
          heart_rate: hr,
          spo2,
          systolic: sys,
          diastolic: dia,
          arrhythmia_count: vs.arrhythmia.value?.count ?? 0,
          quality: sq,
          measured_at: new Date().toISOString(),
        };

        const { error: insertError } = await supabase.from('measurements').insert(measurementRecord);

        if (insertError) {
          log.error('Error guardando en Supabase:', insertError);
          await insertMeasurementAttempt(user.id, 'rejected_incomplete', sq, {
            ...diagnostics,
            insertError: insertError.message,
          });

          // Fallback a localStorage cifrado si falla la escritura en la nube
          await appendLocalMeasurement({
            heart_rate: hr, spo2, systolic: sys, diastolic: dia,
            arrhythmia_count: vs.arrhythmia.value?.count ?? 0,
            quality: sq, measured_at: new Date().toISOString(),
          });

          toast({
            title: '⚠️ Guardado localmente (cifrado)',
            description: 'No se pudo subir a la nube. Cifrado AES-256 guardado localmente.',
            duration: 4000,
          });
          return true;
        }

        await insertMeasurementAttempt(user.id, 'valid_saved', sq, diagnostics);

        log.info('Medición guardada exitosamente en la nube');
        toast({
          title: '✅ Medición sincronizada',
          description: 'Los resultados se sincronizaron con tu cuenta en la nube.',
          duration: 3000,
        });
      }

      return true;
    } catch (error) {
      log.error('Error inesperado al guardar medición:', error);
      toast({
        title: 'No se pudo guardar la medición',
        description: 'La medición no se guardó en el historial. Revisa la conexión o el almacenamiento local.',
        duration: 6000,
      });
      return false;
    }
  }, []);

  return { saveMeasurement };
};
