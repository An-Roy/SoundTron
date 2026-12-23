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

/**
 * The transitions library as pads. The lit pad is the selected transition, which the arrows (and voice)
 * step through. Pressing a pad also makes it the way the active Master layer comes in; the small lamp
 * marks the one that layer has now.
 */
export function TransitionPads({ engine, snapshot }: TransitionPadsProps) {
  const { selectedTransitionId, transitionBars, master } = snapshot;
  const active = master.layers.find((l) => l.id === master.selectedLayerId) ?? null;
  const inUse = active ? (master.masterTransitions.find((t) => t.toLayerId === active.id)?.type ?? "cut") : null;

  return (
    <section aria-label="Transitions" className="faceplate shrink-0">
      <header className="engraved flex items-center justify-between gap-2 px-3 pb-2 pt-2">
        <h2 className={TITLE}>Transitions</h2>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => engine.cycleTransition(-1)}
            aria-label="Previous transition"
            className={`h-6 w-8 text-[10px] ${KEY}`}
          >
            ◀
          </button>
          <button
            type="button"
            onClick={() => engine.cycleTransition(1)}
            aria-label="Next transition"
            className={`h-6 w-8 text-[10px] ${KEY}`}
          >
            ▶
          </button>
        </div>
      </header>
      <div className="grid grid-cols-3 gap-1.5 p-2 short:gap-1 short:py-1.5">
        {TRANSITIONS.map(({ id, name, description }) => (
          <button
            key={id}
            type="button"
            aria-pressed={selectedTransitionId === id}
            aria-label={inUse === id && active ? `${name}, in use into ${active.trackTitle}` : name}
            onClick={() => engine.applyTransition(id)}
            title={description}
            className={`pad relative h-8 px-0.5 text-[10px] font-medium leading-none tracking-tight short:h-6 ${FOCUS}`}
          >
            {name}
            {inUse === id && <span aria-hidden className="lamp lamp-on absolute right-1 top-1 scale-[0.6]" />}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 px-2 pb-2">
        <div role="group" aria-label="Transition length in bars" className="flex shrink-0 items-center gap-1">
          {LENGTHS.map(({ bars, label }) => {
            const lit = transitionBars === bars;
            return (
              <button
                key={bars}
                type="button"
                aria-pressed={lit}
                data-latched={lit}
                aria-label={`${bars} ${bars === 1 ? "bar" : "bars"}`}
                onClick={() => engine.setTransitionBars(bars)}
                className={`h-6 w-6 text-[11px] ${lit ? "keycap-oxblood" : ""} ${KEY}`}
              >
                {label}
              </button>
            );
          })}
          <span className="text-[10px] text-ink-soft">bars</span>
        </div>
        <p className="min-w-0 flex-1 truncate text-right text-[10px] text-ink-soft">
          {active ? `Into layer ${master.layers.indexOf(active) + 1}` : "No layer active"}
        </p>
      </div>
    </section>
  );
}
