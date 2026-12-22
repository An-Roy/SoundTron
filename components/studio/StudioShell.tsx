"use client";

import { useEffect } from "react";
import { useAudioEngine, useStudioSnapshot } from "@/hooks/useAudioEngine";
import { AudioUnlockGate } from "./AudioUnlockGate";
import { DrumLoopSelector } from "./DrumLoopSelector";
import { GesturePanel } from "./GesturePanel";
import { PitchControl } from "./PitchControl";
import { TrackLibrary } from "./TrackLibrary";
import { TransportControls } from "./TransportControls";
import { VoiceCommandBar } from "./VoiceCommandBar";
import { Waveform } from "./Waveform";

/** Top-level client component for the studio. Phase 2 (AR) and Phase 3 (voice) panels mount here. */
export function StudioShell() {
  const { engine, unlockState, unlockError, unlock } = useAudioEngine();
  const snapshot = useStudioSnapshot(engine);

  // Space bar toggles playback (ignored while typing in an input).
  useEffect(() => {
    if (!engine) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.code !== "Space" || target?.closest("input, textarea, select, button, [role='button']")) return;
      e.preventDefault();
      engine.togglePlay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  if (!engine || !snapshot) {
    return <AudioUnlockGate state={unlockState} error={unlockError} onUnlock={unlock} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.3em] text-cyan-400">SoundTron · Mark 1</p>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            {snapshot.track ? snapshot.track.title : "No track loaded"}
          </h1>
          {snapshot.track && (
            <p className="text-sm text-zinc-500">
              {snapshot.track.artist}
              {snapshot.track.bpm ? ` · ${snapshot.track.bpm} BPM` : " · BPM unknown"}
            </p>
          )}
        </div>
        <p className="text-xs text-zinc-600">Space: play / pause · drag the GRAB window · drag its edges to resize</p>
      </header>

      {snapshot.error && (
        <div role="alert" className="flex items-start justify-between gap-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm text-rose-200">
          <span>{snapshot.error}</span>
          <button type="button" onClick={() => engine.clearError()} className="text-rose-300 hover:text-rose-100">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
        <aside>
          <TrackLibrary engine={engine} snapshot={snapshot} />
        </aside>
        <main className="flex min-w-0 flex-col gap-4">
          <VoiceCommandBar engine={engine} snapshot={snapshot} />
          <Waveform engine={engine} snapshot={snapshot} />
          <TransportControls engine={engine} snapshot={snapshot} />
          <div className="grid gap-4 md:grid-cols-2">
            <PitchControl engine={engine} snapshot={snapshot} />
            <DrumLoopSelector engine={engine} snapshot={snapshot} />
          </div>
          <GesturePanel engine={engine} snapshot={snapshot} />
        </main>
      </div>
    </div>
  );
}
