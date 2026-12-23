"use client";

import { useEffect, useMemo, useRef } from "react";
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
  /** Chosen but not sounding: its beat was moved to the Master Track. */
  const cuedId = activeId === null ? snapshot.selectedDrumId : null;

  // Voice and gestures can pick a pad that is scrolled out of sight.
  const selectedRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [snapshot.selectedDrumId]);

  return (
    <section aria-label="Drum pads" className="faceplate faceplate-metal flex max-h-96 min-h-44 flex-col lg:max-h-none lg:min-h-[170px] lg:flex-1">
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
          <div key={loop.id} ref={loop.id === snapshot.selectedDrumId ? selectedRef : undefined} className="relative grid">
            <button
              type="button"
              onClick={() => void engine.setDrumLoop(loop.id)}
              title={`Play live: ${loop.tags.join(", ")}`}
              aria-pressed={activeId === loop.id}
              className={`${PAD} ${cuedId === loop.id ? "outline-2 -outline-offset-2 outline-maroon" : ""}`}
            >
              <span className="line-clamp-2 text-[11px] font-medium leading-tight">{loop.name}</span>
              <span className="text-[10px] tabular-nums opacity-80">{loop.bpm} BPM</span>
            </button>
            <button
              type="button"
              onClick={() => void engine.addDrumsToMaster(loop.id)}
              aria-label={`Add ${loop.name} to the Master Track`}
              title="Add this beat to the Master Track. If drums already run to the end, it takes over from the pin."
              className={`keycap-oxblood absolute bottom-1.5 right-1.5 h-[18px] w-6 text-[13px] leading-none ${KEY}`}
            >
              +
            </button>
          </div>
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
              ? snapshot.drumTargetBpm
                ? `Stretched ×${snapshot.drumRate.toFixed(3)} to ${snapshot.drumTargetBpm} BPM`
                : "Set the track BPM to match tempo"
              : cuedId !== null
                ? `Selected: ${loops.find((l) => l.id === cuedId)?.name ?? ""}`
                : "Pad plays live, + adds to Master"}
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
