import type {
  FlickDirection,
  GestureConfig,
  GestureEvent,
  GestureFrameResult,
  GestureLabel,
  HandInput,
  HandPoint,
  HandView,
} from "@/types/gesture";
import { OneEuroFilter } from "./one-euro-filter";

/** MediaPipe hand landmark indices used here. */
const WRIST = 0;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const INDEX_TIP = 8;
const MIDDLE_MCP = 9;
const MIDDLE_TIP = 12;
const RING_MCP = 13;
const PINKY_MCP = 17;
const THUMB_IP = 3;
/** [MCP, PIP, TIP] of index, middle, ring, pinky. */
const FINGERS = [
  [5, 6, 8],
  [9, 10, 12],
  [13, 14, 16],
  [17, 18, 20],
] as const;
const PALM_POINTS = [WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP] as const;

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  pinchEnterRatio: 0.32,
  pinchExitRatio: 0.5,
  pinchEnterFrames: 3,
  pinchExitFrames: 4,

  flickWindowMs: 200,
  flickMinAngle: 0.45, // ≈ 26°
  flickMinAngularVelocity: 4.5, // rad/s
  flickMaxWristTravel: 0.35, // × hand size
  flickCooldownMs: 700,
  flickAfterPinchMs: 350,
  flickLabelHoldMs: 650,

  resizeMinStartDistance: 0.05,

  palmHoldMs: 400,
  palmCooldownMs: 1200,
  palmReleaseFrames: 4,
  palmMaxDrift: 0.25, // × hand size
  palmMaxAngleDrift: 0.2, // ≈ 11°
  palmLabelHoldMs: 900,

  lostHandFrames: 6,
};

/** Default camera aspect (width / height) used to make angles and distances isotropic. */
const DEFAULT_ASPECT = 4 / 3;

interface AngleSample {
  theta: number;
  t: number;
  /** Wrist position, isotropic units (x scaled by aspect). */
  wristX: number;
  wristY: number;
}

/** Per-hand state. Two slots exist; detected hands are matched to slots by proximity. */
class HandSlot {
  present = false;
  missingFrames = 0;
  /** Last palm centre (isotropic units) for slot matching. */
  palm: { x: number; y: number } | null = null;
  /** Wrist → middle MCP length (isotropic units). */
  handSize = 0.15;

  readonly ratioFilter = new OneEuroFilter(2.0, 0.2);
  ratio = 1;
  pinching = false;
  enterCount = 0;
  exitCount = 0;
  /** Set when this hand's pinch was used for a resize: it must release before it can drag. */
  consumed = false;

  /** Palm x (screen-normalized): the drag anchor, stable while fingers open / close. */
  palmX = 0;
  /** Thumb-index midpoint x (screen-normalized): the resize handle. */
  pinchX = 0;

  angleHistory: AngleSample[] = [];
  /** Latest wrist→middle-finger angle (radians), for palm-hold stability. */
  theta = 0;
  /** True when all five fingers are extended and the palm is open toward the camera. */
  openPalm = false;

  resetTracking(): void {
    this.present = false;
    this.palm = null;
    this.ratioFilter.reset();
    this.ratio = 1;
    this.pinching = false;
    this.enterCount = 0;
    this.exitCount = 0;
    this.consumed = false;
    this.angleHistory = [];
    this.openPalm = false;
  }
}

/** Open-palm hold state (Gesture D). */
interface PalmHold {
  slot: HandSlot;
  startMs: number;
  anchorX: number;
  anchorY: number;
  anchorTheta: number;
}

type Mode =
  | { kind: "none" }
  | { kind: "drag"; slot: HandSlot; lastX: number }
  | { kind: "resize"; startDistance: number };

/**
 * Turns per-frame landmarks for up to two hands into three gestures:
 *
 *  A) Pinch drag: exactly one hand pinching (thumb tip + index tip, scale-invariant ratio
 *     with hysteresis + N-frame debounce). Emits smoothed horizontal palm deltas.
 *  B) Wrist flick: fast change of the wrist→middle-finger angle while the wrist itself
 *     stays put. 700 ms cooldown. Ignored while any pinch or resize is active.
 *  C) Two-hand resize: both hands pinching. Emits the smoothed ratio of the horizontal
 *     distance between the pinch points to its value when the resize began. Pauses A.
 *
 * Pure logic (no DOM, no MediaPipe import).
 */
export class GestureRecognizer {
  private readonly config: GestureConfig;
  private readonly slots: [HandSlot, HandSlot] = [new HandSlot(), new HandSlot()];

  private mode: Mode = { kind: "none" };
  private readonly dragFilter = new OneEuroFilter(1.6, 0.5);
  private readonly distanceFilter = new OneEuroFilter(1.4, 0.4);

  private lastPinchEndMs = -Infinity;
  private lastFlickMs = -Infinity;
  private lastFlickDir: FlickDirection = 1;

  private palmHold: PalmHold | null = null;
  /** After a toggle, the palm must leave the pose before another toggle can arm. */
  private palmLatched = false;
  private palmReleaseCount = 0;
  private lastPalmMs = -Infinity;

  constructor(config: Partial<GestureConfig> = {}) {
    this.config = { ...DEFAULT_GESTURE_CONFIG, ...config };
  }

  /**
   * Feed one frame. `hands` are the detected hands (0–2). `timeMs` must be monotonic.
   * `aspect` is the video width / height (landmarks are normalized per axis).
   */
  update(hands: readonly HandInput[], timeMs: number, aspect = DEFAULT_ASPECT): GestureFrameResult {
    const events: GestureEvent[] = [];
    const valid = hands.filter((h) => h.landmarks.length >= 21).slice(0, 2);
    const assignment = this.assignSlots(valid, aspect);

    // 1) Per-hand measurements + pinch state machines.
    valid.forEach((hand, i) => this.measureHand(assignment[i], hand.landmarks, timeMs, aspect));
    for (const slot of this.slots) {
      if (assignment.includes(slot)) continue;
      slot.missingFrames += 1;
      if (slot.missingFrames >= this.config.lostHandFrames && (slot.present || slot.pinching)) slot.resetTracking();
    }

    // 2) Mode transitions: resize (both pinching) > drag (one pinching) > none.
    this.updateMode(events, timeMs);

    // 3) Wrist flick, only when nothing else is active.
    this.detectFlick(events, timeMs);

    // 4) Open-palm play / pause, lowest priority.
    const palmHoldProgress = this.detectPalm(events, timeMs, valid.length);

    const views: HandView[] = valid.map((_, i) => ({ pinching: assignment[i].pinching }));
    return { events, label: this.label(timeMs), hands: views, palmHoldProgress };
  }

  /** Ends any active gesture (returns its end event) and clears all state, e.g. when the camera stops. */
  release(): GestureEvent[] {
    const events: GestureEvent[] = [];
    if (this.mode.kind === "drag") events.push({ type: "pinch-end" });
    if (this.mode.kind === "resize") events.push({ type: "resize-end" });
    this.mode = { kind: "none" };
    for (const slot of this.slots) {
      slot.resetTracking();
      slot.missingFrames = 0;
    }
    this.dragFilter.reset();
    this.distanceFilter.reset();
    this.lastPinchEndMs = -Infinity;
    this.lastFlickMs = -Infinity;
    this.palmHold = null;
    this.palmLatched = false;
    this.palmReleaseCount = 0;
    this.lastPalmMs = -Infinity;
    return events;
  }

  // ---------------------------------------------------------------------------

  /** Match detected hands to slots by nearest previous palm position (MediaPipe's order is not stable). */
  private assignSlots(hands: readonly HandInput[], aspect: number): HandSlot[] {
    if (hands.length === 0) return [];
    const palms = hands.map((h) => palmCentre(h.landmarks, aspect));
    const cost = (slot: HandSlot, p: { x: number; y: number }) =>
      slot.palm && slot.missingFrames < this.config.lostHandFrames
        ? Math.hypot(slot.palm.x - p.x, slot.palm.y - p.y)
        : 0.75;
    const [a, b] = this.slots;
    if (palms.length === 1) return [cost(a, palms[0]) <= cost(b, palms[0]) ? a : b];
    const straight = cost(a, palms[0]) + cost(b, palms[1]);
    const swapped = cost(b, palms[0]) + cost(a, palms[1]);
    return straight <= swapped ? [a, b] : [b, a];
  }

  private measureHand(slot: HandSlot, hand: readonly HandPoint[], timeMs: number, aspect: number): void {
    slot.present = true;
    slot.missingFrames = 0;
    slot.palm = palmCentre(hand, aspect);
    slot.handSize = Math.max(1e-4, dist(hand[WRIST], hand[MIDDLE_MCP], aspect));
    slot.ratio = slot.ratioFilter.filter(dist(hand[THUMB_TIP], hand[INDEX_TIP], aspect) / slot.handSize, timeMs);
    slot.palmX = slot.palm.x / aspect;
    slot.pinchX = (screenX(hand[THUMB_TIP]) + screenX(hand[INDEX_TIP])) / 2;

    if (!slot.pinching) {
      slot.enterCount = slot.ratio < this.config.pinchEnterRatio ? slot.enterCount + 1 : 0;
      if (slot.enterCount >= this.config.pinchEnterFrames) {
        slot.pinching = true;
        slot.enterCount = 0;
        slot.exitCount = 0;
        slot.angleHistory = [];
      }
    } else {
      slot.exitCount = slot.ratio > this.config.pinchExitRatio ? slot.exitCount + 1 : 0;
      if (slot.exitCount >= this.config.pinchExitFrames) {
        slot.pinching = false;
        slot.exitCount = 0;
        slot.consumed = false;
        this.lastPinchEndMs = timeMs;
      }
    }

    // Hand angle for flicks: wrist → midpoint of middle MCP (9) and middle tip (12), aspect-corrected.
    // theta = 0 with fingers pointing straight up; positive when they lean toward the screen right.
    const fingerX = (screenX(hand[MIDDLE_MCP]) + screenX(hand[MIDDLE_TIP])) / 2;
    const fingerY = (hand[MIDDLE_MCP].y + hand[MIDDLE_TIP].y) / 2;
    const wristX = screenX(hand[WRIST]);
    const wristY = hand[WRIST].y;
    const theta = Math.atan2((fingerX - wristX) * aspect, wristY - fingerY);
    slot.theta = theta;
    slot.openPalm = isOpenPalm(hand, aspect, slot.handSize);
    slot.angleHistory.push({ theta, t: timeMs, wristX: wristX * aspect, wristY });
    const cutoff = timeMs - this.config.flickWindowMs;
    while (slot.angleHistory.length > 0 && slot.angleHistory[0].t < cutoff) slot.angleHistory.shift();
  }

  private updateMode(events: GestureEvent[], timeMs: number): void {
    const [a, b] = this.slots;
    // Tolerate brief detection dropouts (< lostHandFrames) without ending a drag / resize.
    const live = (s: HandSlot) => s.present && s.missingFrames < this.config.lostHandFrames;
    const bothPinching = live(a) && live(b) && a.pinching && b.pinching;

    // --- Gesture C: two-hand resize --------------------------------------------
    if (this.mode.kind === "resize") {
      if (!bothPinching) {
        events.push({ type: "resize-end" });
        this.mode = { kind: "none" };
        this.lastPinchEndMs = timeMs;
        return;
      }
      const d = this.distanceFilter.filter(Math.abs(a.pinchX - b.pinchX), timeMs);
      events.push({ type: "resize-move", scale: d / this.mode.startDistance });
      return;
    }

    if (bothPinching) {
      const startDistance = Math.abs(a.pinchX - b.pinchX);
      if (startDistance >= this.config.resizeMinStartDistance) {
        if (this.mode.kind === "drag") events.push({ type: "pinch-end" });
        a.consumed = true;
        b.consumed = true;
        this.distanceFilter.reset();
        this.distanceFilter.filter(startDistance, timeMs);
        this.mode = { kind: "resize", startDistance };
        events.push({ type: "resize-start", distance: startDistance });
        return;
      }
    }

    // --- Gesture A: single-hand pinch drag -------------------------------------
    if (this.mode.kind === "drag") {
      const slot = this.mode.slot;
      if (!live(slot) || !slot.pinching) {
        events.push({ type: "pinch-end" });
        this.mode = { kind: "none" };
        this.lastPinchEndMs = timeMs;
        return;
      }
      if (slot.missingFrames > 0) return; // hold position through a dropout
      const x = this.dragFilter.filter(slot.palmX, timeMs);
      const deltaX = x - this.mode.lastX;
      this.mode.lastX = x;
      if (deltaX !== 0) events.push({ type: "pinch-move", x, deltaX });
      return;
    }

    // Start a drag only with one unambiguous pinching hand: not while the other hand is
    // also closing into a pinch (that is probably the start of a two-hand resize).
    const candidates = this.slots.filter((s) => live(s) && s.pinching && !s.consumed);
    if (candidates.length !== 1) return;
    const slot = candidates[0];
    const other = slot === a ? b : a;
    if (live(other) && other.ratio < this.config.pinchExitRatio) return;
    this.dragFilter.reset();
    const x = this.dragFilter.filter(slot.palmX, timeMs);
    this.mode = { kind: "drag", slot, lastX: x };
    events.push({ type: "pinch-start", x });
  }

  // --- Gesture B: wrist flick ----------------------------------------------------
  private detectFlick(events: GestureEvent[], timeMs: number): void {
    const blocked =
      this.mode.kind !== "none" ||
      this.slots.some((s) => s.pinching) ||
      timeMs - this.lastPinchEndMs < this.config.flickAfterPinchMs ||
      timeMs - this.lastFlickMs < this.config.flickCooldownMs;
    if (blocked) return;

    for (const slot of this.slots) {
      if (!slot.present || slot.missingFrames > 0) continue;
      if (slot.ratio < this.config.pinchExitRatio) continue; // closing into a pinch
      const direction = this.flickDirection(slot);
      if (direction === null) continue;
      this.lastFlickMs = timeMs;
      this.lastFlickDir = direction;
      for (const s of this.slots) s.angleHistory = [];
      events.push({ type: "flick", direction });
      return;
    }
  }

  private flickDirection(slot: HandSlot): FlickDirection | null {
    const h = slot.angleHistory;
    if (h.length < 3) return null;
    const first = h[0];
    const last = h[h.length - 1];
    if (last.t - first.t < 50) return null;

    const dTheta = wrapAngle(last.theta - first.theta);
    if (Math.abs(dTheta) < this.config.flickMinAngle) return null;

    let peakVelocity = 0;
    for (let i = 1; i < h.length; i++) {
      const dt = (h[i].t - h[i - 1].t) / 1000;
      if (dt <= 0) continue;
      const w = wrapAngle(h[i].theta - h[i - 1].theta) / dt;
      if (Math.sign(w) === Math.sign(dTheta)) peakVelocity = Math.max(peakVelocity, Math.abs(w));
    }
    if (peakVelocity < this.config.flickMinAngularVelocity) return null;

    // The wrist must stay roughly in place: this is a flick, not an arm swing.
    let wristTravel = 0;
    for (const s of h) wristTravel = Math.max(wristTravel, Math.hypot(s.wristX - first.wristX, s.wristY - first.wristY));
    if (wristTravel / slot.handSize > this.config.flickMaxWristTravel) return null;

    // Still rotating the same way at the end (not the return stroke).
    const prev = h[h.length - 2];
    if (Math.sign(wrapAngle(last.theta - prev.theta)) !== Math.sign(dTheta)) return null;

    return dTheta > 0 ? 1 : -1;
  }

  // --- Gesture D: open-palm play / pause ------------------------------------------
  /** Returns hold progress 0..1. */
  private detectPalm(events: GestureEvent[], timeMs: number, handCount: number): number {
    const slot = this.slots.find((s) => s.present && s.missingFrames === 0) ?? null;
    const isPalm = handCount === 1 && slot !== null && slot.openPalm;

    // Latch: after a toggle, require the pose to be left for a few frames (or the hand to go).
    if (this.palmLatched) {
      this.palmReleaseCount = isPalm ? 0 : this.palmReleaseCount + 1;
      if (this.palmReleaseCount >= this.config.palmReleaseFrames) this.palmLatched = false;
    }

    const blocked =
      this.palmLatched ||
      this.mode.kind !== "none" ||
      this.slots.some((s) => s.pinching) ||
      timeMs - this.lastFlickMs < this.config.flickCooldownMs ||
      timeMs - this.lastPinchEndMs < this.config.flickAfterPinchMs ||
      timeMs - this.lastPalmMs < this.config.palmCooldownMs;

    if (blocked || !isPalm || !slot?.palm) {
      this.palmHold = null;
      return 0;
    }

    const hold = this.palmHold;
    const drift = hold ? Math.hypot(slot.palm.x - hold.anchorX, slot.palm.y - hold.anchorY) / slot.handSize : 0;
    const angleDrift = hold ? Math.abs(wrapAngle(slot.theta - hold.anchorTheta)) : 0;
    if (
      !hold ||
      hold.slot !== slot ||
      drift > this.config.palmMaxDrift ||
      angleDrift > this.config.palmMaxAngleDrift
    ) {
      // (Re)start the hold from here: the hand must be still for the whole hold.
      this.palmHold = { slot, startMs: timeMs, anchorX: slot.palm.x, anchorY: slot.palm.y, anchorTheta: slot.theta };
      return 0;
    }

    const progress = (timeMs - hold.startMs) / this.config.palmHoldMs;
    if (progress < 1) return progress;

    this.palmHold = null;
    this.palmLatched = true;
    this.palmReleaseCount = 0;
    this.lastPalmMs = timeMs;
    for (const s of this.slots) s.angleHistory = [];
    events.push({ type: "palm-toggle" });
    return 0;
  }

  private label(timeMs: number): GestureLabel {
    if (this.mode.kind === "resize") return "RESIZE WINDOW";
    if (this.mode.kind === "drag") return "PINCH DRAG";
    if (timeMs - this.lastFlickMs < this.config.flickLabelHoldMs) {
      return this.lastFlickDir === 1 ? "FLICK NEXT" : "FLICK PREV";
    }
    if (timeMs - this.lastPalmMs < this.config.palmLabelHoldMs) return "PALM";
    if (this.palmHold) return "PALM HOLD";
    const anyHand = this.slots.some((s) => s.present && s.missingFrames < this.config.lostHandFrames);
    return anyHand ? "IDLE" : "NO HAND";
  }
}

/** Mirrored x, matching what the user sees. */
function screenX(p: HandPoint): number {
  return 1 - p.x;
}

/** Palm centre in screen coords with x scaled by aspect (isotropic units). */
function palmCentre(hand: readonly HandPoint[], aspect: number): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const i of PALM_POINTS) {
    x += screenX(hand[i]);
    y += hand[i].y;
  }
  return { x: (x / PALM_POINTS.length) * aspect, y: y / PALM_POINTS.length };
}

/** Isotropic distance between two raw landmarks. */
function dist(a: HandPoint, b: HandPoint, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/**
 * All five fingers extended and the hand spread toward the camera (not edge-on):
 *  - index…pinky: tip clearly farther from the wrist than its PIP, and the finger is long
 *    relative to the palm (not curled toward the camera);
 *  - thumb: tip away from the index MCP and farther from the pinky MCP than the thumb IP is;
 *  - knuckle line (index MCP → pinky MCP) wide relative to hand size.
 */
function isOpenPalm(hand: readonly HandPoint[], aspect: number, handSize: number): boolean {
  const wrist = hand[WRIST];
  for (const [mcp, pip, tip] of FINGERS) {
    const tipDist = dist(wrist, hand[tip], aspect);
    if (tipDist < dist(wrist, hand[pip], aspect) * 1.15) return false;
    if (dist(hand[mcp], hand[tip], aspect) < handSize * 0.55) return false;
  }
  if (dist(hand[THUMB_TIP], hand[INDEX_MCP], aspect) < handSize * 0.45) return false;
  if (dist(hand[THUMB_TIP], hand[PINKY_MCP], aspect) <= dist(hand[THUMB_IP], hand[PINKY_MCP], aspect)) return false;
  if (dist(hand[INDEX_MCP], hand[PINKY_MCP], aspect) < handSize * 0.45) return false;
  return true;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
