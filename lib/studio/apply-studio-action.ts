import type { AudioEngine } from "@/lib/audio/audio-engine";
import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import { isDrumTag } from "@/lib/audio/library";
import { formatTime } from "@/lib/audio/time";
import { transitionInfo } from "@/lib/audio/transitions";
import type { StudioAction, StudioActionResult } from "@/types/studio-action";

/**
 * Applies a StudioAction to the engine in a deterministic order: track -> start time -> pitch -> drums ->
 * transition pad -> Master Track edits -> view. Missing fields are left untouched. Pads change before
 * the Master Track does, so "next drum pad and add it at 15 seconds" adds the new one.
 */
export async function applyStudioAction(engine: AudioEngine, action: StudioAction): Promise<StudioActionResult> {
  const result: StudioActionResult = { applied: [], messages: [], warnings: [] };
  await applySource(engine, action, result);
  await applyDrumPads(engine, action, result);
  applyTransitionPads(engine, action, result);
  await applyMasterTrack(engine, action, result);
  return result;
}

async function applySource(engine: AudioEngine, action: StudioAction, { applied, warnings }: StudioActionResult): Promise<void> {
  const { trackId, startTimeSec, pitchSemitones } = action;

  if (trackId !== undefined) {
    const exists = engine.getSnapshot().library?.tracks.some((t) => t.id === trackId) ?? false;
    if (!exists) {
      warnings.push(`Unknown track "${trackId}"`);
    } else if (await engine.loadLibraryTrack(trackId, { startSec: startTimeSec })) {
      applied.push("trackId");
      if (startTimeSec !== undefined) applied.push("startTimeSec");
    } else {
      warnings.push(`Could not load "${trackId}"`);
    }
  }

  if (startTimeSec !== undefined && !applied.includes("startTimeSec")) {
    const duration = engine.getSnapshot().track?.durationSec;
    if (duration === undefined) {
      warnings.push("No track loaded, so the start time was ignored");
    } else if (startTimeSec < 0 || startTimeSec > duration) {
      warnings.push(`Start time ${startTimeSec}s is outside the track`);
    } else {
      engine.seek(startTimeSec);
      applied.push("startTimeSec");
    }
  }

  if (pitchSemitones !== undefined) {
    if (pitchSemitones < PITCH_MIN || pitchSemitones > PITCH_MAX) {
      warnings.push(`Pitch ${pitchSemitones} was clamped to ${PITCH_MIN}…${PITCH_MAX}`);
    }
    engine.setPitch(pitchSemitones);
    applied.push("pitchSemitones");
  }
}

async function applyDrumPads(engine: AudioEngine, action: StudioAction, { applied, messages, warnings }: StudioActionResult): Promise<void> {
  const { drumTag, drumAction, drumId } = action;

  if (drumTag !== undefined) {
    if (!isDrumTag(drumTag)) warnings.push(`Unknown drum tag "${String(drumTag)}"`);
    else if (await engine.setDrumByTag(drumTag)) applied.push("drumTag");
    else warnings.push(`No drum loop matched "${drumTag}"`);
  }

  if (drumAction === undefined) return;
  if (drumAction === "select" && drumId === undefined) {
    warnings.push("I didn't catch which drum pad");
    return;
  }
  const ok =
    drumAction === "select" && drumId !== undefined
      ? await engine.setDrumLoop(drumId)
      : await engine.cycleDrumLoop(drumAction === "prev" ? -1 : 1);
  if (ok) {
    applied.push("drumAction");
    messages.push(`Drum pad: ${engine.getSnapshot().drumLoop?.name ?? "none"}`);
  } else {
    warnings.push("Could not change the drum pad");
  }
}

function applyTransitionPads(engine: AudioEngine, action: StudioAction, { applied, messages, warnings }: StudioActionResult): void {
  const { transitionAction, transitionId } = action;
  if (transitionAction === undefined) return;
  if (transitionAction !== "select") engine.cycleTransition(transitionAction === "next" ? 1 : -1);
  else if (transitionId !== undefined) engine.selectTransition(transitionId);
  else {
    warnings.push("I didn't catch which transition");
    return;
  }
  applied.push("transitionAction");
  messages.push(`Transition: ${transitionInfo(engine.getSnapshot().selectedTransitionId).name}`);
}

async function applyMasterTrack(engine: AudioEngine, action: StudioAction, { applied, messages, warnings }: StudioActionResult): Promise<void> {
  const { addDrumToMaster, addTransitionBetween, masterView } = action;

  // First, because new drums join at the end of the list: the layer numbers in the command still hold.
  if (addDrumToMaster) {
    const drumId = addDrumToMaster.drumId ?? engine.getSnapshot().selectedDrumId;
    if (drumId === null) {
      warnings.push("Pick a drum pad first, then add it");
    } else {
      const { timestampSec: startSec, durationSec: clipSec } = addDrumToMaster;
      const layer = await engine.addDrumsToMaster(drumId, { startSec, clipSec });
      if (layer) {
        applied.push("addDrumToMaster");
        const end = layer.masterOffsetSec + layer.clipSec;
        messages.push(`Added ${layer.trackTitle} to the Master Track from ${formatTime(layer.masterOffsetSec)} to ${formatTime(end)}`);
      } else {
        warnings.push("Could not add that drum loop");
      }
    }
  }

  if (addTransitionBetween) {
    const { fromLayerIndex, toLayerIndex, transitionId } = addTransitionBetween;
    const outcome = engine.addTransitionBetween(fromLayerIndex, toLayerIndex, transitionId);
    if (outcome.ok) {
      applied.push("addTransitionBetween");
      messages.push(`${transitionInfo(engine.getSnapshot().selectedTransitionId).name} from ${outcome.from.trackTitle} into ${outcome.to.trackTitle}`);
      if (outcome.note) warnings.push(outcome.note);
    } else {
      warnings.push(outcome.reason);
    }
  }

  if (masterView) {
    engine.setDeckMode(masterView === "open" ? "master" : "source");
    applied.push("masterView");
    messages.push(masterView === "open" ? "Master Track open" : "Back to the Track Crate");
  }
}
