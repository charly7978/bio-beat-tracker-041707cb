#!/usr/bin/env node
/**
 * Guardarraíl de piso tipográfico para DOM (CI).
 *
 * Verifica que ningún texto en clases Tailwind arbitrarias (text-[Npx]) ni
 * en CSS global baje del piso de 11px definido en TYPE_FLOOR_PX.
 *
 * tokens.test.ts verifica la escala de tokens en sí; este script verifica que
 * los valores literales en DOM respeten el piso. Es la diferencia entre
 * "el sistema de tokens está bien" y "el DOM respeta el sistema de tokens".
 *
 * Uso: node scripts/check-typography.mjs
 */
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const TYPE_FLOOR_PX = 11;

const TSX_EXTS = ['.tsx', '.jsx', '.css'];

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '.git') continue;
      walk(p, acc);
    } else if (TSX_EXTS.includes(extname(p))) {
      acc.push(p);
    }
  }
  return acc;
}

const errors = [];
const warnings = [];

// ── 1. Escanear clases Tailwind arbitrarias text-[Npx] en .tsx/.jsx ─────────
const tailwindSizeRe = /text-\[(\d+(?:\.\d+)?)px\]/g;

// ── 2. Escanear font-size en .css ──────────────────────────────────────────
const cssFontSizeRe = /font-size:\s*(\d+(?:\.\d+)?)px/g;

const files = walk(SRC);

for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  const src = readFileSync(file, 'utf8');
  const ext = extname(file);

  if (ext === '.tsx' || ext === '.jsx') {
    let match;
    while ((match = tailwindSizeRe.exec(src)) !== null) {
      const size = parseFloat(match[1]);
      if (size < TYPE_FLOOR_PX) {
        const line = src.slice(0, match.index).split('\n').length;
        errors.push(`TYPOGRAPHY_VIOLATION  ${rel}:${line}  text-[${match[1]}px] < ${TYPE_FLOOR_PX}px (piso)`);
      }
    }

    // Verificar fontSize en estilos inline de componentes medical/
    const inlineFontSizeRe = /fontSize:\s*(\d+(?:\.\d+)?)/g;
    while ((match = inlineFontSizeRe.exec(src)) !== null) {
      const size = parseFloat(match[1]);
      if (size < TYPE_FLOOR_PX) {
        const line = src.slice(0, match.index).split('\n').length;
        errors.push(`TYPOGRAPHY_VIOLATION  ${rel}:${line}  fontSize: ${match[1]} < ${TYPE_FLOOR_PX}px (piso en estilo inline)`);
      }
    }
  }

  if (ext === '.css') {
    let match;
    while ((match = cssFontSizeRe.exec(src)) !== null) {
      const size = parseFloat(match[1]);
      if (size < TYPE_FLOOR_PX) {
        const line = src.slice(0, match.index).split('\n').length;
        errors.push(`TYPOGRAPHY_VIOLATION  ${rel}:${line}  font-size: ${match[1]}px < ${TYPE_FLOOR_PX}px (piso)`);
      }
    }
  }
}

// ── 3. Verificar que tokens.ts define el piso correctamente ─────────────────
const tokensPath = join(ROOT, 'src/design/tokens.ts');
if (existsSync(tokensPath)) {
  const tokensSrc = readFileSync(tokensPath, 'utf8');
  if (!tokensSrc.includes(`MICRO: ${TYPE_FLOOR_PX}`)) {
    errors.push(`TOKEN_FLOOR_MISSING  src/design/tokens.ts no define MICRO: ${TYPE_FLOOR_PX}`);
  }
  if (!tokensSrc.includes(`TYPE_FLOOR_PX = TYPE.MICRO`)) {
    errors.push(`TOKEN_FLOOR_EXPORT_MISSING  TYPE_FLOOR_PX no exportado correctamente`);
  }
}

if (warnings.length) {
  console.warn('⚠️  Typography warnings:\n  ' + warnings.join('\n  '));
}

if (errors.length) {
  console.error('❌ Typography guardrail failed:\n  ' + errors.join('\n  '));
  process.exit(1);
}

console.log(`✅ Typography guardrail passed (${files.length} files scanned, piso ${TYPE_FLOOR_PX}px).`);
