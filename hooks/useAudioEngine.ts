"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AudioEngine, type ToneModule } from "@/lib/audio/audio-engine";
import type { StudioSnapshot } from "@/types/audio";

export type UnlockState = "preparing" | "locked" | "unlocking" | "unlocked" | "error";

interface UseAudioEngineResult {
  engine: AudioEngine | null;
  unlockState: UnlockState;
  unlockError: string | null;
  /** Call from a click handler. Resumes the AudioContext (autoplay policy) and creates the engine. */
  unlock: () => void;
}

/**
 * Owns the AudioEngine lifecycle.
 * - Tone.js is imported lazily on the client (it must never run during SSR).
 * - `unlock()` calls `Tone.start()` synchronously inside the user's click so every browser,
 *   Safari included, treats it as a user-activated resume of the AudioContext.
 * - The engine is disposed on unmount.
 */
export function useAudioEngine(): UseAudioEngineResult {
  const toneRef = useRef<ToneModule | null>(null);
  const [engine, setEngine] = useState<AudioEngine | null>(null);
  const [unlockState, setUnlockState] = useState<UnlockState>("preparing");
  const [unlockError, setUnlockError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    import("tone")
      .then((tone) => {
        if (cancelled) return;
        toneRef.current = tone;
        setUnlockState("locked");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setUnlockError(err instanceof Error ? err.message : "Could not load the audio library");
        setUnlockState("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unlock = useCallback(() => {
    const tone = toneRef.current;
    if (!tone) return;
    setUnlockState("unlocking");
    // Must be invoked synchronously within the click handler.
    tone
      .start()
      .then(() => {
        const next = new AudioEngine(tone);
        setEngine(next);
        setUnlockState("unlocked");
        void next.loadLibrary();
      })
      .catch((err: unknown) => {
        setUnlockError(err instanceof Error ? err.message : "The browser blocked audio playback");
        setUnlockState("error");
      });
  }, []);

  useEffect(() => {
    if (!engine) return;
    return () => engine.dispose();
  }, [engine]);

  return { engine, unlockState, unlockError, unlock };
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
