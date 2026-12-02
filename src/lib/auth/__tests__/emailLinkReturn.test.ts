import { beforeEach, describe, expect, it } from 'vitest';
import { clearRecovery, hasRecoveryFor, readEmailLinkReturn, rememberRecovery } from '../emailLinkReturn';

describe('email return intent', () => {
  beforeEach(() => clearRecovery());
  it('routes recovery separately from signup', () => {
    expect(readEmailLinkReturn('https://example.org/#type=recovery')).toBe('recovery');
    expect(readEmailLinkReturn('https://example.org/#type=signup')).toBe('confirmation');
    expect(readEmailLinkReturn('https://example.org/')).toBeNull();
  });
  it('rejects an expired link even when it carries a signup type', () => {
    expect(readEmailLinkReturn('https://example.org/#type=signup&error_code=otp_expired')).toBe('error');
    expect(readEmailLinkReturn('https://example.org/?error=access_denied')).toBe('error');
  });
  it('never treats a recovery marker from another account as matching', () => {
    rememberRecovery('account-a');
    expect(hasRecoveryFor('account-a')).toBe(true);
    expect(hasRecoveryFor('account-b')).toBe(false);
    clearRecovery();
    expect(hasRecoveryFor('account-a')).toBe(false);
  });
});