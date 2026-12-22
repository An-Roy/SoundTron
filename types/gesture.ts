/**
 * AR gesture domain types for SoundTron Mark 1 (Phase 2).
 *
 * Coordinates are "screen-normalized": 0..1 across the MIRRORED preview the user sees,
 * so moving your hand to your right increases x (the raw camera image is flipped).
 */

/** Lifecycle of the webcam + Hand Landmarker pipeline. */
export type TrackerStatus = "off" | "starting" | "running" | "error";

/** Where the index finger points on the mirrored screen. */
export type PointDirection = "left" | "right";

/**
 * Recognizer state for the HUD. Gestures, highest priority first:
 *  C) RESIZE WINDOW   both hands pinching, spreads / squeezes the grab window length
 *  A) PINCH DRAG      one hand pinching, moves the grab window
 *  E) FIST HOLD → FIST  closed fist, palm side to the camera, held still ~500 ms: grabs the current
 *     sample onto the Master Track, or on the Master deck deletes the active layer
 *  D) PALM HOLD → PALM  open palm held still ~400 ms, toggles play / pause
 *     (the HUD fills in what is playing from engine state)
 *  B) POINT PREV / NEXT  only the index finger out, pointing left / right through the drum loops,
 *     or on the Master deck through the layers
 * What a gesture does on each deck is decided in GesturePanel, which also words the HUD.
 * plus IDLE (hand visible, nothing active) and NO HAND.
 */
export type GestureLabel =
  | "NO HAND"
  | "IDLE"
  | "PINCH DRAG"
  | "RESIZE WINDOW"
  | "POINT PREV"
  | "POINT NEXT"
  | "FIST HOLD"
  | "FIST"
  | "PALM HOLD"
  | "PALM";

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
  /** Fires once per pointing hold, then again every `pointCooldownMs` while the finger stays out. */
  | { type: "point"; direction: PointDirection }
  /** Closed fist held still long enough. Fires once per fist. */
  | { type: "fist" }
  /** Open palm held still long enough: toggle playback. */
  | { type: "palm-toggle" };

/** One detected hand for one frame. */
export interface HandInput {
  /** 21 landmarks in RAW camera coordinates (unmirrored), as MediaPipe returns them. */
  landmarks: readonly HandPoint[];
  /** MediaPipe handedness category ("Left" / "Right"), used to tell the palm from the back of the hand. */
  handedness: string | null;
}

/** Per-hand view state for drawing. Same order as the `hands` passed to `update`. */
export interface HandView {
  pinching: boolean;
}

export interface GestureFrameResult {
  events: GestureEvent[];
  /** Label for the HUD, including the brief confirmation after a gesture fires. */
  label: GestureLabel;
  hands: HandView[];
  /** 0..1 progress of the open-palm or closed-fist hold (0 when neither is in progress). */
  holdProgress: number;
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

  /** Palm and point gestures are ignored for this long after a pinch / resize ends. */
  afterPinchMs: number;

  /** The finger must point the same way, with the hand steady, for this long before it counts. */
  pointHoldMs: number;
  /** Minimum time between two point steps, in any direction. */
  pointCooldownMs: number;
  /** Max palm drift while the point settles, relative to hand size. */
  pointMaxDrift: number;
  /** How long the HUD keeps showing a point step. */
  pointLabelHoldMs: number;

  /** Closed fist must be held this long before it fires. */
  fistHoldMs: number;
  /** Minimum time between two fist events. */
  fistCooldownMs: number;
  /** The fist must be open (or out of view) this long before another one can arm. */
  fistReleaseMs: number;
  /** A detection dropout shorter than this does not restart the hold. */
  fistGraceMs: number;
  /** Folding a pointing finger away makes a fist, so fists are ignored for this long after pointing. */
  fistAfterPointMs: number;
  /** Max palm drift during the hold, relative to hand size. */
  fistMaxDrift: number;
  /** Opening the hand after a fist fired is not a palm or point gesture until this long after the fist opened. */
  afterFistMs: number;
  /** How long the HUD shows what the fist did. */
  fistLabelHoldMs: number;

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
