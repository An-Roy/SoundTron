import type { MasterLayer, TransitionId } from "./audio";
import type { StudioAction } from "./studio-action";

/** Audio formats `/api/voice-command` accepts (the client converts recordings to 16 kHz mono WAV). */
export const VOICE_AUDIO_MIME_TYPES = [
  "audio/wav",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/aac",
  "audio/flac",
] as const;

export type VoiceAudioMimeType = (typeof VOICE_AUDIO_MIME_TYPES)[number];

/** A Master Track layer as the user sees it, so commands can name it by number, title or time. */
export interface VoiceMasterLayer {
  /** Counts from 1. */
  index: number;
  title: string;
  kind: MasterLayer["kind"];
  /** Where it starts and ends on the Master timeline. */
  timestampSec: number;
  endSec: number;
}

/** Live studio state, so commands like "pitch it down one more" or "after snippet 2" can resolve. */
export interface VoiceStudioContext {
  currentTrackId: string | null;
  /** Tempo of the loaded track (also for uploads, which are not in the library). */
  currentTrackBpm: number | null;
  currentStartSec: number | null;
  currentPitchSemitones: number;
  /** The selected drum pad, playing or not. */
  currentDrumId: string | null;
  currentTransitionId: TransitionId;
  masterLayers: VoiceMasterLayer[];
}

interface VoiceCommandRequestBase {
  context?: VoiceStudioContext;
}

/** A push-to-talk recording, base64 encoded (no `data:` prefix). */
export interface VoiceAudioRequest extends VoiceCommandRequestBase {
  kind: "audio";
  audioBase64: string;
  mimeType: VoiceAudioMimeType;
  /** The browser's live captions of the same audio (often imperfect), as a hint. */
  hint?: string;
}

/** A typed command (fallback when there is no mic). */
export interface VoiceTextRequest extends VoiceCommandRequestBase {
  kind: "text";
  text: string;
  /** What the browser actually heard, when `text` was auto-corrected on the device. */
  rawText?: string;
}

/** POST body of `/api/voice-command`. */
export type VoiceCommandRequest = VoiceAudioRequest | VoiceTextRequest;

export interface VoiceCommandSuccess {
  ok: true;
  /** Ready to pass to `applyStudioAction`. No fields means "nothing to change". */
  action: StudioAction;
  /**
   * One sentence for the UI, e.g. "Loaded Neon Drift at 1:05, pitched -2st, synced Punchy Boom Bap".
   * Pad and Master Track changes are left out: `applyStudioAction` reports what those really did.
   */
  message: string;
  /** What Gemini heard (audio) or the typed text. */
  transcript: string;
}

export interface VoiceCommandFailure {
  ok: false;
  error: string;
}

/** Response body of `/api/voice-command`. */
export type VoiceCommandResponse = VoiceCommandSuccess | VoiceCommandFailure;
