/**
 * Versión única de la app. Consumida por telemetría (perf_snapshots) y por
 * metadatos de grabaciones de sesión para que ambos canales reporten la misma
 * build. Mantener sincronizada con `package.json` → `version`.
 */
export const APP_VERSION = '1.0.0';
