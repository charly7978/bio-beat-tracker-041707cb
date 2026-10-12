import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLOR } from '../tokens';

/**
 * GUARDRAIL DEL DOM "PERIFÉRICO".
 *
 * El monitor (canvas + flujo de medición) ya derivaba todo de
 * `src/design/tokens`. Lo que NO lo hacía era la periferia que el usuario ve
 * justo cuando algo va mal: los error boundaries, el toast, el 404 y el anillo
 * de foco. Cada uno hablaba una paleta distinta (Tailwind `blue-*`, shadcn
 * `--ring`, `gray-*`…), así que la app tenía dos lenguajes visuales.
 *
 * Este test fija dos invariantes:
 *
 *  1. PARIDAD DE FOCO: `index.css` declara `--focus-ring` con el OKLCH y el
 *     hex exactos de `COLOR.focus`, y `:focus-visible` lo usa. CSS no puede
 *     importar TypeScript, así que la paridad se verifica mecánicamente aquí
 *     (mismo patrón que `fonts.test.ts`).
 *
 *  2. LA PERIFERIA HABLA TOKENS: boundaries, toast y 404 importan
 *     `@/design/tokens` y no contienen clases de paleta Tailwind. Es la versión
 *     en test de lo que `scripts/check-colors.mjs` vigila en CI.
 */

const ROOT = process.cwd();

/** Igual que en `fonts.test.ts`: se validan REGLAS, no comentarios. */
function stripComments(src: string, kind: 'css' | 'ts' | 'tsx'): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, '');
  if (kind !== 'css') out = out.replace(/^[ \t]*\/\/.*$/gm, '');
  return out;
}

const INDEX_CSS = stripComments(readFileSync(join(ROOT, 'src/index.css'), 'utf8'), 'css');

/** Clases de paleta Tailwind (las que prohibe `check-colors`). */
const PALETTE_CLASS =
  /(?:text|bg|border|from|to|via|ring|fill|stroke|shadow|outline|decoration|caret|accent)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-[0-9]{2,3}/;

/** Archivos de la periferia visible que deben derivar de tokens. */
const PERIPHERY = [
  'src/components/error-boundaries/CameraErrorBoundary.tsx',
  'src/components/error-boundaries/NetworkErrorBoundary.tsx',
  'src/components/error-boundaries/SignalProcessingErrorBoundary.tsx',
  'src/components/error-boundaries/VitalSignsErrorBoundary.tsx',
  'src/components/error-boundaries/RootErrorBoundary.tsx',
  'src/components/error-boundaries/errorBoundaryStyles.ts',
  'src/components/ui/toast.tsx',
  'src/pages/NotFound.tsx',
];

function read(rel: string): string {
  const kind = rel.endsWith('.css') ? 'css' : rel.endsWith('.tsx') ? 'tsx' : 'ts';
  return stripComments(readFileSync(join(ROOT, rel), 'utf8'), kind);
}

describe('domTokens — paridad del anillo de foco', () => {
  it('index.css declara el OKLCH exacto de COLOR.focus', () => {
    expect(INDEX_CSS).toContain(COLOR.focus.css);
  });

  it('index.css declara el hex exacto de COLOR.focus como fallback', () => {
    expect(INDEX_CSS).toContain(COLOR.focus.hex);
  });

  it(':focus-visible usa var(--focus-ring), no la paleta shadcn', () => {
    expect(INDEX_CSS).toMatch(/:focus-visible\s*{[^}]*outline:\s*2px solid var\(--focus-ring\)/);
    expect(INDEX_CSS).not.toMatch(/outline:\s*2px solid hsl\(var\(--ring\)\)/);
  });

  it('el token de foco sigue siendo cian (H 210), separado del trazo', () => {
    expect(COLOR.focus.oklch.h).toBe(210);
  });
});

describe('domTokens — la periferia habla tokens', () => {
  it.each(PERIPHERY)('%s importa @/design/tokens', (rel) => {
    expect(read(rel)).toMatch(/from ['"]@\/design\/tokens['"]/);
  });

  it.each(PERIPHERY)('%s no contiene clases de paleta Tailwind', (rel) => {
    expect(read(rel)).not.toMatch(PALETTE_CLASS);
  });

  it.each(PERIPHERY)('%s no contiene literales hex de paleta Tailwind', (rel) => {
    // Los hex sembrados que quedaban eran de la familia Tailwind
    // (#f87171, #fbbf24, #a78bfa, #e2e8f0…). `#ffffff`/`#000000` están
    // admitidos por `check-colors`; aquí se prohíbe cualquier hex sembrado
    // salvo esos dos.
    const hexes = [...read(rel).matchAll(/#([0-9a-fA-F]{3,8})\b/g)].map((m) => m[1].toLowerCase());
    expect(hexes.filter((h) => h !== 'ffffff' && h !== 'fff' && h !== '000000' && h !== '000')).toEqual([]);
  });
});
