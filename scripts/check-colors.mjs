#!/usr/bin/env node
/**
 * Guardarraíl de colores sembrados (CI).
 *
 * Verifica que ningún .tsx/.jsx/.css use colores hex/rgba sembrados que no
 * deriven de tokens.ts. La promesa "cero hex sembrados" necesita verificación
 * mecánica, no confianza.
 *
 * Excepciones: los colores en CLINICAL_PALETTE de ppgCanvasRenderer.ts son
 * el lenguaje del canvas (no DOM) y se verifican por tokens.test.ts.
 *
 * Uso: node scripts/check-colors.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, dirname, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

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

// Colores permitidos: los de CLINICAL_PALETTE (canvas) + blanco/negro base
// + #020814 (tinta documentada del fallback de .glass-phase para color-mix,
//   usada una sola vez con comentario; no es un sembrado por uso).
// + #3adaf2 (fallback hex de `--focus-ring` en index.css, declarado una sola
//   vez con comentario y con su forma oklch canónica en la línea siguiente;
//   la paridad con el token la verifica domTokens.test.ts, no este script).
const ALLOWED_HEX = new Set([
  '#00ff41', '#ff3333', '#fde047', '#67e8f9',
  '#ffffff', '#000000', '#050505',
  '#64748b', '#94a3b8',
  '#020814',
  '#3adaf2',
]);

// Patrones de colores sembrados
const hexRe = /#[0-9a-fA-F]{3,8}\b/g;
const rgbaRe = /rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*[\d.]+\s*)?\)/g;

const files = walk(SRC);

for (const file of files) {
  const rel = relative(ROOT, file).replace(/\\/g, '/');
  const src = readFileSync(file, 'utf8');
  const ext = extname(file);

  // No escanear el renderer del canvas (tiene su propia paleta)
  if (rel.includes('ppgCanvasRenderer.ts')) continue;

  if (ext === '.tsx' || ext === '.jsx') {
    // Buscar colores hex en className
    let match;
    while ((match = hexRe.exec(src)) !== null) {
      const hex = match[0].toLowerCase();
      if (!ALLOWED_HEX.has(hex)) {
        const line = src.slice(0, match.index).split('\n').length;
        errors.push(`COLOR_VIOLATION  ${rel}:${line}  ${match[0]} no derivado de tokens`);
      }
    }

    // Buscar colores rgba en className
    while ((match = rgbaRe.exec(src)) !== null) {
      const line = src.slice(0, match.index).split('\n').length;
      warnings.push(`RGBA_FOUND  ${rel}:${line}  ${match[0]} (verificar si deriva de tokens)`);
    }
  }

  if (ext === '.css') {
    let match;
    while ((match = hexRe.exec(src)) !== null) {
      const hex = match[0].toLowerCase();
      if (!ALLOWED_HEX.has(hex)) {
        const line = src.slice(0, match.index).split('\n').length;
        const lineText = src.split('\n')[line - 1] ?? '';
        // Las declaraciones de custom properties en :root SON la capa de
        // tokens para CSS (puente documentado hacia COLOR.*): no son usos
        // sembrados. Solo se permite el bloque de vars --acq-*.
        if (/^\s*--acq-[a-z-]+\s*:/.test(lineText)) continue;
        errors.push(`COLOR_VIOLATION  ${rel}:${line}  ${match[0]} no derivado de tokens`);
      }
    }
  }
}

if (warnings.length) {
  console.warn('⚠️  Color warnings:\n  ' + warnings.join('\n  '));
}

if (errors.length) {
  console.error('❌ Color guardrail failed:\n  ' + errors.join('\n  '));
  process.exit(1);
}

console.log(`✅ Color guardrail passed (${files.length} files scanned).`);
