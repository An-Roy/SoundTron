"use client";

import { useState, type FormEvent } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { formatTime, parseTimestamp } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";

interface TransportControlsProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Play / pause / stop, seek-to-timestamp, region readout and BPM / snap settings. */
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
    <section className="flex flex-col gap-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={disabled}
          onClick={() => engine.togglePlay()}
          className="flex h-11 w-24 items-center justify-center rounded-full bg-cyan-400 text-sm font-semibold text-zinc-950 transition hover:bg-cyan-300 disabled:opacity-40"
        >
          {isPlaying ? "Pause" : "Play loop"}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => engine.stop()}
          className="h-11 rounded-full border border-zinc-700 px-5 text-sm text-zinc-200 transition hover:border-zinc-500 disabled:opacity-40"
        >
          Stop
        </button>

        <div className="ml-auto font-mono text-sm text-zinc-400">
          Grab <span className="text-cyan-300">{formatTime(region.startSec, true)}</span>
          {" – "}
          <span className="text-cyan-300">{formatTime(region.endSec, true)}</span>
          <span className="text-zinc-600"> ({(region.endSec - region.startSec).toFixed(1)}s)</span>
          {track && <span className="text-zinc-600"> / {formatTime(track.durationSec)}</span>}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <form onSubmit={onSeek} className="flex items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-zinc-500">
            Seek to timestamp
            <input
              value={seekInput}
              onChange={(e) => setSeekInput(e.target.value)}
              placeholder="1:55"
              disabled={disabled}
              inputMode="decimal"
              className="w-28 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 outline-none focus:border-cyan-400 disabled:opacity-40"
            />
          </label>
          <button
            type="submit"
            disabled={disabled}
            className="rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:border-cyan-400 disabled:opacity-40"
          >
            Go
          </button>
        </form>

        <label className="flex flex-col gap-1 text-xs text-zinc-500">
          Track BPM
          <input
            key={track?.id ?? "none"}
            type="number"
            min={40}
            max={240}
            step={0.1}
            disabled={disabled}
            defaultValue={track?.bpm ?? ""}
            placeholder="unknown"
            onBlur={(e) => engine.setTrackBpm(e.currentTarget.value === "" ? null : Number(e.currentTarget.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
            }}
            className="w-24 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-sm text-zinc-100 outline-none focus:border-cyan-400 disabled:opacity-40"
          />
        </label>

        <label className="flex items-center gap-2 pb-2 text-sm text-zinc-300">
          <input
            type="checkbox"
            checked={snapshot.snapToBars}
            onChange={(e) => engine.setSnapToBars(e.currentTarget.checked)}
            className="h-4 w-4 accent-cyan-400"
          />
          Snap loop to bars
        </label>
      </div>
      {seekError && <p className="text-xs text-rose-400">{seekError}</p>}
    </section>
  );
}
