import { useSyncExternalStore } from 'react';
import {
  isFacePulseEnabled,
  subscribeFacePulsePref,
} from '@/lib/face/facePulsePreference';

/** Estado reactivo de la preferencia "pulso facial" (opt-in, default off). */
export function useFacePulseEnabled(): boolean {
  return useSyncExternalStore(subscribeFacePulsePref, isFacePulseEnabled, () => false);
}
