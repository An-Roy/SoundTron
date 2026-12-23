"use client";

import type { AudioEngine } from "@/lib/audio/audio-engine";
import { TRANSITIONS } from "@/lib/audio/transitions";
import type { StudioSnapshot } from "@/types/audio";
import { FOCUS, KEY, TITLE } from "./ui";

interface TransitionPadsProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

const LENGTHS = [
  { bars: 0.5, label: "½" },
  { bars: 1, label: "1" },
  { bars: 2, label: "2" },
  { bars: 4, label: "4" },
] as const;

/** Presets for how the selected snippet takes over from the one before it, and how many bars that takes. */
export function TransitionPads({ engine, snapshot }: TransitionPadsProps) {
  const { layers, selectedLayerId, bpm } = snapshot.master;
  const selected = layers.find((l) => l.id === selectedLayerId) ?? null;
  const barSec = 240 / (bpm ?? 120);

  return (
    <section aria-label="Transitions" className="faceplate shrink-0">
      <header className="engraved flex items-center justify-between gap-2 px-3 pb-2 pt-2">
        <h2 className={TITLE}>Transitions</h2>
        <div role="group" aria-label="Transition length in bars" className="flex items-center gap-1">
          {LENGTHS.map(({ bars, label }) => {
            const lit = selected !== null && Math.abs(selected.transition.durationSec - bars * barSec) < 0.01;
            return (
              <button
                key={bars}
                type="button"
                disabled={!selected}
                aria-pressed={lit}
                data-latched={lit}
                aria-label={`${bars} ${bars === 1 ? "bar" : "bars"}`}
                onClick={() =>
                  selected &&
                  engine.setMasterTransition(selected.id, { ...selected.transition, durationSec: bars * barSec })
                }
                className={`h-6 w-6 text-[11px] ${lit ? "keycap-oxblood" : ""} ${KEY}`}
              >
                {label}
              </button>
            );
          })}
          <span className="text-[10px] text-ink-soft">bars</span>
        </div>
      </header>
      <div className="grid grid-cols-3 gap-1.5 p-2 pb-1.5">
        {TRANSITIONS.map(({ id, name, description }) => (
          <button
            key={id}
            type="button"
            disabled={!selected}
            aria-pressed={selected?.transition.preset === id}
            onClick={() => selected && engine.setMasterTransition(selected.id, { ...selected.transition, preset: id })}
            title={description}
            className={`pad h-8 text-[10px] font-medium leading-none disabled:pointer-events-none disabled:opacity-50 ${FOCUS}`}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="truncate px-3 pb-2 text-[10px] text-ink-soft short:hidden">
        {selected ? `Into ${selected.trackTitle}` : "Grab a snippet, then pick how it comes in"}
      </p>
    </section>
  );
}
