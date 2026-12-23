"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { formatTime, parseTimestamp } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";
import { FIELD, KEY, LABEL } from "./ui";
import { VuMeter } from "./VuMeter";

interface TransportControlsProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Tape-deck transport: play / pause, stop, time counter, track title, cue point, BPM and bar snap. */
export function TransportControls({ engine, snapshot }: TransportControlsProps) {
  const [seekInput, setSeekInput] = useState("");
  const [seekError, setSeekError] = useState<string | null>(null);
  const { track, region, isPlaying } = snapshot;
  const disabled = !track || snapshot.trackStatus === "loading";

  const onSeek = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const seconds = parseTimestamp(seekInput);
    if (seconds === null) {
      setSeekError("Use m:ss, e.g. 1:55");
      return;
    }
    if (track && seconds > track.durationSec) {
      setSeekError(`Track is only ${formatTime(track.durationSec)} long`);
      return;
    }
    setSeekError(null);
    engine.seek(seconds);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <div className="flex shrink-0 gap-1.5">
        <button
          type="button"
          disabled={disabled}
          onClick={() => engine.toggleSource()}
          aria-label={isPlaying ? "Pause" : "Play loop"}
          title={`${isPlaying ? "Pause" : "Play loop"}${snapshot.deckMode === "source" ? " (space bar)" : ""}`}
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
          disabled={disabled}
          onClick={() => engine.stop()}
          aria-label="Stop"
          title="Stop and rewind to the loop start"
          className={`flex h-12 w-12 flex-col items-center justify-center gap-1 ${KEY}`}
        >
          <span aria-hidden className="my-0.5 h-3 w-3 bg-ink" />
          <span className="text-[10px] font-medium leading-none">Stop</span>
        </button>
      </div>

      <div className="lcd shrink-0 px-3 py-1.5 leading-none">
        <p className="text-xl leading-none tabular-nums">
          <Playhead engine={engine} />
          <span className="text-[11px] opacity-75"> / {track ? formatTime(track.durationSec) : "0:00"}</span>
        </p>
        <p className="mt-1.5 whitespace-nowrap text-[10px] tabular-nums opacity-75">
          {track ? `loop ${formatTime(region.startSec)}–${formatTime(region.endSec)}, ${(region.endSec - region.startSec).toFixed(1)}s` : "no track loaded"}
        </p>
      </div>

      <div className="order-first w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
        <p className="truncate font-serif text-[28px] leading-none">{track ? track.title : "SoundTron"}</p>
        <p className="mt-1 truncate text-[10px] text-ink-soft">{track ? track.artist : "Mark 1 sampling studio"}</p>
      </div>

      <form onSubmit={onSeek} className="relative shrink-0">
        <label htmlFor="seek-input" className={`mb-0.5 block ${LABEL}`}>
          Go to
        </label>
        <div className="flex gap-1.5">
          <input
            id="seek-input"
            value={seekInput}
            onChange={(e) => {
              setSeekInput(e.target.value);
              setSeekError(null);
            }}
            placeholder="1:55"
            disabled={disabled}
            inputMode="decimal"
            aria-invalid={seekError !== null}
            aria-describedby={seekError ? "seek-error" : undefined}
            className={`h-8 w-16 px-2 text-xs tabular-nums ${FIELD}`}
          />
          <button type="submit" disabled={disabled} className={`h-7 px-2.5 text-xs font-medium ${KEY}`}>
            Cue
          </button>
        </div>
        {seekError && (
          <p id="seek-error" role="alert" className="absolute left-0 top-full z-10 mt-0.5 whitespace-nowrap bg-parchment px-1 text-[10px] font-medium text-maroon">
            {seekError}
          </p>
        )}
      </form>

      <label className="shrink-0">
        <span className={`mb-0.5 block ${LABEL}`}>BPM</span>
        <input
          key={track?.id ?? "none"}
          type="number"
          min={40}
          max={240}
          step={0.1}
          disabled={disabled}
          defaultValue={track?.bpm ?? ""}
          placeholder="set"
          aria-label="Track BPM"
          onBlur={(e) => engine.setTrackBpm(e.currentTarget.value === "" ? null : Number(e.currentTarget.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={`h-8 w-16 px-2 text-xs tabular-nums ${FIELD}`}
        />
      </label>

      <button
        type="button"
        aria-pressed={snapshot.snapToBars}
        data-latched={snapshot.snapToBars}
        onClick={() => engine.setSnapToBars(!snapshot.snapToBars)}
        title="Keep the loop a whole number of bars"
        className={`flex h-12 shrink-0 flex-col items-center justify-center gap-1.5 px-2.5 ${KEY}`}
      >
        <span aria-hidden className={`lamp ${snapshot.snapToBars ? "lamp-on" : ""}`} />
        <span className="text-[10px] font-medium leading-none">Snap bars</span>
      </button>

      <div className="hidden xl:block">
        <VuMeter />
      </div>
    </div>
  );
}

/** Live timestamp. Written straight to the DOM each frame so playback never re-renders React. */
function Playhead({ engine }: { engine: AudioEngine }) {
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let frame = 0;
    let shown = "";
    const tick = () => {
      const next = formatTime(engine.getPositionSec(), true);
      if (next !== shown && ref.current) {
        shown = next;
        ref.current.textContent = next;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [engine]);

  return <span ref={ref} />;
}
