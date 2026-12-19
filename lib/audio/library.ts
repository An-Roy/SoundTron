import { DRUM_TAGS, type AudioLibrary, type DrumLoop, type DrumTag, type LibraryTrack } from "@/types/audio";

export const LIBRARY_URL = "/audio/library.json";

const DRUM_TAG_SET: ReadonlySet<string> = new Set(DRUM_TAGS);

export function isDrumTag(value: unknown): value is DrumTag {
  return typeof value === "string" && DRUM_TAG_SET.has(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function parseTrack(raw: unknown, index: number): LibraryTrack {
  if (!isRecord(raw)) throw new Error(`tracks[${index}] is not an object`);
  const { id, title, artist, src, bpm, key, aliases, tags } = raw;
  if (typeof id !== "string" || id.length === 0) throw new Error(`tracks[${index}].id must be a string`);
  if (typeof title !== "string") throw new Error(`tracks[${index}].title must be a string`);
  if (typeof artist !== "string") throw new Error(`tracks[${index}].artist must be a string`);
  if (typeof src !== "string") throw new Error(`tracks[${index}].src must be a string`);
  if (bpm !== null && (typeof bpm !== "number" || !(bpm > 0))) {
    throw new Error(`tracks[${index}].bpm must be a positive number or null`);
  }
  if (key !== undefined && typeof key !== "string") throw new Error(`tracks[${index}].key must be a string`);
  return {
    id,
    title,
    artist,
    src,
    bpm,
    key,
    aliases: isStringArray(aliases) ? aliases : [],
    tags: isStringArray(tags) ? tags : [],
  };
}

function parseDrumLoop(raw: unknown, index: number): DrumLoop {
  if (!isRecord(raw)) throw new Error(`drumLoops[${index}] is not an object`);
  const { id, name, src, bpm, bars, tags } = raw;
  if (typeof id !== "string" || id.length === 0) throw new Error(`drumLoops[${index}].id must be a string`);
  if (typeof name !== "string") throw new Error(`drumLoops[${index}].name must be a string`);
  if (typeof src !== "string") throw new Error(`drumLoops[${index}].src must be a string`);
  if (typeof bpm !== "number" || !(bpm > 0)) throw new Error(`drumLoops[${index}].bpm must be a positive number`);
  if (typeof bars !== "number" || !(bars > 0)) throw new Error(`drumLoops[${index}].bars must be a positive number`);
  if (!isStringArray(tags)) throw new Error(`drumLoops[${index}].tags must be a string array`);
  const unknown = tags.filter((t) => !isDrumTag(t));
  if (unknown.length > 0) {
    throw new Error(`drumLoops[${index}] has unknown tags: ${unknown.join(", ")} (add them to DRUM_TAGS)`);
  }
  return { id, name, src, bpm, bars, tags: tags as DrumTag[] };
}

/** Validates untrusted JSON against the AudioLibrary shape. Throws a descriptive error on mismatch. */
export function parseLibrary(raw: unknown): AudioLibrary {
  if (!isRecord(raw)) throw new Error("library.json must contain an object");
  if (raw.version !== 1) throw new Error("library.json version must be 1");
  if (!Array.isArray(raw.tracks)) throw new Error("library.json is missing a tracks array");
  if (!Array.isArray(raw.drumLoops)) throw new Error("library.json is missing a drumLoops array");
  const tracks = raw.tracks.map(parseTrack);
  const drumLoops = raw.drumLoops.map(parseDrumLoop);
  const ids = new Set<string>();
  for (const item of [...tracks, ...drumLoops]) {
    if (ids.has(item.id)) throw new Error(`Duplicate id in library.json: ${item.id}`);
    ids.add(item.id);
  }
  return { version: 1, tracks, drumLoops };
}

export async function fetchLibrary(signal?: AbortSignal): Promise<AudioLibrary> {
  const res = await fetch(LIBRARY_URL, { signal, cache: "no-cache" });
  if (!res.ok) throw new Error(`Could not load ${LIBRARY_URL} (HTTP ${res.status})`);
  return parseLibrary(await res.json());
}

/**
 * Playback-rate multiplier that brings a drum loop to the track tempo.
 * Considers half-time and double-time so a 170 BPM track can still use an 85 BPM loop at rate 1.
 */
export function computeDrumRate(trackBpm: number | null, drumBpm: number): number {
  if (trackBpm === null || !(trackBpm > 0)) return 1;
  const direct = trackBpm / drumBpm;
  const candidates = [direct, direct * 2, direct / 2];
  return candidates.reduce((best, c) => (Math.abs(Math.log2(c)) < Math.abs(Math.log2(best)) ? c : best));
}

/** How far (in semitone-equivalents) a loop has to be stretched to fit. Lower is more compatible. */
function stretchCost(trackBpm: number | null, loop: DrumLoop): number {
  return Math.abs(12 * Math.log2(computeDrumRate(trackBpm, loop.bpm)));
}

/**
 * Drum loops ordered from most to least tempo-compatible with the track.
 * Phase 2's wrist flick cycles through this list.
 */
export function rankDrumLoops(loops: readonly DrumLoop[], trackBpm: number | null): DrumLoop[] {
  return [...loops].sort((a, b) => stretchCost(trackBpm, a) - stretchCost(trackBpm, b) || a.bpm - b.bpm);
}

/** Best tempo-compatible loop carrying `tag`, or null if no loop has it. */
export function findDrumLoopByTag(
  loops: readonly DrumLoop[],
  tag: DrumTag,
  trackBpm: number | null,
): DrumLoop | null {
  const tagged = loops.filter((l) => l.tags.includes(tag));
  return rankDrumLoops(tagged, trackBpm)[0] ?? null;
}
