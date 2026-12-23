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
  "dark",
  "psychedelic",
  "soul",
  "stomp",
  "rnb",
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

/** How a snippet takes over from the one before it on the Master Track. */
export type TransitionPreset = "cut" | "smooth" | "filter" | "bass" | "echo" | "breath";

export interface SnippetTransition {
  preset: TransitionPreset;
  /** Length of the blend. Kept but unused for "cut". */
  durationSec: number;
}

/** One snippet on the Master Track: the audio it holds and where it plays. */
export interface MasterLayer {
  id: string;
  /** A grabbed sample, or a drum loop. Drum loops follow the Master tempo and always repeat to fill their length. */
  kind: "sample" | "drums";
  /** Library id (track or drum loop), or the "upload-…" id of a dropped file. */
  trackId: string;
  trackTitle: string;
  /** Library path, or an object URL for an upload (valid until the layer is removed). */
  sourceUrl: string;
  /** The grabbed slice, in seconds of the source track. For drums: 0, and one loop at the Master tempo. */
  startTimeSec: number;
  durationSec: number;
  pitchSemitones: number;
  volumeDb: number;
  muted: boolean;
  /** Where the snippet starts on the Master timeline. */
  timelineStartSec: number;
  /** How long it plays there: shorter than `durationSec` trims it, longer repeats it. */
  clipSec: number;
  transition: SnippetTransition;
}

/**
 * Which deck the main play controls (space bar, open palm) act on.
 * "source" auditions the loaded track; "master" plays the arrangement.
 */
export type DeckMode = "source" | "master";

export interface MasterTrackState {
  /** Top-to-bottom order on the timeline: samples oldest first, then drums oldest first. */
  layers: MasterLayer[];
  /** The snippet that transitions apply to. */
  selectedLayerId: string | null;
  isPlaying: boolean;
  /** When true the Master Track plays on while the source deck is used. */
  keepPlaying: boolean;
  /** Tempo of the oldest sample that has one, else of the oldest drum loop. Drums are matched to it. */
  bpm: number | null;
  /** When true the arrangement starts over at its end; otherwise the pin returns to the start and stops. */
  loop: boolean;
  /** End of the last snippet. 0 when empty. */
  durationSec: number;
  /** Increments on every grab, so the UI can confirm it whatever triggered it. */
  grabCount: number;
}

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
  /** Playback-rate multiplier applied to the drum loop to match `drumTargetBpm` (1 = native). */
  drumRate: number;
  /** Tempo the drum loop is matched to: the Master Track's while it plays, otherwise the source track's. */
  drumTargetBpm: number | null;

  deckMode: DeckMode;
  master: MasterTrackState;

  /** Source deck playback. The Master Track has its own flag in `master.isPlaying`. */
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
