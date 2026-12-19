"use client";

import { useCallback, useMemo, useRef } from "react";
import { useHandGestures, type GestureHandlers } from "@/hooks/useHandGestures";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { clamp, formatTime } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";
import type { GestureEvent, GestureLabel } from "@/types/gesture";

interface GesturePanelProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/**
 * Seconds of track the grab window moves per full width of the camera frame.
 * Scaled by track length so roughly 80% of the frame width spans the whole track.
 */
const PINCH_TRACK_SPAN = 1.25;
/** Region moves are committed at most this often (each move re-cues playback from the region start). */
const PINCH_COMMIT_INTERVAL_MS = 90;
const PINCH_MIN_COMMIT_SEC = 0.02;

/** Two-hand resize limits for the grab window length, in seconds. */
export const RESIZE_MIN_SEC = 4;
export const RESIZE_MAX_SEC = 45;
/** Resize commits are throttled like drags; smaller length changes are skipped. */
const RESIZE_COMMIT_INTERVAL_MS = 60;
/** Resize resolution: the window length moves in 0.1 s steps. */
const RESIZE_STEP_SEC = 0.1;

const FLICK_STYLE = "border-fuchsia-400 bg-fuchsia-500/25 text-fuchsia-100 shadow-[0_0_18px_rgba(232,121,249,0.55)]";
const BADGE_STYLES: Record<GestureLabel, string> = {
  "NO HAND": "border-zinc-600 bg-zinc-900/80 text-zinc-400",
  IDLE: "border-cyan-400/60 bg-zinc-950/80 text-cyan-200",
  "PINCH DRAG": "border-pink-400 bg-pink-500/25 text-pink-100 shadow-[0_0_18px_rgba(244,114,182,0.55)]",
  "RESIZE WINDOW": "border-amber-300 bg-amber-400/20 text-amber-100 shadow-[0_0_18px_rgba(252,211,77,0.5)]",
  "FLICK NEXT": FLICK_STYLE,
  "FLICK PREV": FLICK_STYLE,
  "PALM HOLD": "border-emerald-300/60 bg-zinc-950/80 text-emerald-200",
  PALM: "border-emerald-300 bg-emerald-400/20 text-emerald-100 shadow-[0_0_18px_rgba(110,231,183,0.5)]",
};

interface ResizeSession {
  baseLengthSec: number;
  centerSec: number;
  /** Length most recently sent to the engine. */
  committedSec: number;
  /** Latest requested length, flushed on the next commit / at the end. */
  targetSec: number;
  lastCommitMs: number;
}

/** Clamps a requested window length to [RESIZE_MIN_SEC, RESIZE_MAX_SEC] and rounds it to 0.1 s. */
function quantizeLength(lengthSec: number): number {
  const steps = Math.round(clamp(lengthSec, RESIZE_MIN_SEC, RESIZE_MAX_SEC) / RESIZE_STEP_SEC);
  return Number((steps * RESIZE_STEP_SEC).toFixed(1));
}

/**
 * AR gesture control: a toggle in the page plus a fixed, mirrored picture-in-picture
 * webcam preview (bottom-right) with the hand skeleton and a HUD badge.
 *
 *  - A) One hand pinching, moved horizontally → drags the grab window.
 *  - B) Quick wrist flick left / right → previous / next tempo-compatible drum loop.
 *  - C) Both hands pinching, spread / squeeze → lengthens / shortens the grab window (4–45 s).
 *  - D) One open palm held still ~400 ms → toggles play / pause (latched until the palm drops).
 */
export function GesturePanel({ engine, snapshot }: GesturePanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Pinch-drag accumulator, kept in refs so the per-frame path never re-renders React.
  const pendingSecRef = useRef(0);
  const lastCommitRef = useRef(0);
  const resizeRef = useRef<ResizeSession | null>(null);

  const commitResize = useCallback(
    (force: boolean) => {
      const r = resizeRef.current;
      if (!r) return;
      const now = performance.now();
      if (!force && now - r.lastCommitMs < RESIZE_COMMIT_INTERVAL_MS) return;
      // Only re-cue the engine when the 0.1 s step actually changes.
      if (Math.abs(r.targetSec - r.committedSec) < RESIZE_STEP_SEC / 2) return;
      r.lastCommitMs = now;
      r.committedSec = r.targetSec;
      engine.setRegion(r.centerSec - r.targetSec / 2, r.centerSec + r.targetSec / 2);
    },
    [engine],
  );

  const flushPinch = useCallback(() => {
    const pending = pendingSecRef.current;
    pendingSecRef.current = 0;
    lastCommitRef.current = performance.now();
    if (Math.abs(pending) >= 1e-3) engine.nudgeRegion(pending);
  }, [engine]);

  const onEvent = useCallback(
    (event: GestureEvent) => {
      switch (event.type) {
        case "pinch-start":
          pendingSecRef.current = 0;
          lastCommitRef.current = performance.now();
          break;
        case "pinch-move": {
          const duration = engine.getSnapshot().track?.durationSec ?? 0;
          if (duration <= 0) return;
          pendingSecRef.current += event.deltaX * duration * PINCH_TRACK_SPAN;
          const now = performance.now();
          if (
            now - lastCommitRef.current >= PINCH_COMMIT_INTERVAL_MS &&
            Math.abs(pendingSecRef.current) >= PINCH_MIN_COMMIT_SEC
          ) {
            flushPinch();
          }
          break;
        }
        case "pinch-end":
          flushPinch();
          break;
        case "resize-start": {
          const snap = engine.getSnapshot();
          if (!snap.track) return;
          // 0.1 s resolution is finer than whole bars, so bar snapping is switched off
          // (visible in the "Snap loop to bars" checkbox; re-tick it to snap again).
          if (snap.snapToBars) engine.setSnapToBars(false);
          const length = snap.region.endSec - snap.region.startSec;
          resizeRef.current = {
            baseLengthSec: length,
            centerSec: (snap.region.startSec + snap.region.endSec) / 2,
            committedSec: length,
            targetSec: length,
            lastCommitMs: performance.now(),
          };
          break;
        }
        case "resize-move": {
          const r = resizeRef.current;
          if (!r || !Number.isFinite(event.scale)) return;
          r.targetSec = quantizeLength(r.baseLengthSec * event.scale);
          commitResize(false);
          break;
        }
        case "resize-end":
          commitResize(true);
          resizeRef.current = null;
          break;
        case "flick":
          void engine.cycleDrumLoop(event.direction);
          break;
        case "palm-toggle":
          engine.togglePlay();
          break;
      }
    },
    [engine, flushPinch, commitResize],
  );

  const handlers = useMemo<GestureHandlers>(() => ({ onEvent }), [onEvent]);
  const { status, error, label, palmProgress, delegate, start, stop } = useHandGestures(videoRef, canvasRef, handlers);

  const active = status === "starting" || status === "running";
  const hasTrack = snapshot.track !== null;
  const regionLength = snapshot.region.endSec - snapshot.region.startSec;
  const badgeText =
    status === "starting"
      ? "LOADING"
      : label === "RESIZE WINDOW"
        ? `RESIZE WINDOW (${regionLength.toFixed(1)}s)`
        : label === "PALM"
          ? `PALM — ${snapshot.isPlaying ? "PLAYING" : "PAUSED"}`
          : label;

  return (
    <>
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-widest text-zinc-500">AR gestures</h2>
          <p className="mt-1 text-xs text-zinc-500">
            {status === "error" && error ? (
              <span className="text-rose-300">{error}</span>
            ) : status === "running" ? (
              <>
                <span className="text-pink-300">Pinch + drag</span> moves the grab window ·{" "}
                <span className="text-amber-200">pinch with both hands</span> and spread / squeeze to resize it ·{" "}
                <span className="text-fuchsia-300">flick your wrist</span> left / right to change the drum loop ·{" "}
                <span className="text-emerald-200">hold up an open palm</span> to play / pause
              </>
            ) : status === "starting" ? (
              "Starting camera and loading the hand model…"
            ) : (
              "Control the studio with your hand. Video stays on this device."
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={active ? stop : start}
          aria-pressed={active}
          className={`h-10 shrink-0 rounded-full px-5 text-sm font-semibold transition ${
            active
              ? "border border-pink-400/60 text-pink-200 hover:bg-pink-500/10"
              : "bg-pink-400 text-zinc-950 hover:bg-pink-300"
          }`}
        >
          {active ? "Stop camera" : status === "error" ? "Retry camera" : "Enable AR camera"}
        </button>
      </section>

      {/* Picture-in-picture preview. Always mounted (the hook needs the elements); hidden when off. */}
      <div
        className={`fixed bottom-4 right-4 z-40 w-64 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950 shadow-2xl shadow-black/60 sm:w-80 ${
          active ? "" : "hidden"
        }`}
        aria-hidden={!active}
      >
        <div className="relative aspect-[4/3] w-full">
          {/* Video + canvas share one mirror transform so landmarks line up with the image. */}
          <video
            ref={videoRef}
            muted
            playsInline
            className="absolute inset-0 h-full w-full -scale-x-100 object-cover opacity-80"
          />
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full -scale-x-100 object-cover" />

          <div className="pointer-events-none absolute left-2 top-2 flex flex-col items-start gap-1">
            <span
              role="status"
              aria-live="polite"
              className={`rounded-md border px-2.5 py-1 font-mono text-sm font-bold tracking-[0.2em] transition-colors ${BADGE_STYLES[label]}`}
            >
              {badgeText}
            </span>
            {label === "PALM HOLD" && (
              <span className="h-1 w-24 overflow-hidden rounded-full bg-zinc-800" aria-hidden>
                <span
                  className="block h-full rounded-full bg-emerald-300 transition-[width] duration-75"
                  style={{ width: `${Math.round(palmProgress * 100)}%` }}
                />
              </span>
            )}
            {(label === "PINCH DRAG" || label === "RESIZE WINDOW") && hasTrack && (
              <span className="rounded bg-zinc-950/80 px-1.5 py-0.5 font-mono text-[11px] text-pink-200">
                GRAB {formatTime(snapshot.region.startSec)}–{formatTime(snapshot.region.endSec)}
              </span>
            )}
            {(label === "FLICK NEXT" || label === "FLICK PREV") && snapshot.drumLoop && (
              <span className="rounded bg-zinc-950/80 px-1.5 py-0.5 font-mono text-[11px] text-fuchsia-200">
                {snapshot.drumLoop.name}
              </span>
            )}
          </div>

          {status === "starting" && (
            <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/70 text-xs text-zinc-300">
              Loading hand model…
            </div>
          )}
          {status === "running" && !hasTrack && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-zinc-950/80 px-2 py-1 text-center text-[11px] text-zinc-400">
              Load a track to pinch-drag its grab window
            </div>
          )}
          {delegate && (
            <span className="pointer-events-none absolute bottom-1 right-1.5 font-mono text-[9px] text-zinc-500">
              {delegate === "GPU" ? "WebGL" : "CPU"}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
