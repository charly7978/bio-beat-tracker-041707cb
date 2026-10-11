import { describe, expect, it, vi, afterEach } from 'vitest';
import { logError, setLogLevel, getLogLevel } from '../logger';

afterEach(() => {
  setLogLevel('info');
  vi.restoreAllMocks();
});

describe('logger silent-except-error', () => {
  it('error deja rastro incluso con silent', () => {
    const prev = getLogLevel();
    void prev;
    setLogLevel('silent');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logError('TestScope', 'boom');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
