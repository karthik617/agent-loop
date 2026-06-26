/**
 * The budget guard (spec 01): spend big only on big moments. Expensive organs
 * (voice now; vision/images in Phase 9) fire only when the moment's
 * emotion×shareability clears a threshold AND the rolling hourly budget has room.
 * Anything blocked degrades to the cheap path — which reads as restraint, not error.
 */
const HOUR_MS = 60 * 60 * 1000;

export interface Budget {
  allow(emotion: number): boolean;
  record(): void;
  spentLastHour(): number;
}

export function makeBudget(opts?: { hourlyCap?: number; minEmotion?: number; now?: () => number }): Budget {
  const hourlyCap = opts?.hourlyCap ?? Infinity;
  const minEmotion = opts?.minEmotion ?? 0.25;
  const now = opts?.now ?? (() => Date.now());
  const spends: number[] = [];

  const prune = () => {
    const cutoff = now() - HOUR_MS;
    while (spends.length && spends[0] < cutoff) spends.shift();
  };

  return {
    allow(emotion: number) {
      if (emotion < minEmotion) return false; // not a big-enough moment
      prune();
      return spends.length < hourlyCap;
    },
    record() {
      spends.push(now());
    },
    spentLastHour() {
      prune();
      return spends.length;
    },
  };
}
