"use client";

import { useEffect, useRef } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { LAYER_VOLUME_MAX, LAYER_VOLUME_MIN } from "@/lib/audio/master-track";
import { formatTime } from "@/lib/audio/time";
import type { MasterLayer, StudioSnapshot } from "@/types/audio";
import { FOCUS, KEY, TITLE } from "./ui";

interface MasterTrackRackProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Master Track: the mixer for every grabbed snippet. They are arranged on the Master deck (MasterTimeline). */
export function MasterTrackRack({ engine, snapshot }: MasterTrackRackProps) {
  const { master } = snapshot;
  const { layers, isPlaying, keepPlaying } = master;
  /** The engine's one selection, shared with the timeline and transition pads. On the Master deck, pointing left / right steps it. */
  const activeLayerId = master.selectedLayerId;
  const empty = layers.length === 0;

  return (
    <section
      aria-label="Master Track"
      className="faceplate faceplate-metal flex max-h-96 shrink-0 flex-col lg:max-h-[62%]"
    >
      <header className="engraved flex items-center justify-between gap-2 px-3 pb-2 pt-2">
        <h2 className={TITLE}>Master track</h2>
        <span className="lcd shrink-0 whitespace-nowrap px-1.5 py-1 text-[10px] leading-none tabular-nums">
          {layers.length} {layers.length === 1 ? "LAYER" : "LAYERS"}
        </span>
      </header>

      <div className="flex gap-1.5 px-2 pt-2">
        <button
          type="button"
          disabled={empty}
          onClick={() => engine.toggleMaster()}
          data-latched={isPlaying}
          aria-label={isPlaying ? "Pause Master Track" : "Play Master Track"}
          title={isPlaying ? "Pause" : "Play the arrangement from the pin"}
          className={`keycap-oxblood flex h-8 flex-1 items-center justify-center gap-1.5 text-[11px] font-semibold ${KEY}`}
        >
          <svg viewBox="0 0 16 16" aria-hidden className="h-3 w-3" fill="currentColor">
            {isPlaying ? <path d="M3 2h3.5v12H3zM9.5 2H13v12H9.5z" /> : <path d="M3 1.5v13L14 8z" />}
          </svg>
          {isPlaying ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          aria-pressed={keepPlaying}
          data-latched={keepPlaying}
          onClick={() => engine.setMasterKeepPlaying(!keepPlaying)}
          title="Keep the Master Track playing while you browse, load and preview tracks"
          className={`flex h-8 items-center justify-center gap-1.5 whitespace-nowrap px-1.5 text-[10px] font-medium ${KEY}`}
        >
          <span aria-hidden className={`lamp ${keepPlaying ? "lamp-on" : ""}`} />
          Keep on
        </button>
        <button
          type="button"
          disabled={empty}
          onClick={() => engine.clearMaster()}
          title="Remove every layer"
          className={`h-8 whitespace-nowrap px-1.5 text-[10px] font-medium ${KEY}`}
        >
          Clear all
        </button>
      </div>

      {empty ? (
        <p className="px-3 pb-2.5 pt-2.5 text-[10px] leading-snug text-ink-soft">
          Set the grab window, then hit Grab to Master to add your first snippet.
        </p>
      ) : (
        <ul className="well scroller m-2 min-h-0 flex-1">
          {layers.map((layer) => (
            <LayerCard key={layer.id} engine={engine} layer={layer} active={layer.id === activeLayerId} />
          ))}
        </ul>
      )}
    </section>
  );
}

interface LayerCardProps {
  engine: AudioEngine;
  layer: MasterLayer;
  active: boolean;
}

function LayerCard({ engine, layer, active }: LayerCardProps) {
  const ref = useRef<HTMLLIElement | null>(null);
  const { id, kind, trackTitle, startTimeSec, durationSec, pitchSemitones, volumeDb, muted, timelineStartSec, clipSec } = layer;

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [active]);

  return (
    <li
      ref={ref}
      className={`animate-layer-in border-b border-l-4 border-b-ink/20 py-1.5 pl-1.5 pr-2 last:border-b-0 ${
        active ? "border-l-maroon bg-parchment/80 outline-2 -outline-offset-2 outline-maroon" : "border-l-transparent"
      }`}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => engine.selectMasterLayer(id)}
          aria-pressed={active}
          title={`Select ${trackTitle}`}
          className={`min-w-0 flex-1 truncate text-left font-serif text-[17px] leading-tight ${FOCUS}`}
        >
          {trackTitle}
        </button>
        <button
          type="button"
          onClick={() => engine.removeMasterLayer(id)}
          aria-label={`Remove ${trackTitle}`}
          title="Remove layer"
          className={`h-5 w-6 shrink-0 text-xs leading-none ${KEY}`}
        >
          ×
        </button>
      </div>
      <div className="mt-1 flex items-center gap-1.5 text-[10px] tabular-nums">
        {kind === "drums" ? (
          <>
            <span className="text-ink-soft">
              {formatTime(timelineStartSec)}–{formatTime(timelineStartSec + clipSec)}
            </span>
            <span className="rounded-[3px] bg-ink px-1 py-0.5 leading-none text-ivory">Drums</span>
          </>
        ) : (
          <>
            <span className="text-ink-soft">
              {formatTime(startTimeSec)}–{formatTime(startTimeSec + durationSec)}
            </span>
            <span className="rounded-[3px] bg-maroon px-1 py-0.5 leading-none text-ivory">
              {pitchSemitones > 0 ? "+" : ""}
              {pitchSemitones} st
            </span>
          </>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <button
          type="button"
          aria-pressed={muted}
          onClick={() => engine.setMasterLayerMuted(id, !muted)}
          aria-label={`Mute ${trackTitle}`}
          className={`pad h-6 w-11 shrink-0 text-[10px] font-medium leading-none ${FOCUS}`}
        >
          Mute
        </button>
        <input
          type="range"
          min={LAYER_VOLUME_MIN}
          max={LAYER_VOLUME_MAX}
          step={1}
          value={volumeDb}
          onChange={(e) => engine.setMasterLayerVolume(id, Number(e.currentTarget.value))}
          aria-label={`${trackTitle} volume`}
          className={`fader min-w-0 flex-1 text-ink/35 ${muted ? "opacity-50" : ""}`}
        />
        <span className="w-9 shrink-0 text-right text-[10px] tabular-nums">{volumeDb} dB</span>
      </div>
    </li>
  );
}
