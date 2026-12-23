#!/usr/bin/env node
/**
 * Generates royalty-free demo audio for SoundTron so the studio works out of the box:
 *   - 2 synth demo tracks      -> public/audio/tracks/*.wav
 *   - 13 tagged drum loops     -> public/audio/drums/*.wav
 *
 * Usage: node scripts/generate-demo-audio.mjs
 * Pure Node (no dependencies). Deterministic output (seeded PRNG).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TRACKS_DIR = join(ROOT, "public", "audio", "tracks");
const DRUMS_DIR = join(ROOT, "public", "audio", "drums");

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

let seed = 1337;
function rand() {
  // mulberry32
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const noise = () => rand() * 2 - 1;

/** Normalises to -1 dBFS, or lower when that would make the file louder than `maxRmsDb`. */
function writeWav(path, samples, sampleRate, maxRmsDb = 0) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
  const gain = peak > 0 ? Math.min(0.89 / peak, 10 ** (maxRmsDb / 20) / rms) : 1;

  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] * gain));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buf);
  console.log(`wrote ${path} (${(buf.length / 1024).toFixed(0)} KB)`);
}

const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

// ---------------------------------------------------------------------------
// Drum voices (added into an output buffer at a sample offset)
// ---------------------------------------------------------------------------

function addKick(out, sr, at, { punch = 1, decay = 0.35, tune = 50 } = {}) {
  const len = Math.floor(sr * decay * 1.6);
  let phase = 0;
  for (let i = 0; i < len && at + i < out.length; i++) {
    const t = i / sr;
    const freq = tune + 110 * punch * Math.exp(-t * 35);
    phase += (2 * Math.PI * freq) / sr;
    const env = Math.exp(-t / decay);
    const click = i < sr * 0.004 ? noise() * 0.35 * punch : 0;
    out[at + i] += Math.tanh(Math.sin(phase) * env * (1.4 + punch)) * 0.9 + click;
  }
}

function addSnare(out, sr, at, { decay = 0.16, tone = 190, level = 0.7 } = {}) {
  const len = Math.floor(sr * decay * 3);
  let lp = 0;
  for (let i = 0; i < len && at + i < out.length; i++) {
    const t = i / sr;
    const n = noise();
    lp += 0.45 * (n - lp);
    const hp = n - lp;
    const body = Math.sin(2 * Math.PI * tone * t) * Math.exp(-t / 0.05) * 0.6;
    out[at + i] += (hp * Math.exp(-t / decay) + body) * level;
  }
}

function addHat(out, sr, at, { decay = 0.035, level = 0.28 } = {}) {
  const len = Math.floor(sr * decay * 5);
  let prev = 0;
  for (let i = 0; i < len && at + i < out.length; i++) {
    const t = i / sr;
    const n = noise();
    const hp = n - prev; // crude high-pass (differentiator)
    prev = n;
    out[at + i] += hp * Math.exp(-t / decay) * level;
  }
}

function add808(out, sr, at, { midi = 33, decay = 0.9 } = {}) {
  const len = Math.floor(sr * decay * 2);
  let phase = 0;
  const f = midiToHz(midi);
  for (let i = 0; i < len && at + i < out.length; i++) {
    const t = i / sr;
    phase += (2 * Math.PI * (f + 60 * Math.exp(-t * 40))) / sr;
    out[at + i] += Math.tanh(Math.sin(phase) * 2) * Math.exp(-t / decay) * 0.7;
  }
}

/**
 * Renders a step-sequenced drum loop.
 * pattern: { kick, snare, hat, sub? } -> strings of 16ths, 'x' = hit, 'o' = soft hit, '.' = rest
 */
function renderDrumLoop({ bpm, bars, pattern, swing = 0, kick = {}, snare = {}, hat = {}, sr = 44100 }) {
  const stepsPerBar = 16;
  const stepSec = 60 / bpm / 4;
  const totalSteps = stepsPerBar * bars;
  const out = new Float32Array(Math.round(totalSteps * stepSec * sr));
  for (let step = 0; step < totalSteps; step++) {
    const swingOffset = step % 2 === 1 ? swing * stepSec : 0;
    const at = Math.round((step * stepSec + swingOffset) * sr);
    const idx = step % pattern.kick.length;
    const k = pattern.kick[idx];
    const s = pattern.snare[idx];
    const h = pattern.hat[idx];
    if (k === "x") addKick(out, sr, at, kick);
    if (k === "o") addKick(out, sr, at, { ...kick, punch: (kick.punch ?? 1) * 0.6 });
    if (s === "x") addSnare(out, sr, at, snare);
    if (s === "o") addSnare(out, sr, at, { ...snare, level: (snare.level ?? 0.7) * 0.35 });
    if (h === "x") addHat(out, sr, at, hat);
    if (h === "o") addHat(out, sr, at, { ...hat, level: (hat.level ?? 0.28) * 0.5 });
    if (pattern.sub && pattern.sub[idx] === "x") add808(out, sr, at);
  }
  return { samples: out, sr };
}

// ---------------------------------------------------------------------------
// Drum loops (2 bars each, 32 steps per pattern string)
// ---------------------------------------------------------------------------

const DRUM_LOOPS = [
  {
    file: "punchy-boom-bap-90.wav",
    bpm: 90,
    bars: 2,
    kick: { punch: 1.6, decay: 0.32 },
    snare: { decay: 0.14, level: 0.8 },
    pattern: {
      kick: "x.....x...x.....x.....x..x......",
      snare: "....x.......x.......x.......x...",
      hat: "x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.xo",
    },
  },
  {
    file: "trap-808-140.wav",
    bpm: 140,
    bars: 2,
    kick: { punch: 1.2, decay: 0.25 },
    snare: { decay: 0.12, level: 0.75, tone: 210 },
    hat: { decay: 0.02, level: 0.22 },
    pattern: {
      kick: "x.........x.....x.........x..x..",
      snare: "........x...............x.......",
      hat: "x.x.x.x.xxx.x.x.x.x.x.x.xxxxx.x.",
      sub: "x.........x.....x.........x.....",
    },
  },
  {
    file: "four-floor-house-124.wav",
    bpm: 124,
    bars: 2,
    kick: { punch: 1.3, decay: 0.28 },
    snare: { decay: 0.1, level: 0.5, tone: 220 },
    hat: { decay: 0.05, level: 0.3 },
    pattern: {
      kick: "x...x...x...x...x...x...x...x...",
      snare: "....x.......x.......x.......x...",
      hat: "..x...x...x...x...x...x...x...x.",
    },
  },
  {
    file: "lofi-dusty-82.wav",
    bpm: 82,
    bars: 2,
    swing: 0.18,
    kick: { punch: 0.8, decay: 0.3, tune: 46 },
    snare: { decay: 0.2, level: 0.55, tone: 170 },
    hat: { decay: 0.03, level: 0.18 },
    pattern: {
      kick: "x.......o.x.....x.......x.o.....",
      snare: "....x.......x.......x.......x..o",
      hat: "x.o.x.o.x.o.x.o.x.o.x.o.x.o.x.o.",
    },
  },
  {
    file: "funky-breakbeat-110.wav",
    bpm: 110,
    bars: 2,
    kick: { punch: 1.1, decay: 0.26 },
    snare: { decay: 0.15, level: 0.8 },
    hat: { decay: 0.03, level: 0.25 },
    pattern: {
      kick: "x.x.......x..x..x.x.......x.....",
      snare: "....x..o.o..x..o....x..o.o..x.o.",
      hat: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    },
  },
];

// ---------------------------------------------------------------------------
// Beat kits: hip-hop, trap and R&B loops with tuned 808 lines, claps, open hats and hat rolls.
// Tails wrap around the loop point, so long 808s ring through it. All patterns are original.
// ---------------------------------------------------------------------------

/** Mixes a voice into the loop, wrapping whatever runs past the end back to the start. */
function mixWrapped(out, voice, at, level) {
  for (let i = 0; i < voice.length; i++) out[(at + i) % out.length] += voice[i] * level;
}

function render(sr, seconds, fn) {
  const voice = new Float32Array(Math.ceil(sr * seconds));
  fn(voice);
  return voice;
}

const VOICES = {
  kick: (sr, o) => render(sr, (o.decay ?? 0.3) * 2, (v) => addKick(v, sr, 0, o)),
  snare: (sr, o) => render(sr, (o.decay ?? 0.16) * 3.2, (v) => addSnare(v, sr, 0, o)),
  /** Three quick noise bursts, then a short room tail. */
  clap: (sr, { decay = 0.13, bright = 0.35 } = {}) =>
    render(sr, decay * 5, (v) => {
      let lp = 0;
      let low = 0;
      for (let i = 0; i < v.length; i++) {
        const t = i / sr;
        const n = noise();
        lp += (0.3 + bright * 0.5) * (n - lp);
        low += 0.09 * (lp - low);
        const bursts = Math.exp(-((t % 0.011) / 0.003)) * (t < 0.033 ? 1 : 0);
        const tail = t >= 0.033 ? Math.exp(-(t - 0.033) / decay) * 0.75 : 0;
        v[i] = (lp - low) * (bursts + tail) * 1.5;
      }
    }),
  hat: (sr, { decay = 0.022 } = {}) => render(sr, decay * 6, (v) => addHat(v, sr, 0, { decay, level: 1 })),
  openHat: (sr, { openDecay = 0.13 } = {}) => render(sr, openDecay * 5, (v) => addHat(v, sr, 0, { decay: openDecay, level: 1 })),
  /** Rim click / finger snap / wood block, depending on tuning. */
  perc: (sr, { tone = 1700, decay = 0.02, grit = 0.5 } = {}) =>
    render(sr, decay * 7, (v) => {
      for (let i = 0; i < v.length; i++) {
        const t = i / sr;
        v[i] = (Math.sin(2 * Math.PI * tone * t) + 0.5 * Math.sin(2 * Math.PI * tone * 1.53 * t) + noise() * grit) * Math.exp(-t / decay) * 0.6;
      }
    }),
  /** Detuned bell with a dark, slow tail. */
  bell: (sr, { bellMidi = 69 } = {}) =>
    render(sr, 1.6, (v) => {
      const f = midiToHz(bellMidi);
      for (let i = 0; i < v.length; i++) {
        const t = i / sr;
        const mod = Math.sin(2 * Math.PI * f * 2.76 * t) * 1.6 * Math.exp(-t / 0.25);
        v[i] = Math.sin(2 * Math.PI * f * t + mod) * Math.exp(-t / 0.4) * 0.5;
      }
    }),
};

/**
 * Monophonic 808 line. notes: [step, midi, lengthInSteps, glideToMidi?]. Each note stops the one before it.
 */
function render808Line(out, sr, stepSec, notes, { drive = 2, decay = 0.9, level = 0.8 } = {}) {
  const mix = level * 0.55; // leaves room for the kick
  for (const [step, midi, steps, glideTo] of notes) {
    const hold = steps * stepSec;
    const len = Math.ceil((hold + 0.012) * sr);
    const at = Math.round(step * stepSec * sr);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const glide = glideTo === undefined ? 0 : (glideTo - midi) * Math.min(1, Math.max(0, (t / hold - 0.45) / 0.25));
      phase += (2 * Math.PI * (midiToHz(midi + glide) + 75 * Math.exp(-t * 45))) / sr;
      const release = Math.min(1, Math.max(0, (hold + 0.012 - t) / 0.012));
      out[(at + i) % out.length] += Math.tanh(Math.sin(phase) * drive) * Math.exp(-t / decay) * Math.min(1, t / 0.001) * release * mix;
    }
  }
}

/**
 * lanes: { voice: one string per bar }. '.' rest, 'x' hit, 'o' soft hit, 'g' ghost,
 * '2' / '3' / '4' / '6' that many even hits inside the step (hat rolls and flams).
 */
function renderBeat({ bpm, lanes, levels = {}, voices = {}, sub = [], subOptions, swing = 0, grit = 1, sr = 44100 }) {
  const stepSec = 60 / bpm / 4;
  const steps = Object.values(lanes)[0].join("").length;
  const out = new Float32Array(Math.round(steps * stepSec * sr));
  const velocity = { x: 1, o: 0.55, g: 0.25 };
  render808Line(out, sr, stepSec, sub, subOptions);
  for (const [name, bars] of Object.entries(lanes)) {
    const pattern = bars.join("");
    if (pattern.length !== steps) throw new Error(`Lane "${name}" has ${pattern.length} steps, expected ${steps}`);
    for (let step = 0; step < steps; step++) {
      const mark = pattern[step];
      if (mark === ".") continue;
      const hits = velocity[mark] === undefined ? Number(mark) : 1;
      for (let h = 0; h < hits; h++) {
        const time = (step + (step % 2 === 1 ? swing : 0) + h / hits) * stepSec;
        const accent = hits > 1 ? 0.55 + 0.4 * (h / hits) : velocity[mark];
        const voice = VOICES[name](sr, voices[name] ?? {});
        mixWrapped(out, voice, Math.round(time * sr), accent * (levels[name] ?? 1));
      }
    }
  }
  // Glue: bring the mix to full scale, then round off its peaks.
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6);
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh((out[i] / peak) * grit);
  return { samples: out, sr };
}

const BEATS = [
  {
    // Dark, sparse half-time trap: sliding 808, clap on three, triplet hat rolls.
    file: "midnight-trap-140.wav",
    bpm: 140,
    lanes: {
      kick: ["x.........x.....", "...x......x.....", "x.........x.....", "...x..x........."],
      clap: ["........x.......", "........x.......", "........x.......", "........x.....o."],
      hat: ["x.x.x.x.x.x.3.x.", "x.x.x.3.x.x.x.x.", "x.x.x.x.x.x.x.33", "x.x.x.x.x.4.6..."],
      openHat: ["................", "..............x.", "................", "................"],
    },
    levels: { kick: 0.8, clap: 0.85, hat: 0.16, openHat: 0.1 },
    voices: { kick: { punch: 1.5, decay: 0.16 } },
    sub: [[0, 29, 10], [10, 29, 9], [19, 32, 7], [26, 28, 6], [32, 29, 10], [42, 29, 9], [51, 32, 3], [54, 36, 10, 24]],
    subOptions: { drive: 2.6, decay: 1.1 },
    grit: 1.4,
  },
  {
    // Slower and more ominous: tolling bell, heavy long 808s.
    file: "cathedral-trap-130.wav",
    bpm: 130,
    lanes: {
      kick: ["x......x........", "x.....x...x.....", "x......x........", "x.....x...x..x.."],
      clap: ["........x.......", "........x.......", "........x.......", "........x...o..."],
      hat: ["x.xxx.x.x.xxx.x.", "x.xxx.x.x.x.3.3.", "x.xxx.x.x.xxx.x.", "x.x.4.x.x.xxx.6."],
      bell: ["x...............", "......o.........", "x...............", "..........o....."],
    },
    levels: { kick: 0.85, clap: 0.8, hat: 0.14, bell: 0.22 },
    voices: { kick: { punch: 1.3, decay: 0.2 }, bell: { bellMidi: 65 }, clap: { decay: 0.19 } },
    sub: [[0, 29, 7], [7, 29, 9], [16, 25, 6], [22, 25, 4], [26, 27, 6], [32, 29, 7], [39, 29, 9], [48, 24, 6], [54, 24, 4], [58, 27, 6, 29]],
    subOptions: { drive: 2.2, decay: 1.3 },
    grit: 1.3,
  },
  {
    // Psychedelic, bouncing trap: distorted gliding 808 and off-beat open hats.
    file: "astro-bounce-150.wav",
    bpm: 150,
    lanes: {
      kick: ["x.....x.....x...", "..x.......x.....", "x.....x.....x...", "..x...x...x..x.."],
      snare: ["........x.......", "........x.......", "........x.......", "........x..o.ox."],
      hat: ["x.x.x.x.x.x.x.x.", "x.x.2.2.x.x.3.x.", "x.x.x.x.x.x.x.x.", "x.x.x.3.x.6.x.4."],
      openHat: ["....x...........", "....x.......x...", "....x...........", "....x..........."],
      perc: ["..........o..o..", "......o.........", "..........o..o..", "...o............"],
    },
    levels: { kick: 0.8, snare: 0.75, hat: 0.14, openHat: 0.12, perc: 0.25 },
    voices: { kick: { punch: 1.7, decay: 0.15 }, snare: { decay: 0.11, tone: 220 }, perc: { tone: 820, decay: 0.05, grit: 0.1 } },
    sub: [[0, 31, 6], [6, 31, 6, 43], [12, 34, 6], [18, 29, 8], [26, 29, 6], [32, 31, 6], [38, 31, 6, 43], [44, 34, 6], [50, 26, 4], [54, 26, 4], [58, 38, 6, 26]],
    subOptions: { drive: 4.5, decay: 0.9, level: 0.7 },
    grit: 1.9,
  },
  {
    // Slow, dusty, wide-open trap with a wood block.
    file: "rodeo-drift-78.wav",
    bpm: 78,
    swing: 0.08,
    lanes: {
      kick: ["x......x..x.....", "x..x......x...o."],
      snare: ["....x.......x...", "....x.......x..g"],
      hat: ["x.xxx.x2x.xxx.x.", "x.xxx.3.x.xx4.6."],
      openHat: ["..............x.", "................"],
      perc: ["..o.......o.....", "..o....o........"],
    },
    levels: { kick: 0.85, snare: 0.8, hat: 0.13, openHat: 0.1, perc: 0.22 },
    voices: { kick: { punch: 1.2, decay: 0.24 }, snare: { decay: 0.2, tone: 165 }, perc: { tone: 980, decay: 0.03, grit: 0.05 } },
    sub: [[0, 28, 7], [7, 28, 3], [10, 31, 6], [16, 26, 3], [19, 26, 7], [26, 28, 6, 23]],
    subOptions: { drive: 3, decay: 0.8 },
    grit: 1.5,
  },
  {
    // Soulful, swung sampler groove: knocking kick, tight snare, tambourine sixteenths.
    file: "soul-knock-86.wav",
    bpm: 86,
    swing: 0.22,
    lanes: {
      kick: ["x..x......x.....", "x.x....x..x.....", "x..x......x.....", "x.x....x..x..o.."],
      snare: ["....x..g.g..x...", "....x..g....x..g", "....x..g.g..x...", "....x..g.g..x.o."],
      clap: ["....x.......x...", "....x.......x...", "....x.......x...", "....x.......x..."],
      hat: ["xoxoxoxoxoxoxoxo", "xoxoxoxoxoxoxoxo", "xoxoxoxoxoxoxoxo", "xoxoxoxoxoxoxoxo"],
      openHat: ["......o.........", "..............o.", "......o.........", "..............o."],
    },
    levels: { kick: 1, snare: 0.65, clap: 0.35, hat: 0.13, openHat: 0.1 },
    voices: { kick: { punch: 1.5, decay: 0.24, tune: 55 }, snare: { decay: 0.12, tone: 205 }, hat: { decay: 0.03 } },
    grit: 1.5,
  },
  {
    // Stomps and claps, big and distorted.
    file: "stadium-stomp-98.wav",
    bpm: 98,
    lanes: {
      kick: ["x..x..x.x.......", "x..x..x.x.....x.", "x..x..x.x.......", "x..x..x.x.x.x.x."],
      clap: ["....x.......x...", "....x.......x...", "....x.......x...", "....x.......x.xx"],
      snare: ["............x...", "............x...", "............x...", "............x..."],
      perc: ["x.o.x.o.x.o.x.o.", "x.o.x.o.x.o.x.o.", "x.o.x.o.x.o.x.o.", "x.o.x.o.x.o.x.o."],
    },
    levels: { kick: 1, clap: 0.95, snare: 0.4, perc: 0.09 },
    voices: { kick: { punch: 1.8, decay: 0.3, tune: 44 }, clap: { decay: 0.22, bright: 0.6 }, snare: { decay: 0.24, tone: 150 }, perc: { tone: 3100, decay: 0.012, grit: 1 } },
    sub: [[0, 28, 6], [6, 28, 8], [16, 28, 6], [22, 31, 8], [32, 28, 6], [38, 28, 8], [48, 33, 6], [54, 31, 10]],
    subOptions: { drive: 3.5, decay: 0.5, level: 0.45 },
    grit: 2.4,
  },
  {
    // Moody, underwater R&B: muted kick, snap on the backbeat, lots of space.
    file: "late-night-rnb-68.wav",
    bpm: 68,
    lanes: {
      kick: ["x.....o...x.....", "x.....o..x......"],
      clap: ["....o.......o...", "....o.......o..."],
      perc: ["....x.......x...", "....x.......x..o"],
      hat: ["x.o.x.oox.o.x.2.", "x.o.x.o.x.3.xo4."],
      openHat: ["................", "......o........."],
    },
    levels: { kick: 0.8, clap: 0.3, perc: 0.4, hat: 0.08, openHat: 0.06 },
    voices: { kick: { punch: 0.5, decay: 0.3, tune: 44 }, perc: { tone: 1450, decay: 0.028, grit: 0.7 }, clap: { decay: 0.24, bright: 0 } },
    sub: [[0, 33, 9], [10, 29, 6], [16, 26, 8], [25, 28, 7, 33]],
    subOptions: { drive: 1.3, decay: 1.2, level: 0.75 },
    grit: 1,
  },
  {
    // Warm dancehall-leaning R&B bounce.
    file: "island-bounce-104.wav",
    bpm: 104,
    lanes: {
      kick: ["x...x...x...x...", "x...x...x...x...", "x...x...x...x...", "x...x...x...x.o."],
      perc: ["...x..x....x..x.", "...x..x....x..x.", "...x..x....x..x.", "...x..x....x.xx."],
      clap: ["......o.......o.", "......o.......o.", "......o.......o.", "......o.......o."],
      hat: ["..x...x...x...x.", "..x...x...x.x.x.", "..x...x...x...x.", "..x...x...x.xxx."],
    },
    levels: { kick: 0.75, perc: 0.45, clap: 0.35, hat: 0.12 },
    voices: { kick: { punch: 0.8, decay: 0.2, tune: 48 }, perc: { tone: 1150, decay: 0.026, grit: 0.4 }, hat: { decay: 0.035 } },
    sub: [[0, 33, 5], [6, 33, 4], [12, 36, 4], [16, 29, 5], [22, 29, 4], [28, 31, 4], [32, 33, 5], [38, 33, 4], [44, 36, 4], [48, 28, 5], [54, 28, 4], [60, 31, 4]],
    subOptions: { drive: 1.4, decay: 0.5, level: 0.6 },
    grit: 1.1,
  },
];

// ---------------------------------------------------------------------------
// Synth demo tracks
// ---------------------------------------------------------------------------

function renderSynthTrack({ bpm, bars, chords, bassOctave = 36, sr = 22050, withDrums = true }) {
  const beat = 60 / bpm;
  const bar = beat * 4;
  const out = new Float32Array(Math.round(bars * bar * sr));

  // pads: detuned saws through a one-pole low-pass
  for (let b = 0; b < bars; b++) {
    const chord = chords[b % chords.length];
    const start = Math.round(b * bar * sr);
    const len = Math.round(bar * sr);
    for (const note of chord) {
      for (const detune of [-0.08, 0.08]) {
        const f = midiToHz(note + 12 + detune);
        let lp = 0;
        for (let i = 0; i < len && start + i < out.length; i++) {
          const t = i / sr;
          const saw = 2 * ((f * t) % 1) - 1;
          lp += 0.08 * (saw - lp);
          const env = Math.min(1, t / 0.25) * Math.min(1, (bar - t) / 0.2);
          out[start + i] += lp * env * 0.06;
        }
      }
    }
    // bass on root, 8ths
    const root = chord[0] - 48 + bassOctave;
    for (let e = 0; e < 8; e++) {
      const at = start + Math.round(e * (beat / 2) * sr);
      const f = midiToHz(root + (e === 6 ? 7 : 0));
      const nlen = Math.round(beat * 0.45 * sr);
      for (let i = 0; i < nlen && at + i < out.length; i++) {
        const t = i / sr;
        const sq = Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t);
        out[at + i] += sq * Math.exp(-t / 0.18) * 0.32;
      }
    }
    // arpeggio, 16ths, after the intro
    if (b >= 2) {
      for (let s = 0; s < 16; s++) {
        const at = start + Math.round(s * (beat / 4) * sr);
        const note = chord[s % chord.length] + 24 + (s % 8 >= 4 ? 12 : 0);
        const f = midiToHz(note);
        const nlen = Math.round(beat * 0.22 * sr);
        for (let i = 0; i < nlen && at + i < out.length; i++) {
          const t = i / sr;
          const tri = 1 - 4 * Math.abs(((f * t) % 1) - 0.5);
          out[at + i] += tri * Math.exp(-t / 0.08) * 0.09;
        }
      }
    }
    // light drums after the intro so the track has an obvious grid
    if (withDrums && b >= 4) {
      for (let q = 0; q < 4; q++) {
        const at = start + Math.round(q * beat * sr);
        if (q % 2 === 0) addKick(out, sr, at, { punch: 0.8, decay: 0.25 });
        else addSnare(out, sr, at, { level: 0.35 });
        addHat(out, sr, at + Math.round((beat / 2) * sr), { level: 0.12 });
      }
    }
  }
  return { samples: out, sr };
}

const TRACKS = [
  {
    file: "neon-drift-90.wav",
    bpm: 90,
    bars: 28,
    // Am  F  C  G
    chords: [
      [57, 60, 64],
      [53, 57, 60],
      [48, 52, 55],
      [55, 59, 62],
    ],
  },
  {
    file: "night-circuit-120.wav",
    bpm: 120,
    bars: 32,
    // Dm  Bb  F  C
    chords: [
      [50, 53, 57],
      [46, 50, 53],
      [53, 57, 60],
      [48, 52, 55],
    ],
  },
];

// ---------------------------------------------------------------------------

for (const loop of DRUM_LOOPS) {
  const { samples, sr } = renderDrumLoop(loop);
  writeWav(join(DRUMS_DIR, loop.file), samples, sr);
}
for (const track of TRACKS) {
  const { samples, sr } = renderSynthTrack(track);
  writeWav(join(TRACKS_DIR, track.file), samples, sr);
}
// Last, so the files above keep drawing the same noise and stay byte-identical.
for (const beat of BEATS) {
  const { samples, sr } = renderBeat(beat);
  writeWav(join(DRUMS_DIR, beat.file), samples, sr, -12);
}
