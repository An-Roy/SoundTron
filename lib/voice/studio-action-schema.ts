import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import { isDrumTag } from "@/lib/audio/library";
import { DRUM_TAGS, TRANSITION_IDS, type AudioLibrary, type TransitionId } from "@/types/audio";
import type { AddDrumToMaster, AddTransitionBetween, PadAction, StudioAction } from "@/types/studio-action";
import { fuzzyMatchTrack } from "./fuzzy-match";

/** Largest time Gemini may return (2 hours), a sanity bound only; the engine checks the real duration. */
const MAX_START_SEC = 7200;
const MAX_LAYER_INDEX = 200;
const PAD_ACTIONS: readonly PadAction[] = ["next", "prev", "select"];

/** What Gemini's answer comes down to once it has been checked. */
export interface GeminiStudioReply {
  action: StudioAction;
  transcript: string;
  /** Track name the user asked for that is not in the library, else null. */
  missingTrackName: string | null;
  /** Only shown when Gemini could not map the command to any action. */
  reply: string;
}

/**
 * Strict JSON schema for Gemini structured output (`responseJsonSchema`).
 * Track, drum and transition ids are enums, so Gemini cannot invent them. Fields are optional: Gemini
 * writes only what the command changes, which keeps partial commands partial and the answer short (fast).
 * `transcript` is only requested for audio input: for text it would just echo the input.
 */
export function buildStudioActionJsonSchema(
  library: AudioLibrary,
  { includeTranscript }: { includeTranscript: boolean },
): Record<string, unknown> {
  const trackIds = library.tracks.map((t) => t.id);
  const drumId = { type: "string", enum: library.drumLoops.map((d) => d.id) };
  const transitionId = { type: "string", enum: [...TRANSITION_IDS] };
  const seconds = { type: "number", minimum: 0, maximum: MAX_START_SEC };
  const layerIndex = { type: "integer", minimum: 1, maximum: MAX_LAYER_INDEX };

  const properties: Record<string, unknown> = {
    ...(includeTranscript ? { transcript: { type: "string", description: "Verbatim transcript of the audio." } } : {}),
    trackId: { type: "string", enum: trackIds, description: "Track to load." },
    missingTrackName: { type: "string", description: "Name the user asked for that matches no listed track." },
    startTimeSec: { ...seconds, description: "Where to start in the source track, in seconds." },
    pitchSet: { type: "integer", minimum: PITCH_MIN, maximum: PITCH_MAX, description: "Absolute pitch ('pitch to -3', 'reset' = 0)." },
    pitchShift: { type: "integer", minimum: -24, maximum: 24, description: "Relative change ('down a couple' = -2, 'up one' = 1)." },
    drumTag: { type: "string", enum: [...DRUM_TAGS], description: "Style of drums to play live." },
    drumAction: { type: "string", enum: [...PAD_ACTIONS], description: "Change the drum pad." },
    drumId: { ...drumId, description: "Only with drumAction 'select'." },
    addDrumToMaster: {
      type: "object",
      description: "Place a drum loop on the Master Track.",
      properties: {
        drumId: { ...drumId, description: "Only when a drum loop is named or described; leave out for 'this drum'." },
        timestampSec: { ...seconds, description: "Start on the Master timeline." },
        durationSec: { ...seconds, description: "Only when a length or an end is given." },
      },
      required: ["timestampSec"],
      additionalProperties: false,
    },
    transitionAction: { type: "string", enum: [...PAD_ACTIONS], description: "Change the transition pad." },
    transitionId: { ...transitionId, description: "Only with transitionAction 'select'." },
    addTransitionBetween: {
      type: "object",
      description: "Put a transition between two Master Track layers.",
      properties: {
        transitionId: { ...transitionId, description: "Only when a transition is named; leave out for 'a transition' or 'this transition'." },
        fromLayerIndex: layerIndex,
        toLayerIndex: layerIndex,
      },
      required: ["fromLayerIndex", "toLayerIndex"],
      additionalProperties: false,
    },
    masterView: { type: "string", enum: ["open", "close"], description: "Show or leave the Master Track." },
    reply: { type: "string", description: "Only when nothing could be parsed: why, in at most 12 words." },
  };
  return {
    type: "object",
    properties,
    required: includeTranscript ? ["transcript"] : [],
    propertyOrdering: Object.keys(properties),
    additionalProperties: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return options.find((option) => option === value);
}

/** Seconds to a tenth, or undefined when it is not a usable time. */
function asSeconds(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(MAX_START_SEC, Math.round(value * 10) / 10);
}

function asInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined;
}

/** Drops undefined fields, so "not mentioned" is always a missing key. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * Validates Gemini's JSON against the library. Never trusts the model: unknown ids are dropped, numbers
 * are bounded and rounded. Throws only if the payload is not an object at all.
 *
 * @param currentPitch pitch the studio is at now. A relative shift starts from it, or from 0 when the
 *   same command loads a new track ("load X and pitch it down 2" means -2 from X's original key).
 */
export function parseGeminiStudioReply(raw: unknown, library: AudioLibrary, currentPitch = 0): GeminiStudioReply {
  if (!isRecord(raw)) throw new Error("Gemini returned something other than a JSON object");

  let trackId = library.tracks.find((t) => t.id === raw.trackId)?.id;
  let missingTrackName =
    trackId === undefined && typeof raw.missingTrackName === "string" && raw.missingTrackName.trim().length > 0
      ? raw.missingTrackName.trim().slice(0, 120)
      : null;
  // Second chance for near-misses Gemini gave up on ("dirty dianna" -> "Dirty Diana").
  if (missingTrackName !== null) {
    const match = fuzzyMatchTrack(missingTrackName, library);
    if (match) {
      trackId = match.id;
      missingTrackName = null;
    }
  }

  // Gemini reports set-vs-shift; the arithmetic is done here, deterministically.
  const pitchShift = asInt(raw.pitchShift);
  const basePitch = trackId !== undefined ? 0 : currentPitch;
  const rawPitch = asInt(raw.pitchSet) ?? (pitchShift ? basePitch + pitchShift : undefined);

  const drumIds = library.drumLoops.map((d) => d.id);
  const drumAction = oneOf(raw.drumAction, PAD_ACTIONS);
  const transitionAction = oneOf(raw.transitionAction, PAD_ACTIONS);

  const action = compact<StudioAction>({
    trackId,
    // A start time spoken for a missing track must not move whatever track is loaded now.
    startTimeSec: missingTrackName === null ? asSeconds(raw.startTimeSec) : undefined,
    pitchSemitones: rawPitch === undefined ? undefined : Math.max(PITCH_MIN, Math.min(PITCH_MAX, rawPitch)),
    drumTag: isDrumTag(raw.drumTag) ? raw.drumTag : undefined,
    drumAction,
    drumId: drumAction === "select" ? oneOf(raw.drumId, drumIds) : undefined,
    addDrumToMaster: parseAddDrum(raw.addDrumToMaster, drumIds),
    transitionAction,
    transitionId: transitionAction === "select" ? oneOf<TransitionId>(raw.transitionId, TRANSITION_IDS) : undefined,
    addTransitionBetween: parseAddTransition(raw.addTransitionBetween),
    masterView: oneOf(raw.masterView, ["open", "close"] as const),
  });

  return {
    action,
    missingTrackName,
    transcript: typeof raw.transcript === "string" ? raw.transcript.trim() : "",
    reply: typeof raw.reply === "string" ? raw.reply.trim().slice(0, 200) : "",
  };
}

function parseAddDrum(raw: unknown, drumIds: readonly string[]): AddDrumToMaster | undefined {
  if (!isRecord(raw)) return undefined;
  const timestampSec = asSeconds(raw.timestampSec);
  if (timestampSec === undefined) return undefined;
  return compact({ drumId: oneOf(raw.drumId, drumIds), timestampSec, durationSec: asSeconds(raw.durationSec) || undefined });
}

function parseAddTransition(raw: unknown): AddTransitionBetween | undefined {
  if (!isRecord(raw)) return undefined;
  const fromLayerIndex = asInt(raw.fromLayerIndex);
  const toLayerIndex = asInt(raw.toLayerIndex);
  if (fromLayerIndex === undefined || toLayerIndex === undefined) return undefined;
  return compact({ transitionId: oneOf<TransitionId>(raw.transitionId, TRANSITION_IDS), fromLayerIndex, toLayerIndex });
}

export function isEmptyStudioAction(action: StudioAction): boolean {
  return Object.keys(action).length === 0;
}
