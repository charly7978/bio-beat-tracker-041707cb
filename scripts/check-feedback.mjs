#!/usr/bin/env node
/**
 * GUARDRAÍL DE RETROALIMENTACIÓN.
 *
 * Regla: la app solo puede vibrar a través de la política central
 * (`src/feedback/feedbackHub.ts` → `hapticPolicy.ts`). Nada más.
 *
 * POR QUÉ ESTO NECESITA UN GUARDRAÍL Y NO UN RECORDATORIO. La regla "no
 * escribas `navigator.vibrate`" ya se violó una vez en este repositorio:
 * `HeartBeatProcessor` —el detector de picos— vibraba por su cuenta con el
 * patrón fijo `[45]`, sin conocer la preferencia del usuario, la fase de la
 * sesión, `prefers-reduced-motion` ni el límite de frecuencia. Cuatro reglas
 * rotas en un `if`. Un comentario no lo evita; un fallo de CI sí.
 *
 * Lo mismo aplica a `Haptics.*` de Capacitor: permite amplitud real, así que
 * es aún más fácil de usar por error con intensidades que nadie ha diseñado.
 *
 * Salida con código != 0 si alguien vibra por la puerta de atrás.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');
const EXTS = ['.ts', '.tsx'];

/**
 * Archivos autorizados a contener una llamada de vibración.
 *
 * `feedbackHub.ts` es la única vía. `hapticLanguage.ts` solo DECLARA el
 * vocabulario (patrones, sin emitir nada). `defaultVibrateFactory` es el
 * adaptador de plataforma, y vive justamente en el hub.
 */
const ALLOWED = new Set([
  'src/feedback/feedbackHub.ts',
  // El driver traduce la MISMA firma a la API nativa de Capacitor y cae al
  // patrón del vocabulario. No compone patrones (ver el archivo).
  'src/feedback/hapticsDriver.ts',
  'src/utils/haptics.ts',
]);

/** Archivos exentos de la regla, con motivo explícito. */
const EXEMPT = new Map([
  [
    'src/feedback/hapticLanguage.ts',
    'declara el vocabulario de patrones; no emite nada',
  ],
  [
    'src/utils/soundUtils.ts',
    'playCompletionSound: aviso de SESIÓN TERMINADA, un evento discreto que ' +
      'el usuario pidió al iniciar. No es señal rítmica, así que no pasa por ' +
      'el hub; la preferencia de audio se aplica en quien lo llama',
  ],
]);

/** Patrones que delatan una vibración hecha a mano. */
const FORBIDDEN = [
  { re: /\bnavigator\s*\.\s*vibrate\b/, label: 'navigator.vibrate' },
  { re: /\bHaptics\s*\.\s*(impact|notification|selection)\s*\(/, label: 'Haptics.* de Capacitor' },
];

/** Patrones que delatan un beep sintetizado a mano en la capa de señal. */
const FORBIDDEN_AUDIO = [
  {
    re: /createOscillator\s*\(/,
    label: 'createOscillator (síntesis de audio manual)',
  },
];

const errors = [];
const notes = [];

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (EXTS.includes(extname(p))) acc.push(p);
  }
  return acc;
}

/** Elimina comentarios y strings para no marcar lo que solo se DOCUMENTA. */
function code(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}

const files = walk(SRC);

for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  if (EXEMPT.has(rel)) {
    notes.push(`exento: ${rel} (${EXEMPT.get(rel)})`);
    continue;
  }
  const body = code(readFileSync(file, 'utf8'));

  for (const { re, label } of FORBIDDEN) {
    if (re.test(body) && !ALLOWED.has(rel)) {
      errors.push(
        `VIBRATION_BYPASS  ${rel} usa ${label}. La única vía es ` +
          `src/feedback/feedbackHub.ts (createFeedbackHub / useHapticTick).`,
      );
    }
  }

  // La síntesis de audio en la capa de señal fue el otro atajo del módulo de
  // picos: un tono audible sin que el usuario lo pidiera.
  const isSignalLayer = /src\/(modules|hooks|utils)\//.test(rel);
  if (isSignalLayer) {
    for (const { re, label } of FORBIDDEN_AUDIO) {
      if (re.test(body)) {
        errors.push(
          `AUDIO_BYPASS  ${rel} usa ${label}. El audio lo decide la ` +
            `preferencia del usuario en src/feedback/.`,
        );
      }
    }
  }
}

if (notes.length) console.warn('⚠️  ' + notes.join('\n⚠️  '));

if (errors.length) {
  console.error('❌ Feedback guardrail failed:\n  ' + errors.join('\n  '));
  process.exit(1);
}

console.log(
  `✅ Feedback guardrail passed (${files.length} files: solo ` +
    `${ALLOWED.size} módulo puede emitir retroalimentación).`,
);
