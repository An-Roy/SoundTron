"use client";

import type { AudioEngine } from "@/lib/audio/audio-engine";
import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import type { StudioSnapshot } from "@/types/audio";

interface PitchControlProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Real-time pitch shift of the main track in semitones (tempo is unchanged). */
export function PitchControl({ engine, snapshot }: PitchControlProps) {
  const pitch = snapshot.pitchSemitones;
  const label = pitch > 0 ? `+${pitch}` : `${pitch}`;

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-widest text-zinc-500">Pitch</h2>
        <span className="font-mono text-lg text-cyan-300">{label} st</span>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => engine.setPitch(pitch - 1)}
          disabled={pitch <= PITCH_MIN}
          aria-label="Pitch down one semitone"
          className="h-9 w-9 rounded-full border border-zinc-700 text-zinc-200 hover:border-cyan-400 disabled:opacity-40"
        >
          −
        </button>
        <input
          type="range"
          min={PITCH_MIN}
          max={PITCH_MAX}
          step={1}
          value={pitch}
          onChange={(e) => engine.setPitch(Number(e.currentTarget.value))}
          aria-label="Pitch in semitones"
          className="flex-1 accent-cyan-400"
        />
        <button
          type="button"
          onClick={() => engine.setPitch(pitch + 1)}
          disabled={pitch >= PITCH_MAX}
          aria-label="Pitch up one semitone"
          className="h-9 w-9 rounded-full border border-zinc-700 text-zinc-200 hover:border-cyan-400 disabled:opacity-40"
        >
          +
        </button>
        <button
          type="button"
          onClick={() => engine.setPitch(0)}
          disabled={pitch === 0}
          className="rounded-lg px-2 py-1 text-xs text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
        >
          Reset
        </button>
      </div>
      <label className="flex items-center gap-3 text-xs text-zinc-500">
        Track volume
        <input
          type="range"
          min={-36}
          max={6}
          step={1}
          value={snapshot.trackVolumeDb}
          onChange={(e) => engine.setTrackVolume(Number(e.currentTarget.value))}
          className="flex-1 accent-zinc-400"
        />
        <span className="w-12 text-right font-mono">{snapshot.trackVolumeDb} dB</span>
      </label>
    </section>
  );
}
