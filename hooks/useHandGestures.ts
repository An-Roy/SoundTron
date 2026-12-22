"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import { GestureRecognizer } from "@/lib/gesture/gesture-recognizer";
import { createHandLandmarker } from "@/lib/gesture/hand-landmarker";
import type { GestureEvent, GestureLabel, HandInput, HandPoint, HandView, TrackerStatus } from "@/types/gesture";

export interface GestureHandlers {
  onEvent: (event: GestureEvent) => void;
}

interface UseHandGesturesResult {
  status: TrackerStatus;
  error: string | null;
  label: GestureLabel;
  /** Open-palm or closed-fist hold progress, 0..1 in 0.1 steps (state only changes per step, not per frame). */
  holdProgress: number;
  delegate: "GPU" | "CPU" | null;
  /** Start the camera. Call from a click handler (camera permission prompt). */
  start: () => void;
  /** Stop the camera, cancel the frame loop and release every resource. */
  stop: () => void;
}

/** Everything a running session owns. Torn down in one place. */
interface Session {
  id: number;
  stream: MediaStream | null;
  landmarker: HandLandmarker | null;
  rafId: number;
}

const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
};

/**
 * Webcam + MediaPipe Hand Landmarker + gesture recognizer.
 *
 * The video and canvas elements must stay mounted while the hook is used (hide them with CSS).
 * Gestures are delivered through `handlers.onEvent`; React state only changes when the
 * HUD label or status changes, never per frame.
 *
 * Cleanup guarantees: `stop()` and unmount cancel the pending requestAnimationFrame,
 * stop every MediaStream track, detach the stream from the <video>, and close the
 * landmarker (frees its WebGL context + Wasm memory). A start that is still awaiting
 * permission or the model when stopped releases whatever it acquired as soon as it resolves.
 */
export function useHandGestures(
  videoRef: RefObject<HTMLVideoElement | null>,
  canvasRef: RefObject<HTMLCanvasElement | null>,
  handlers: GestureHandlers,
): UseHandGesturesResult {
  const [status, setStatus] = useState<TrackerStatus>("off");
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState<GestureLabel>("NO HAND");
  const [holdProgress, setHoldProgress] = useState(0);
  const [delegate, setDelegate] = useState<"GPU" | "CPU" | null>(null);

  const sessionRef = useRef<Session | null>(null);
  const sessionCounter = useRef(0);
  const handlersRef = useRef(handlers);
  const recognizerRef = useRef<GestureRecognizer | null>(null);

  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  /** Releases a session's resources. Safe to call more than once. */
  const teardown = useCallback(
    (session: Session | null) => {
      if (!session) return;
      cancelAnimationFrame(session.rafId);
      session.rafId = 0;

      // Only detach the <video> if it still shows THIS session's stream (a newer session may own it).
      const video = videoRef.current;
      if (video && session.stream && video.srcObject === session.stream) {
        video.pause();
        video.srcObject = null;
      }
      session.stream?.getTracks().forEach((track) => track.stop());
      session.stream = null;
      session.landmarker?.close();
      session.landmarker = null;

      if (sessionRef.current === session) {
        sessionRef.current = null;
        const canvas = canvasRef.current;
        canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      }
    },
    [videoRef, canvasRef],
  );

  const stop = useCallback(() => {
    const session = sessionRef.current;
    sessionCounter.current += 1; // invalidates any in-flight start
    // End a held drag / resize so consumers can flush pending work.
    const pendingEnds = recognizerRef.current?.release() ?? [];
    for (const event of pendingEnds) handlersRef.current.onEvent(event);
    recognizerRef.current = null;
    teardown(session);
    setStatus("off");
    setLabel("NO HAND");
    setHoldProgress(0);
    setDelegate(null);
  }, [teardown]);

  const start = useCallback(() => {
    if (sessionRef.current) return;
    const video = videoRef.current;
    if (!video) return;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Camera access needs a secure context (https or localhost) and a browser with getUserMedia.");
      setStatus("error");
      return;
    }

    const id = ++sessionCounter.current;
    const session: Session = { id, stream: null, landmarker: null, rafId: 0 };
    sessionRef.current = session;
    const isStale = () => sessionCounter.current !== id;

    setError(null);
    setStatus("starting");

    void (async () => {
      try {
        // Ask for the camera and load the model in parallel. allSettled (not all) so that
        // if one fails, whatever the other acquired is still recorded and released.
        const [streamResult, modelResult] = await Promise.allSettled([
          navigator.mediaDevices.getUserMedia(CAMERA_CONSTRAINTS),
          createHandLandmarker(),
        ]);
        if (streamResult.status === "fulfilled") session.stream = streamResult.value;
        if (modelResult.status === "fulfilled") session.landmarker = modelResult.value.landmarker;
        if (streamResult.status === "rejected") throw streamResult.reason;
        if (modelResult.status === "rejected") throw modelResult.reason;
        const stream = streamResult.value;
        const loaded = modelResult.value;
        if (isStale()) {
          teardown(session);
          return;
        }

        video.srcObject = stream;
        video.muted = true;
        video.playsInline = true;
        await video.play();
        if (isStale()) {
          teardown(session);
          return;
        }

        const recognizer = new GestureRecognizer();
        recognizerRef.current = recognizer;
        setDelegate(loaded.delegate);
        setStatus("running");

        let lastVideoTime = -1;
        let lastLabel: GestureLabel | null = null;
        let lastProgress = 0;

        const tick = () => {
          if (isStale() || !session.landmarker) return;
          session.rafId = requestAnimationFrame(tick);

          // Only run inference on new camera frames.
          if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
          lastVideoTime = video.currentTime;

          const now = performance.now();
          let hands: HandInput[] = [];
          try {
            const detection = session.landmarker.detectForVideo(video, now);
            hands = detection.landmarks.map((landmarks, i) => ({
              landmarks,
              handedness: detection.handedness[i]?.[0]?.categoryName ?? null,
            }));
          } catch (err) {
            console.error("[useHandGestures] detection failed", err);
            return;
          }

          const aspect = video.videoHeight > 0 ? video.videoWidth / video.videoHeight : undefined;
          const result = recognizer.update(hands, now, aspect);
          for (const event of result.events) handlersRef.current.onEvent(event);
          if (result.label !== lastLabel) {
            lastLabel = result.label;
            setLabel(result.label);
          }
          const progress = Math.round(result.holdProgress * 10) / 10;
          if (progress !== lastProgress) {
            lastProgress = progress;
            setHoldProgress(progress);
          }
          drawHands(canvasRef.current, video, hands, result.hands, loaded.connections);
        };
        session.rafId = requestAnimationFrame(tick);
      } catch (err) {
        // Release anything acquired before the failure (e.g. camera granted but model failed).
        teardown(session);
        if (isStale()) return;
        sessionRef.current = null;
        setError(cameraErrorMessage(err));
        setStatus("error");
      }
    })();
  }, [videoRef, canvasRef, teardown]);

  // Unmount: invalidate in-flight starts and release everything. No state updates here.
  useEffect(() => {
    const counter = sessionCounter;
    return () => {
      counter.current += 1;
      recognizerRef.current = null;
      teardown(sessionRef.current);
    };
  }, [teardown]);

  return { status, error, label, holdProgress, delegate, start, stop };
}

// -----------------------------------------------------------------------------
// Drawing
// -----------------------------------------------------------------------------

const BONE_COLOR = "rgba(247, 238, 221, 0.92)"; // warm ivory
const JOINT_COLOR = "#6E1E2E"; // deep maroon
const JOINT_RING = "#F7EEDD";
const PINCH_COLOR = "#9E3A4D"; // lighter maroon, for the pinch link
/** Soft charcoal edge, so the ivory lines stay visible against a bright room. */
const EDGE_COLOR = "rgba(28, 27, 24, 0.28)";

/**
 * Draws the 21 landmarks + skeleton of every detected hand in raw camera coordinates.
 * The canvas is mirrored with CSS together with the <video>, so they line up.
 */
function drawHands(
  canvas: HTMLCanvasElement | null,
  video: HTMLVideoElement,
  hands: readonly HandInput[],
  views: readonly HandView[],
  connections: ReadonlyArray<{ start: number; end: number }>,
): void {
  if (!canvas) return;
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (w === 0 || h === 0) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  hands.forEach((hand, i) => drawHand(ctx, w, h, hand.landmarks, connections, views[i]?.pinching ?? false));
}

function drawHand(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  hand: readonly HandPoint[],
  connections: ReadonlyArray<{ start: number; end: number }>,
  pinching: boolean,
): void {
  // Line widths are in video pixels; the feed fills the window, so keep them thin.
  const scale = Math.max(1, w / 640);
  ctx.lineCap = "round";
  ctx.beginPath();
  for (const { start, end } of connections) {
    const a = hand[start];
    const b = hand[end];
    if (!a || !b) continue;
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
  }
  ctx.lineWidth = 2.6 * scale;
  ctx.strokeStyle = EDGE_COLOR;
  ctx.stroke();
  ctx.lineWidth = 1.2 * scale;
  ctx.strokeStyle = BONE_COLOR;
  ctx.stroke();

  for (let i = 0; i < hand.length; i++) {
    const p = hand[i];
    const isPinchTip = i === 4 || i === 8;
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, (isPinchTip ? (pinching ? 5 : 3.8) : 2.7) * scale, 0, Math.PI * 2);
    ctx.fillStyle = isPinchTip && pinching ? PINCH_COLOR : JOINT_COLOR;
    ctx.fill();
    ctx.lineWidth = 0.8 * scale;
    ctx.strokeStyle = JOINT_RING;
    ctx.stroke();
  }

  // Pinch link between thumb tip and index tip.
  const thumb = hand[4];
  const index = hand[8];
  if (thumb && index) {
    ctx.beginPath();
    ctx.setLineDash(pinching ? [] : [4 * scale, 4 * scale]);
    ctx.lineWidth = (pinching ? 2 : 1) * scale;
    ctx.strokeStyle = pinching ? PINCH_COLOR : "rgba(158, 58, 77, 0.65)";
    ctx.moveTo(thumb.x * w, thumb.y * h);
    ctx.lineTo(index.x * w, index.y * h);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

function cameraErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Camera permission was denied. Allow camera access in the address bar and try again.";
      case "NotFoundError":
      case "OverconstrainedError":
        return "No usable webcam was found.";
      case "NotReadableError":
      case "AbortError":
        return "The webcam is in use by another app.";
    }
  }
  if (err instanceof Error && err.message) return `Could not start hand tracking: ${err.message}`;
  return "Could not start hand tracking.";
}
