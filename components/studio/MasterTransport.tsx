"use client";

import { useEffect, useRef } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { formatTime } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";
import { KEY } from "./ui";
import { VuMeter } from "./VuMeter";

interface MasterTransportProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Transport for the Master deck; takes the source transport's place while that deck is selected. */
export function MasterTransport({ engine, snapshot }: MasterTransportProps) {
  const { layers, isPlaying, durationSec, loop, selectedLayerId } = snapshot.master;
  const empty = layers.length === 0;
  const selected = layers.find((l) => l.id === selectedLayerId);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <div className="flex shrink-0 gap-1.5">
        <button
          type="button"
          disabled={empty}
          onClick={() => engine.toggleMaster()}
          aria-label={isPlaying ? "Pause Master Track" : "Play Master Track from the pin"}
          title={`${isPlaying ? "Pause" : "Play from the pin"} (space bar)`}
          data-latched={isPlaying}
          className={`keycap-oxblood flex h-12 w-16 flex-col items-center justify-center gap-1 ${KEY}`}
        >
          <svg viewBox="0 0 16 16" aria-hidden className="h-4 w-4" fill="currentColor">
            {isPlaying ? <path d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z" /> : <path d="M3 1.5v13L14 8z" />}
          </svg>
          <span className="text-[10px] font-medium leading-none">{isPlaying ? "Pause" : "Play"}</span>
        </button>
        <button
          type="button"
          disabled={empty}
          onClick={() => engine.stopMaster()}
          aria-label="Stop Master Track"
          title="Stop and send the pin back to the start"
          className={`flex h-12 w-12 flex-col items-center justify-center gap-1 ${KEY}`}
        >
          <span aria-hidden className="my-0.5 h-3 w-3 bg-ink" />
          <span className="text-[10px] font-medium leading-none">Stop</span>
        </button>
      </div>

      <div className="lcd shrink-0 px-3 py-1.5 leading-none">
        <p className="text-xl leading-none tabular-nums">
          <PinTime engine={engine} />
          <span className="text-[11px] opacity-75"> / {formatTime(durationSec)}</span>
        </p>
        <p className="mt-1.5 whitespace-nowrap text-[10px] tabular-nums opacity-75">
          {snapshot.master.bpm ? `${snapshot.master.bpm} BPM` : "no tempo set"}
        </p>
      </div>

      <div className="order-first w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
        <p className="truncate font-serif text-[28px] leading-none">Master track</p>
        <p className="mt-1 truncate text-[10px] text-ink-soft">
          {selected
            ? `${selected.trackTitle}: in at ${formatTime(selected.timelineStartSec, true)}, plays ${selected.clipSec.toFixed(1)}s`
            : "Drag snippets to arrange them"}
        </p>
      </div>

      <LampKey
        label="Loop"
        lit={loop}
        onClick={() => engine.setMasterLoop(!loop)}
        title="Start over at the end instead of stopping"
      />
      <LampKey
        label="Snap beats"
        lit={snapshot.snapToBars}
        onClick={() => engine.setSnapToBars(!snapshot.snapToBars)}
        title="Snippets land on beats. Edges always stick to each other."
      />

      <div className="hidden xl:block">
        <VuMeter />
      </div>
    </div>
  );
}

function LampKey({ label, lit, title, onClick }: { label: string; lit: boolean; title: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={lit}
      data-latched={lit}
      onClick={onClick}
      title={title}
      className={`flex h-12 shrink-0 flex-col items-center justify-center gap-1.5 px-2.5 ${KEY}`}
    >
      <span aria-hidden className={`lamp ${lit ? "lamp-on" : ""}`} />
      <span className="text-[10px] font-medium leading-none">{label}</span>
    </button>
  );
}

/** Live pin time, written straight to the DOM each frame. */
function PinTime({ engine }: { engine: AudioEngine }) {
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let frame = 0;
    let shown = "";
    const tick = () => {
      const next = formatTime(engine.getMasterPositionSec(), true);
      if (next !== shown && ref.current) {
        shown = next;
        ref.current.textContent = next;
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [engine]);

  return <span ref={ref} />;
}
