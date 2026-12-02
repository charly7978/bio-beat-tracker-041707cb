export type EmailLinkKind = 'confirmation' | 'recovery' | 'error' | null;

// Retain only the return intent, never the credentials carried by an auth URL.
export function readEmailLinkReturn(url: string): EmailLinkKind {
  const parsed = new URL(url);
  const hash = new URLSearchParams(parsed.hash.slice(1));
  if (hash.has('error') || hash.has('error_code') || parsed.searchParams.has('error') || parsed.searchParams.has('error_code')) return 'error';
  const type = hash.get('type') ?? parsed.searchParams.get('type');
  if (type === 'recovery') return 'recovery';
  if (type === 'signup' || type === 'email') return 'confirmation';
  return null;
}

export const initialEmailLinkReturn = readEmailLinkReturn(window.location.href);
const RECOVERY_KEY = 'bb-password-recovery-user';

export function rememberRecovery(userId: string) {
  try { sessionStorage.setItem(RECOVERY_KEY, userId); } catch { /* optional tab continuity */ }
}

export function hasRecoveryFor(userId: string) {
  try { return sessionStorage.getItem(RECOVERY_KEY) === userId; } catch { return false; }
}

export function clearRecovery() {
  try { sessionStorage.removeItem(RECOVERY_KEY); } catch { /* storage can be disabled */ }
}