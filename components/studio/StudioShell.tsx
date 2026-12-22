"use client";

import { useEffect, useState } from "react";
import { useAudioEngine, useStudioSnapshot } from "@/hooks/useAudioEngine";
import { useFileDrop } from "@/hooks/useFileDrop";
import { useTrackCrate } from "@/hooks/useTrackCrate";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import type { StudioSnapshot } from "@/types/audio";
import { AnalogBackdrop } from "./AnalogBackdrop";
import { DrumLoopSelector } from "./DrumLoopSelector";
import { GesturePanel } from "./GesturePanel";
import { PitchControl } from "./PitchControl";
import { TrackLibrary } from "./TrackLibrary";
import { TransportControls } from "./TransportControls";
import { VoiceCommandBar } from "./VoiceCommandBar";
import { Waveform } from "./Waveform";

/** Full-window studio: camera (or the turntable backdrop) at the back, hardware racks around the edges. */
export function StudioShell() {
  const { engine, loadError } = useAudioEngine();
  const snapshot = useStudioSnapshot(engine);
  const [cameraRunning, setCameraRunning] = useState(false);

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-putty text-ink">
      <AnalogBackdrop playing={snapshot?.isPlaying ?? false} covered={cameraRunning} />
      {engine && snapshot && <Studio engine={engine} snapshot={snapshot} onCameraRunningChange={setCameraRunning} />}
      {loadError && (
        <p role="alert" className="faceplate absolute left-4 top-4 z-20 max-w-sm px-4 py-3 text-xs text-maroon">
          The audio engine could not load: {loadError}. Reload the page to try again.
        </p>
      )}
    </div>
  );
}

interface StudioProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  onCameraRunningChange: (running: boolean) => void;
}

/**
 * Every module is always on screen. From 1024 px up they sit around the perimeter: crate rack on the
 * left, drum and pitch rack on the right, deck along the bottom, with the center open for hands.
 * On smaller screens the camera keeps the top of the window and the modules scroll below it.
 */
function Studio({ engine, snapshot, onCameraRunningChange }: StudioProps) {
  // Space bar toggles playback (ignored while typing in an input).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.code !== "Space" || target?.closest("input, textarea, select, button, [role='button']")) return;
      e.preventDefault();
      engine.togglePlay();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine]);

  const crate = useTrackCrate(engine, snapshot.track);
  const dragging = useFileDrop(crate.addFiles);

  return (
    <GesturePanel engine={engine} snapshot={snapshot} onCameraRunningChange={onCameraRunningChange}>
      {({ cameraPlate, cameraError }) => (
        <VoiceCommandBar engine={engine} snapshot={snapshot}>
          {({ micPlate, talkback }) => (
            <>
              <div className="absolute inset-x-0 bottom-0 top-[38dvh] z-10 flex animate-hud-in flex-col gap-2.5 overflow-y-auto p-2.5 lg:pointer-events-none lg:inset-0 lg:grid lg:grid-cols-[248px_minmax(0,1fr)_264px] lg:grid-rows-[minmax(0,1fr)_auto] lg:overflow-hidden lg:p-3 lg:*:pointer-events-auto">
                <aside aria-label="Left rack" className="order-3 flex min-h-0 shrink-0 flex-col gap-2.5 lg:order-none lg:col-start-1 lg:row-start-1">
                  <TrackLibrary engine={engine} snapshot={snapshot} crate={crate} />
                </aside>

                <aside aria-label="Right rack" className="order-2 flex min-h-0 shrink-0 flex-col gap-2.5 lg:order-none lg:col-start-3 lg:row-start-1">
                  <DrumLoopSelector engine={engine} snapshot={snapshot} />
                  <PitchControl engine={engine} snapshot={snapshot} />
                </aside>

                <section
                  aria-label="Deck"
                  className="faceplate faceplate-metal order-1 grid shrink-0 gap-3 p-3 lg:order-none lg:col-span-3 lg:row-start-2 lg:grid-cols-[272px_minmax(0,1fr)]"
                >
                  <div className="flex flex-col gap-2.5 lg:border-r lg:border-ink/30 lg:pr-3 lg:shadow-[1px_0_0_rgba(255,253,248,0.8)]">
                    <div className="grid grid-cols-2 gap-2">
                      {cameraPlate}
                      {micPlate}
                    </div>
                    {talkback}
                  </div>
                  <div className="flex min-w-0 flex-col justify-between gap-2.5">
                    <TransportControls engine={engine} snapshot={snapshot} />
                    <Waveform engine={engine} snapshot={snapshot} />
                  </div>
                </section>
              </div>

              {(cameraError || snapshot.error) && (
                <div className="pointer-events-none absolute inset-x-0 top-16 z-20 flex flex-col items-center gap-2 px-3">
                  {cameraError && (
                    <p role="alert" className="faceplate pointer-events-auto max-w-sm px-3.5 py-2.5 text-xs text-maroon">
                      {cameraError}
                    </p>
                  )}
                  {snapshot.error && (
                    <div role="alert" className="faceplate pointer-events-auto flex max-w-sm items-start gap-3 px-3.5 py-2.5 text-xs text-maroon">
                      <span className="min-w-0 break-words">{snapshot.error}</span>
                      <button type="button" onClick={() => engine.clearError()} className="shrink-0 underline underline-offset-2">
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
              )}

              {dragging && (
                <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-lg border-2 border-dashed border-maroon bg-parchment/80 font-serif text-4xl italic text-maroon">
                  Drop your records in the crate
                </div>
              )}
            </>
          )}
        </VoiceCommandBar>
      )}
    </GesturePanel>
  );
}
