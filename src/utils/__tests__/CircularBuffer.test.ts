import { describe, expect, it } from 'vitest';
import { CircularBuffer } from '../CircularBuffer';

describe('CircularBuffer recent visible window', () => {
  it('returns only points at or after the cutoff, in chronological order', () => {
    const buffer = new CircularBuffer(8);
    for (const time of [100, 200, 300, 400, 500]) {
      buffer.push({ time, value: time / 100, isArrhythmia: false });
    }

    expect(buffer.getRecentPointsSince(300)).toEqual([
      { time: 300, value: 3, isArrhythmia: false },
      { time: 400, value: 4, isArrhythmia: false },
      { time: 500, value: 5, isArrhythmia: false },
    ]);
  });

  it('keeps chronological order after the ring buffer wraps', () => {
    const buffer = new CircularBuffer(4);
    for (const time of [100, 200, 300, 400, 500]) {
      buffer.push({ time, value: time / 100, isArrhythmia: false });
    }

    expect(buffer.getRecentPointsSince(250).map((point) => point.time)).toEqual([
      300, 400, 500,
    ]);
  });

  it('returns an empty array when no sample is inside the visible window', () => {
    const buffer = new CircularBuffer(4);
    buffer.push({ time: 100, value: 1, isArrhythmia: false });

    expect(buffer.getRecentPointsSince(101)).toEqual([]);
  });
});

describe('CircularBuffer getRecentPointsSinceInto', () => {
  it('matches getRecentPointsSince + endTime filter, reusing the caller array', () => {
    const buffer = new CircularBuffer(6);
    for (const time of [100, 200, 300, 400, 500, 600]) {
      buffer.push({ time, value: time / 100, isArrhythmia: time === 400 });
    }

    const scratch: { time: number; value: number; isArrhythmia: boolean }[] = [];
    const count = buffer.getRecentPointsSinceInto(200, 450, scratch);

    expect(count).toBe(3);
    expect(scratch).toEqual([
      { time: 200, value: 2, isArrhythmia: false },
      { time: 300, value: 3, isArrhythmia: false },
      { time: 400, value: 4, isArrhythmia: true },
    ]);
  });

  it('keeps chronological order after wrap-around and truncates to endTime', () => {
    const buffer = new CircularBuffer(4);
    for (const time of [100, 200, 300, 400, 500]) {
      buffer.push({ time, value: time / 100, isArrhythmia: false });
    }

    const scratch: { time: number; value: number; isArrhythmia: boolean }[] = [];
    buffer.getRecentPointsSinceInto(250, 450, scratch);

    expect(scratch.map((point) => point.time)).toEqual([300, 400]);
  });

  it('empties the scratch when the window is empty or cutoff is not finite', () => {
    const buffer = new CircularBuffer(4);
    buffer.push({ time: 100, value: 1, isArrhythmia: false });
    const scratch: { time: number; value: number; isArrhythmia: boolean }[] = [{ time: 9, value: 9, isArrhythmia: false }];

    buffer.getRecentPointsSinceInto(101, 200, scratch);
    expect(scratch).toEqual([]);

    buffer.getRecentPointsSinceInto(Number.NaN, 200, scratch);
    expect(scratch).toEqual([]);
  });
});
