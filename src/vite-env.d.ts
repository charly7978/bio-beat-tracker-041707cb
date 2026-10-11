/// <reference types="vite/client" />

/** Versión de la app inyectada en build desde package.json (ver vite.config.ts). */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  readonly VITE_STUN_URLS?: string;
  readonly VITE_TURN_URL?: string;
  readonly VITE_TURN_USERNAME?: string;
  readonly VITE_TURN_CREDENTIAL?: string;
  readonly VITE_LOG_LEVEL?: string;
}
