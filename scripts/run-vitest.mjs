#!/usr/bin/env node
/**
 * LANZADOR DE VITEST CON CWD CANONICALIZADO (workaround de bug upstream).
 *
 * POR QUÉ EXISTE ESTE SCRIPT
 * Vitest 4.1.x tiene un bug en Windows cuando el proceso arranca con la letra
 * de unidad del directorio de trabajo en MINÚSCULA (`c:\...`): el CLI se carga
 * desde `c:\...\node_modules\vitest`, pero Vite normaliza los ids de módulo a
 * `C:/...`; Node guarda los módulos por URL, así que el archivo de test recibe
 * una SEGUNDA copia del runtime de vitest que nunca pasó por
 * `clearCollectorContext`. Su runner queda `undefined` y el primer `describe()`
 * lanza `TypeError: Cannot read properties of undefined (reading 'config')`.
 *
 *   - Reproducción determinista en este repo: desde `c:\Users\...` fallan las
 *     85 suites; desde `C:\Users\...` (mismo árbol, mismo comando) pasan todas.
 *   - cmd.exe conserva la minúscula tal como se tecleó; PowerShell y Git Bash la
 *     normalizan a mayúscula, por eso el fallo parece "intermitente" según quién
 *     lance. Issues: vitest-dev/vitest #10692, #10812, #10843.
 *
 * QUÉ NO LO ARREGLA (medido en los issues)
 *   - `root: fs.realpathSync.native(...)` dentro de `vitest.config.ts`: falla.
 *     La canonicalización tiene que ocurrir ANTES de que arranque vitest.
 *   - `--pool=threads`: sin efecto (era un falso negativo por el `cd` del test).
 *   - Cambiar de versión: el bug persiste en 4.1.10 y 5.0.0-beta.7.
 *
 * QUÉ SÍ LO ARREGLA (workaround oficial del issue #10812)
 *   Canonicalizar el cwd con `fs.realpathSync.native` y lanzar el CLI de vitest
 *   con ESE cwd. En los issues pasa de fallar 8/8 a pasar 10/10. Eso es
 *   exactamente lo que hace este script: es transparente para el usuario
 *   (`npm test` sigue siendo `npm test`), no toca la app ni la config de vitest,
 *   y es un no-op en macOS/Linux.
 *
 * USO
 *   npm test                → node scripts/run-vitest.mjs run
 *   npm test -- ui <filtro> → reenvía los args al CLI de vitest tal cual
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

/** Resuelve la ruta absoluta al CLI de vitest leyendo su `package.json#bin`. */
function resolveVitestCli() {
  const vitestPkgPath = require.resolve('vitest/package.json');
  
  const vitestPkg = require(vitestPkgPath);
  const bin = typeof vitestPkg.bin === 'string' ? vitestPkg.bin : vitestPkg.bin?.vitest;
  if (!bin) throw new Error('No se pudo resolver el binario de vitest (package.json#bin).');
  return join(dirname(vitestPkgPath), bin);
}

/**
 * Cwd canonicalizado. En Windows esto fuerza la letra de unidad a mayúscula
 * (`c:/...` → `C:/...`), que es lo único que el bug de vitest necesita.
 * `realpathSync.native` usa la API nativa y preserva la casing real del volumen.
 */
function canonicalCwd() {
  if (process.platform !== 'win32') return process.cwd();
  try {
    return realpathSync.native(process.cwd());
  } catch {
    return process.cwd();
  }
}

const cli = resolveVitestCli();
const args = process.argv.slice(2); // p. ej. ['run'] o ['run', 'ui', '<patrón>']
const cwd = canonicalCwd();

// `stdio: 'inherit'` para que la salida y los colores de vitest lleguen intactos.
const result = spawnSync(process.execPath, [cli, ...args], { cwd, stdio: 'inherit' });

// Propagar el código de salida real de vitest para no enmascarar fallos en CI.
if (result.error) {
  console.error('[run-vitest] No se pudo lanzar vitest:', result.error.message);
  process.exit(1);
}
// Si vitest murió por señal (p. ej. Ctrl-C / OOM), reflejarlo con el código
// convencional 128+señal; si no hay status, salir con 1 por defecto.
process.exit(result.status ?? (result.signal ? 1 : 0));
