"use client";

import { useEffect, useState } from "react";
import { useAudioEngine, useStudioSnapshot } from "@/hooks/useAudioEngine";
import { useFileDrop } from "@/hooks/useFileDrop";
import { useTrackCrate } from "@/hooks/useTrackCrate";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import type { DeckMode, MasterLayer, StudioSnapshot, StudioView } from "@/types/audio";
import { AnalogBackdrop } from "./AnalogBackdrop";
import { DrumLoopSelector } from "./DrumLoopSelector";
import { GesturePanel } from "./GesturePanel";
import { GrabToMasterButton } from "./GrabToMasterButton";
import { MasterTimeline } from "./MasterTimeline";
import { MasterTrackRack } from "./MasterTrackRack";
import { MasterTransport } from "./MasterTransport";
import { PitchControl } from "./PitchControl";
import { TrackLibrary } from "./TrackLibrary";
import { TransitionPads } from "./TransitionPads";
import { TransportControls } from "./TransportControls";
import { KEY } from "./ui";
import { VoiceCommandBar } from "./VoiceCommandBar";
import { Waveform } from "./Waveform";

/** Full-window studio: camera (or the turntable backdrop) at the back, hardware racks around the edges. */
export function StudioShell() {
  const { engine, loadError, grabCurrentSampleToMaster } = useAudioEngine();
  const snapshot = useStudioSnapshot(engine);
  const [cameraRunning, setCameraRunning] = useState(false);

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-putty text-ink">
      <AnalogBackdrop playing={snapshot ? snapshot.isPlaying || snapshot.master.isPlaying : false} covered={cameraRunning} />
      {engine && snapshot && (
        <Studio
          engine={engine}
          snapshot={snapshot}
          onGrab={grabCurrentSampleToMaster}
          onCameraRunningChange={setCameraRunning}
        />
      )}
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
  onGrab: () => MasterLayer | null;
  onCameraRunningChange: (running: boolean) => void;
}

/**
 * Every module is always on screen. From 1024 px up they sit around the perimeter: crate and Master
 * Track rack on the left, drum, transition
 * and pitch rack on the right, deck along the bottom, with the center open for hands.
 * On smaller screens the camera keeps the top of the window and the modules scroll below it.
 */
function Studio({ engine, snapshot, onGrab, onCameraRunningChange }: StudioProps) {
  // Space bar toggles the selected deck (ignored while typing in an input).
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

  const onMaster = snapshot.deckMode === "master";
  // Derived, not stored: the open rack, the bottom deck and the hand gestures can never disagree.
  const activeView: StudioView = onMaster ? "master" : "crate";
  const crate = useTrackCrate(engine, snapshot.track);
  const dragging = useFileDrop(crate.addFiles);

  return (
    <GesturePanel engine={engine} snapshot={snapshot} onGrab={onGrab} onCameraRunningChange={onCameraRunningChange}>
      {({ cameraPlate, cameraError, layerPreview }) => (
        <VoiceCommandBar engine={engine} snapshot={snapshot}>
          {({ micPlate, talkback }) => (
            <>
              <div className="absolute inset-x-0 bottom-0 top-[38dvh] z-10 flex animate-hud-in flex-col gap-2.5 overflow-y-auto p-2.5 lg:pointer-events-none lg:inset-0 lg:grid lg:grid-cols-[248px_minmax(0,1fr)_264px] lg:grid-rows-[minmax(0,1fr)_auto] lg:overflow-hidden lg:p-3 lg:*:pointer-events-auto">
                <aside aria-label="Left rack" className="order-3 flex min-h-0 shrink-0 flex-col gap-2.5 lg:order-none lg:col-start-1 lg:row-start-1">
                  <TrackLibrary engine={engine} snapshot={snapshot} crate={crate} expanded={activeView === "crate"} />
                  <MasterTrackRack engine={engine} snapshot={snapshot} expanded={activeView === "master"} />
                </aside>

                <aside aria-label="Right rack" className="order-2 flex min-h-0 shrink-0 flex-col gap-2.5 lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:none] lg:order-none lg:col-start-3 lg:row-start-1">
                  <DrumLoopSelector engine={engine} snapshot={snapshot} />
                  <TransitionPads engine={engine} snapshot={snapshot} />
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
                    {onMaster ? (
                      <MasterTransport engine={engine} snapshot={snapshot} />
                    ) : (
                      <TransportControls engine={engine} snapshot={snapshot} />
                    )}
                    <div className="grid gap-2.5 pb-1 sm:grid-cols-[minmax(0,1fr)_132px]">
                      {/* The waveform keeps its place (and its size) while the timeline covers it. */}
                      <div className="grid min-w-0 *:[grid-area:1/1]">
                        <div inert={onMaster} className={`min-w-0 ${onMaster ? "invisible" : ""}`}>
                          <Waveform engine={engine} snapshot={snapshot} />
                        </div>
                        {onMaster && <MasterTimeline engine={engine} snapshot={snapshot} gesturePreview={layerPreview} />}
                      </div>
                      <div className="flex flex-col gap-2">
                        <div role="group" aria-label="Deck" className="grid grid-cols-2 gap-1.5">
                          <DeckKey engine={engine} mode="source" lit={!onMaster} />
                          <DeckKey engine={engine} mode="master" lit={onMaster} />
                        </div>
                        <GrabToMasterButton snapshot={snapshot} onGrab={onGrab} />
                      </div>
                    </div>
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

const DECKS: Record<DeckMode, { label: string; title: string }> = {
  source: { label: "Source", title: "Audition the loaded track. Space bar and open palm control this deck." },
  master: { label: "Master", title: "Arrange and play your snippets. Space bar and hand gestures control this deck." },
};

/** Latching key that puts a deck on the bottom panel. */
function DeckKey({ engine, mode, lit }: { engine: AudioEngine; mode: DeckMode; lit: boolean }) {
  const { label, title } = DECKS[mode];
  return (
    <button
      type="button"
      aria-pressed={lit}
      data-latched={lit}
      onClick={() => engine.setDeckMode(mode)}
      title={title}
      className={`h-6 text-[10px] font-medium ${lit ? "keycap-oxblood" : ""} ${KEY}`}
    >
      {label}
    </button>
  );
}
