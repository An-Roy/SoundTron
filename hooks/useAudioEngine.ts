"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AudioEngine, type ToneModule } from "@/lib/audio/audio-engine";
import type { MasterLayer, StudioSnapshot } from "@/types/audio";

interface UseAudioEngineResult {
  /** Null for the moment it takes to load Tone.js. */
  engine: AudioEngine | null;
  /** Set only when the audio library itself could not be loaded. */
  loadError: string | null;
  /**
   * Snaps the current grab window and pitch onto the Master Track. Takes no arguments and never
   * changes identity while the engine lives, so a gesture handler can call it directly.
   * Returns the new layer, or null when there was nothing to grab.
   */
  grabCurrentSampleToMaster: () => MasterLayer | null;
}

/** Between them these cover mouse, touch (where only the release counts as a gesture) and keyboard. */
const UNLOCK_EVENTS = ["pointerdown", "pointerup", "click", "keydown"] as const;

/**
 * Owns the AudioEngine lifecycle.
 * - Tone.js is imported lazily on the client (it must never run during SSR), and the engine is
 *   created straight away so the studio is live on load. Its AudioContext starts suspended.
 * - Autoplay policy: `Tone.start()` runs synchronously inside the user's first gesture anywhere in the
 *   window. The listeners are in the capture phase, so the context is resuming before the clicked
 *   button's own handler runs. They stay attached because a browser may suspend the context again
 *   (device change, iOS interruption); while it is running they do nothing.
 * - The engine and listeners are released on unmount.
 */
export function useAudioEngine(): UseAudioEngineResult {
  const [engine, setEngine] = useState<AudioEngine | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let tone: ToneModule | null = null;
    let created: AudioEngine | null = null;

    const unlock = () => {
      if (!tone || tone.getContext().state === "running") return;
      // Not activated yet (e.g. a touch still in progress): the next event tries again.
      tone.start().catch(() => {});
    };
    for (const type of UNLOCK_EVENTS) window.addEventListener(type, unlock, { capture: true });

    import("tone")
      .then((mod) => {
        if (cancelled) return;
        tone = mod;
        created = new AudioEngine(mod);
        setEngine(created);
        void created.loadLibrary();
        // The user already clicked while Tone.js was loading.
        if (navigator.userActivation?.hasBeenActive) unlock();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Could not load the audio library");
      });

    return () => {
      cancelled = true;
      for (const type of UNLOCK_EVENTS) window.removeEventListener(type, unlock, { capture: true });
      created?.dispose();
      setEngine(null);
    };
  }, []);

  const grabCurrentSampleToMaster = useCallback(() => engine?.grabCurrentSampleToMaster() ?? null, [engine]);

  return { engine, loadError, grabCurrentSampleToMaster };
}

const noopSubscribe = () => () => {};
const getNull = () => null;

/** Subscribes a component to engine state. Returns null until the engine exists. */
export function useStudioSnapshot(engine: AudioEngine | null): StudioSnapshot | null {
  return useSyncExternalStore(
    engine ? engine.subscribe : noopSubscribe,
    engine ? engine.getSnapshot : getNull,
    getNull,
  );
}
