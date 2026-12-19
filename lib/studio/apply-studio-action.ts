import type { AudioEngine } from "@/lib/audio/audio-engine";
import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import { isDrumTag } from "@/lib/audio/library";
import type { StudioAction, StudioActionResult } from "@/types/studio-action";

/**
 * Applies a StudioAction to the engine in a deterministic order:
 * track -> start time -> pitch -> drums. Null fields are left untouched.
 * Phase 3 calls this with Gemini's JSON; Phase 1 exposes it for manual testing.
 */
export async function applyStudioAction(engine: AudioEngine, action: StudioAction): Promise<StudioActionResult> {
  const applied: StudioActionResult["applied"] = [];
  const warnings: string[] = [];
  const library = engine.getSnapshot().library;

  if (action.trackId !== null) {
    const exists = library?.tracks.some((t) => t.id === action.trackId) ?? false;
    if (!exists) {
      warnings.push(`Unknown track "${action.trackId}"`);
    } else {
      const ok = await engine.loadLibraryTrack(action.trackId, {
        startSec: action.startTimeSec ?? undefined,
      });
      if (ok) {
        applied.push("trackId");
        if (action.startTimeSec !== null) applied.push("startTimeSec");
      } else {
        warnings.push(`Could not load "${action.trackId}"`);
      }
    }
  }

  if (action.startTimeSec !== null && !applied.includes("startTimeSec")) {
    const duration = engine.getSnapshot().track?.durationSec;
    if (duration === undefined) {
      warnings.push("No track loaded, so the start time was ignored");
    } else if (action.startTimeSec < 0 || action.startTimeSec > duration) {
      warnings.push(`Start time ${action.startTimeSec}s is outside the track`);
    } else {
      engine.seek(action.startTimeSec);
      applied.push("startTimeSec");
    }
  }

  if (action.pitchSemitones !== null) {
    if (action.pitchSemitones < PITCH_MIN || action.pitchSemitones > PITCH_MAX) {
      warnings.push(`Pitch ${action.pitchSemitones} was clamped to ${PITCH_MIN}…${PITCH_MAX}`);
    }
    engine.setPitch(action.pitchSemitones);
    applied.push("pitchSemitones");
  }

  if (action.drumTag !== null) {
    if (!isDrumTag(action.drumTag)) {
      warnings.push(`Unknown drum tag "${String(action.drumTag)}"`);
    } else if (await engine.setDrumByTag(action.drumTag)) {
      applied.push("drumTag");
    } else {
      warnings.push(`No drum loop matched "${action.drumTag}"`);
    }
  }

  return { applied, warnings };
}
