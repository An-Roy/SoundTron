"use client";

import { useMemo } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { rankDrumLoops } from "@/lib/audio/library";
import type { StudioSnapshot } from "@/types/audio";
import { FOCUS, KEY, LABEL, TITLE } from "./ui";

interface DrumLoopSelectorProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

const PAD = `pad flex h-[54px] flex-col justify-between px-2 py-1.5 text-left ${FOCUS}`;

/** Drum layer as a bank of sampler pads, ordered by tempo compatibility with the current track. */
export function DrumLoopSelector({ engine, snapshot }: DrumLoopSelectorProps) {
  const trackBpm = snapshot.track?.bpm ?? null;
  const loops = useMemo(
    () => rankDrumLoops(snapshot.library?.drumLoops ?? [], trackBpm),
    [snapshot.library, trackBpm],
  );
  const activeId = snapshot.drumLoop?.id ?? null;

  return (
    <section aria-label="Drum pads" className="faceplate faceplate-metal flex max-h-96 min-h-44 flex-col lg:max-h-none lg:min-h-0 lg:flex-1">
      <header className="engraved flex items-center justify-between px-3 pb-2 pt-2">
        <h2 className={TITLE}>Drum pads</h2>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => void engine.cycleDrumLoop(-1)}
            disabled={loops.length === 0}
            aria-label="Previous drum loop"
            className={`h-6 w-8 text-[10px] ${KEY}`}
          >
            ◀
          </button>
          <button
            type="button"
            onClick={() => void engine.cycleDrumLoop(1)}
            disabled={loops.length === 0}
            aria-label="Next drum loop"
            className={`h-6 w-8 text-[10px] ${KEY}`}
          >
            ▶
          </button>
        </div>
      </header>

      <div className="well scroller m-2 grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 p-2">
        {loops.map((loop) => (
          <button
            key={loop.id}
            type="button"
            onClick={() => void engine.setDrumLoop(loop.id)}
            title={loop.tags.join(", ")}
            aria-pressed={activeId === loop.id}
            className={PAD}
          >
            <span className="line-clamp-2 text-[11px] font-medium leading-tight">{loop.name}</span>
            <span className="text-[10px] tabular-nums opacity-80">{loop.bpm} BPM</span>
          </button>
        ))}
        <button type="button" onClick={() => void engine.setDrumLoop(null)} aria-pressed={activeId === null} className={PAD}>
          <span className="text-[11px] font-medium leading-tight">No drums</span>
          <span className="text-[10px] opacity-80">Track only</span>
        </button>
      </div>

      <div className="px-3 pb-2.5">
        <p className="truncate text-[10px] text-ink-soft short:hidden">
          {snapshot.drumStatus === "loading"
            ? "Loading loop…"
            : snapshot.drumLoop
              ? trackBpm
                ? `Stretched ×${snapshot.drumRate.toFixed(3)} to ${trackBpm} BPM`
                : "Set the track BPM to match tempo"
              : "Hit a pad to layer a loop"}
        </p>
        <label className="mt-1 flex items-center gap-2.5">
          <span className={LABEL}>Level</span>
          <input
            type="range"
            min={-36}
            max={6}
            step={1}
            value={snapshot.drumVolumeDb}
            onChange={(e) => engine.setDrumVolume(Number(e.currentTarget.value))}
            aria-label="Drum volume"
            className="fader min-w-0 flex-1 text-ink/35"
          />
          <span className="w-11 text-right text-[11px] tabular-nums">{snapshot.drumVolumeDb} dB</span>
        </label>
      </div>
    </section>
  );
}
