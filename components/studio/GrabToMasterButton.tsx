"use client";

import type { MasterLayer, StudioSnapshot } from "@/types/audio";
import { KEY } from "./ui";

interface GrabToMasterButtonProps {
  snapshot: StudioSnapshot;
  onGrab: () => MasterLayer | null;
}

/**
 * Snaps the grab window onto the Master Track. The confirmation is driven by the engine's grab
 * counter rather than the click, so it also lights up when something else triggers the grab.
 */
export function GrabToMasterButton({ snapshot, onGrab }: GrabToMasterButtonProps) {
  const { grabCount, layers } = snapshot.master;
  const disabled = !snapshot.track || snapshot.trackStatus === "loading";

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onGrab()}
      title="Add the source deck's grab window, at the current pitch, to the end of the Master Track"
      className={`keycap-oxblood relative flex min-h-11 flex-1 flex-col items-center justify-center gap-1 overflow-hidden px-2 ${KEY}`}
    >
      <svg viewBox="0 0 24 20" aria-hidden className="h-4 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M12 1v8M8.5 6L12 9.5 15.5 6" />
        <path d="M2 11l10 4 10-4M2 15l10 4 10-4" />
      </svg>
      <span className="text-[11px] font-semibold leading-tight tracking-[0.06em]">GRAB TO MASTER</span>
      {grabCount > 0 && (
        // A new key restarts the flash on every grab.
        <span
          key={grabCount}
          aria-hidden
          className="sign-lit pointer-events-none absolute inset-0 flex animate-grab-flash items-center justify-center text-[13px] font-semibold tracking-[0.08em] opacity-0"
        >
          GRABBED
        </span>
      )}
      <span role="status" className="sr-only">
        {grabCount > 0 && layers.length > 0 ? `Master Track has ${layers.length} ${layers.length === 1 ? "layer" : "layers"}` : ""}
      </span>
    </button>
  );
}
