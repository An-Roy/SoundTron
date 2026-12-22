/**
 * Records the spoken command as real audio so Gemini can hear it directly, instead of relying on
 * the browser's speech-to-text (which is fast but often mishears).
 *
 * While Voice AI is on, the mic feeds a short rolling buffer (pre-roll). When the wake word is
 * detected, capture starts with that pre-roll, so words spoken before the browser reports the
 * wake word are kept. An energy-based voice detector on the raw mic signal ends the command
 * after 1.5 s of silence; it reacts much faster than the browser's late transcript results.
 */

const TARGET_RATE = 16_000;
/** Audio kept from before the wake word was reported (the browser reports it late). */
const PRE_ROLL_SEC = 3;
/** Chunk size the worklet sends to the main thread. */
const CHUNK_FRAMES = 1_024;

export interface RecorderTimings {
  /** Silence after speech that ends the command. */
  silenceMs: number;
  /** Max length from the first spoken word after the wake word. */
  maxSpeechMs: number;
  /** Give up if nothing is said for this long after the wake word. */
  noSpeechMs: number;
}

export interface CapturedCommand {
  /** 16 kHz mono 16-bit WAV, base64 (no data: prefix). */
  wavBase64: string;
  durationSec: number;
  /** True if the voice detector heard speech after the wake word. */
  heardSpeech: boolean;
}

const WORKLET_SOURCE = `
class SoundtronTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${CHUNK_FRAMES}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("soundtron-tap", SoundtronTap);
`;

function rmsDb(chunk: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
  return 20 * Math.log10(Math.sqrt(sum / chunk.length) || 1e-9);
}

/** Linear-interpolating downsample to 16 kHz plus WAV/base64 encode. */
function encodeWav(chunks: Float32Array[], inputRate: number): { base64: string; durationSec: number } {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const input = new Float32Array(total);
  let o = 0;
  for (const c of chunks) {
    input.set(c, o);
    o += c.length;
  }
  const ratio = inputRate / TARGET_RATE;
  const outLen = Math.floor(total / ratio);
  // Normalise quiet mics (inline headset mics are often very low) up to ~-3 dBFS peak.
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(input[i]));
  const gain = peak > 0 ? Math.min(20, 0.7 / peak) : 1;

  const buffer = new ArrayBuffer(44 + outLen * 2);
  const view = new DataView(buffer);
  const writeStr = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + outLen * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, outLen * 2, true);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(total - 1, i0 + 1);
    const v = (input[i0] + (input[i1] - input[i0]) * (pos - i0)) * gain;
    const clamped = Math.max(-1, Math.min(1, v));
    view.setInt16(44 + i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { base64: btoa(binary), durationSec: outLen / TARGET_RATE };
}

export class CommandRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private moduleUrl: string | null = null;

  private preRoll: Float32Array[] = [];
  private preRollFrames = 0;
  private captured: Float32Array[] | null = null;
  private noiseFloorDb = -60;
  private captureStartedAt = 0;
  private firstSpeechAt = 0;
  private lastSpeechAt = 0;
  private timings: RecorderTimings | null = null;
  private onDone: ((result: CapturedCommand | null) => void) | null = null;

  /** Current mic level in dBFS, for the UI. */
  levelDb = -120;

  get ready(): boolean {
    return this.node !== null;
  }

  /** Opens the mic. Call from the "Enable Voice AI" click (AudioContext needs a user gesture). */
  async open(): Promise<void> {
    if (this.stream) return;
    this.ctx = new AudioContext();
    void this.ctx.resume();
    // Headphones are assumed (Mark 1), so echo cancellation is off: it only degrades the voice.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
    });
    this.moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));
    await this.ctx.audioWorklet.addModule(this.moduleUrl);
    if (!this.stream || !this.ctx) return; // closed while opening
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "soundtron-tap");
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onChunk(e.data);
    this.source.connect(this.node);
    // The worklet must reach the destination to be pulled; it outputs silence.
    this.node.connect(this.ctx.destination);
  }

  /** Starts capturing the command (with pre-roll). `onDone` fires once with the audio, or null. */
  begin(timings: RecorderTimings, onDone: (result: CapturedCommand | null) => void): boolean {
    if (!this.ready) return false;
    this.timings = timings;
    this.onDone = onDone;
    this.captured = [...this.preRoll];
    this.captureStartedAt = performance.now();
    this.firstSpeechAt = 0;
    this.lastSpeechAt = 0;
    return true;
  }

  /** Ends the capture now (e.g. cancel or the browser's own end-of-command). */
  finish(): void {
    if (!this.captured || !this.ctx) return;
    const chunks = this.captured;
    const heardSpeech = this.firstSpeechAt > 0;
    const done = this.onDone;
    this.captured = null;
    this.onDone = null;
    if (!done) return;
    if (!heardSpeech) {
      done(null);
      return;
    }
    const { base64, durationSec } = encodeWav(chunks, this.ctx.sampleRate);
    done({ wavBase64: base64, durationSec, heardSpeech });
  }

  cancel(): void {
    this.captured = null;
    this.onDone = null;
  }

  close(): void {
    this.cancel();
    if (this.node) this.node.port.onmessage = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    if (this.moduleUrl) URL.revokeObjectURL(this.moduleUrl);
    this.stream = null;
    this.ctx = null;
    this.node = null;
    this.source = null;
    this.moduleUrl = null;
    this.preRoll = [];
    this.preRollFrames = 0;
  }

  private onChunk(chunk: Float32Array): void {
    const db = rmsDb(chunk);
    this.levelDb = db;
    const speech = db > Math.max(-52, this.noiseFloorDb + 12);
    // Track the background level: fall quickly, rise slowly (so speech does not raise it).
    this.noiseFloorDb = db < this.noiseFloorDb ? db * 0.3 + this.noiseFloorDb * 0.7 : this.noiseFloorDb + 0.05;

    // Rolling pre-roll buffer.
    const rate = this.ctx?.sampleRate ?? 48_000;
    this.preRoll.push(chunk);
    this.preRollFrames += chunk.length;
    while (this.preRollFrames - this.preRoll[0].length > PRE_ROLL_SEC * rate) {
      this.preRollFrames -= this.preRoll.shift()!.length;
    }

    if (!this.captured || !this.timings) return;
    this.captured.push(chunk);
    const now = performance.now();
    if (speech) {
      if (!this.firstSpeechAt) this.firstSpeechAt = now;
      this.lastSpeechAt = now;
    }
    const t = this.timings;
    if (this.firstSpeechAt) {
      if (now - this.lastSpeechAt > t.silenceMs || now - this.firstSpeechAt > t.maxSpeechMs) this.finish();
    } else if (now - this.captureStartedAt > t.noSpeechMs) {
      this.finish();
    }
  }
}
