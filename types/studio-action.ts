import type { DrumTag } from "./audio";

/**
 * A single studio mutation. Produced by the Gemini voice agent in Phase 3
 * (strict JSON schema) and applied by `applyStudioAction` in Phase 1 code.
 *
 * Every field is nullable: null means "leave this part of the studio unchanged".
 *
 * Example — "Pull up Neon Drift at 1 minute 5 seconds, pitch it down 2 semitones,
 * and pair it with a punchy kick":
 *   { "trackId": "neon-drift", "startTimeSec": 65, "pitchSemitones": -2, "drumTag": "punchy" }
 */
export interface StudioAction {
  /** Library track id to load (must exist in library.json), or null to keep the current track. */
  trackId: string | null;
  /** Move the grab region to start at this time, in seconds, or null to keep it. */
  startTimeSec: number | null;
  /** Absolute pitch shift in semitones (-12…12), or null to keep it. */
  pitchSemitones: number | null;
  /** Pick the best tempo-compatible drum loop carrying this tag, or null to keep the current loop. */
  drumTag: DrumTag | null;
}

/** Outcome of applying a StudioAction, so the UI / agent can report what happened. */
export interface StudioActionResult {
  applied: Array<keyof StudioAction>;
  warnings: string[];
}
