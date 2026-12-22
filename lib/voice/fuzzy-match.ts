import type { AudioLibrary, LibraryTrack } from "@/types/audio";

/** Minimum similarity (0..1) for a misheard name to count as a library track. */
const MATCH_THRESHOLD = 0.8;

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(the|a|an|song|track|by)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 0 : 1 - levenshtein(a, b) / longest;
}

/**
 * Safety net behind Gemini's own matching: maps a name Gemini reported as missing
 * ("dirty dianna") to a library track when it is a near spelling of a title or alias.
 */
export function fuzzyMatchTrack(name: string, library: AudioLibrary): LibraryTrack | null {
  const query = normalize(name);
  if (query.length < 3) return null;
  let best: { track: LibraryTrack; score: number } | null = null;
  for (const track of library.tracks) {
    for (const candidate of [track.title, ...track.aliases]) {
      const score = similarity(query, normalize(candidate));
      if (!best || score > best.score) best = { track, score };
    }
  }
  return best && best.score >= MATCH_THRESHOLD ? best.track : null;
}
