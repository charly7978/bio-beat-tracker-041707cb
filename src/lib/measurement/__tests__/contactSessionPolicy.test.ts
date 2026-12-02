import { describe, it, expect } from 'vitest';
import { contactSessionExpired, heldHeartRate } from '../contactSessionPolicy';
import { VITAL_THRESHOLDS } from '@/config/vitalThresholds';

const { SESSION_RESET_MS, HR_DISPLAY_HOLD_MS } = VITAL_THRESHOLDS.CONTACT;

describe('política de sesión de contacto', () => {
  it('un microcorte de menos de un segundo no termina la sesión', () => {
    expect(contactSessionExpired(10_000, 10_300)).toBe(false);
    expect(contactSessionExpired(10_000, 10_900)).toBe(false);
  });

  it('la sesión termina solo tras una pérdida sostenida de contacto', () => {
    expect(contactSessionExpired(10_000, 10_000 + SESSION_RESET_MS - 1)).toBe(false);
    expect(contactSessionExpired(10_000, 10_000 + SESSION_RESET_MS)).toBe(true);
  });

  it('sin contacto previo no hay sesión que terminar', () => {
    expect(contactSessionExpired(0, 99_999)).toBe(false);
  });

  it('mantiene el último pulso medido durante un corte breve con el dedo apoyado', () => {
    expect(heldHeartRate({ lastBpm: 72, lastBpmAtMs: 5_000, nowMs: 5_800, hasUsableContact: true })).toBe(72);
  });

  it('no mantiene el pulso sin dedo, ni más allá del plazo, ni lo inventa', () => {
    expect(heldHeartRate({ lastBpm: 72, lastBpmAtMs: 5_000, nowMs: 5_800, hasUsableContact: false })).toBe(0);
    expect(heldHeartRate({ lastBpm: 72, lastBpmAtMs: 5_000, nowMs: 5_000 + HR_DISPLAY_HOLD_MS, hasUsableContact: true })).toBe(0);
    expect(heldHeartRate({ lastBpm: 0, lastBpmAtMs: 5_000, nowMs: 5_100, hasUsableContact: true })).toBe(0);
    expect(heldHeartRate({ lastBpm: 72, lastBpmAtMs: 0, nowMs: 5_100, hasUsableContact: true })).toBe(0);
  });
});
