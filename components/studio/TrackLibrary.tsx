"use client";

import { useCallback, useRef, useState, type DragEvent } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import type { StudioSnapshot } from "@/types/audio";

interface TrackLibraryProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** Curated library list + local MP3/WAV drag-and-drop / file picker. */
export function TrackLibrary({ engine, snapshot }: TrackLibraryProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragDepth, setDragDepth] = useState(0);
  const loading = snapshot.trackStatus === "loading";

  const loadFirstFile = useCallback(
    (files: FileList | null) => {
      const file = files?.[0];
      if (file) void engine.loadFile(file);
    },
    [engine],
  );

  const onDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragDepth((d) => d + 1);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragDepth((d) => Math.max(0, d - 1));
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragDepth(0);
    loadFirstFile(e.dataTransfer.files);
  };

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-xs font-semibold uppercase tracking-widest text-zinc-500">Library</h2>

      {snapshot.libraryStatus === "loading" && <p className="text-sm text-zinc-500">Loading library…</p>}
      {snapshot.libraryStatus === "error" && <p className="text-sm text-rose-400">library.json failed to load.</p>}

      <ul className="flex flex-col gap-1.5">
        {snapshot.library?.tracks.map((track) => {
          const active = snapshot.track?.id === track.id;
          return (
            <li key={track.id}>
              <button
                type="button"
                disabled={loading}
                onClick={() => void engine.loadLibraryTrack(track.id)}
                className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition disabled:opacity-50 ${
                  active
                    ? "border-cyan-400/60 bg-cyan-400/10 text-cyan-100"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-200 hover:border-zinc-600"
                }`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{track.title}</span>
                  <span className="block truncate text-xs text-zinc-500">{track.artist}</span>
                </span>
                <span className="ml-3 shrink-0 font-mono text-xs text-zinc-500">
                  {track.bpm ? `${track.bpm} BPM` : "—"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${
          dragDepth > 0 ? "border-cyan-400 bg-cyan-400/10" : "border-zinc-700 hover:border-zinc-500"
        }`}
      >
        <span className="text-sm font-medium text-zinc-200">Drop an MP3 or WAV</span>
        <span className="text-xs text-zinc-500">or click to browse · decoded locally, never uploaded</span>
        <input
          ref={inputRef}
          type="file"
          accept=".mp3,.wav,audio/mpeg,audio/wav"
          className="hidden"
          onChange={(e) => {
            loadFirstFile(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
      </div>
    </section>
  );
}
