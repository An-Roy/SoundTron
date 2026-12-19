#!/usr/bin/env node
/**
 * Generates royalty-free demo audio for SoundTron so the studio works out of the box:
 *   - 2 synth demo tracks      -> public/audio/tracks/*.wav
 *   - 5 tagged drum loops      -> public/audio/drums/*.wav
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

function writeWav(path, samples, sampleRate) {
  // normalise to -1 dBFS
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  const gain = peak > 0 ? 0.89 / peak : 1;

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
