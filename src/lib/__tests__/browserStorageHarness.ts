import { JSDOM } from 'jsdom';
import { webcrypto } from 'node:crypto';
import { vi } from 'vitest';

/** Storage real de un origen aislado; Node sin --localstorage-file no lo ofrece.
 * El cifrado usa WebCrypto real, no un sustituto de las operaciones AES.
 */
export function createBrowserStorageHarness(): () => void {
  const dom = new JSDOM('', { url: 'https://bio-beat.test/' });
  vi.stubGlobal('localStorage', dom.window.localStorage);
  vi.stubGlobal('crypto', webcrypto);
  return () => { vi.unstubAllGlobals(); dom.window.close(); };
}
