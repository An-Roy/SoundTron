import type { HandLandmarker } from "@mediapipe/tasks-vision";

/**
 * Official MediaPipe hand landmarker model (float16, ~7.8 MB, cached by the browser after the first load).
 * The Wasm runtime is loaded from MediaPipe's CDN, pinned to the installed package version
 * by `FilesetResolver.forVisionTasks()` when no base path is given.
 */
export const HAND_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

export interface LoadedHandLandmarker {
  landmarker: HandLandmarker;
  /** Pairs of landmark indices to draw as the hand skeleton. */
  connections: ReadonlyArray<{ start: number; end: number }>;
  delegate: "GPU" | "CPU";
}

/**
 * Creates a Hand Landmarker for per-frame webcam tracking.
 *
 * Note: the JS Tasks API has no "LIVE_STREAM" mode (that exists on Python / Android).
 * The browser equivalent is `runningMode: "VIDEO"` driven by `detectForVideo()` every
 * animation frame, which is what SoundTron does. Tries the WebGL (GPU) delegate first
 * and falls back to CPU if WebGL is unavailable.
 *
 * The library is imported dynamically so it never runs during SSR and stays out of the main bundle.
 */
export async function createHandLandmarker(): Promise<LoadedHandLandmarker> {
  const vision = await import("@mediapipe/tasks-vision");
  const fileset = await vision.FilesetResolver.forVisionTasks();

  const create = (delegate: "GPU" | "CPU") =>
    vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: HAND_MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });

  let delegate: "GPU" | "CPU" = "GPU";
  let landmarker: HandLandmarker;
  try {
    landmarker = await create("GPU");
  } catch (err) {
    console.warn("[HandLandmarker] WebGL delegate failed, falling back to CPU", err);
    delegate = "CPU";
    landmarker = await create("CPU");
  }
  return { landmarker, connections: vision.HandLandmarker.HAND_CONNECTIONS, delegate };
}
