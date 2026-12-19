/**
 * AR gesture domain types for SoundTron Mark 1 (Phase 2).
 *
 * Coordinates are "screen-normalized": 0..1 across the MIRRORED preview the user sees,
 * so moving your hand to your right increases x (the raw camera image is flipped).
 */

/** Lifecycle of the webcam + Hand Landmarker pipeline. */
export type TrackerStatus = "off" | "starting" | "running" | "error";

/**
 * Recognizer state for the HUD. Three gestures:
 *  A) PINCH DRAG     one hand pinching, moves the grab window
 *  B) FLICK NEXT/PREV wrist flick, cycles drum loops
 *  C) RESIZE WINDOW  both hands pinching, spreads / squeezes the grab window length
 *  D) PALM HOLD → PALM  open palm held still ~400 ms, toggles play / pause
 *     (the HUD renders "PALM" as "PALM — PLAYING" / "PALM — PAUSED" from engine state)
 * plus IDLE (hand visible, nothing active) and NO HAND.
 */
export type GestureLabel =
  | "NO HAND"
  | "IDLE"
  | "PINCH DRAG"
  | "RESIZE WINDOW"
  | "FLICK NEXT"
  | "FLICK PREV"
  | "PALM HOLD"
  | "PALM";

export type FlickDirection = 1 | -1;

/** Discrete outputs of the gesture recognizer for one video frame. */
export type GestureEvent =
  | { type: "pinch-start"; x: number }
  /** `deltaX`: smoothed horizontal movement since the previous frame, in screen-normalized units. */
  | { type: "pinch-move"; x: number; deltaX: number }
  | { type: "pinch-end" }
  /** `distance`: horizontal distance between the two pinch points when the resize began. */
  | { type: "resize-start"; distance: number }
  /** `scale`: smoothed current distance / starting distance (>1 = hands moved apart). */
  | { type: "resize-move"; scale: number }
  | { type: "resize-end" }
  | { type: "flick"; direction: FlickDirection }
  /** Open palm held still long enough: toggle playback. */
  | { type: "palm-toggle" };

/** One detected hand for one frame. */
export interface HandInput {
  /** 21 landmarks in RAW camera coordinates (unmirrored), as MediaPipe returns them. */
  landmarks: readonly HandPoint[];
  /** MediaPipe handedness category ("Left" / "Right"), used to keep hand identity stable. */
  handedness: string | null;
}

/** Per-hand view state for drawing. Same order as the `hands` passed to `update`. */
export interface HandView {
  pinching: boolean;
}

export interface GestureFrameResult {
  events: GestureEvent[];
  /** Label for the HUD, including the brief "FLICK …" hold after a flick fires. */
  label: GestureLabel;
  hands: HandView[];
  /** 0..1 progress of the open-palm hold (0 when no hold is in progress). */
  palmHoldProgress: number;
}

/** Tunables for the recognizer. Distances are screen-normalized unless noted. */
export interface GestureConfig {
  /** Pinch engages when thumb-index distance / hand size drops below this. */
  pinchEnterRatio: number;
  /** …and releases only once it rises above this (hysteresis). */
  pinchExitRatio: number;
  /** Consecutive frames required to engage / release a pinch (debounce). */
  pinchEnterFrames: number;
  pinchExitFrames: number;

  /** Flick: look-back window for the hand-angle history. */
  flickWindowMs: number;
  /** Minimum change of the wrist→middle-finger angle within the window (radians). */
  flickMinAngle: number;
  /** Minimum peak angular velocity within the window (radians / second). */
  flickMinAngularVelocity: number;
  /** Maximum wrist travel within the window, relative to hand size (keeps arm swings out). */
  flickMaxWristTravel: number;
  /** Flicks are ignored for this long after the previous flick. */
  flickCooldownMs: number;
  /** Flicks are ignored for this long after a pinch / resize ends (the release is not a flick). */
  flickAfterPinchMs: number;
  /** How long the HUD keeps showing "FLICK …" after it fires. */
  flickLabelHoldMs: number;

  /** Ignore two-hand resize when the pinch points start closer than this (hands overlapping). */
  resizeMinStartDistance: number;

  /** Open palm must be held this long before it toggles playback. */
  palmHoldMs: number;
  /** Minimum time between two palm toggles. */
  palmCooldownMs: number;
  /** Consecutive non-palm frames that count as "left the pose" (re-arms the latch). */
  palmReleaseFrames: number;
  /** Max palm drift during the hold, relative to hand size. */
  palmMaxDrift: number;
  /** Max hand-angle drift during the hold (radians). */
  palmMaxAngleDrift: number;
  /** How long the HUD shows "PALM — …" after a toggle. */
  palmLabelHoldMs: number;

  /** Frames without a hand before its state resets. */
  lostHandFrames: number;
}

/** Minimal landmark shape (matches MediaPipe's NormalizedLandmark). */
export interface HandPoint {
  x: number;
  y: number;
  z: number;
}
