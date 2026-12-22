import { soundSimilarity } from "./correct-transcript";

/**
 * "OK SoundTron" detection on raw speech-to-text.
 *
 * Matches the spellings the browser actually produces: "ok soundtron", "okay sound tron",
 * "OK SoundTron.", "ok soundtrack", "hey soundtron", plus near-misses such as
 * "okay sound train" (via a sound-alike check on the second word).
 */

const LEAD = String.raw`(?:ok(?:ay)?|o\.?\s?k\.?|hey|hi)`;
/** "soundtron", "sound tron", "sound-tron", "soundtrack", "sound train"... */
const NAME = String.raw`sound[\s-]?([a-z]+)`;
const WAKE_RE = new RegExp(String.raw`\b${LEAD}[\s,.!-]*${NAME}\b[\s,.!?-]*`, "gi");

const EXACT_TAILS = new Set(["tron", "trons", "track", "tracks", "tran", "trawn", "drone", "trom", "ron"]);

function isNameTail(tail: string): boolean {
  const t = tail.toLowerCase();
  return EXACT_TAILS.has(t) || soundSimilarity(`sound${t}`, "soundtron") >= 0.75;
}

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
    const start = m.index;
    if (isNameTail(m[1])) {
      last = { start, end: start + m[0].length };
    } else {
      // A rejected candidate ("okay sound okay ...") must not swallow the real wake phrase
      // that starts inside it ("... okay soundtrack"): resume right after its first character.
      WAKE_RE.lastIndex = start + 1;
    }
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
