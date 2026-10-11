import { describe, expect, it } from 'vitest';
import { RingF32 } from '../RingBuffer';
import { CircularBuffer } from '../CircularBuffer';

describe('ring guards fail-fast', () => {
  it('RingF32 rechaza tamaño inválido', () => {
    expect(() => new RingF32(0)).toThrow(RangeError);
    expect(() => new RingF32(-3)).toThrow(RangeError);
    expect(() => new RingF32(2.5)).toThrow(RangeError);
  });

  it('CircularBuffer rechaza tamaño inválido', () => {
    expect(() => new CircularBuffer(0)).toThrow(RangeError);
    expect(() => new CircularBuffer(-1)).toThrow(RangeError);
  });
});
