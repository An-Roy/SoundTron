/**
 * "OK Sound" detection on raw speech-to-text.
 *
 * Matches the spellings the browser actually produces, in any case and punctuation: "ok sound",
 * "okay sound", "O.K. sound", "ok sounds", "hey sound". The older "OK SoundTron" still works, and
 * its tail counts as part of the wake phrase so "tron" never leaks into the command.
 */

const LEAD = String.raw`(?:ok(?:ay)?|o\.?\s?k\.?|hey)`;
/** "sound", "sounds", plus "soundtron" / "sound tron" / "soundtrack" (how "soundtron" is often heard). */
const NAME = String.raw`sound(?:s|[\s-]?tron|track)?`;
const WAKE_RE = new RegExp(String.raw`\b${LEAD}[\s,.!-]*${NAME}\b[\s,.!?-]*`, "gi");

export interface WakeMatch {
  /** Index where the wake phrase starts. */
  start: number;
  /** Index right after the wake phrase and any trailing punctuation/space: the command starts here. */
  end: number;
}

/** The LAST wake phrase in `text` at or after `from`, or null. */
export function findWakePhrase(text: string, from = 0): WakeMatch | null {
  let last: WakeMatch | null = null;
  WAKE_RE.lastIndex = Math.max(0, from);
  for (let m = WAKE_RE.exec(text); m; m = WAKE_RE.exec(text)) {
    last = { start: m.index, end: m.index + m[0].length };
  }
  return last;
}

/** Strips leading filler/punctuation the recognizer leaves after the wake phrase. */
export function cleanCommand(text: string): string {
  return text
    .replace(/^[\s,.!?-]+/, "")
    .replace(/^(?:(?:uh|um|so|and|please|can you|could you)\b[\s,]*)+/i, "")
    .trim();
}
