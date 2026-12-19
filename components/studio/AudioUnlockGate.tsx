"use client";

import type { UnlockState } from "@/hooks/useAudioEngine";

interface AudioUnlockGateProps {
  state: UnlockState;
  error: string | null;
  onUnlock: () => void;
}

/** Full-screen gate: browsers only allow an AudioContext to start after an explicit user gesture. */
export function AudioUnlockGate({ state, error, onUnlock }: AudioUnlockGateProps) {
  const busy = state === "preparing" || state === "unlocking";
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 px-6 text-center">
      <div className="space-y-2">
        <p className="font-mono text-xs uppercase tracking-[0.3em] text-cyan-400">SoundTron · Mark 1</p>
        <h1 className="text-4xl font-semibold tracking-tight text-zinc-50 sm:text-5xl">AR + Voice sampling studio</h1>
        <p className="mx-auto max-w-md text-zinc-400">
          Your browser needs one click before it can play sound. Nothing is uploaded; everything runs locally.
        </p>
      </div>
      <button
        type="button"
        onClick={onUnlock}
        disabled={busy}
        className="rounded-full bg-cyan-400 px-8 py-3 text-base font-semibold text-zinc-950 shadow-[0_0_40px_rgba(34,211,238,0.35)] transition hover:bg-cyan-300 disabled:cursor-wait disabled:opacity-60"
      >
        {state === "preparing" ? "Loading audio engine…" : state === "unlocking" ? "Starting…" : "Enter the studio"}
      </button>
      {state === "error" && error && (
        <p role="alert" className="max-w-md text-sm text-rose-400">
          {error}
        </p>
      )}
    </div>
  );
}
