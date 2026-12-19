/**
 * Core audio domain types for SoundTron Mark 1.
 * Shared by the audio engine, the UI, and (in later phases) the gesture + voice agents.
 */

/** Every tag a drum loop in `library.json` may carry. Also the vocabulary Gemini may use (Phase 3). */
export const DRUM_TAGS = [
  "punchy",
  "kick",
  "boom-bap",
  "hip-hop",
  "lofi",
  "chill",
  "dusty",
  "breakbeat",
  "funky",
  "snare",
  "four-on-the-floor",
  "house",
  "dance",
  "trap",
  "808",
  "hi-hat",
] as const;

export type DrumTag = (typeof DRUM_TAGS)[number];

/** A full-length track in the curated library (`/public/audio/library.json`). */
export interface LibraryTrack {
  /** Stable kebab-case id, e.g. "neon-drift". This is what `StudioAction.trackId` refers to. */
  id: string;
  title: string;
  artist: string;
  /** Path under /public, e.g. "/audio/tracks/neon-drift-90.wav". */
  src: string;
  /** Tempo in BPM, or null if unknown. Used to tempo-match drum loops and snap the grab region to bars. */
  bpm: number | null;
  /** Musical key, informational only. */
  key?: string;
  /** Alternative spoken names the voice agent can match against (Phase 3). */
  aliases: string[];
  tags: string[];
}

/** A short, seamlessly looping drum pattern in the library. */
export interface DrumLoop {
  id: string;
  name: string;
  /** Path under /public, e.g. "/audio/drums/punchy-boom-bap-90.wav". */
  src: string;
  /** Native tempo of the loop file. */
  bpm: number;
  /** Length of the loop file in bars (4/4). */
  bars: number;
  tags: DrumTag[];
}

/** Shape of `/public/audio/library.json`. */
export interface AudioLibrary {
  version: 1;
  tracks: LibraryTrack[];
  drumLoops: DrumLoop[];
}

/** Where the currently loaded main track came from. */
export type TrackOrigin = "library" | "upload";

/** Metadata of the track currently loaded in the engine. */
export interface LoadedTrack {
  /** Library id, or a generated "upload-…" id for dropped files. */
  id: string;
  title: string;
  artist: string;
  origin: TrackOrigin;
  durationSec: number;
  bpm: number | null;
}

/** The draggable loop / grab window, in seconds of the main track. */
export interface LoopRegion {
  startSec: number;
  endSec: number;
}

export type EngineStatus = "idle" | "loading" | "ready" | "error";

/** Immutable snapshot of engine state, consumed via `useSyncExternalStore`. */
export interface StudioSnapshot {
  libraryStatus: EngineStatus;
  library: AudioLibrary | null;

  trackStatus: EngineStatus;
  track: LoadedTrack | null;
  /** Increments every time a new main track finishes decoding. The waveform reloads on change. */
  trackLoadId: number;

  region: LoopRegion;
  /** When true (and the track BPM is known) the region length snaps to whole bars, keeping drums in phase. */
  snapToBars: boolean;

  /** Real-time pitch shift of the main track, integer semitones in [PITCH_MIN, PITCH_MAX]. */
  pitchSemitones: number;

  drumStatus: EngineStatus;
  drumLoop: DrumLoop | null;
  /** Playback-rate multiplier applied to the drum loop to match the track tempo (1 = native). */
  drumRate: number;

  isPlaying: boolean;
  trackVolumeDb: number;
  drumVolumeDb: number;

  /** Last user-facing error, cleared on the next successful operation. */
  error: string | null;
}

/** Pre-computed waveform peaks handed to wavesurfer so it never decodes audio twice. */
export interface WaveformData {
  loadId: number;
  peaks: Float32Array[];
  durationSec: number;
}
