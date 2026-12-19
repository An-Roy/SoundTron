/**
 * One Euro Filter (Casiez et al., 2012): an adaptive low-pass filter.
 * At low speeds it smooths hard (kills webcam jitter); at high speeds it follows
 * closely (no lag on deliberate moves). Timestamps are in milliseconds.
 */
export class OneEuroFilter {
  private prevValue: number | null = null;
  private prevDeriv = 0;
  private prevTimeMs = 0;

  constructor(
    private readonly minCutoff = 1.2,
    private readonly beta = 0.4,
    private readonly derivCutoff = 1.0,
  ) {}

  filter(value: number, timeMs: number): number {
    if (this.prevValue === null) {
      this.prevValue = value;
      this.prevTimeMs = timeMs;
      return value;
    }
    const dt = Math.max(1e-3, (timeMs - this.prevTimeMs) / 1000);
    this.prevTimeMs = timeMs;

    const deriv = (value - this.prevValue) / dt;
    const smoothedDeriv = lerp(this.prevDeriv, deriv, alpha(this.derivCutoff, dt));
    this.prevDeriv = smoothedDeriv;

    const cutoff = this.minCutoff + this.beta * Math.abs(smoothedDeriv);
    const smoothed = lerp(this.prevValue, value, alpha(cutoff, dt));
    this.prevValue = smoothed;
    return smoothed;
  }

  reset(): void {
    this.prevValue = null;
    this.prevDeriv = 0;
    this.prevTimeMs = 0;
  }
}

function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
