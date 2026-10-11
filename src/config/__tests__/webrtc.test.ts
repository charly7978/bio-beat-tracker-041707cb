import { describe, expect, it } from 'vitest';
import { isValidStunUrl, isValidTurnUrl } from '../webrtc';

describe('webrtc ICE validation', () => {
  it('acepta defaults públicos y rechaza tokens basura', () => {
    expect(isValidStunUrl('stun:stun.l.google.com:19302')).toBe(true);
    expect(isValidStunUrl('stun:stun1.l.google.com:19302')).toBe(true);
    expect(isValidStunUrl('stun:x')).toBe(false);
    expect(isValidStunUrl('foo')).toBe(false);
    expect(isValidStunUrl('')).toBe(false);
  });

  it('acepta hosts de desarrollo (localhost / single-label)', () => {
    expect(isValidStunUrl('stun:localhost:3478')).toBe(true);
    expect(isValidStunUrl('stun:mi-servidor:3478')).toBe(true);
    expect(isValidTurnUrl('turn:localhost:3478')).toBe(true);
  });

  it('rechaza puertos imposibles y acepta rango válido', () => {
    expect(isValidStunUrl('stun:stun.l.google.com:99999')).toBe(false);
    expect(isValidStunUrl('stun:stun.l.google.com:0')).toBe(false);
    expect(isValidTurnUrl('turn:ejemplo.com:3478')).toBe(true);
    expect(isValidTurnUrl('turn:ejemplo.com')).toBe(true);
  });

  it('rechaza IPv4 con octetos fuera de rango', () => {
    expect(isValidStunUrl('stun:999.999.999.999:3478')).toBe(false);
    expect(isValidStunUrl('stun:192.168.1.10:3478')).toBe(true);
  });

  it('acepta ?transport=tcp|udp (RFC 5766) y rechaza query desconocida', () => {
    expect(isValidTurnUrl('turn:ejemplo.com:3478?transport=tcp')).toBe(true);
    expect(isValidTurnUrl('turn:ejemplo.com:3478?transport=udp')).toBe(true);
    expect(isValidTurnUrl('turn:ejemplo.com:3478?foo=bar')).toBe(false);
  });

  it('rechaza tokens de 1 carácter de forma uniforme', () => {
    expect(isValidStunUrl('stun:x')).toBe(false);
    expect(isValidStunUrl('stun:a')).toBe(false);
    expect(isValidStunUrl('stun:ab')).toBe(true);
  });
});
