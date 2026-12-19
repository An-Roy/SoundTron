/** Formats seconds as m:ss (or m:ss.t when `withTenths`). */
export function formatTime(totalSec: number, withTenths = false): string {
  const safe = Number.isFinite(totalSec) && totalSec > 0 ? totalSec : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  if (withTenths) {
    const whole = Math.floor(seconds);
    const tenths = Math.floor((seconds - whole) * 10);
    return `${minutes}:${whole.toString().padStart(2, "0")}.${tenths}`;
  }
  return `${minutes}:${Math.floor(seconds).toString().padStart(2, "0")}`;
}

/**
 * Parses a timestamp typed by the user into seconds.
 * Accepts "1:55", "01:55.5", "1:02:03", "115", "115.25", "1m55s", "1m", "55s".
 * Returns null when the input cannot be parsed.
 */
export function parseTimestamp(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (value.length === 0) return null;

  const unitMatch = /^(?:(\d+(?:\.\d+)?)\s*m)?\s*(?:(\d+(?:\.\d+)?)\s*s)?$/.exec(value);
  if (unitMatch && (unitMatch[1] !== undefined || unitMatch[2] !== undefined)) {
    const minutes = unitMatch[1] !== undefined ? Number(unitMatch[1]) : 0;
    const seconds = unitMatch[2] !== undefined ? Number(unitMatch[2]) : 0;
    return minutes * 60 + seconds;
  }

  if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);

  const parts = value.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (!parts.every((p, i) => (i === parts.length - 1 ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(p))) {
    return null;
  }
  const nums = parts.map(Number);
  const [h, m, s] = nums.length === 3 ? nums : [0, nums[0], nums[1]];
  if (s >= 60 || (nums.length === 3 && m >= 60)) return null;
  return h * 3600 + m * 60 + s;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
