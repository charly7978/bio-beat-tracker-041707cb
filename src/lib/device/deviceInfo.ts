/** Metadatos del dispositivo para telemetría y grabaciones de sesión. */

// `type` (no `interface`): los tipos literal tienen firma de índice implícita,
// así el resultado es asignable a Json/Record<string, unknown> en los payloads.
export type DeviceInfo = {
  userAgent: string;
  hardwareConcurrency: number;
  deviceMemory: number;
  screen: { w: number; h: number } | null;
  dpr: number;
};

export function deviceInfo(): DeviceInfo {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const scr = typeof screen !== 'undefined' ? screen : null;
  return {
    userAgent: nav?.userAgent ?? 'unknown',
    hardwareConcurrency: nav?.hardwareConcurrency ?? 0,
    deviceMemory: (nav as Navigator | null)?.deviceMemory ?? 0,
    screen: scr ? { w: scr.width, h: scr.height } : null,
    dpr: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
  };
}
