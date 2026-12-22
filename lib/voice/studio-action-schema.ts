import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import { isDrumTag } from "@/lib/audio/library";
import { DRUM_TAGS, type AudioLibrary } from "@/types/audio";
import { fuzzyMatchTrack } from "./fuzzy-match";
import type { StudioAction } from "@/types/studio-action";

/** Largest start time Gemini may return (2 hours), a sanity bound only; the engine checks the real duration. */
const MAX_START_SEC = 7200;

/**
 * What Gemini fills in: the four StudioAction fields plus a transcript and a short reply.
 * `reply` is only shown when Gemini could not map the command to any action.
 */
export interface GeminiStudioReply extends StudioAction {
  transcript: string;
  /** Track name the user asked for that is not in the library, else null. */
  missingTrackName: string | null;
  reply: string;
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

/**
 * Strict JSON schema for Gemini structured output (`responseJsonSchema`).
 * Track ids and drum tags are enums built from library.json, so Gemini cannot invent ids.
 * `transcript` is only requested for audio input: for text it would just echo the input
 * and cost output tokens (latency).
 */
export function buildStudioActionJsonSchema(
  library: AudioLibrary,
  { includeTranscript }: { includeTranscript: boolean },
): Record<string, unknown> {
  const trackIds = library.tracks.map((t) => t.id);
  const properties: Record<string, unknown> = {
    ...(includeTranscript ? { transcript: { type: "string", description: "Verbatim transcript of the audio." } } : {}),
    trackId: { ...nullable({ type: "string", enum: trackIds }), description: "Track to load, or null." },
    missingTrackName: {
      ...nullable({ type: "string" }),
      description: "Name the user asked for that matches no listed track, else null.",
    },
    startTimeSec: { ...nullable({ type: "number", minimum: 0, maximum: MAX_START_SEC }), description: "Seconds, or null." },
    pitchSet: {
      ...nullable({ type: "integer", minimum: PITCH_MIN, maximum: PITCH_MAX }),
      description: "Absolute pitch ('pitch to -3', 'reset' = 0), or null.",
    },
    pitchShift: {
      ...nullable({ type: "integer", minimum: -24, maximum: 24 }),
      description: "Relative change ('down a couple' = -2, 'up one' = 1), or null.",
    },
    drumTag: { ...nullable({ type: "string", enum: [...DRUM_TAGS] }), description: "Drum tag, or null." },
    reply: { type: "string", description: "At most 12 words." },
  };
  const keys = Object.keys(properties);
  return { type: "object", properties, required: keys, propertyOrdering: keys, additionalProperties: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates Gemini's JSON against the library. Never trusts the model:
 * unknown ids become null, numbers are bounded and rounded.
 * Throws only if the payload is not an object at all.
 */
/**
 * @param currentPitch pitch the studio is at now. A relative shift starts from it, or from 0 when the
 *   same command loads a new track ("load X and pitch it down 2" means -2 from X's original key).
 */
export function parseGeminiStudioReply(raw: unknown, library: AudioLibrary, currentPitch = 0): GeminiStudioReply {
  if (!isRecord(raw)) throw new Error("Gemini returned something other than a JSON object");

  let trackId =
    typeof raw.trackId === "string" && library.tracks.some((t) => t.id === raw.trackId) ? raw.trackId : null;
  let missingTrackName =
    trackId === null && typeof raw.missingTrackName === "string" && raw.missingTrackName.trim().length > 0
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

  // A start time spoken for a missing track must not move whatever track is loaded now.
  const startTimeSec =
    missingTrackName === null &&
    typeof raw.startTimeSec === "number" && Number.isFinite(raw.startTimeSec) && raw.startTimeSec >= 0
      ? Math.min(MAX_START_SEC, Math.round(raw.startTimeSec * 10) / 10)
      : null;

  // Gemini reports set-vs-shift; the arithmetic is done here, deterministically.
  const asInt = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
  const pitchSet = asInt(raw.pitchSet);
  const pitchShift = asInt(raw.pitchShift);
  const basePitch = trackId !== null ? 0 : currentPitch;
  const rawPitch = pitchSet ?? (pitchShift !== null && pitchShift !== 0 ? basePitch + pitchShift : null);
  const pitchSemitones = rawPitch === null ? null : Math.max(PITCH_MIN, Math.min(PITCH_MAX, rawPitch));

  const drumTag = isDrumTag(raw.drumTag) ? raw.drumTag : null;

  return {
    transcript: typeof raw.transcript === "string" ? raw.transcript.trim() : "",
    missingTrackName,
    trackId,
    startTimeSec,
    pitchSemitones,
    drumTag,
    reply: typeof raw.reply === "string" ? raw.reply.trim() : "",
  };
}

/** Strips the extra Gemini fields, leaving exactly a StudioAction. */
export function toStudioAction(reply: GeminiStudioReply): StudioAction {
  return {
    trackId: reply.trackId,
    startTimeSec: reply.startTimeSec,
    pitchSemitones: reply.pitchSemitones,
    drumTag: reply.drumTag,
  };
}

export function isEmptyStudioAction(action: StudioAction): boolean {
  return (
    action.trackId === null && action.startTimeSec === null && action.pitchSemitones === null && action.drumTag === null
  );
}
