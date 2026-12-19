"use client";

import { useMemo } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { rankDrumLoops } from "@/lib/audio/library";
import type { StudioSnapshot } from "@/types/audio";

interface DrumLoopSelectorProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Drum layer picker, ordered by tempo compatibility with the current track. */
export function DrumLoopSelector({ engine, snapshot }: DrumLoopSelectorProps) {
  const trackBpm = snapshot.track?.bpm ?? null;
  const loops = useMemo(
    () => rankDrumLoops(snapshot.library?.drumLoops ?? [], trackBpm),
    [snapshot.library, trackBpm],
  );
  const activeId = snapshot.drumLoop?.id ?? null;

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-widest text-zinc-500">Drum layer</h2>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => void engine.cycleDrumLoop(-1)}
            disabled={loops.length === 0}
            aria-label="Previous drum loop"
            className="rounded-md border border-zinc-700 px-2 text-sm text-zinc-300 hover:border-cyan-400 disabled:opacity-40"
          >
            ‹
          </button>
          <button
            type="button"
            onClick={() => void engine.cycleDrumLoop(1)}
            disabled={loops.length === 0}
            aria-label="Next drum loop"
            className="rounded-md border border-zinc-700 px-2 text-sm text-zinc-300 hover:border-cyan-400 disabled:opacity-40"
          >
            ›
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void engine.setDrumLoop(null)}
          className={`rounded-full border px-3 py-1.5 text-xs transition ${
            activeId === null ? "border-zinc-400 bg-zinc-200 text-zinc-900" : "border-zinc-700 text-zinc-400 hover:border-zinc-500"
          }`}
        >
          None
        </button>
        {loops.map((loop) => (
          <button
            key={loop.id}
            type="button"
            onClick={() => void engine.setDrumLoop(loop.id)}
            title={loop.tags.join(", ")}
            className={`rounded-full border px-3 py-1.5 text-xs transition ${
              activeId === loop.id
                ? "border-fuchsia-400 bg-fuchsia-400/15 text-fuchsia-100"
                : "border-zinc-700 text-zinc-300 hover:border-zinc-500"
            }`}
          >
            {loop.name} <span className="font-mono text-zinc-500">{loop.bpm}</span>
          </button>
        ))}
      </div>

      <p className="text-xs text-zinc-500">
        {snapshot.drumStatus === "loading"
          ? "Loading loop…"
          : snapshot.drumLoop
            ? trackBpm
              ? `Stretched ×${snapshot.drumRate.toFixed(3)} to ${trackBpm} BPM · restarts on every grab-loop downbeat`
              : "Set the track BPM to tempo-match this loop"
            : "Pick a loop to layer it in sync with the grab region"}
      </p>

      <label className="flex items-center gap-3 text-xs text-zinc-500">
        Drum volume
        <input
          type="range"
          min={-36}
          max={6}
          step={1}
          value={snapshot.drumVolumeDb}
          onChange={(e) => engine.setDrumVolume(Number(e.currentTarget.value))}
          className="flex-1 accent-fuchsia-400"
        />
        <span className="w-12 text-right font-mono">{snapshot.drumVolumeDb} dB</span>
      </label>
    </section>
  );
}
