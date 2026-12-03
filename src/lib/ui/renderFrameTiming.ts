/**
 * Advances a visual frame deadline without changing the acquisition clock.
 * A small tolerance absorbs normal display-vsync jitter around the deadline.
 */
export function advanceRenderDeadline(now: number, deadline: number, frameTime: number): number {
  const tolerance = 1;
  if (deadline === 0) return now + frameTime;
  if (now + tolerance < deadline) return deadline;
  const elapsed = Math.max(0, now + tolerance - deadline);
  return deadline + (Math.floor(elapsed / frameTime) + 1) * frameTime;
}
