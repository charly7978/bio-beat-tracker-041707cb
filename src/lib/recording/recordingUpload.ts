/**
 * Cola y subida de grabaciones de sesión. Cada grabación entra primero a una
 * cola en el teléfono (IndexedDB) y sale de ahí solo cuando quedó subida y
 * registrada; sin sesión iniciada o sin red espera al próximo intento.
 *
 * Además, las últimas mediciones quedan guardadas en el teléfono aunque ya se
 * hayan subido o no haya sesión iniciada, para poder pasarlas a un archivo con
 * un toque (`saveKeptRecordingsToDevice`).
 */
import { supabase } from '@/integrations/supabase/client';
import { isNative } from '@/lib/device/platform';
import { decodeRecording, type RecordingHeader } from './sessionRecording';
import { sessionSummariesToCsv, summarizeSession, type SessionSummary } from './sessionSummary';

const DB_NAME = 'ppg-recordings';
const STORE = 'pending';
const BUCKET = 'ppg-recordings';
const MAX_PENDING = 30;
const KEPT_DB_NAME = 'ppg-recordings-kept';
/** Mediciones que se conservan en el teléfono para exportar (≈ 1 MB cada una). */
export const MAX_KEPT_RECORDINGS = 12;
/** Carpeta dentro de Documentos donde la app deja los archivos. */
export const DEVICE_EXPORT_FOLDER = 'BioBeat';
const PREF_KEY = 'ppg_session_recording';

interface PendingRecording {
  id?: number;
  fileId: string;
  encoding: 'gzip' | 'identity';
  bytes: ArrayBuffer;
  header: RecordingHeader;
}

/** Activada para todos por defecto; cada persona puede apagarla en Ajustes. */
export function isSessionRecordingEnabled(): boolean {
  try { return localStorage.getItem(PREF_KEY) !== '0'; } catch { return true; }
}

export function setSessionRecordingEnabled(enabled: boolean): void {
  try { localStorage.setItem(PREF_KEY, enabled ? '1' : '0'); } catch { /* almacenamiento no disponible */ }
}

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | null,
  dbName: string = DB_NAME,
): Promise<T | undefined> {
  return open(dbName).then((db) => new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  }));
}

async function compress(bytes: Uint8Array): Promise<{ encoding: 'gzip' | 'identity'; bytes: ArrayBuffer }> {
  const plain = bytes.slice().buffer as ArrayBuffer;
  if (typeof CompressionStream === 'undefined') {
    return { encoding: 'identity', bytes: plain };
  }
  const stream = new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'));
  return { encoding: 'gzip', bytes: await new Response(stream).arrayBuffer() };
}

export async function pendingRecordingCount(): Promise<number> {
  try { return (await run<number>('readonly', (s) => s.count())) ?? 0; } catch { return 0; }
}

export async function queueRecording(header: RecordingHeader, bytes: Uint8Array): Promise<void> {
  const packed = await compress(bytes);
  const fileId = `${header.startedAt.replace(/[^0-9]/g, '').slice(0, 14)}-${crypto.randomUUID().slice(0, 8)}`;
  const all = (await run<PendingRecording[]>('readonly', (s) => s.getAll())) ?? [];
  // Cola acotada: se descarta la más vieja, nunca la que se acaba de medir.
  const overflow = all.slice(0, Math.max(0, all.length + 1 - MAX_PENDING));
  await run('readwrite', (s) => {
    overflow.forEach((item) => s.delete(item.id!));
    return s.add({ fileId, encoding: packed.encoding, bytes: packed.bytes, header } satisfies PendingRecording);
  });
  // Copia para exportar desde el teléfono. Si falla, la subida no se ve afectada.
  try {
    const kept = (await run<PendingRecording[]>('readonly', (s) => s.getAll(), KEPT_DB_NAME)) ?? [];
    const old = kept.slice(0, Math.max(0, kept.length + 1 - MAX_KEPT_RECORDINGS));
    await run('readwrite', (s) => {
      old.forEach((item) => s.delete(item.id!));
      return s.add({ fileId, encoding: packed.encoding, bytes: packed.bytes, header } satisfies PendingRecording);
    }, KEPT_DB_NAME);
  } catch { /* sin almacenamiento: queda solo la cola de subida */ }
}

/** Cuántas mediciones hay guardadas en el teléfono para exportar. */
export async function keptRecordingCount(): Promise<number> {
  try { return (await run<number>('readonly', (s) => s.count(), KEPT_DB_NAME)) ?? 0; } catch { return 0; }
}

export function recordingFileName(fileId: string, encoding: 'gzip' | 'identity'): string {
  return `biobeat-${fileId}.bbr${encoding === 'gzip' ? '.gz' : ''}`;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export interface SavedToDevice {
  saved: number;
  /** Dónde quedaron: carpeta de Documentos en el teléfono, o descargas del navegador. */
  location: 'documents' | 'downloads';
}

/** Escribe un archivo en Documentos/BioBeat (app instalada) o lo descarga (navegador). */
async function writeToDevice(name: string, bytes: ArrayBuffer, type: string): Promise<SavedToDevice['location']> {
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    await Filesystem.writeFile({
      path: `${DEVICE_EXPORT_FOLDER}/${name}`, data: toBase64(bytes), directory: Directory.Documents, recursive: true,
    });
    return 'documents';
  }
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return 'downloads';
}

/**
 * Pasa a archivos las mediciones guardadas en el teléfono: la última o todas.
 * En la app instalada van a Documentos/BioBeat; en el navegador se descargan.
 * Lanza si no se pudo escribir ninguna.
 */
export async function saveKeptRecordingsToDevice(scope: 'latest' | 'all'): Promise<SavedToDevice> {
  const kept = (await run<PendingRecording[]>('readonly', (s) => s.getAll(), KEPT_DB_NAME)) ?? [];
  const items = scope === 'latest' ? kept.slice(-1) : kept;
  let location: SavedToDevice['location'] = isNative() ? 'documents' : 'downloads';
  for (const item of items) {
    location = await writeToDevice(recordingFileName(item.fileId, item.encoding), item.bytes, 'application/octet-stream');
  }
  return { saved: items.length, location };
}

async function unpack(item: PendingRecording): Promise<Uint8Array> {
  if (item.encoding === 'identity') return new Uint8Array(item.bytes);
  const stream = new Blob([item.bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Resumen de cada medición guardada en el teléfono, la más vieja primero. Se
 * calcula del archivo completo, así que también sirve para mediciones grabadas
 * antes de que la cabecera trajera el resumen. Una que no se puede leer se omite.
 */
export async function keptSessionSummaries(): Promise<SessionSummary[]> {
  const kept = (await run<PendingRecording[]>('readonly', (s) => s.getAll(), KEPT_DB_NAME)) ?? [];
  const out: SessionSummary[] = [];
  for (const item of kept) {
    try {
      const { header, columns, imu } = decodeRecording(await unpack(item));
      out.push(summarizeSession(header, columns, imu.t_ms));
    } catch { /* archivo ilegible: no entra en la comparación */ }
  }
  return out;
}

/** Guarda la tabla comparativa (una fila por medición) como archivo CSV. */
export async function saveSessionSummaryToDevice(sessions: SessionSummary[]): Promise<SavedToDevice> {
  if (sessions.length === 0) return { saved: 0, location: isNative() ? 'documents' : 'downloads' };
  const stamp = sessions[sessions.length - 1].started_at.replace(/[^0-9]/g, '').slice(0, 14);
  const bytes = new TextEncoder().encode(sessionSummariesToCsv(sessions)).buffer as ArrayBuffer;
  const location = await writeToDevice(`biobeat-resumen-${stamp}.csv`, bytes, 'text/csv');
  return { saved: 1, location };
}

let flushing = false;

/** Sube lo pendiente. Devuelve cuántas grabaciones quedaron subidas. */
export async function flushRecordings(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let uploaded = 0;
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return 0;
    const pending = (await run<PendingRecording[]>('readonly', (s) => s.getAll())) ?? [];
    for (const item of pending) {
      const path = `${user.id}/${item.fileId}.bbr${item.encoding === 'gzip' ? '.gz' : ''}`;
      const upload = await supabase.storage.from(BUCKET).upload(path, new Blob([item.bytes]), {
        contentType: 'application/octet-stream', upsert: false,
      });
      // "Ya existe": un intento anterior subió el archivo y falló al registrarlo.
      const exists = !!upload.error && /exist|duplicate/i.test(upload.error.message);
      if (upload.error && !exists) break;
      const s = item.header.summary;
      const { error } = await supabase.from('ppg_recordings').insert({
        user_id: user.id,
        storage_path: path,
        format_version: item.header.version,
        encoding: item.encoding,
        started_at: item.header.startedAt,
        duration_ms: Math.round(s.durationMs),
        sample_count: s.rows,
        sample_rate_hz: s.sampleRateHz,
        byte_size: item.bytes.byteLength,
        summary: JSON.parse(JSON.stringify({ ...s, labels: item.header.labels })),
        app_version: item.header.appVersion,
      });
      if (error && error.code !== '23505') break;
      await run('readwrite', (store) => { store.delete(item.id!); return null; });
      uploaded++;
    }
  } catch {
    /* sin red o sin almacenamiento: queda en cola */
  } finally {
    flushing = false;
  }
  return uploaded;
}

export async function uploadedRecordingCount(): Promise<number | null> {
  const { count, error } = await supabase.from('ppg_recordings').select('id', { count: 'exact', head: true });
  return error ? null : count ?? 0;
}

/** Descarga al teléfono la última grabación subida. */
export async function downloadLatestRecording(): Promise<boolean> {
  const { data, error } = await supabase.from('ppg_recordings')
    .select('storage_path').order('started_at', { ascending: false }).limit(1).maybeSingle();
  if (error || !data) return false;
  const file = await supabase.storage.from(BUCKET).download(data.storage_path);
  if (file.error || !file.data) return false;
  const url = URL.createObjectURL(file.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = data.storage_path.split('/').pop() ?? 'recording.bbr';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return true;
}
