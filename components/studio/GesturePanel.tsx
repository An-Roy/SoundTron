"use client";

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useHandGestures, type GestureHandlers } from "@/hooks/useHandGestures";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { clamp, formatTime } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";
import type { GestureEvent, GestureLabel } from "@/types/gesture";
import { KEY, LABEL } from "./ui";

interface GestureSlots {
  /** OPTICS / CAM hardware plate: turns the camera on and off. */
  cameraPlate: ReactNode;
  /** Engraved legend of the four gestures. */
  gestureGuide: ReactNode;
  cameraError: string | null;
}

interface GesturePanelProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  /** Lays out the HUD on top of the camera, placing the camera controls where it wants them. */
  children: (slots: GestureSlots) => ReactNode;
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

/** Labels that count as an active gesture; NO HAND and IDLE show no pill. */
const ACTIVE_LABELS: ReadonlySet<GestureLabel> = new Set([
  "PINCH DRAG",
  "RESIZE WINDOW",
  "FLICK NEXT",
  "FLICK PREV",
  "PALM HOLD",
  "PALM",
]);

/** What the status pill says for each gesture. */
function pillText(label: GestureLabel, snapshot: StudioSnapshot): string {
  const { startSec, endSec } = snapshot.region;
  if ((label === "PINCH DRAG" || label === "RESIZE WINDOW") && !snapshot.track) return "Load a track first";
  switch (label) {
    case "PINCH DRAG":
      return `Moving loop  ${formatTime(startSec)}–${formatTime(endSec)}`;
    case "RESIZE WINDOW":
      return `Loop length  ${(endSec - startSec).toFixed(1)} s`;
    case "FLICK NEXT":
    case "FLICK PREV":
      return `${label === "FLICK NEXT" ? "Next" : "Previous"} drums${snapshot.drumLoop ? `  ${snapshot.drumLoop.name}` : ""}`;
    case "PALM HOLD":
      return "Hold still";
    case "PALM":
      return snapshot.isPlaying ? "Playing" : "Paused";
    default:
      return "";
  }
}

const GESTURE_GUIDE: ReadonlyArray<[gesture: string, effect: string]> = [
  ["Pinch, drag", "move loop"],
  ["Pinch both", "loop length"],
  ["Flick wrist", "next drums"],
  ["Open palm", "play, pause"],
];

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
 * AR gesture control: the mirrored webcam and hand skeleton fill the window behind the HUD
 * (which is passed as `children`), with a small status pill at the top while a gesture is active.
 *
 *  - A) One hand pinching, moved horizontally → drags the grab window.
 *  - B) Quick wrist flick left / right → previous / next tempo-compatible drum loop.
 *  - C) Both hands pinching, spread / squeeze → lengthens / shortens the grab window (4–45 s).
 *  - D) One open palm held still ~400 ms → toggles play / pause (latched until the palm drops).
 */
export function GesturePanel({ engine, snapshot, children }: GesturePanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** Holds the last camera frame while the stage fades out after the camera stops. */
  const freezeRef = useRef<HTMLCanvasElement | null>(null);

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
  const running = status === "running";

  const clearFreeze = useCallback(() => {
    const canvas = freezeRef.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, []);

  // A new camera session must not start underneath the previous session's last frame.
  useEffect(() => {
    if (running) clearFreeze();
  }, [running, clearFreeze]);

  /** Stopping blanks the <video> at once, so keep its last frame for the fade to the backdrop. */
  const stopWithFade = () => {
    const video = videoRef.current;
    const freeze = freezeRef.current;
    if (running && video && freeze && video.videoWidth > 0) {
      freeze.width = video.videoWidth;
      freeze.height = video.videoHeight;
      freeze.getContext("2d")?.drawImage(video, 0, 0);
    }
    stop();
  };

  const cameraPlate = (
    <button
      type="button"
      aria-pressed={active}
      aria-label={active ? "Turn the camera off" : "Turn the camera on"}
      onClick={active ? stopWithFade : start}
      title={active ? "Turn the camera off" : "Turn the camera on. Video stays on this device."}
      data-latched={active}
      className={`flex min-w-0 flex-col gap-1 p-1.5 text-left ${KEY}`}
    >
      <span className="flex w-full items-center justify-between px-0.5">
        <span className={LABEL}>Optics</span>
        <span aria-hidden className={`lamp ${running ? "lamp-on" : status === "starting" ? "lamp-on animate-pulse" : ""}`} />
      </span>
      <span
        className={`sign w-full px-1 py-1 text-center text-[13px] font-semibold tracking-[0.08em] ${
          running ? "sign-lit" : status === "starting" ? "sign-ready" : ""
        }`}
      >
        {running ? "CAM LIVE" : status === "starting" ? "WARMING UP" : "CAM OFF"}
      </span>
    </button>
  );

  const gestureGuide = (
    <section aria-label="Hand signals" className="faceplate faceplate-metal shrink-0 px-3 py-2 short:py-1.5">
      <div className="flex items-baseline justify-between short:hidden">
        <h2 className="font-serif text-lg leading-none">Hand signals</h2>
        {delegate && <span className="text-[9px] text-ink-soft">{delegate === "GPU" ? "WebGL" : "CPU"} tracking</span>}
      </div>
      <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[10px] leading-tight short:mt-0 short:*:first:border-t-0 short:*:nth-2:border-t-0">
        {GESTURE_GUIDE.map(([gesture, effect]) => (
          <div key={gesture} className="border-t border-ink/25 pt-1">
            <dt className="font-semibold">{gesture}</dt>
            <dd className="text-ink-soft">{effect}</dd>
          </div>
        ))}
      </dl>
    </section>
  );

  return (
    <>
      {/* Camera stage. Always mounted (the hook needs the elements); fades over the analog backdrop. */}
      <div
        aria-hidden
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && !running) clearFreeze();
        }}
        className={`pointer-events-none absolute inset-0 z-0 transition-opacity duration-700 ease-out ${running ? "opacity-100" : "opacity-0"}`}
      >
        {/* Every layer shares one mirror transform and object-fit, so landmarks line up with the image. */}
        <video
          ref={videoRef}
          muted
          playsInline
          className="absolute inset-0 h-full w-full -scale-x-100 object-cover saturate-[.9] sepia-[.14]"
        />
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full -scale-x-100 object-cover" />
        <canvas ref={freezeRef} className="absolute inset-0 h-full w-full -scale-x-100 object-cover saturate-[.9] sepia-[.14]" />
      </div>

      {children({ cameraPlate, gestureGuide, cameraError: status === "error" ? error : null })}

      <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 top-4 z-20 flex justify-center">
        {running && ACTIVE_LABELS.has(label) && (
          <span className="lcd relative flex animate-pill-in items-center gap-2.5 overflow-hidden whitespace-pre px-3 py-1.5 text-xs">
            <span aria-hidden className="lamp lamp-on" />
            {pillText(label, snapshot)}
            {label === "PALM HOLD" && (
              <span
                aria-hidden
                className="absolute bottom-0 left-0 h-[3px] bg-maroon-light transition-[width] duration-75"
                style={{ width: `${Math.round(palmProgress * 100)}%` }}
              />
            )}
          </span>
        )}
      </div>
    </>
  );
}
