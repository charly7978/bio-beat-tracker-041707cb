import { Capacitor } from '@capacitor/core';

export type Platform = 'web' | 'android' | 'ios';

export function getPlatform(): Platform {
  if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
    return Capacitor.getPlatform() as Platform;
  }
  return 'web';
}

export function isNative(): boolean {
  return getPlatform() !== 'web';
}

/**
 * DPR capado único para canvas principal, grid cache y Poincaré.
 * Nativo 1.5 / web 2.5: evita aliasing por detectores divergentes y limita
 * memoria GPU en pantallas 3-4x (obj. R15/N8). O(1).
 */
export function cappedDevicePixelRatio(): number {
  const raw = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
  return Math.min(raw, isNative() ? 1.5 : 2.5);
}
