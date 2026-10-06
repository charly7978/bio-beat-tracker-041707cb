import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FONT } from '../tokens';

/**
 * GUARDRAIL DE TIPOGRAFÍA.
 *
 * Tres invariantes que ya se rompieron una vez y no deben volver a romperse:
 *
 *  1. `src/design/fonts.css` declara @font-face de familias cuyo nombre
 *     coincide con `FONT` de tokens. Si divergen, el navegador cae al fallback
 *     de sistema SILENCIOSAMENTE: no hay error ni aviso, solo texto distinto
 *     del que se diseñó, y en un canvas calibrado eso rompe el layout.
 *
 *  2. Solo se declara el subconjunto latino del eje de peso. Importar el
 *     `index.css` del paquete traería 2.051 KB de fuentes (cirílico, griego,
 *     árabe…) para una interfaz íntegramente en español.
 *
 *  3. No queda ninguna `@import` de recurso externo en `index.css`: la app es
 *     Android y offline-first, y un CDN es una dependencia de red en el
 *     arranque de la interfaz.
 */

const ROOT = process.cwd();

/**
 * Elimina comentarios ANTES de validar el contenido.
 *
 * Sin esto el guardrail se dispara contra sí mismo: el comentario que explica
 * por qué se quitó el `@import` del CDN contiene la palabra "@import", y el que
 * documenta las fuentes fantasma menciona sus nombres. Un test sobre "no hay
 * CDN" tiene que mirar las REGLAS, no la prosa que explica el historial.
 */
function stripComments(src: string, kind: 'css' | 'ts'): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, '');
  if (kind === 'ts') out = out.replace(/^[ \t]*\/\/.*$/gm, '');
  return out;
}

const FONTS_CSS = stripComments(
  readFileSync(join(ROOT, 'src/design/fonts.css'), 'utf8'),
  'css',
);
const INDEX_CSS = stripComments(readFileSync(join(ROOT, 'src/index.css'), 'utf8'), 'css');
const TAILWIND = stripComments(readFileSync(join(ROOT, 'tailwind.config.ts'), 'utf8'), 'ts');

/** Familias declaradas en los @font-face, en orden de aparición. */
function declaredFamilies(css: string): string[] {
  return [...css.matchAll(/font-family:\s*'([^']+)'/g)].map((m) => m[1]);
}

/** Primera familia (la nominal) de un stack CSS/TS de tokens. */
function primary(stack: string): string {
  return stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
}

describe('fonts — @font-face', () => {
  it('declara exactamente las tres familias del sistema', () => {
    expect(declaredFamilies(FONTS_CSS)).toEqual([
      'Outfit Variable',
      'Inter Variable',
      'JetBrains Mono Variable',
    ]);
  });

  it('cada familia declarada tiene un stack que la referencia', () => {
    for (const family of declaredFamilies(FONTS_CSS)) {
      const stacks = Object.values(FONT);
      expect(
        stacks.some((s) => s.includes(family)),
        `ningún stack de FONT usa "${family}"`,
      ).toBe(true);
    }
  });

  it('cada stack de FONT tiene su @font-face correspondiente', () => {
    for (const stack of Object.values(FONT)) {
      const family = primary(stack);
      expect(
        declaredFamilies(FONTS_CSS),
        `"${family}" se usa pero no hay @font-face que la declare`,
      ).toContain(family);
    }
  });

  it('cada familia queda de facto como la primera de su stack', () => {
    // Si el fallback fuera el primero, el navegador ni intentaría la fuente.
    expect(primary(FONT.display)).toBe('Outfit Variable');
    expect(primary(FONT.sans)).toBe('Inter Variable');
    expect(primary(FONT.mono)).toBe('JetBrains Mono Variable');
  });
});

describe('fonts — presupuesto de bytes', () => {
  it('solo carga el subconjunto latino, no los 42 archivos de Inter', () => {
    const sources = [...FONTS_CSS.matchAll(/url\('([^']+)'\)/g)].map((m) => m[1]);
    expect(sources).toHaveLength(3);
    for (const src of sources) {
      expect(src, `${src} no es el subconjunto latino`).toContain('-latin-wght-normal.woff2');
      // Ningún archivo fuera del paquete: nada de rutas absolutas ni remotas.
      expect(src).toMatch(/^@fontsource-variable\//);
    }
  });

  it('no declara itálicas: la app no las usa y sumarían 171 KB', () => {
    expect(FONTS_CSS).not.toMatch(/italic/);
  });

  it('todas las caras usan font-display: swap', () => {
    // Sin swap el texto queda invisible hasta que descarga la fuente: con
    // `font-display: block` (por defecto) son hasta 3 s de pantalla en blanco.
    const faces = [...FONTS_CSS.matchAll(/@font-face/g)].length;
    const swaps = [...FONTS_CSS.matchAll(/font-display:\s*swap/g)].length;
    expect(swaps).toBe(faces);
  });

  it('cada cara declara un eje de peso continuo, no pesos sueltos', () => {
    // Un archivo variable cubre 100-900: un peso por archivo multiplicaría el
    // bundle por el número de pesos usados.
    const ranges = [...FONTS_CSS.matchAll(/font-weight:\s*(\d+)\s+(\d+)/g)].map(
      (m) => [Number(m[1]), Number(m[2])] as const,
    );
    expect(ranges).toHaveLength(3);
    for (const [min, max] of ranges) {
      expect(min).toBe(100);
      expect(max).toBeGreaterThanOrEqual(800);
    }
  });
});

describe('fonts — sin CDN', () => {
  it('index.css no importa nada por URL', () => {
    // El @import de Google Fonts que había aquí era render-blocking y hacía
    // que sin red se perdiera la calibración tipográfica del canvas.
    expect(INDEX_CSS).not.toMatch(/@import/);
    expect(INDEX_CSS).not.toMatch(/fonts\.(googleapis|gstatic)/);
  });

describe('fonts — paridad CSS ↔ tokens ↔ Tailwind', () => {
  /** Normaliza comillas y espacios para comparar stacks sin falsos positivos. */
  const norm = (s: string) => s.replace(/["']/g, '').replace(/\s+/g, ' ').trim();

  it('las variables --font-* de index.css coinciden con FONT', () => {
    const pairs: Array<[string, string]> = [
      ['--font-sans', FONT.sans],
      ['--font-heading', FONT.display],
      ['--font-mono', FONT.mono],
    ];
    for (const [name, expected] of pairs) {
      const match = INDEX_CSS.match(new RegExp(`${name}:\\s*([^;]+);`));
      expect(match, `${name} no está declarada en index.css`).not.toBeNull();
      expect(norm(match![1]), `${name} diverge de FONT`).toBe(norm(expected));
    }
  });

  it('la configuración de Tailwind deriva de los tokens, no de una lista propia', () => {
    // Si alguien reescribiera la lista a mano, el DOM volvería a renderizar en
    // una familia distinta de la que usa el canvas.
    expect(TAILWIND).toMatch(/import\s*\{\s*FONT\s*\}\s*from\s*"\.\/src\/design\/tokens"/);
    expect(TAILWIND).toContain('sans: [FONT.sans]');
    expect(TAILWIND).toContain('heading: [FONT.display]');
    expect(TAILWIND).toContain('mono: [FONT.mono]');
  });

  it('no quedan referencias a las fuentes fantasma del proyecto', () => {
    // Declaradas en el antiguo tailwind.config pero nunca cargadas en ninguna
    // parte: `font-heading` y `font-mono` caían siempre a la fuente de sistema.
    for (const ghost of ['Work Sans', 'Lora', 'Source Code Pro']) {
      expect(TAILWIND, `"${ghost}" sigue en la configuración de Tailwind`).not.toContain(ghost);
      expect(INDEX_CSS, `"${ghost}" sigue en index.css`).not.toContain(ghost);
    }
  });
});

  it('ninguna hoja del proyecto depende de una fuente remota', () => {
    expect(FONTS_CSS).not.toMatch(/https?:\/\//);
  });
});
