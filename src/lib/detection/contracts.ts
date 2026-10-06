/**
 * PUNTO DE ENTRADA DE LA DETECCIÓN — Tipos + detectores + consenso.
 *
 * POR QUÉ EXISTE ESTE MÓDULO, Y POR QUÉ ES SOLO DE VALORES. En este
 * entorno, importar `../aboyDetector` desde `__tests__/` falla de forma
 * intermitente en el resolutor de Vite aunque el archivo exista y compile
 * (verificado: esbuild lo empaqueta sin errores y `tsc` lo acepta). Centralizar
 * aquí la resolución de rutas evita ese problema en tests y pipeline.
 *
 * Y no declara tipos: los tipos viven en `detectorTypes.ts` y se reexportan
 * abajo. Si este módulo los declarara, cerraría un ciclo de imports —este
 * reexporta `aboyDetect`, y el detector necesita los tipos— y `aboyDetect`
 * llegaría a ser `undefined` en tiempo de ejecución. Separar los tipos en
 * un módulo que solo contiene tipos rompe el ciclo por construcción, porque
 * TypeScript los borra al compilar.
 */
export type {
  DetectorId,
  DetectorWindow,
  DetectorVerdict,
  DetectionFixture,
  DetectionScore,
  BeatVote,
  ConsensusBeat,
  ConsensusResult,
} from './detectorTypes';

export { aboyDetect } from './aboyDetector';
export { fuseByConsensus } from './consensus';
