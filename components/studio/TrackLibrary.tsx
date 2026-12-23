"use client";

import { useRef } from "react";
import { useScrollIntoViewWhen } from "@/hooks/useScrollIntoViewWhen";
import type { TrackCrate } from "@/hooks/useTrackCrate";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import type { StudioSnapshot } from "@/types/audio";
import { FOCUS, KEY, TITLE } from "./ui";

interface TrackLibraryProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  crate: TrackCrate;
  /** True while the crate is the active view; otherwise it makes room for the Master Track. */
  expanded: boolean;
}

/** Sleeve colors, dealt out in crate order: [sleeve, artwork]. */
const SLEEVES = [
  ["#6E1E2E", "#E8E0D2"],
  ["#CDB98F", "#4A121D"],
  ["#3F3A2E", "#CDB98F"],
  ["#A9685F", "#F4EFE6"],
  ["#8B8570", "#1E1916"],
] as const;

/** Track crate: library records and this session's uploads, in a bounded scrolling bin. */
export function TrackLibrary({ engine, snapshot, crate, expanded }: TrackLibraryProps) {
  const sectionRef = useScrollIntoViewWhen<HTMLElement>(expanded);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { track: current, isPlaying } = snapshot;
  const loading = snapshot.trackStatus === "loading";
  const records = [
    ...(snapshot.library?.tracks.map((t) => ({
      key: t.id,
      title: t.title,
      artist: t.artist,
      active: current?.id === t.id,
      bpm: current?.id === t.id ? current.bpm : t.bpm,
      load: () => void engine.loadLibraryTrack(t.id),
    })) ?? []),
    ...crate.uploads.map((u) => {
      const active = u.engineId !== null && current?.id === u.engineId;
      return {
        key: u.key,
        title: u.title,
        artist: "Your upload",
        active,
        bpm: active ? (current?.bpm ?? null) : null,
        load: () => crate.loadUpload(u),
      };
    }),
  ];

  return (
    <section
      ref={sectionRef}
      aria-label="Track crate"
      className={`faceplate flex min-h-44 flex-col ${expanded ? "max-h-80 lg:max-h-none lg:min-h-[150px] lg:flex-1" : "max-h-44 lg:h-[190px] lg:min-h-0 lg:shrink-0"}`}
    >
      <header className="engraved flex items-baseline justify-between px-3 pb-2 pt-2.5">
        <h2 className={TITLE}>Track crate</h2>
        <span className="text-[11px] text-ink-soft">{records.length === 1 ? "1 record" : `${records.length} records`}</span>
      </header>

      <ul className="well scroller m-2 min-h-0 flex-1">
        {snapshot.libraryStatus === "loading" && <li className="p-3 text-xs text-ink-soft">Loading library…</li>}
        {snapshot.libraryStatus === "error" && <li className="p-3 text-xs text-maroon">library.json failed to load.</li>}
        {records.map((record, i) => (
          <li key={record.key} className="border-b border-ink/20 last:border-b-0">
            <button
              type="button"
              disabled={loading}
              onClick={record.load}
              aria-pressed={record.active}
              className={`flex w-full items-center gap-2 py-2 pl-2 short:py-1 pr-2.5 text-left transition-colors disabled:opacity-60 ${FOCUS} ${
                record.active ? "bg-maroon text-ivory" : "hover:bg-parchment/80 active:bg-putty-dark"
              }`}
            >
              <Sleeve colors={SLEEVES[i % SLEEVES.length]} out={record.active} spinning={record.active && isPlaying} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-serif text-[19px] leading-tight">{record.title}</span>
                <span className={`block truncate text-[10px] ${record.active ? "text-ivory/80" : "text-ink-soft"}`}>
                  {record.artist}
                </span>
              </span>
              {record.bpm && (
                <span className="shrink-0 text-right leading-none">
                  <span className="block text-sm font-medium tabular-nums">{record.bpm}</span>
                  <span className={`text-[9px] ${record.active ? "text-ivory/80" : "text-ink-soft"}`}>BPM</span>
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>

      <div className="px-2 pb-3">
        <button type="button" onClick={() => inputRef.current?.click()} className={`w-full px-3 py-2 short:py-1.5 ${KEY}`}>
          <span className="block text-xs font-semibold">Add MP3 or WAV</span>
          <span className="block text-[10px] text-ink-soft short:hidden">or drop files anywhere</span>
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".mp3,.wav,audio/mpeg,audio/wav"
        className="hidden"
        onChange={(e) => {
          crate.addFiles(Array.from(e.currentTarget.files ?? []));
          e.currentTarget.value = "";
        }}
      />
    </section>
  );
}

/** A record sleeve; the disc slides out when its track is on the deck, and spins while it plays. */
function Sleeve({ colors, out, spinning }: { colors: readonly [string, string]; out: boolean; spinning: boolean }) {
  const [sleeve, art] = colors;
  return (
    <span aria-hidden className="relative h-10 w-[58px] shrink-0">
      <span className={`absolute left-0.5 top-0.5 h-9 w-9 transition-transform duration-500 ${out ? "translate-x-[19px]" : "translate-x-[7px]"}`}>
        <svg viewBox="0 0 36 36" className={`h-full w-full ${spinning ? "animate-platter" : ""}`}>
          <circle cx="18" cy="18" r="17.5" fill="#1E1916" />
          <circle cx="18" cy="18" r="14" fill="none" stroke="#F4EFE6" strokeOpacity="0.22" strokeWidth="0.6" />
          <circle cx="18" cy="18" r="11" fill="none" stroke="#F4EFE6" strokeOpacity="0.22" strokeWidth="0.6" />
          <path d="M18 18L30 6A17 17 0 0 1 34 14Z" fill="#F4EFE6" fillOpacity="0.25" />
          <circle cx="18" cy="18" r="6" fill={art} />
          <circle cx="18" cy="18" r="1.2" fill="#1E1916" />
        </svg>
      </span>
      <svg viewBox="0 0 40 40" className="absolute left-0 top-0 h-10 w-10 rounded-[2px] shadow-[1px_1px_3px_rgba(30,18,12,0.55)]">
        <rect width="40" height="40" fill={sleeve} />
        <circle cx="40" cy="40" r="30" fill={art} fillOpacity="0.28" />
        <circle cx="40" cy="40" r="20" fill={art} fillOpacity="0.5" />
        <circle cx="40" cy="40" r="10" fill={art} />
        <path d="M4 6H22M4 9.5H15" stroke={art} strokeWidth="1.4" />
        <path d="M0.5 0V40" stroke="#fff" strokeOpacity="0.3" />
      </svg>
    </span>
  );
}
