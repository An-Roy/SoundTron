import type * as ToneNS from "tone";
import type {
  AudioLibrary,
  DeckMode,
  DrumLoop,
  DrumTag,
  LoadedTrack,
  LoopRegion,
  MasterLayer,
  StudioSnapshot,
  TransitionId,
  WaveformData,
} from "@/types/audio";
import { computeDrumRate, fetchLibrary, findDrumLoopByTag, rankDrumLoops } from "./library";
import { MasterTrack } from "./master-track";
import { computePeaks } from "./peaks";
import { clamp } from "./time";
import { playsOnPast, TRANSITIONS } from "./transitions";

export type ToneModule = typeof ToneNS;
type Transport = ReturnType<ToneModule["getTransport"]>;

/** Pitch range in semitones. */
export const PITCH_MIN = -12;
export const PITCH_MAX = 12;

/** Grab-region limits, in seconds. */
export const REGION_MIN_SEC = 2;
export const REGION_MAX_SEC = 45;
export const REGION_DEFAULT: LoopRegion = { startSec: 15, endSec: 30 };

/** Scheduling look-ahead so starts are sample-accurate rather than "as soon as possible". */
const LOOKAHEAD_SEC = 0.03;
/** Short fades at loop boundaries prevent clicks. */
const FADE_SEC = 0.006;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = [".mp3", ".wav"];
const ACCEPTED_MIME = new Set(["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"]);

type Listener = () => void;

/** Where a drum loop goes on the Master Track, when it should not simply follow on. */
interface DrumPlacement {
  startSec: number;
  /** Left out: up to the next drum layer or the end of the song. */
  clipSec?: number;
}

/** What came of asking for a transition between two layers. */
export type TransitionOutcome =
  /** `note` says when part of it cannot be heard as asked. */
  | { ok: true; from: MasterLayer; to: MasterLayer; note: string | null }
  | { ok: false; reason: string };

interface LoadTrackOptions {
  /** Place the grab region at this time once loaded. */
  startSec?: number;
}

/**
 * SoundTron audio engine.
 *
 * Signal graph:
 *   mainPlayer ─▶ pitchShift ─▶ trackVolume ─┐
 *   drumPlayer ─────────────────▶ drumVolume ─┼─▶ limiter ─▶ destination
 *   masterTrack (see master-track.ts) ────────┘
 *
 * Source deck timing: Tone's Transport is its clock and loops over [0, regionLength).
 * Transport time 0 maps to `region.startSec` in the track. On every transport
 * start / loop-start the engine starts both players at the same AudioContext
 * time, so the drum loop is phase-locked to the grab region's downbeat.
 *
 * The Master Track runs on its own timeline, so it can keep playing while the source deck is scrubbed or
 * reloaded. There is one drum loop: it follows the Master Track while that plays, else the source deck.
 *
 * Wavesurfer is used only as a visual (it is fed pre-computed peaks and never plays audio).
 *
 * It may be created while the AudioContext is still suspended (tracks decode fine); sound starts once
 * `Tone.start()` has run inside a user gesture (see `useAudioEngine`).
 */
export class AudioEngine {
  private readonly tone: ToneModule;
  private readonly transport: Transport;

  private readonly mainPlayer: ToneNS.Player;
  private readonly pitchShift: ToneNS.PitchShift;
  private readonly trackVolume: ToneNS.Volume;
  private readonly drumPlayer: ToneNS.Player;
  private readonly drumVolume: ToneNS.Volume;
  private readonly limiter: ToneNS.Limiter;
  private readonly masterTrack: MasterTrack;

  private mainBuffer: AudioBuffer | null = null;
  /** Gives a grabbed layer a URL for the loaded track. Uploads get a fresh object URL, owned by the layer. */
  private createSourceUrl: (() => string) | null = null;
  private layerCounter = 0;
  private drumBuffer: AudioBuffer | null = null;
  private readonly drumBufferCache = new Map<string, AudioBuffer>();

  private waveform: WaveformData | null = null;
  private snapshot: StudioSnapshot;
  private readonly listeners = new Set<Listener>();

  private trackLoadToken = 0;
  private drumLoadToken = 0;
  private uploadCounter = 0;
  private disposed = false;
  private readonly libraryAbort = new AbortController();

  private readonly onTransportStart = (time: number, offset: number): void => {
    this.startVoices(time, offset);
  };
  private readonly onTransportLoopStart = (time: number): void => {
    this.startVoices(time, 0);
  };
  private readonly onTransportHalt = (time: number): void => {
    this.stopVoices(time);
  };

  constructor(tone: ToneModule) {
    this.tone = tone;
    this.transport = tone.getTransport();

    this.limiter = new tone.Limiter(-1).toDestination();
    this.trackVolume = new tone.Volume(0).connect(this.limiter);
    this.drumVolume = new tone.Volume(-4).connect(this.limiter);
    this.pitchShift = new tone.PitchShift({ pitch: 0, windowSize: 0.08, wet: 0 }).connect(this.trackVolume);
    this.mainPlayer = new tone.Player({ fadeIn: FADE_SEC, fadeOut: FADE_SEC }).connect(this.pitchShift);
    this.drumPlayer = new tone.Player({ loop: true, fadeIn: FADE_SEC, fadeOut: FADE_SEC }).connect(this.drumVolume);

    this.masterTrack = new MasterTrack({
      tone,
      output: this.limiter,
      onChange: (master) => this.update({ master }),
      onLoop: (time) => this.startDrums(time, 0),
      onEnding: (time) => {
        this.drumPlayer.stop(time);
      },
      onFinished: () => this.releaseDrums(),
    });

    this.transport.stop();
    this.transport.cancel(0);
    this.transport.loop = true;
    this.transport.loopStart = 0;
    this.transport.loopEnd = REGION_DEFAULT.endSec - REGION_DEFAULT.startSec;
    this.transport.on("start", this.onTransportStart);
    this.transport.on("loopStart", this.onTransportLoopStart);
    this.transport.on("loopEnd", this.onTransportHalt);
    this.transport.on("pause", this.onTransportHalt);
    this.transport.on("stop", this.onTransportHalt);

    this.snapshot = {
      libraryStatus: "idle",
      library: null,
      trackStatus: "idle",
      track: null,
      trackLoadId: 0,
      region: REGION_DEFAULT,
      snapToBars: true,
      pitchSemitones: 0,
      drumStatus: "idle",
      drumLoop: null,
      selectedDrumId: null,
      drumRate: 1,
      drumTargetBpm: null,
      deckMode: "source",
      master: this.masterTrack.getState(),
      selectedTransitionId: "crossfade",
      transitionBars: 1,
      isPlaying: false,
      trackVolumeDb: 0,
      drumVolumeDb: -4,
      error: null,
    };
  }

  // ---------------------------------------------------------------------------
  // External store (useSyncExternalStore)
  // ---------------------------------------------------------------------------

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): StudioSnapshot => this.snapshot;

  getWaveformData(): WaveformData | null {
    return this.waveform;
  }

  /** Current playhead position in track seconds. Cheap; safe to call every animation frame. */
  getPositionSec(): number {
    const { track, region } = this.snapshot;
    if (!track) return 0;
    const length = region.endSec - region.startSec;
    const offset = clamp(this.transport.seconds, 0, length);
    return region.startSec + offset;
  }

  private update(patch: Partial<StudioSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((l) => l());
  }

  // ---------------------------------------------------------------------------
  // Library + track loading
  // ---------------------------------------------------------------------------

  async loadLibrary(): Promise<AudioLibrary | null> {
    this.update({ libraryStatus: "loading" });
    try {
      const library = await fetchLibrary(this.libraryAbort.signal);
      this.update({ libraryStatus: "ready", library });
      return library;
    } catch (err) {
      if (this.disposed) return null;
      this.update({ libraryStatus: "error", error: errorMessage(err, "Could not load the audio library") });
      return null;
    }
  }

  async loadLibraryTrack(trackId: string, options: LoadTrackOptions = {}): Promise<boolean> {
    const track = this.snapshot.library?.tracks.find((t) => t.id === trackId);
    if (!track) {
      this.update({ error: `Track "${trackId}" is not in library.json` });
      return false;
    }
    return this.loadTrack(
      async () => {
        const res = await fetch(track.src);
        if (!res.ok) throw new Error(`Could not fetch ${track.src} (HTTP ${res.status})`);
        return res.arrayBuffer();
      },
      { id: track.id, title: track.title, artist: track.artist, origin: "library", bpm: track.bpm },
      () => track.src,
      options,
    );
  }

  async loadFile(file: File, options: LoadTrackOptions = {}): Promise<boolean> {
    const validation = validateAudioFile(file);
    if (validation) {
      this.update({ error: validation });
      return false;
    }
    this.uploadCounter += 1;
    return this.loadTrack(
      () => file.arrayBuffer(),
      {
        id: `upload-${this.uploadCounter}`,
        title: file.name.replace(/\.[^.]+$/, ""),
        artist: "Local file",
        origin: "upload",
        bpm: null,
      },
      () => URL.createObjectURL(file),
      options,
    );
  }

  private async loadTrack(
    getData: () => Promise<ArrayBuffer>,
    meta: Omit<LoadedTrack, "durationSec">,
    createSourceUrl: () => string,
    options: LoadTrackOptions,
  ): Promise<boolean> {
    const token = ++this.trackLoadToken;
    this.stop();
    this.leaveMasterDeck();
    this.update({ trackStatus: "loading", error: null });

    try {
      const data = await getData();
      if (this.isStale(token)) return false;
      const decoded = await this.tone.getContext().decodeAudioData(data);
      if (this.isStale(token)) return false;

      this.mainBuffer = decoded;
      this.createSourceUrl = createSourceUrl;
      this.mainPlayer.buffer = new this.tone.ToneAudioBuffer(decoded);

      const track: LoadedTrack = { ...meta, durationSec: decoded.duration };
      const loadId = this.snapshot.trackLoadId + 1;
      this.waveform = { loadId, peaks: computePeaks(decoded), durationSec: decoded.duration };

      // Region: keep the current length, place it at the requested start (default 0:15).
      const desiredStart = options.startSec ?? REGION_DEFAULT.startSec;
      const desiredLength = this.snapshot.region.endSec - this.snapshot.region.startSec;
      const region = this.normalizeRegion(desiredStart, desiredStart + desiredLength, track, this.snapshot.snapToBars);
      this.transport.loopEnd = region.endSec - region.startSec;

      this.update({ trackStatus: "ready", track, trackLoadId: loadId, region });
      this.matchDrumTempo();
      return true;
    } catch (err) {
      if (this.isStale(token)) return false;
      this.update({ trackStatus: "error", error: errorMessage(err, "Could not decode that audio file") });
      return false;
    }
  }

  private isStale(token: number): boolean {
    return this.disposed || token !== this.trackLoadToken;
  }

  /** Set (or clear) the BPM of the current track, e.g. for dropped files. */
  setTrackBpm(bpm: number | null): void {
    const { track } = this.snapshot;
    if (!track) return;
    const safeBpm = bpm !== null && Number.isFinite(bpm) && bpm >= 40 && bpm <= 240 ? bpm : null;
    this.update({ track: { ...track, bpm: safeBpm } });
    this.matchDrumTempo();
    this.setRegion(this.snapshot.region.startSec, this.snapshot.region.endSec);
  }

  // ---------------------------------------------------------------------------
  // Source deck transport
  // ---------------------------------------------------------------------------

  /** Play the source deck. The Master Track stops first unless it is set to keep playing. */
  play(): void {
    if (!this.mainBuffer || this.snapshot.isPlaying) return;
    this.leaveMasterDeck();
    // Explicit offset: resumes from the paused position, or from wherever seek() parked the playhead.
    this.transport.start(this.tone.now() + LOOKAHEAD_SEC, this.transport.seconds);
    this.update({ isPlaying: true });
  }

  pause(): void {
    if (!this.snapshot.isPlaying) return;
    this.transport.pause();
    this.update({ isPlaying: false });
  }

  toggleSource(): void {
    if (this.snapshot.isPlaying) this.pause();
    else this.play();
  }

  /** Stop and rewind to the start of the grab region. */
  stop(): void {
    this.transport.stop();
    if (this.snapshot.isPlaying) this.update({ isPlaying: false });
  }

  /**
   * Seek to an absolute track time (e.g. 115 for 1:55).
   * Inside the grab region the playhead jumps; outside it the region moves to start there.
   */
  seek(timeSec: number): void {
    const { track, region } = this.snapshot;
    if (!track || !Number.isFinite(timeSec)) return;
    const t = clamp(timeSec, 0, track.durationSec);
    if (t >= region.startSec && t < region.endSec) {
      this.restartAt(t - region.startSec);
      return;
    }
    const length = region.endSec - region.startSec;
    this.setRegion(t, t + length);
  }

  /**
   * Move / resize the grab region. Length is clamped to [REGION_MIN_SEC, REGION_MAX_SEC]
   * and, when snapping is on and the BPM is known, rounded to whole bars.
   * Playback (if running) restarts from the new region start.
   */
  setRegion(startSec: number, endSec: number): void {
    const { track } = this.snapshot;
    if (!track) return;
    const region = this.normalizeRegion(startSec, endSec, track, this.snapshot.snapToBars);
    const prev = this.snapshot.region;
    const changed = Math.abs(region.startSec - prev.startSec) > 1e-4 || Math.abs(region.endSec - prev.endSec) > 1e-4;
    if (!changed) return;
    this.transport.loopEnd = region.endSec - region.startSec;
    this.update({ region });
    this.restartAt(0);
  }

  /** Shift the region by `deltaSec`, keeping its length. Used by the Phase 2 pinch-drag gesture. */
  nudgeRegion(deltaSec: number): void {
    const { region } = this.snapshot;
    this.setRegion(region.startSec + deltaSec, region.endSec + deltaSec);
  }

  setSnapToBars(enabled: boolean): void {
    this.update({ snapToBars: enabled });
    const { region } = this.snapshot;
    if (enabled) this.setRegion(region.startSec, region.endSec);
  }

  private normalizeRegion(startSec: number, endSec: number, track: LoadedTrack, snap: boolean): LoopRegion {
    const duration = track.durationSec;
    let length = clamp(endSec - startSec, REGION_MIN_SEC, REGION_MAX_SEC);
    if (snap && track.bpm) {
      const bar = 240 / track.bpm;
      let bars = Math.max(1, Math.round(length / bar));
      if (bars * bar > REGION_MAX_SEC) bars = Math.max(1, Math.floor(REGION_MAX_SEC / bar));
      length = bars * bar;
    }
    length = Math.min(length, duration);
    const start = clamp(startSec, 0, Math.max(0, duration - length));
    return { startSec: start, endSec: start + length };
  }

  /** Restart the transport at `offsetSec` into the region (no-op restart when paused). */
  private restartAt(offsetSec: number): void {
    const length = this.snapshot.region.endSec - this.snapshot.region.startSec;
    const offset = clamp(offsetSec, 0, Math.max(0, length - 0.01));
    if (this.snapshot.isPlaying) {
      this.transport.pause();
      this.transport.start(this.tone.now() + LOOKAHEAD_SEC, offset);
    } else {
      this.transport.seconds = offset;
    }
  }

  /** Start both voices at the same context time. `offset` is seconds into the region. */
  private startVoices(time: number, offset: number): void {
    const { region } = this.snapshot;
    const length = region.endSec - region.startSec;
    const pos = clamp(offset, 0, length);
    if (this.mainBuffer && length - pos > 0.005) {
      this.mainPlayer.start(time, region.startSec + pos, length - pos);
    }
    if (!this.snapshot.master.isPlaying) this.startDrums(time, pos);
  }

  /** Start the drum loop `offsetSec` after the downbeat of whichever deck it follows. */
  private startDrums(time: number, offsetSec: number): void {
    if (!this.drumBuffer || !this.snapshot.drumLoop) return;
    this.drumPlayer.start(time, (offsetSec * this.snapshot.drumRate) % this.drumBuffer.duration);
  }

  private stopVoices(time: number): void {
    // Unconditional: a voice may be scheduled to start inside the look-ahead window,
    // in which case `state` still reads "stopped" but it must be cancelled.
    this.mainPlayer.stop(time);
    if (!this.snapshot.master.isPlaying) this.drumPlayer.stop(time);
  }

  // ---------------------------------------------------------------------------
  // Decks + Master Track
  // ---------------------------------------------------------------------------

  /** Play / stop whichever deck is selected (space bar, open palm). */
  togglePlay(): void {
    if (this.snapshot.deckMode === "source") this.toggleSource();
    else this.toggleMaster();
  }

  /** Play whichever deck is selected (voice "play"). */
  playSelectedDeck(): void {
    if (this.snapshot.deckMode === "source") this.play();
    else this.playMaster();
  }

  /** Silence both decks (voice "stop"). */
  pauseAll(): void {
    this.pause();
    this.pauseMaster();
  }

  /** Select a deck. If the other deck was playing, playback carries over to this one. */
  setDeckMode(mode: DeckMode): void {
    const { deckMode, master, isPlaying } = this.snapshot;
    if (mode === deckMode) return;
    if (mode === "master") {
      if (isPlaying && master.layers.length > 0) {
        this.playMaster();
        return;
      }
      this.pause();
      this.update({ deckMode: "master" });
      return;
    }
    const carryOver = master.isPlaying && !master.keepPlaying;
    this.leaveMasterDeck();
    if (carryOver) this.play();
  }

  /** Play the arrangement from the pin, with the drum loop. Selects the Master deck and pauses the source deck. */
  playMaster(): void {
    if (this.snapshot.master.layers.length === 0) return;
    this.pause();
    this.update({ deckMode: "master" });
    const cue = this.masterTrack.start();
    if (!cue) return;
    this.matchDrumTempo();
    this.startDrums(cue.time, cue.offsetSec);
  }

  /** Stop where the pin is. */
  pauseMaster(): void {
    if (!this.snapshot.master.isPlaying) return;
    this.masterTrack.pause();
    this.releaseDrums();
  }

  /** Stop and send the pin back to the start. */
  stopMaster(): void {
    this.pauseMaster();
    this.masterTrack.seek(0);
  }

  toggleMaster(): void {
    if (this.snapshot.master.isPlaying) this.pauseMaster();
    else this.playMaster();
  }

  /** Move the pin to a moment of the arrangement. */
  seekMaster(positionSec: number): void {
    this.masterTrack.seek(positionSec);
    if (this.snapshot.master.isPlaying) this.realignDrums();
  }

  /** Pin position in arrangement seconds. Cheap; safe to call every animation frame. */
  getMasterPositionSec(): number {
    return this.masterTrack.getPositionSec();
  }

  getMasterLayerPeaks(id: string): Float32Array | null {
    return this.masterTrack.getPeaks(id);
  }

  setMasterLoop(loop: boolean): void {
    this.masterTrack.setLoop(loop);
  }

  selectMasterLayer(id: string): void {
    this.masterTrack.selectLayer(id);
  }

  /** Step the selection down (1) or up (-1) through the layers. For the Mark 2C point up / down gesture. */
  cycleMasterLayer(direction: 1 | -1): void {
    this.masterTrack.cycleSelectedLayer(direction);
  }

  moveMasterLayer(id: string, startSec: number): void {
    this.masterTrack.moveLayer(id, startSec);
  }

  trimMasterLayer(id: string, clipSec: number): void {
    this.masterTrack.trimLayer(id, clipSec);
  }

  trimMasterDrumsStart(id: string, startSec: number): void {
    this.masterTrack.trimDrumsStart(id, startSec);
  }

  // Transitions. Selecting a pad only arms it; the methods below put it on the Master Track.

  selectTransition(id: TransitionId): void {
    this.update({ selectedTransitionId: id });
  }

  /** Step to the next / previous transition pad. */
  cycleTransition(direction: 1 | -1): void {
    const index = TRANSITIONS.findIndex((t) => t.id === this.snapshot.selectedTransitionId);
    this.selectTransition(TRANSITIONS[(index + direction + TRANSITIONS.length) % TRANSITIONS.length].id);
  }

  /** Length of new transitions. Also changes the one into the active layer, if it has one. */
  setTransitionBars(bars: number): void {
    if (!Number.isFinite(bars) || bars <= 0) return;
    this.update({ transitionBars: bars });
    const { masterTransitions, selectedLayerId } = this.snapshot.master;
    const current = masterTransitions.find((t) => t.toLayerId === selectedLayerId);
    if (current) {
      this.masterTrack.setTransition(current.toLayerId, current.type, this.transitionSec(), current.fromLayerId ?? undefined);
    }
  }

  /** Select a transition and, with a layer active on the Master Track, make it the way that layer comes in. */
  applyTransition(id: TransitionId): void {
    this.selectTransition(id);
    const { selectedLayerId } = this.snapshot.master;
    if (selectedLayerId !== null) this.masterTrack.setTransition(selectedLayerId, id, this.transitionSec());
  }

  /**
   * Put a transition between two layers, numbered from 1 as on screen. Their order does not matter: the
   * one that starts first hands over to the other. Without `id` it is the selected transition; "cut"
   * takes the current one away.
   */
  addTransitionBetween(indexA: number, indexB: number, id: TransitionId = this.snapshot.selectedTransitionId): TransitionOutcome {
    const { layers } = this.snapshot.master;
    const a = layers[indexA - 1];
    const b = layers[indexB - 1];
    if (!a || !b) {
      const missing = a ? indexB : indexA;
      const count = layers.length === 1 ? "1 layer" : `${layers.length} layers`;
      return { ok: false, reason: `There is no snippet ${missing}: the Master Track has ${layers.length === 0 ? "no layers yet" : count}` };
    }
    if (a === b) return { ok: false, reason: "A transition needs two different snippets" };
    if (a.masterOffsetSec === b.masterOffsetSec) {
      return { ok: false, reason: `${a.trackTitle} and ${b.trackTitle} start together, so there is no change-over between them` };
    }
    const [from, to] = a.masterOffsetSec < b.masterOffsetSec ? [a, b] : [b, a];
    this.selectTransition(id);
    this.masterTrack.setTransition(to.id, id, this.transitionSec(), from.id);
    const stacked = id !== "cut" && id !== "riser" && playsOnPast(from, to);
    return { ok: true, from, to, note: stacked ? `${from.trackTitle} plays on underneath, so it does not stop there` : null };
  }

  private transitionSec(): number {
    return (this.snapshot.transitionBars * 240) / (this.snapshot.master.bpm ?? 120);
  }

  /** Let the Master Track play on while the source deck is browsed, loaded and previewed. */
  setMasterKeepPlaying(keep: boolean): void {
    this.masterTrack.setKeepPlaying(keep);
    if (!keep && this.snapshot.deckMode === "source") this.pauseMaster();
  }

  /**
   * Snap the current grab window, at the current pitch, onto the end of the Master Track as a new layer.
   * Synchronous and self-contained, so a button or a gesture can call it directly.
   * Returns the new layer, or null (with a user-facing error) when nothing can be grabbed.
   */
  grabCurrentSampleToMaster(): MasterLayer | null {
    const { track, trackStatus, region, pitchSemitones } = this.snapshot;
    if (!track || !this.mainBuffer || !this.createSourceUrl || trackStatus === "loading") {
      this.update({ error: trackStatus === "loading" ? "Wait for the track to load, then grab" : "Load a track before grabbing a sample" });
      return null;
    }
    const sample = {
      id: `layer-${++this.layerCounter}`,
      trackId: track.id,
      trackTitle: track.title,
      sourceUrl: this.createSourceUrl(),
      startTimeSec: region.startSec,
      durationSec: region.endSec - region.startSec,
      pitchSemitones,
      volumeDb: 0,
      muted: false,
    };
    try {
      const layer = this.masterTrack.addLayer({ sample, buffer: this.mainBuffer, bpm: track.bpm });
      this.followMasterTempo();
      return layer;
    } catch (err) {
      if (sample.sourceUrl.startsWith("blob:")) URL.revokeObjectURL(sample.sourceUrl);
      this.update({ error: errorMessage(err, "Could not grab that sample") });
      return null;
    }
  }

  /**
   * Put a drum loop on the Master Track as its own layer, behind the samples. The live drum loop is
   * switched off, so the beat is not heard twice; its pad stays selected. Without a placement it follows
   * on from the drums already there. Returns the new layer, or null if it could not load.
   */
  async addDrumsToMaster(loopId: string, placement?: DrumPlacement): Promise<MasterLayer | null> {
    const loop = this.snapshot.library?.drumLoops.find((l) => l.id === loopId);
    if (!loop) {
      this.update({ error: `Drum loop "${loopId}" is not in library.json` });
      return null;
    }
    try {
      const buffer = await this.getDrumBuffer(loop);
      if (this.disposed) return null;
      const source = { id: `layer-${++this.layerCounter}`, loop, buffer, volumeDb: this.snapshot.drumVolumeDb };
      const layer = placement
        ? this.masterTrack.addDrumsAt(source, placement.startSec, placement.clipSec)
        : this.masterTrack.addDrums(source);
      this.silenceDrums();
      this.update({ selectedDrumId: loopId });
      return layer;
    } catch (err) {
      if (!this.disposed) this.update({ error: errorMessage(err, `Could not add drum loop "${loop.name}"`) });
      return null;
    }
  }

  removeMasterLayer(id: string): void {
    if (this.snapshot.master.layers.length === 1 && this.snapshot.master.layers[0].id === id) {
      this.clearMaster();
      return;
    }
    this.masterTrack.removeLayer(id);
    this.followMasterTempo();
  }

  clearMaster(): void {
    // Clear first: layers that are still sounding fade out before their nodes are disposed.
    this.masterTrack.clear();
    this.stopMaster();
    this.update({ deckMode: "source" });
  }

  setMasterLayerVolume(id: string, db: number): void {
    this.masterTrack.setLayerVolume(id, db);
  }

  setMasterLayerMuted(id: string, muted: boolean): void {
    this.masterTrack.setLayerMuted(id, muted);
  }

  /** Select the source deck, stopping the Master Track unless it is set to keep playing. */
  private leaveMasterDeck(): void {
    if (!this.snapshot.master.keepPlaying) this.pauseMaster();
    if (this.snapshot.deckMode !== "source") this.update({ deckMode: "source" });
  }

  /** The Master Track let go of the drum loop: hand it back to the source deck, or stop it. */
  private releaseDrums(): void {
    this.matchDrumTempo();
    this.realignDrums();
  }

  /** Adding or removing a layer can change the Master tempo: re-match running drums if it did. */
  private followMasterTempo(): void {
    if (this.snapshot.master.isPlaying && this.matchDrumTempo()) this.realignDrums();
  }

  /** Put the drum loop in phase with the deck it follows now, or stop it if that deck is not playing. */
  private realignDrums(): void {
    if (this.snapshot.master.isPlaying) {
      const cue = this.masterTrack.getCue();
      this.startDrums(cue.time, cue.offsetSec);
    } else if (this.snapshot.isPlaying) {
      const time = this.tone.now() + LOOKAHEAD_SEC;
      this.startDrums(time, this.transport.getSecondsAtTime(time));
    } else {
      this.drumPlayer.stop(this.tone.now());
    }
  }

  // ---------------------------------------------------------------------------
  // Pitch + mix
  // ---------------------------------------------------------------------------

  setPitch(semitones: number): void {
    if (!Number.isFinite(semitones)) return;
    const pitch = Math.round(clamp(semitones, PITCH_MIN, PITCH_MAX));
    this.pitchShift.pitch = pitch;
    // Fully bypass the granular shifter at 0 so the original audio is untouched.
    this.pitchShift.wet.rampTo(pitch === 0 ? 0 : 1, 0.02);
    this.update({ pitchSemitones: pitch });
  }

  setTrackVolume(db: number): void {
    const v = clamp(db, -60, 6);
    this.trackVolume.volume.rampTo(v, 0.05);
    this.update({ trackVolumeDb: v });
  }

  setDrumVolume(db: number): void {
    const v = clamp(db, -60, 6);
    this.drumVolume.volume.rampTo(v, 0.05);
    this.update({ drumVolumeDb: v });
  }

  // ---------------------------------------------------------------------------
  // Drum layer
  // ---------------------------------------------------------------------------

  /** Select a drum loop by id, or pass null to mute the drum layer. */
  async setDrumLoop(loopId: string | null): Promise<boolean> {
    if (loopId === null) {
      this.silenceDrums();
      this.update({ selectedDrumId: null });
      return true;
    }
    const token = ++this.drumLoadToken;
    const loop = this.snapshot.library?.drumLoops.find((l) => l.id === loopId);
    if (!loop) {
      this.update({ error: `Drum loop "${loopId}" is not in library.json` });
      return false;
    }
    this.update({ drumStatus: "loading", error: null });
    try {
      const buffer = await this.getDrumBuffer(loop);
      if (this.disposed || token !== this.drumLoadToken) return false;
      this.drumBuffer = buffer;
      this.drumPlayer.buffer = new this.tone.ToneAudioBuffer(buffer);
      this.update({ drumLoop: loop, selectedDrumId: loop.id, drumStatus: "ready" });
      this.matchDrumTempo();
      // Bring the new loop in on the grid at the current playhead.
      if (this.snapshot.master.isPlaying) this.realignDrums();
      else if (this.snapshot.isPlaying) this.restartAt(this.transport.seconds);
      return true;
    } catch (err) {
      if (this.disposed || token !== this.drumLoadToken) return false;
      this.update({ drumStatus: "error", error: errorMessage(err, `Could not load drum loop "${loop.name}"`) });
      return false;
    }
  }

  /** Turn the live drum layer off. */
  private silenceDrums(): void {
    this.drumLoadToken += 1; // a loop still loading must not come in later
    this.drumBuffer = null;
    this.drumPlayer.stop();
    this.update({ drumLoop: null, drumStatus: "idle" });
    this.matchDrumTempo();
  }

  /** Pick the most tempo-compatible loop with this tag. */
  async setDrumByTag(tag: DrumTag): Promise<boolean> {
    const loops = this.snapshot.library?.drumLoops ?? [];
    const loop = findDrumLoopByTag(loops, tag, this.snapshot.track?.bpm ?? null);
    if (!loop) {
      this.update({ error: `No drum loop is tagged "${tag}"` });
      return false;
    }
    return this.setDrumLoop(loop.id);
  }

  /** Tempo-compatible loops, best first. */
  getCompatibleDrumLoops(): DrumLoop[] {
    return rankDrumLoops(this.snapshot.library?.drumLoops ?? [], this.snapshot.track?.bpm ?? null);
  }

  /** Step to the next / previous compatible loop. Used by the Phase 2 wrist-flick gesture. */
  async cycleDrumLoop(direction: 1 | -1): Promise<boolean> {
    const ranked = this.getCompatibleDrumLoops();
    if (ranked.length === 0) return false;
    const currentIndex = ranked.findIndex((l) => l.id === this.snapshot.selectedDrumId);
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : ranked.length - 1
        : (currentIndex + direction + ranked.length) % ranked.length;
    return this.setDrumLoop(ranked[nextIndex].id);
  }

  private async getDrumBuffer(loop: DrumLoop): Promise<AudioBuffer> {
    const cached = this.drumBufferCache.get(loop.id);
    if (cached) return cached;
    const res = await fetch(loop.src);
    if (!res.ok) throw new Error(`Could not fetch ${loop.src} (HTTP ${res.status})`);
    const decoded = await this.tone.getContext().decodeAudioData(await res.arrayBuffer());
    this.drumBufferCache.set(loop.id, decoded);
    return decoded;
  }

  /** Stretch the drum loop to the tempo of the deck it follows. Returns true when its rate changed. */
  private matchDrumTempo(): boolean {
    const { master, track, drumLoop } = this.snapshot;
    const drumTargetBpm = master.isPlaying ? master.bpm : (track?.bpm ?? null);
    const drumRate = drumLoop ? computeDrumRate(drumTargetBpm, drumLoop.bpm) : 1;
    const changed = drumRate !== this.snapshot.drumRate;
    this.drumPlayer.playbackRate = drumRate;
    this.update({ drumTargetBpm, drumRate });
    return changed;
  }

  // ---------------------------------------------------------------------------
  // Misc
  // ---------------------------------------------------------------------------

  clearError(): void {
    if (this.snapshot.error !== null) this.update({ error: null });
  }

  /** Tear down every node and listener. The shared Tone context stays open for the next engine. */
  dispose(): void {
    if (this.disposed) return;
    this.trackLoadToken += 1;
    this.drumLoadToken += 1;
    this.libraryAbort.abort();
    this.transport.stop();
    this.transport.cancel(0);
    this.transport.off("start", this.onTransportStart);
    this.transport.off("loopStart", this.onTransportLoopStart);
    this.transport.off("loopEnd", this.onTransportHalt);
    this.transport.off("pause", this.onTransportHalt);
    this.transport.off("stop", this.onTransportHalt);
    this.transport.loop = false;

    this.masterTrack.dispose();
    this.mainPlayer.dispose();
    this.drumPlayer.dispose();
    this.pitchShift.dispose();
    this.trackVolume.dispose();
    this.drumVolume.dispose();
    this.limiter.dispose();

    this.mainBuffer = null;
    this.createSourceUrl = null;
    this.drumBuffer = null;
    this.drumBufferCache.clear();
    this.waveform = null;
    this.disposed = true;
    this.listeners.clear();
  }
}

export function validateAudioFile(file: File): string | null {
  const name = file.name.toLowerCase();
  const extOk = ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext));
  const mimeOk = file.type === "" || ACCEPTED_MIME.has(file.type);
  if (!extOk || !mimeOk) return `"${file.name}" is not an MP3 or WAV file`;
  if (file.size > MAX_UPLOAD_BYTES) return `"${file.name}" is larger than 100 MB`;
  if (file.size === 0) return `"${file.name}" is empty`;
  return null;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof DOMException && err.name === "EncodingError") return `${fallback}: unsupported or corrupt audio`;
  if (err instanceof Error && err.message) return `${fallback}: ${err.message}`;
  return fallback;
}
