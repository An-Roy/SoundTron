import type { DrumTag, TransitionId } from "./audio";

/** Step to the next / previous pad, or go straight to one by id. */
export type PadAction = "next" | "prev" | "select";

/** Places a drum loop on the Master Track. */
export interface AddDrumToMaster {
  /** Left out: the drum pad that is selected now. */
  drumId?: string;
  /** Where it starts on the Master timeline. */
  timestampSec: number;
  /** Left out: up to the next drum layer or the end of the song. */
  durationSec?: number;
}

/** Puts a transition between two Master Track layers, numbered from 1 as on screen. */
export interface AddTransitionBetween {
  /** Left out: the transition pad that is selected now. "cut" takes the current transition away. */
  transitionId?: TransitionId;
  fromLayerIndex: number;
  toLayerIndex: number;
}

/**
 * One spoken or typed command as studio changes. Produced by the Gemini voice agent (strict JSON
 * schema) and applied by `applyStudioAction`.
 *
 * Every field is optional: a missing field means "leave this part of the studio unchanged".
 *
 * Examples:
 *   "Pull up Neon Drift at 1 minute 5 seconds, pitch it down 2 semitones, and pair it with a punchy kick"
 *     { trackId: "neon-drift", startTimeSec: 65, pitchSemitones: -2, drumTag: "punchy" }
 *   "Add a tape stop between snippet 1 and snippet 2"
 *     { addTransitionBetween: { transitionId: "tape-stop", fromLayerIndex: 1, toLayerIndex: 2 } }
 */
export interface StudioAction {
  /** Library track id to load (must exist in library.json). */
  trackId?: string;
  /** Move the grab region to start at this time, in seconds. */
  startTimeSec?: number;
  /** Absolute pitch shift in semitones (-12…12). */
  pitchSemitones?: number;
  /** Pick the best tempo-compatible drum loop carrying this tag. */
  drumTag?: DrumTag;

  drumAction?: PadAction;
  /** The pad for `drumAction: "select"`. */
  drumId?: string;
  addDrumToMaster?: AddDrumToMaster;

  transitionAction?: PadAction;
  /** The pad for `transitionAction: "select"`. */
  transitionId?: TransitionId;
  addTransitionBetween?: AddTransitionBetween;

  /** Closing the Master Track goes back to the Track Crate. */
  masterView?: "open" | "close";
}

/** Outcome of applying a StudioAction, so the UI / agent can report what happened. */
export interface StudioActionResult {
  applied: Array<keyof StudioAction>;
  /** What the drum pad, transition and Master Track actions did, in words. */
  messages: string[];
  warnings: string[];
}
