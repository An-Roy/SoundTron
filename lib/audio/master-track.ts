import type * as ToneNS from "tone";
import type { DrumLoop, MasterLayer, MasterTrackState, TransitionId } from "@/types/audio";
import { computeDrumRate } from "./library";
import { computePeaks } from "./peaks";
import { clamp } from "./time";
import {
  arrangementEnd,
  layerEnd,
  planAt,
  planLayers,
  planRisers,
  predecessorOf,
  relinkTransitions,
  TRANSITION_MAX_SEC,
  TRANSITION_MIN_SEC,
  withTransition,
  type Arrangement,
  type LayerPlan,
  type PlanPoint,
  type RiserPlan,
} from "./transitions";

type ToneModule = typeof ToneNS;

/** Layer fader range, in dB. */
export const LAYER_VOLUME_MIN = -36;
export const LAYER_VOLUME_MAX = 6;
/** Snippet length on the timeline. Longer than its audio means it repeats. */
export const CLIP_MIN_SEC = 0.5;
export const CLIP_MAX_SEC = 180;
/** Latest moment a snippet can start. */
const TIMELINE_MAX_SEC = 1800;

/** Starts are placed this far past Tone's own look-ahead, so everything is scheduled before it sounds. */
const START_DELAY_SEC = 0.03;
/** The loop point is scheduled once it is this close (the context ticks about every 50 ms). */
const SCHEDULE_AHEAD_SEC = 0.1;
/** Short fades at slice edges prevent clicks. */
const EDGE_FADE_SEC = 0.006;
/** Drum loops already repeat seamlessly; anything longer here would blunt the first kick. */
const DRUM_FADE_SEC = 0.001;
/** Length of a drum snippet added where there is nothing to play along to. */
const DEFAULT_DRUM_BARS = 8;
/** Edges this close count as lined up. */
const ALIGN_SEC = 0.05;
/** Level changes, mutes and removals glide over this long. */
const GAIN_RAMP_SEC = 0.03;
/** Fade-out when playback stops. */
const STOP_FADE_SEC = 0.06;

const PITCH_WINDOW_SEC = 0.08;
/** Tone.PitchShift delays its input by half a window on average; shifted layers start this much early. */
const PITCH_LATENCY_SEC = PITCH_WINDOW_SEC / 2;

/** Low-pass cutoff when fully muffled, and high-pass cutoff when the bass is out. */
const MUFFLED_HZ = 280;
const THIN_HZ = 280;
const ECHO_FEEDBACK = 0.45;
const PEAK_POINTS = 240;

/** The riser's band of noise climbs between these, getting louder as it goes. */
const RISER_LOW_HZ = 250;
const RISER_HIGH_HZ = 9000;
const RISER_Q = 1.4;
const RISER_GAIN = 0.4;
/** Straight segments that make up the riser's swell. */
const RISER_STEPS = 16;
/** How fast the riser gets out of the way of the downbeat. */
const RISER_FADE_SEC = 0.02;

/** What the engine hands over when a sample is grabbed. The Master Track decides where it goes. */
export interface MasterLayerSource {
  sample: Omit<MasterLayer, "kind" | "masterOffsetSec" | "clipSec">;
  /** The whole decoded track. Only the grabbed slice is copied; the track itself is not retained. */
  buffer: AudioBuffer;
  bpm: number | null;
}

export interface MasterDrumSource {
  id: string;
  loop: DrumLoop;
  buffer: AudioBuffer;
  volumeDb: number;
}

/** One run of a layer or riser from start to end. Every run has its own source, so runs never interfere. */
interface Pass {
  startTime: number;
  endTime: number;
  /** Pitch-shifted sources run this much ahead of what is heard. */
  readonly latencySec: number;
  stop: (time: number) => void;
  dispose: () => void;
}

interface LayerVoice {
  readonly id: string;
  readonly sourceUrl: string;
  readonly kind: MasterLayer["kind"];
  readonly bpm: number | null;
  readonly audio: AudioBuffer;
  readonly peaks: Float32Array;
  readonly latencySec: number;
  readonly pitchShift: ToneNS.PitchShift | null;
  readonly lowpass: ToneNS.BiquadFilter;
  readonly highpass: ToneNS.BiquadFilter;
  /** Fader and mute. */
  readonly level: ToneNS.Gain;
  /** Transition fades. */
  readonly envelope: ToneNS.Gain;
  readonly echoSend: ToneNS.Gain;
  readonly passes: Set<Pass>;
}

interface MasterTrackOptions {
  tone: ToneModule;
  output: ToneNS.InputNode;
  onChange: (state: MasterTrackState) => void;
  /** The arrangement wraps to its start at this AudioContext time. */
  onLoop: (time: number) => void;
  /** The arrangement runs out at this AudioContext time (scheduled slightly ahead). */
  onEnding: (time: number) => void;
  /** Playback ran out and the pin is back at the start. */
  onFinished: () => void;
}

/** A moment of playback: context time plus the matching arrangement time. */
export interface MasterCue {
  time: number;
  offsetSec: number;
}

/**
 * Master Track: an arrangement of grabbed snippets played left to right.
 *
 * Signal graph, per layer:
 *   player ─▶ (pitchShift) ─▶ lowpass ─▶ highpass ─▶ level ─┬─▶ envelope ──────────┐
 *                                                           └─▶ echoSend ─▶ echo ──┴─▶ bus ─▶ output
 *
 * Risers are noise ─▶ bandpass ─▶ swell ─▶ bus, built afresh for every run.
 *
 * Timing: Tone's Transport belongs to the source deck, which restarts it whenever the grab window
 * moves. The Master Track keeps its own timeline on the same AudioContext clock: arrangement second 0
 * sits at `origin`, and players and automation are scheduled against it up front.
 *
 * Editing while it plays reschedules only the snippets whose sound actually changed.
 */
export class MasterTrack {
  private readonly tone: ToneModule;
  private readonly options: MasterTrackOptions;
  private readonly bus: ToneNS.Gain;
  private readonly echo: ToneNS.FeedbackDelay;

  private readonly voices = new Map<string, LayerVoice>();
  /** Removed layers finishing their fade-out, with the timer that disposes them. */
  private readonly retiring = new Map<LayerVoice, ReturnType<typeof setTimeout>>();
  private plans = new Map<string, LayerPlan>();
  /** Keyed by transition id, like the runs below. */
  private riserPlans = new Map<string, RiserPlan>();
  private readonly riserPasses = new Map<string, Set<Pass>>();
  private transitionCounter = 0;

  private state: MasterTrackState = {
    layers: [],
    masterTransitions: [],
    selectedLayerId: null,
    isPlaying: false,
    keepPlaying: false,
    loop: true,
    bpm: null,
    durationSec: 0,
    grabCount: 0,
  };

  /** Context time of arrangement second 0. */
  private origin = 0;
  /** `origin` applies from here on; until then `positionBefore` tells where the pin is. */
  private originFrom = 0;
  private positionBefore: (now: number) => number = () => 0;
  /** Pin position while stopped. */
  private parkedSec = 0;
  /** Set once the end of a non-looping run is scheduled. */
  private endingAt: number | null = null;
  private disposed = false;

  constructor(options: MasterTrackOptions) {
    const { tone, output } = options;
    this.tone = tone;
    this.options = options;
    this.bus = new tone.Gain(1).connect(output);
    this.echo = new tone.FeedbackDelay({ delayTime: 0.375, feedback: ECHO_FEEDBACK, maxDelay: 1, wet: 1 }).connect(this.bus);
    tone.getContext().on("tick", this.tick);
  }

  getState(): MasterTrackState {
    return this.state;
  }

  /** Waveform of one pass through a layer's audio, for drawing. */
  getPeaks(id: string): Float32Array | null {
    return this.voices.get(id)?.peaks ?? null;
  }

  /** Pin position in arrangement seconds. Cheap; safe to call every animation frame. */
  getPositionSec(): number {
    if (!this.state.isPlaying) return this.parkedSec;
    const now = this.tone.immediate();
    const position = now < this.originFrom ? this.positionBefore(now) : now - this.origin;
    return clamp(position, 0, this.state.durationSec);
  }

  private update(patch: Partial<MasterTrackState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onChange(this.state);
  }

  // ---------------------------------------------------------------------------
  // Layers
  // ---------------------------------------------------------------------------

  /** Commits a slice as a new layer, placed right after the samples already on the timeline. */
  addLayer({ sample, buffer, bpm }: MasterLayerSource): MasterLayer {
    const audio = this.copySlice(buffer, sample.startTimeSec, sample.durationSec);
    const samples = this.state.layers.filter((l) => l.kind === "sample");
    const end = arrangementEnd(samples);
    const layer: MasterLayer = {
      ...sample,
      kind: "sample",
      masterOffsetSec: end,
      clipSec: audio.duration,
    };
    // Drums that ran to the end of the song keep doing so.
    const drums = this.state.layers
      .filter((l) => l.kind === "drums")
      .map((l) =>
        samples.length > 0 && Math.abs(layerEnd(l) - end) < ALIGN_SEC ? { ...l, clipSec: layerEnd(layer) - l.masterOffsetSec } : l,
      );
    this.createVoice(layer, audio, bpm);
    this.arrange({ layers: [...samples, layer, ...drums] }, { grabCount: this.state.grabCount + 1, selectedLayerId: layer.id });
    return layer;
  }

  /**
   * Adds a drum loop as its own layer behind the samples.
   *  - The first one runs from the start to the end of the song.
   *  - If the drums stop short of the end, the new loop fills the rest.
   *  - If they already reach it, the new loop takes over from the pin (rounded to a bar), or follows on
   *    after them when the pin is at the start.
   * Where one loop hands over to another it gets a one-bar crossfade to begin with.
   */
  addDrums({ id, loop, buffer, volumeDb }: MasterDrumSource): MasterLayer {
    const { layers } = this.state;
    const samples = layers.filter((l) => l.kind === "sample");
    let drums = layers.filter((l) => l.kind === "drums");
    const bpm = this.state.bpm ?? loop.bpm;
    const barSec = 240 / bpm;
    const songEnd = arrangementEnd(samples);
    const drumsEnd = arrangementEnd(drums);
    const pin = Math.round(this.getPositionSec() / barSec) * barSec;
    const last = drums.find((l) => Math.abs(layerEnd(l) - drumsEnd) < ALIGN_SEC);

    let start = drumsEnd;
    let end = Math.max(songEnd, drumsEnd);
    if (last && drumsEnd >= songEnd - ALIGN_SEC && pin >= last.masterOffsetSec + CLIP_MIN_SEC && pin <= drumsEnd - CLIP_MIN_SEC) {
      start = pin;
      drums = patched(drums, last.id, { clipSec: pin - last.masterOffsetSec });
    } else if (end - start < CLIP_MIN_SEC) {
      end = start + DEFAULT_DRUM_BARS * barSec;
    }

    const layer = drumLayer({ id, loop, buffer, volumeDb }, bpm, start, end - start);
    this.createVoice(layer, buffer, loop.bpm);
    const next = withTransition(
      { layers: [...samples, ...drums, layer], masterTransitions: this.state.masterTransitions },
      {
        id: this.nextTransitionId(),
        type: last ? "crossfade" : "cut",
        fromLayerId: last?.id ?? null,
        toLayerId: id,
        durationSec: barSec,
      },
    );
    this.arrange(next, { grabCount: this.state.grabCount + 1, selectedLayerId: id });
    return layer;
  }

  /**
   * Adds a drum loop at an exact moment.
   *  - With a length, it is laid over whatever is there.
   *  - Without one, it takes over from the drums playing at that moment (they are cut short) and runs to
   *    the next drum layer, else to the end of the song, else for eight bars.
   */
  addDrumsAt(source: MasterDrumSource, startSec: number, clipSec?: number): MasterLayer {
    const { layers } = this.state;
    const start = clamp(startSec, 0, TIMELINE_MAX_SEC);
    const bpm = this.state.bpm ?? source.loop.bpm;
    let others = layers;
    let length = clipSec;
    let cutShort: string | undefined;
    if (length === undefined) {
      const drums = layers.filter((l) => l.kind === "drums");
      const nextStart = Math.min(...drums.map((l) => l.masterOffsetSec).filter((s) => s > start + ALIGN_SEC));
      const end = Number.isFinite(nextStart) ? nextStart : arrangementEnd(layers);
      length = end - start >= CLIP_MIN_SEC ? end - start : (DEFAULT_DRUM_BARS * 240) / bpm;
      for (const l of drums) {
        if (l.masterOffsetSec > start - CLIP_MIN_SEC || layerEnd(l) <= start + ALIGN_SEC) continue;
        others = patched(others, l.id, { clipSec: start - l.masterOffsetSec });
        cutShort = l.id;
      }
    }
    const layer = drumLayer(source, bpm, start, clamp(length, CLIP_MIN_SEC, CLIP_MAX_SEC));
    this.createVoice(layer, source.buffer, source.loop.bpm);
    this.arrange({ layers: [...others, layer] }, { grabCount: this.state.grabCount + 1, selectedLayerId: layer.id }, cutShort);
    return layer;
  }

  private nextTransitionId(): string {
    return `transition-${++this.transitionCounter}`;
  }

  private createVoice(layer: MasterLayer, audio: AudioBuffer, bpm: number | null): void {
    const { tone } = this;

    const envelope = new tone.Gain(1).connect(this.bus);
    const echoSend = new tone.Gain(0).connect(this.echo);
    const level = new tone.Gain(layerGain(layer)).fan(envelope, echoSend);
    // At these cutoffs both filters pass everything through untouched.
    const highpass = new tone.BiquadFilter({ type: "highpass", frequency: 0, Q: 0 }).connect(level);
    const lowpass = new tone.BiquadFilter({ type: "lowpass", frequency: this.openHz(), Q: 0 }).connect(highpass);
    const pitchShift =
      layer.pitchSemitones !== 0
        ? new tone.PitchShift({ pitch: layer.pitchSemitones, windowSize: PITCH_WINDOW_SEC, wet: 1 }).connect(lowpass)
        : null;

    this.voices.set(layer.id, {
      id: layer.id,
      sourceUrl: layer.sourceUrl,
      kind: layer.kind,
      bpm,
      audio,
      peaks: computePeaks(audio, PEAK_POINTS, 1)[0],
      latencySec: pitchShift ? PITCH_LATENCY_SEC : 0,
      pitchShift,
      lowpass,
      highpass,
      level,
      envelope,
      echoSend,
      passes: new Set(),
    });
  }

  removeLayer(id: string): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    this.voices.delete(id);
    this.retire(voice);
    const index = this.state.layers.findIndex((l) => l.id === id);
    const layers = this.state.layers.filter((l) => l.id !== id);
    const neighbor = layers[Math.min(index, layers.length - 1)]?.id ?? null;
    this.arrange({ layers }, this.state.selectedLayerId === id ? { selectedLayerId: neighbor } : {});
  }

  clear(): void {
    this.voices.forEach((voice) => this.retire(voice));
    this.voices.clear();
    this.arrange({ layers: [] }, { selectedLayerId: null });
  }

  selectLayer(id: string): void {
    if (this.voices.has(id)) this.update({ selectedLayerId: id });
  }

  /** Select the layer below (1) or above (-1) the current one, wrapping around. */
  cycleSelectedLayer(direction: 1 | -1): void {
    const { layers, selectedLayerId } = this.state;
    if (layers.length === 0) return;
    const index = layers.findIndex((l) => l.id === selectedLayerId);
    const next = index === -1 ? (direction === 1 ? 0 : layers.length - 1) : (index + direction + layers.length) % layers.length;
    this.update({ selectedLayerId: layers[next].id });
  }

  setLayerVolume(id: string, db: number): void {
    if (!Number.isFinite(db)) return;
    this.patchLevel(id, { volumeDb: clamp(db, LAYER_VOLUME_MIN, LAYER_VOLUME_MAX) });
  }

  setLayerMuted(id: string, muted: boolean): void {
    this.patchLevel(id, { muted });
  }

  /** Slide a snippet along the timeline. */
  moveLayer(id: string, startSec: number): void {
    if (!Number.isFinite(startSec)) return;
    this.arrange({ layers: patched(this.state.layers, id, { masterOffsetSec: clamp(startSec, 0, TIMELINE_MAX_SEC) }) }, {}, id);
  }

  /** Shorten a snippet, or stretch it past its audio to make it repeat. */
  trimLayer(id: string, clipSec: number): void {
    if (!Number.isFinite(clipSec)) return;
    this.arrange({ layers: patched(this.state.layers, id, { clipSec: clamp(clipSec, CLIP_MIN_SEC, CLIP_MAX_SEC) }) });
  }

  /** Move the front edge of a drum snippet, leaving its end in place. The loop starts from its downbeat there. */
  trimDrumsStart(id: string, startSec: number): void {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer || layer.kind !== "drums" || !Number.isFinite(startSec)) return;
    const end = layerEnd(layer);
    const start = clamp(startSec, Math.max(0, end - CLIP_MAX_SEC), end - CLIP_MIN_SEC);
    this.arrange({ layers: patched(this.state.layers, id, { masterOffsetSec: start, clipSec: end - start }) });
  }

  /**
   * Choose how a layer comes in ("cut" for no transition). It takes over from `fromLayerId`, or from the
   * layer before it on its own line when that is left out.
   */
  setTransition(toLayerId: string, type: TransitionId, durationSec: number, fromLayerId?: string): void {
    if (!this.voices.has(toLayerId) || !Number.isFinite(durationSec)) return;
    const next = withTransition(this.state, {
      id: this.nextTransitionId(),
      type,
      fromLayerId: fromLayerId ?? predecessorOf(this.state.layers, toLayerId)?.id ?? null,
      toLayerId,
      durationSec: clamp(durationSec, TRANSITION_MIN_SEC, TRANSITION_MAX_SEC),
    });
    this.arrange(next, { selectedLayerId: toLayerId });
  }

  setKeepPlaying(keepPlaying: boolean): void {
    this.update({ keepPlaying });
  }

  setLoop(loop: boolean): void {
    this.update({ loop });
  }

  private patchLevel(id: string, patch: Partial<Pick<MasterLayer, "volumeDb" | "muted">>): void {
    const layers = patched(this.state.layers, id, patch);
    const layer = layers.find((l) => l.id === id);
    if (layer) this.voices.get(id)?.level.gain.rampTo(layerGain(layer), GAIN_RAMP_SEC);
    this.update({ layers });
  }

  /**
   * Commits a new layout, and reschedules whatever it changes if the arrangement is playing.
   * `movedId` is a layer that was moved away from its place, so its transitions may need a new partner.
   */
  private arrange(
    { layers: layout, masterTransitions = this.state.masterTransitions }: Pick<Arrangement, "layers"> & Partial<Arrangement>,
    extra: Partial<MasterTrackState> = {},
    movedId?: string,
  ): void {
    const before = this.plans;
    const risersBefore = this.riserPlans;
    // The oldest sample with a known tempo sets it (samples come first), else the oldest drum loop.
    const bpm = layout.map((l) => this.voices.get(l.id)?.bpm ?? null).find((b) => b !== null) ?? null;
    const layers = layout.map((layer) => {
      const voice = this.voices.get(layer.id);
      if (voice?.kind !== "drums" || voice.bpm === null) return layer;
      return { ...layer, durationSec: voice.audio.duration / computeDrumRate(bpm, voice.bpm) };
    });
    const transitions = relinkTransitions({ layers, masterTransitions }, movedId);
    this.plans = planLayers(layers, transitions);
    this.riserPlans = planRisers(layers, transitions);
    const durationSec = arrangementEnd(layers);
    this.parkedSec = Math.min(this.parkedSec, durationSec);
    this.update({ layers, masterTransitions: transitions, bpm, durationSec, ...extra });
    // Dotted-eighth echoes, halved until they fit the delay line.
    let delay = 45 / (bpm ?? 120);
    while (delay > 0.9) delay /= 2;
    this.echo.delayTime.value = delay;

    if (!this.state.isPlaying) return;
    const cue = this.getCue();
    this.plans.forEach((plan, id) => {
      const voice = this.voices.get(id);
      if (!voice || JSON.stringify(before.get(id)) === JSON.stringify(plan)) return;
      cancelPasses(voice.passes, cue.time);
      this.schedule(voice, plan, cue, true);
    });
    const changed = (id: string) => JSON.stringify(risersBefore.get(id)) !== JSON.stringify(this.riserPlans.get(id));
    this.riserPasses.forEach((passes, id) => {
      if (changed(id)) cancelPasses(passes, cue.time);
    });
    this.riserPlans.forEach((plan, id) => {
      if (changed(id)) this.scheduleRiser(id, plan, cue);
    });
  }

  /** Copies the slice out of the full track, with tiny fades baked in so the repeat point never clicks. */
  private copySlice(source: AudioBuffer, startSec: number, durationSec: number): AudioBuffer {
    const { sampleRate, numberOfChannels, length } = source;
    const from = clamp(Math.round(startSec * sampleRate), 0, Math.max(0, length - 1));
    const frames = clamp(Math.round(durationSec * sampleRate), 1, length - from);
    const slice = this.tone.getContext().createBuffer(numberOfChannels, frames, sampleRate);
    const fade = Math.min(Math.round(EDGE_FADE_SEC * sampleRate), Math.floor(frames / 2));
    for (let channel = 0; channel < numberOfChannels; channel++) {
      const data = slice.getChannelData(channel);
      data.set(source.getChannelData(channel).subarray(from, from + frames));
      for (let i = 0; i < fade; i++) {
        data[i] *= i / fade;
        data[frames - 1 - i] *= i / fade;
      }
    }
    return slice;
  }

  // ---------------------------------------------------------------------------
  // Playback
  // ---------------------------------------------------------------------------

  /** Plays from the pin. Returns the starting moment, or null when there is nothing to start. */
  start(): MasterCue | null {
    if (this.state.isPlaying || this.voices.size === 0) return null;
    if (this.parkedSec >= this.state.durationSec - 0.05) this.parkedSec = 0;
    const cue: MasterCue = { time: this.nextStartTime(), offsetSec: this.parkedSec };
    // Open the bus just before the earliest (pitch-compensated) start, dropping any unfinished fade-out.
    const openAt = cue.time - PITCH_LATENCY_SEC;
    this.bus.gain.cancelScheduledValues(openAt);
    this.bus.gain.setValueAtTime(1, openAt);
    this.echo.feedback.cancelScheduledValues(openAt);
    this.echo.feedback.setValueAtTime(ECHO_FEEDBACK, openAt);
    this.update({ isPlaying: true });
    this.playFrom(cue);
    return cue;
  }

  /** Stops where the pin is. */
  pause(): void {
    if (!this.state.isPlaying) return;
    this.parkedSec = this.getPositionSec();
    const time = this.tone.now();
    this.bus.gain.setRampPoint(time);
    this.bus.gain.linearRampToValueAtTime(0, time + STOP_FADE_SEC);
    // Without feedback the echo line empties itself, so nothing old is heard on the next start.
    this.echo.feedback.setValueAtTime(0, time + STOP_FADE_SEC);
    this.halt(time + STOP_FADE_SEC);
  }

  /** Moves the pin, playing or not. */
  seek(positionSec: number): void {
    if (!Number.isFinite(positionSec)) return;
    const target = clamp(positionSec, 0, this.state.durationSec);
    if (!this.state.isPlaying) {
      this.parkedSec = target;
      return;
    }
    const time = this.nextStartTime();
    this.cancelAll(time);
    this.playFrom({ time, offsetSec: Math.min(target, Math.max(0, this.state.durationSec - 0.05)) });
  }

  /** The next moment something can join playback, and where the arrangement is then. */
  getCue(): MasterCue {
    const time = Math.max(this.nextStartTime(), this.originFrom);
    return { time, offsetSec: time - this.origin };
  }

  private nextStartTime(): number {
    return this.tone.now() + START_DELAY_SEC;
  }

  private playFrom(cue: MasterCue): void {
    this.setOrigin(cue, () => cue.offsetSec);
    this.endingAt = null;
    this.scheduleAll(cue, true);
  }

  private scheduleAll(cue: MasterCue, reset: boolean): void {
    this.plans.forEach((plan, id) => {
      const voice = this.voices.get(id);
      if (voice) this.schedule(voice, plan, cue, reset);
    });
    this.riserPlans.forEach((plan, id) => this.scheduleRiser(id, plan, cue));
  }

  private setOrigin({ time, offsetSec }: MasterCue, positionBefore: (now: number) => number): void {
    this.positionBefore = positionBefore;
    this.origin = time - offsetSec;
    this.originFrom = time;
  }

  /** Schedules one snippet's audio and automation from `cue` to its end. */
  private schedule(voice: LayerVoice, plan: LayerPlan, cue: MasterCue, reset: boolean): void {
    const params = [voice.envelope.gain, voice.echoSend.gain, voice.lowpass.frequency, voice.highpass.frequency];
    if (reset) params.forEach((param) => param.cancelScheduledValues(cue.time));
    const from = Math.max(plan.startSec, cue.offsetSec);
    if (from >= plan.endSec - 0.01) return;

    const timeAt = (sec: number) => cue.time + (sec - cue.offsetSec);
    const startTime = timeAt(from) - voice.latencySec;
    const isDrums = voice.kind === "drums";
    const rate = isDrums ? voice.audio.duration / plan.loopSec : 1;
    const source = new this.tone.ToneBufferSource({
      url: voice.audio,
      loop: true,
      loopStart: 0,
      loopEnd: voice.audio.duration,
      playbackRate: rate,
      fadeIn: isDrums ? DRUM_FADE_SEC : EDGE_FADE_SEC,
      fadeOut: EDGE_FADE_SEC,
    }).connect(voice.pitchShift ?? voice.lowpass);
    // Offsets count seconds of audio, so they scale with the playback rate. Joining in the middle of a
    // tape stop, less audio has gone by than time.
    const brakeStart = plan.endSec - plan.brakeSec;
    const braked = plan.brakeSec > 0 ? Math.max(0, from - brakeStart) : 0;
    const lost = braked > 0 ? braked ** 2 / (2 * plan.brakeSec) : 0;
    source.start(startTime, ((from - plan.startSec - lost) * rate) % voice.audio.duration, plan.endSec - from - EDGE_FADE_SEC);
    if (plan.brakeSec > 0) {
      source.playbackRate.setValueAtTime(rate * (1 - braked / plan.brakeSec), timeAt(Math.max(from, brakeStart)) - voice.latencySec);
      source.playbackRate.linearRampToValueAtTime(0, timeAt(plan.endSec) - voice.latencySec);
    }
    voice.passes.add({
      startTime,
      endTime: timeAt(plan.endSec),
      latencySec: voice.latencySec,
      stop: (time) => source.stop(time),
      dispose: () => {
        source.stop();
        source.dispose();
      },
    });

    const values = (p: PlanPoint) => [p.gain, p.echo, this.openHz(p.open), p.thin * THIN_HZ];
    values(planAt(plan, from)).forEach((value, i) => params[i].setValueAtTime(value, timeAt(from)));
    for (const point of plan.points) {
      if (point.t <= from) continue;
      values(point).forEach((value, i) => params[i].linearRampToValueAtTime(value, timeAt(point.t)));
    }
  }

  /** Schedules one riser from `cue` to the moment it lands. */
  private scheduleRiser(id: string, { startSec, endSec }: RiserPlan, cue: MasterCue): void {
    const from = Math.max(startSec, cue.offsetSec);
    if (from >= endSec - 0.05) return;
    const { tone } = this;
    const timeAt = (sec: number) => cue.time + (sec - cue.offsetSec);
    const progress = (from - startSec) / (endSec - startSec);
    const startTime = timeAt(from);
    const endTime = timeAt(endSec);

    const swell = new tone.Gain(0).connect(this.bus);
    const band = new tone.BiquadFilter({ type: "bandpass", frequency: RISER_LOW_HZ, Q: RISER_Q }).connect(swell);
    const noise = new tone.Noise({ type: "white", fadeOut: RISER_FADE_SEC }).connect(band);

    band.frequency.setValueAtTime(RISER_LOW_HZ * (RISER_HIGH_HZ / RISER_LOW_HZ) ** progress, startTime);
    band.frequency.exponentialRampToValueAtTime(RISER_HIGH_HZ, endTime);
    swell.gain.setValueAtTime(RISER_GAIN * progress ** 2, startTime);
    for (let i = 1; i <= RISER_STEPS; i++) {
      const x = i / RISER_STEPS;
      if (x > progress) swell.gain.linearRampToValueAtTime(RISER_GAIN * x ** 2, timeAt(startSec + x * (endSec - startSec)));
    }
    noise.start(startTime).stop(endTime);

    const passes = this.riserPasses.get(id) ?? new Set<Pass>();
    this.riserPasses.set(id, passes);
    passes.add({
      startTime,
      endTime,
      latencySec: 0,
      // The noise already has its end scheduled, which Tone.Noise cannot bring forward: close the swell instead.
      stop: (time) => {
        swell.gain.cancelAndHoldAtTime(time);
        swell.gain.linearRampToValueAtTime(0, time + RISER_FADE_SEC);
      },
      dispose: () => {
        noise.dispose();
        band.dispose();
        swell.dispose();
      },
    });
  }

  /** Low-pass cutoff for an openness of 0–1. Fully open is the Nyquist frequency, i.e. no filtering. */
  private openHz(open = 1): number {
    const nyquist = this.tone.getContext().sampleRate / 2;
    return MUFFLED_HZ * (nyquist / MUFFLED_HZ) ** open;
  }

  private cancelAll(time: number): void {
    this.voices.forEach((voice) => cancelPasses(voice.passes, time));
    this.riserPasses.forEach((passes) => cancelPasses(passes, time));
  }

  private halt(time: number): void {
    this.cancelAll(time);
    this.endingAt = null;
    this.originFrom = 0;
    this.update({ isPlaying: false });
  }

  /** Runs on the context's worker-driven tick, which keeps going in background tabs. */
  private readonly tick = (): void => {
    const now = this.tone.immediate();
    this.voices.forEach((voice) => dropFinished(voice.passes, now));
    this.riserPasses.forEach((passes, id) => {
      dropFinished(passes, now);
      if (passes.size === 0) this.riserPasses.delete(id);
    });
    if (!this.state.isPlaying) return;

    if (this.endingAt !== null) {
      if (now < this.endingAt) return;
      this.halt(now);
      this.parkedSec = 0;
      this.options.onFinished();
      return;
    }

    const end = this.origin + this.state.durationSec;
    if (now < this.originFrom || end > this.tone.now() + SCHEDULE_AHEAD_SEC) return;
    // `end` is already past when a snippet was removed or shortened behind the pin.
    const time = Math.max(end, now + PITCH_LATENCY_SEC + 0.01);
    if (!this.state.loop) {
      this.endingAt = time;
      this.options.onEnding(time);
      return;
    }
    const cue: MasterCue = { time, offsetSec: 0 };
    const { origin } = this;
    this.setOrigin(cue, (t) => t - origin);
    this.scheduleAll(cue, false);
    this.options.onLoop(time);
  };

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------

  /** Fades a removed layer out, then stops and disposes its nodes. */
  private retire(voice: LayerVoice): void {
    if (!this.state.isPlaying) {
      disposeVoice(voice);
      return;
    }
    voice.level.gain.rampTo(0, GAIN_RAMP_SEC);
    // rampTo starts at Tone's look-ahead time, so wait for that as well.
    const waitMs = (this.tone.getContext().lookAhead + GAIN_RAMP_SEC + 0.05) * 1000;
    this.retiring.set(
      voice,
      setTimeout(() => {
        this.retiring.delete(voice);
        disposeVoice(voice);
      }, waitMs),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.tone.getContext().off("tick", this.tick);
    this.state = { ...this.state, isPlaying: false };
    this.retiring.forEach((timer, voice) => {
      clearTimeout(timer);
      disposeVoice(voice);
    });
    this.retiring.clear();
    this.voices.forEach(disposeVoice);
    this.voices.clear();
    this.plans.clear();
    this.riserPasses.forEach(disposePasses);
    this.riserPasses.clear();
    this.riserPlans.clear();
    this.echo.dispose();
    this.bus.dispose();
  }
}

function patched(layers: readonly MasterLayer[], id: string, patch: Partial<MasterLayer>): MasterLayer[] {
  return layers.map((l) => (l.id === id ? { ...l, ...patch } : l));
}

function layerGain(layer: MasterLayer): number {
  return layer.muted ? 0 : 10 ** (layer.volumeDb / 20);
}

function drumLayer({ id, loop, buffer, volumeDb }: MasterDrumSource, bpm: number, startSec: number, clipSec: number): MasterLayer {
  return {
    id,
    kind: "drums",
    trackId: loop.id,
    trackTitle: loop.name,
    sourceUrl: loop.src,
    startTimeSec: 0,
    durationSec: buffer.duration / computeDrumRate(bpm, loop.bpm),
    pitchSemitones: 0,
    volumeDb: clamp(volumeDb, LAYER_VOLUME_MIN, LAYER_VOLUME_MAX),
    muted: false,
    masterOffsetSec: startSec,
    clipSec,
  };
}

/** Drops runs that have not started by `time`, and ends the ones that are sounding there. */
function cancelPasses(passes: Set<Pass>, time: number): void {
  passes.forEach((pass) => {
    if (pass.startTime >= time - pass.latencySec) {
      pass.dispose();
      passes.delete(pass);
    } else if (pass.endTime > time) {
      pass.stop(time - pass.latencySec);
      pass.endTime = time;
    }
  });
}

function dropFinished(passes: Set<Pass>, now: number): void {
  passes.forEach((pass) => {
    if (pass.endTime + 0.25 > now) return;
    pass.dispose();
    passes.delete(pass);
  });
}

function disposePasses(passes: Set<Pass>): void {
  passes.forEach((pass) => pass.dispose());
  passes.clear();
}

function disposeVoice(voice: LayerVoice): void {
  disposePasses(voice.passes);
  voice.pitchShift?.dispose();
  voice.lowpass.dispose();
  voice.highpass.dispose();
  voice.level.dispose();
  voice.envelope.dispose();
  voice.echoSend.dispose();
  // Uploads get one object URL per layer; library paths are plain URLs.
  if (voice.sourceUrl.startsWith("blob:")) URL.revokeObjectURL(voice.sourceUrl);
}
