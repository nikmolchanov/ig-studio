// Frames to pick a reel's cover from: the first, then evenly through the reel to half a second before
// its end, so the hook card and every view of the place are among them.

const TAIL = 0.5;

export function coverTimes(duration: number, count: number): number[] {
  const last = Math.max(0, duration - TAIL);
  const times = Array.from({ length: count }, (_, i) => Math.round(((last * i) / Math.max(1, count - 1)) * 10) / 10);
  return [...new Set(times)];
}
