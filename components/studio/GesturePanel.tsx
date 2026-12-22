"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useHandGestures, type GestureHandlers } from "@/hooks/useHandGestures";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { CLIP_MAX_SEC, CLIP_MIN_SEC } from "@/lib/audio/master-track";
import { clamp, formatTime } from "@/lib/audio/time";
import { snapOffset, timelineBeatSec, timelineViewSec, type LayerPreview } from "@/lib/audio/timeline";
import type { MasterLayer, StudioSnapshot } from "@/types/audio";
import type { GestureEvent, GestureLabel } from "@/types/gesture";
import { KEY, LABEL } from "./ui";

interface GestureSlots {
  /** OPTICS / CAM hardware plate: turns the camera on and off. */
  cameraPlate: ReactNode;
  cameraError: string | null;
  /** Master deck: the active layer while a hand moves or resizes it. */
  layerPreview: LayerPreview | null;
}

interface GesturePanelProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  /** Commits the grab window to the Master Track. Must be stable between renders. */
  onGrab: () => MasterLayer | null;
  /** Told whether the live camera covers the backdrop. Must be stable between renders. */
  onCameraRunningChange: (running: boolean) => void;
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

/** Master deck: the active layer crosses the whole timeline in 80% of the camera frame, like the grab window. */
const LAYER_TIMELINE_SPAN = 1.25;
/** Layer edges stick to other edges within this fraction of the timeline. */
const LAYER_MAGNET = 0.015;
/** Hand movement (fraction of the timeline) and hand spread (change of scale) ignored before a layer starts to follow. */
const LAYER_MOVE_DEADZONE = 0.012;
const LAYER_SCALE_DEADZONE = 0.05;

/** Labels with nothing to show: no pill. */
const QUIET_LABELS: ReadonlySet<GestureLabel> = new Set(["NO HAND", "IDLE"]);
/** Labels of a pose being held, which fill the pill's progress bar. */
const HOLD_LABELS: ReadonlySet<GestureLabel> = new Set(["PALM HOLD", "FIST HOLD"]);

const NO_TRACK = "Load a track first";
const NO_LAYERS = "No layers on the Master Track yet";

/** What the status pill says for each gesture. `fistResult` is what the last closed fist did, if it worked. */
function pillText(
  label: GestureLabel,
  snapshot: StudioSnapshot,
  fistResult: string | null,
  layerPreview: LayerPreview | null,
): string {
  if (label === "PALM HOLD") return "Hold still";
  if (label === "FIST" && fistResult) return fistResult;

  if (snapshot.deckMode === "master") {
    const { layers, selectedLayerId, isPlaying } = snapshot.master;
    if (label === "PALM") return isPlaying ? "Master playing" : "Master paused";
    const index = layers.findIndex((l) => l.id === selectedLayerId);
    if (index === -1) return NO_LAYERS;
    const { trackTitle, timelineStartSec, clipSec } = layers[index];
    switch (label) {
      case "PINCH DRAG":
        return `MOVE LAYER  ${trackTitle}  at ${formatTime(layerPreview?.startSec ?? timelineStartSec, true)}`;
      case "RESIZE WINDOW":
        return `RESIZE LAYER  ${trackTitle}  ${(layerPreview?.clipSec ?? clipSec).toFixed(1)} s`;
      case "POINT PREV":
      case "POINT NEXT":
        return `${label === "POINT NEXT" ? "NEXT" : "PREV"} LAYER  ${index + 1}/${layers.length} ${trackTitle}`;
      case "FIST HOLD":
        return `HOLD TO DELETE...  ${trackTitle}`;
      default:
        return "";
    }
  }

  const { startSec, endSec } = snapshot.region;
  const { track, drumLoop, drumStatus } = snapshot;
  switch (label) {
    case "PINCH DRAG":
      return track ? `Moving loop  ${formatTime(startSec)}–${formatTime(endSec)}` : NO_TRACK;
    case "RESIZE WINDOW":
      return track ? `Loop length  ${(endSec - startSec).toFixed(1)} s` : NO_TRACK;
    case "POINT PREV":
    case "POINT NEXT":
      return `${label} DRUM${drumLoop && drumStatus !== "loading" ? `  ${drumLoop.name}` : ""}`;
    case "FIST HOLD":
      return track ? "HOLD TO GRAB..." : NO_TRACK;
    case "FIST":
      return "Nothing to grab yet";
    case "PALM":
      return snapshot.isPlaying ? "Playing" : "Paused";
    default:
      return "";
  }
}

interface ResizeSession {
  baseLengthSec: number;
  centerSec: number;
  /** Length most recently sent to the engine. */
  committedSec: number;
  /** Latest requested length, flushed on the next commit / at the end. */
  targetSec: number;
  lastCommitMs: number;
}

/** Master deck: a layer following the hands. Previewed on the timeline and committed once, on release. */
interface LayerEdit {
  kind: "move" | "resize";
  /** The layer as it was when the gesture began. */
  layer: MasterLayer;
  /** Hand travel so far, in timeline seconds (move only). */
  travelSec: number;
  /** Null until the hands leave the dead zone. */
  preview: LayerPreview | null;
}

/** Where the layer goes for the current hand position, snapped like a mouse drag. */
function previewLayerEdit({ kind, layer }: LayerEdit, targetSec: number, snapshot: StudioSnapshot): LayerPreview {
  const { layers, durationSec } = snapshot.master;
  const beatSec = timelineBeatSec(snapshot);
  // The pin is no magnet here: while playing it would tug at the layer as it passes.
  const options = { reachSec: LAYER_MAGNET * timelineViewSec(durationSec), beatSec, pinSec: null };
  const settle = (value: number, edges: number[]) => {
    const offset = snapOffset(layers, layer.id, edges, options);
    return offset === 0 && beatSec === null ? Math.round(value * 10) / 10 : value + offset;
  };
  const startSec = layer.timelineStartSec;
  if (kind === "move") {
    const start = Math.max(0, targetSec);
    return { id: layer.id, startSec: Math.max(0, settle(start, [start, start + layer.clipSec])), clipSec: layer.clipSec };
  }
  const end = startSec + clamp(targetSec, CLIP_MIN_SEC, CLIP_MAX_SEC);
  return { id: layer.id, startSec, clipSec: clamp(settle(end, [end]) - startSec, CLIP_MIN_SEC, CLIP_MAX_SEC) };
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
 *  - B) Index finger pointing left / right → previous / next tempo-compatible drum loop.
 *  - C) Both hands pinching, spread / squeeze → lengthens / shortens the grab window (4–45 s).
 *  - D) One open palm held still ~400 ms → toggles play / pause (latched until the palm drops).
 *  - E) Closed fist, palm side to the camera, held still ~500 ms → grabs the current sample onto
 *       the Master Track (latched until the hand opens).
 *
 * On the Master deck A, B, C and E work on the active layer instead: A moves it along the timeline, B
 * picks the previous / next layer, C changes its length from its right edge, E deletes it.
 */
export function GesturePanel({ engine, snapshot, onGrab, onCameraRunningChange, children }: GesturePanelProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** Holds the last camera frame while the stage fades out after the camera stops. */
  const freezeRef = useRef<HTMLCanvasElement | null>(null);

  // Pinch-drag accumulator, kept in refs so the per-frame path never re-renders React.
  const pendingSecRef = useRef(0);
  const lastCommitRef = useRef(0);
  const resizeRef = useRef<ResizeSession | null>(null);
  const layerEditRef = useRef<LayerEdit | null>(null);
  const [layerPreview, setLayerPreview] = useState<LayerPreview | null>(null);
  const [fistResult, setFistResult] = useState<string | null>(null);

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

  /** Previews the edit at `targetSec` (start for a move, length for a resize). Renders only when it lands elsewhere. */
  const updateLayerEdit = useCallback(
    (edit: LayerEdit, targetSec: number) => {
      const next = previewLayerEdit(edit, targetSec, engine.getSnapshot());
      if (edit.preview && edit.preview.startSec === next.startSec && edit.preview.clipSec === next.clipSec) return;
      edit.preview = next;
      setLayerPreview(next);
    },
    [engine],
  );

  /** Handles pinch and resize on the Master deck. Returns false when the event belongs to the source deck. */
  const onLayerEvent = useCallback(
    (event: GestureEvent): boolean => {
      const edit = layerEditRef.current;
      switch (event.type) {
        case "pinch-start":
        case "resize-start": {
          const { deckMode, master } = engine.getSnapshot();
          if (deckMode !== "master") return false;
          const layer = master.layers.find((l) => l.id === master.selectedLayerId);
          if (layer) {
            layerEditRef.current = { kind: event.type === "pinch-start" ? "move" : "resize", layer, travelSec: 0, preview: null };
          }
          return true;
        }
        case "pinch-move": {
          if (!edit) return engine.getSnapshot().deckMode === "master";
          const viewSec = timelineViewSec(engine.getSnapshot().master.durationSec);
          edit.travelSec += event.deltaX * viewSec * LAYER_TIMELINE_SPAN;
          if (edit.preview || Math.abs(edit.travelSec) >= viewSec * LAYER_MOVE_DEADZONE) {
            updateLayerEdit(edit, edit.layer.timelineStartSec + edit.travelSec);
          }
          return true;
        }
        case "resize-move":
          if (!edit) return engine.getSnapshot().deckMode === "master";
          if (Number.isFinite(event.scale) && (edit.preview || Math.abs(event.scale - 1) >= LAYER_SCALE_DEADZONE)) {
            updateLayerEdit(edit, edit.layer.clipSec * event.scale);
          }
          return true;
        case "pinch-end":
        case "resize-end":
          // Without an edit, let the source deck finish anything it started.
          if (!edit) return false;
          layerEditRef.current = null;
          setLayerPreview(null);
          if (edit.preview && edit.kind === "move") engine.moveMasterLayer(edit.layer.id, edit.preview.startSec);
          else if (edit.preview) engine.trimMasterLayer(edit.layer.id, edit.preview.clipSec);
          return true;
        default:
          return false;
      }
    },
    [engine, updateLayerEdit],
  );

  const onEvent = useCallback(
    (event: GestureEvent) => {
      if (onLayerEvent(event)) return;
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
        case "point": {
          const step = event.direction === "left" ? -1 : 1;
          if (engine.getSnapshot().deckMode === "master") engine.cycleMasterLayer(step);
          else void engine.cycleDrumLoop(step);
          break;
        }
        case "fist": {
          const { deckMode, master } = engine.getSnapshot();
          if (deckMode === "master") {
            const layer = master.layers.find((l) => l.id === master.selectedLayerId);
            // The engine makes the layer after it active (or the new last one, at the end).
            if (layer) engine.removeMasterLayer(layer.id);
            setFistResult(layer ? `DELETED  ${layer.trackTitle}` : null);
          } else {
            const layer = onGrab();
            setFistResult(layer ? `ADDED TO MASTER  ${layer.trackTitle}` : null);
          }
          break;
        }
        case "palm-toggle":
          engine.togglePlay();
          break;
      }
    },
    [engine, onGrab, onLayerEvent, flushPinch, commitResize],
  );

  const handlers = useMemo<GestureHandlers>(() => ({ onEvent }), [onEvent]);
  const { status, error, label, holdProgress, start, stop } = useHandGestures(videoRef, canvasRef, handlers);

  const active = status === "starting" || status === "running";
  const running = status === "running";

  useEffect(() => {
    onCameraRunningChange(running);
  }, [running, onCameraRunningChange]);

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

      {children({ cameraPlate, cameraError: status === "error" ? error : null, layerPreview })}

      <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 top-4 z-20 flex justify-center">
        {running && !QUIET_LABELS.has(label) && (
          <span
            className={`relative flex animate-pill-in items-center gap-2.5 overflow-hidden whitespace-pre px-3 py-1.5 text-xs ${
              label === "FIST" && fistResult ? "sign sign-lit" : "lcd"
            }`}
          >
            <span aria-hidden className="lamp lamp-on" />
            {pillText(label, snapshot, fistResult, layerPreview)}
            {HOLD_LABELS.has(label) && (
              <span
                aria-hidden
                className="absolute bottom-0 left-0 h-[3px] bg-maroon-light transition-[width] duration-75"
                style={{ width: `${Math.round(holdProgress * 100)}%` }}
              />
            )}
          </span>
        )}
      </div>
    </>
  );
}
