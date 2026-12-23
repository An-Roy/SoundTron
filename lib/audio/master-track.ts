import type * as ToneNS from "tone";
import type { DrumLoop, MasterLayer, MasterTrackState, SnippetTransition } from "@/types/audio";
import { computeDrumRate } from "./library";
import { computePeaks } from "./peaks";
import { clamp } from "./time";
import {
  arrangementEnd,
  layerEnd,
  planAt,
  planLayers,
  TRANSITION_MAX_SEC,
  TRANSITION_MIN_SEC,
  withTransition,
  type LayerPlan,
  type PlanPoint,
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

/** What the engine hands over when a sample is grabbed. The Master Track decides where it goes. */
export interface MasterLayerSource {
  sample: Omit<MasterLayer, "kind" | "timelineStartSec" | "clipSec" | "transition">;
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

/** One run of a snippet from start to end. Every run has its own player, so runs never interfere. */
interface Pass {
  player: ToneNS.Player;
  startTime: number;
  endTime: number;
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

  private state: MasterTrackState = {
    layers: [],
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
      timelineStartSec: end,
      clipSec: audio.duration,
      transition: { preset: "cut", durationSec: 240 / (this.state.bpm ?? bpm ?? 120) },
    };
    // Drums that ran to the end of the song keep doing so.
    const drums = this.state.layers
      .filter((l) => l.kind === "drums")
      .map((l) =>
        samples.length > 0 && Math.abs(layerEnd(l) - end) < ALIGN_SEC ? { ...l, clipSec: layerEnd(layer) - l.timelineStartSec } : l,
      );
    this.createVoice(layer, audio, bpm);
    this.arrange([...samples, layer, ...drums], { grabCount: this.state.grabCount + 1, selectedLayerId: layer.id });
    return layer;
  }

  /**
   * Adds a drum loop as its own layer behind the samples.
   *  - The first one runs from the start to the end of the song.
   *  - If the drums stop short of the end, the new loop fills the rest.
   *  - If they already reach it, the new loop takes over from the pin (rounded to a bar), or follows on
   *    after them when the pin is at the start.
   * Where one loop hands over to another it gets a one-bar smooth transition to begin with.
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
    if (last && drumsEnd >= songEnd - ALIGN_SEC && pin >= last.timelineStartSec + CLIP_MIN_SEC && pin <= drumsEnd - CLIP_MIN_SEC) {
      start = pin;
      drums = patched(drums, last.id, { clipSec: pin - last.timelineStartSec });
    } else if (end - start < CLIP_MIN_SEC) {
      end = start + DEFAULT_DRUM_BARS * barSec;
    }

    const layer: MasterLayer = {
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
      timelineStartSec: start,
      clipSec: end - start,
      transition: { preset: "cut", durationSec: barSec },
    };
    this.createVoice(layer, buffer, loop.bpm);
    const next = withTransition([...samples, ...drums, layer], id, { preset: last ? "smooth" : "cut", durationSec: barSec });
    this.arrange(next, { grabCount: this.state.grabCount + 1, selectedLayerId: id });
    return layer;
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
    this.arrange(layers, this.state.selectedLayerId === id ? { selectedLayerId: neighbor } : {});
  }

  clear(): void {
    this.voices.forEach((voice) => this.retire(voice));
    this.voices.clear();
    this.arrange([], { selectedLayerId: null });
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
    this.arrange(patched(this.state.layers, id, { timelineStartSec: clamp(startSec, 0, TIMELINE_MAX_SEC) }));
  }

  /** Shorten a snippet, or stretch it past its audio to make it repeat. */
  trimLayer(id: string, clipSec: number): void {
    if (!Number.isFinite(clipSec)) return;
    this.arrange(patched(this.state.layers, id, { clipSec: clamp(clipSec, CLIP_MIN_SEC, CLIP_MAX_SEC) }));
  }

  /** Move the front edge of a drum snippet, leaving its end in place. The loop starts from its downbeat there. */
  trimDrumsStart(id: string, startSec: number): void {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer || layer.kind !== "drums" || !Number.isFinite(startSec)) return;
    const end = layerEnd(layer);
    const start = clamp(startSec, Math.max(0, end - CLIP_MAX_SEC), end - CLIP_MIN_SEC);
    this.arrange(patched(this.state.layers, id, { timelineStartSec: start, clipSec: end - start }));
  }

  /** Choose how a snippet takes over from the one before it. */
  setLayerTransition(id: string, { preset, durationSec }: SnippetTransition): void {
    if (!Number.isFinite(durationSec)) return;
    const transition = { preset, durationSec: clamp(durationSec, TRANSITION_MIN_SEC, TRANSITION_MAX_SEC) };
    this.arrange(withTransition(this.state.layers, id, transition));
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

  /** Commits a new layout, and reschedules the snippets it changes if the arrangement is playing. */
  private arrange(layout: MasterLayer[], extra: Partial<MasterTrackState> = {}): void {
    const before = this.plans;
    // The oldest sample with a known tempo sets it (samples come first), else the oldest drum loop.
    const bpm = layout.map((l) => this.voices.get(l.id)?.bpm ?? null).find((b) => b !== null) ?? null;
    const layers = layout.map((layer) => {
      const voice = this.voices.get(layer.id);
      if (voice?.kind !== "drums" || voice.bpm === null) return layer;
      return { ...layer, durationSec: voice.audio.duration / computeDrumRate(bpm, voice.bpm) };
    });
    this.plans = planLayers(layers);
    const durationSec = arrangementEnd(layers);
    this.parkedSec = Math.min(this.parkedSec, durationSec);
    this.update({ layers, bpm, durationSec, ...extra });
    // Dotted-eighth echoes, halved until they fit the delay line.
    let delay = 45 / (bpm ?? 120);
    while (delay > 0.9) delay /= 2;
    this.echo.delayTime.value = delay;

    if (!this.state.isPlaying) return;
    const cue = this.getCue();
    this.plans.forEach((plan, id) => {
      const voice = this.voices.get(id);
      if (!voice || JSON.stringify(before.get(id)) === JSON.stringify(plan)) return;
      this.cancelPasses(voice, cue.time);
      this.schedule(voice, plan, cue, true);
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
    this.voices.forEach((voice) => this.cancelPasses(voice, time));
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
    this.plans.forEach((plan, id) => {
      const voice = this.voices.get(id);
      if (voice) this.schedule(voice, plan, cue, true);
    });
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
    const player = new this.tone.Player({
      loop: true,
      playbackRate: rate,
      fadeIn: isDrums ? DRUM_FADE_SEC : EDGE_FADE_SEC,
      fadeOut: EDGE_FADE_SEC,
    }).connect(voice.pitchShift ?? voice.lowpass);
    player.buffer = new this.tone.ToneAudioBuffer(voice.audio);
    player.setLoopPoints(0, voice.audio.duration);
    // Player offsets and durations count seconds of audio, so they scale with the playback rate.
    player.start(startTime, ((from - plan.startSec) * rate) % voice.audio.duration, (plan.endSec - from) * rate);
    voice.passes.add({ player, startTime, endTime: timeAt(plan.endSec) });

    const values = (p: PlanPoint) => [p.gain, p.echo, this.openHz(p.open), p.thin * THIN_HZ];
    values(planAt(plan, from)).forEach((value, i) => params[i].setValueAtTime(value, timeAt(from)));
    for (const point of plan.points) {
      if (point.t <= from) continue;
      values(point).forEach((value, i) => params[i].linearRampToValueAtTime(value, timeAt(point.t)));
    }
  }

  /** Low-pass cutoff for an openness of 0–1. Fully open is the Nyquist frequency, i.e. no filtering. */
  private openHz(open = 1): number {
    const nyquist = this.tone.getContext().sampleRate / 2;
    return MUFFLED_HZ * (nyquist / MUFFLED_HZ) ** open;
  }

  private cancelPasses(voice: LayerVoice, time: number): void {
    voice.passes.forEach((pass) => {
      if (pass.startTime >= time - voice.latencySec) {
        disposePlayer(pass.player);
        voice.passes.delete(pass);
      } else if (pass.endTime > time) {
        pass.player.stop(time - voice.latencySec);
        pass.endTime = time;
      }
    });
  }

  private halt(time: number): void {
    this.voices.forEach((voice) => this.cancelPasses(voice, time));
    this.endingAt = null;
    this.originFrom = 0;
    this.update({ isPlaying: false });
  }

  /** Runs on the context's worker-driven tick, which keeps going in background tabs. */
  private readonly tick = (): void => {
    const now = this.tone.immediate();
    this.voices.forEach((voice) => {
      voice.passes.forEach((pass) => {
        if (pass.endTime + 0.25 > now) return;
        disposePlayer(pass.player);
        voice.passes.delete(pass);
      });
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
    this.plans.forEach((plan, id) => {
      const voice = this.voices.get(id);
      if (voice) this.schedule(voice, plan, cue, false);
    });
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

function disposePlayer(player: ToneNS.Player): void {
  player.stop();
  player.dispose();
}

function disposeVoice(voice: LayerVoice): void {
  voice.passes.forEach((pass) => disposePlayer(pass.player));
  voice.passes.clear();
  voice.pitchShift?.dispose();
  voice.lowpass.dispose();
  voice.highpass.dispose();
  voice.level.dispose();
  voice.envelope.dispose();
  voice.echoSend.dispose();
  // Uploads get one object URL per layer; library paths are plain URLs.
  if (voice.sourceUrl.startsWith("blob:")) URL.revokeObjectURL(voice.sourceUrl);
}
