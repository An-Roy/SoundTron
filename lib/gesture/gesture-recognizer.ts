import type {
  GestureConfig,
  GestureEvent,
  GestureFrameResult,
  GestureLabel,
  HandInput,
  HandView,
  PointDirection,
} from "@/types/gesture";
import {
  dist,
  INDEX_TIP,
  isFist,
  isIndexCurled,
  isOpenPalm,
  isPalmFacing,
  MIDDLE_MCP,
  MIDDLE_TIP,
  palmCentre,
  pointDirection,
  screenX,
  THUMB_TIP,
  WRIST,
} from "./hand-pose";
import { OneEuroFilter } from "./one-euro-filter";

export const DEFAULT_GESTURE_CONFIG: GestureConfig = {
  pinchEnterRatio: 0.32,
  pinchExitRatio: 0.5,
  pinchEnterFrames: 3,
  pinchExitFrames: 4,

  afterPinchMs: 350,

  pointHoldMs: 180,
  pointCooldownMs: 700,
  pointMaxDrift: 0.35, // × hand size
  pointLabelHoldMs: 700,

  fistHoldMs: 500,
  fistCooldownMs: 1200,
  fistReleaseMs: 400,
  fistGraceMs: 120,
  fistAfterPointMs: 400,
  fistMaxDrift: 0.25, // × hand size
  afterFistMs: 500,
  fistLabelHoldMs: 1100,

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

/** A fist passing by, or one that keeps moving, should not flash the HUD. */
const FIST_LABEL_DELAY_MS = 100;

const POINT_LABELS: Record<PointDirection, GestureLabel> = {
  left: "POINT PREV",
  right: "POINT NEXT",
};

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

  /** Latest wrist→middle-finger angle (radians), for palm-hold stability. */
  theta = 0;
  /** True when all five fingers are extended and the palm is open toward the camera. */
  openPalm = false;
  /** True when the hand is closed, whichever side faces the camera. */
  fist = false;
  /** True when the palm side faces the camera. */
  palmFacing = false;
  /** Where the index finger points, when it is the only finger out. */
  point: PointDirection | null = null;

  resetTracking(): void {
    this.present = false;
    this.palm = null;
    this.ratioFilter.reset();
    this.ratio = 1;
    this.pinching = false;
    this.enterCount = 0;
    this.exitCount = 0;
    this.consumed = false;
    this.openPalm = false;
    this.fist = false;
    this.palmFacing = false;
    this.point = null;
  }
}

/** A pose being held still. Moving away from the anchor starts the hold over. */
interface Hold {
  slot: HandSlot;
  startMs: number;
  lastSeenMs: number;
  anchorX: number;
  anchorY: number;
  anchorTheta: number;
}

type Mode =
  | { kind: "none" }
  | { kind: "drag"; slot: HandSlot; lastX: number }
  | { kind: "resize"; startDistance: number };

/**
 * Turns per-frame landmarks for up to two hands into five gestures. When poses compete, the one
 * higher on this list wins and the ones below it are held off:
 *
 *  C) Two-hand resize: both hands pinching. Emits the smoothed ratio of the horizontal
 *     distance between the pinch points to its value when the resize began.
 *  A) Pinch drag: exactly one hand pinching (thumb tip + index tip, scale-invariant ratio
 *     with hysteresis + N-frame debounce). Emits smoothed horizontal palm deltas.
 *  E) Closed fist, palm side to the camera, held still. Fires once, then latches until the hand opens.
 *  D) Open palm held still. Fires once, then latches until the palm is lowered.
 *  B) Index point left / right, with a cooldown between steps.
 *
 * E, D and B need a single hand in view. Pure logic (no DOM, no MediaPipe import).
 */
export class GestureRecognizer {
  private readonly config: GestureConfig;
  private readonly slots: [HandSlot, HandSlot] = [new HandSlot(), new HandSlot()];

  private mode: Mode = { kind: "none" };
  private readonly dragFilter = new OneEuroFilter(1.6, 0.5);
  private readonly distanceFilter = new OneEuroFilter(1.4, 0.4);

  private lastPinchEndMs = -Infinity;

  private fistHold: Hold | null = null;
  /** After a fist fires, the hand must open before another can arm. */
  private fistLatched = false;
  /** When the latched fist was last seen closed. */
  private latchedFistMs = -Infinity;
  private lastFistMs = -Infinity;

  private pointHold: Hold | null = null;
  private pointDir: PointDirection | null = null;
  /** When a pointing finger was last seen, and when it last fired. */
  private pointSeenMs = -Infinity;
  private lastPointMs = -Infinity;

  /** Confirmation shown briefly after a gesture fires. */
  private flash: { label: GestureLabel; untilMs: number } | null = null;

  private palmHold: Hold | null = null;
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
    valid.forEach((hand, i) => this.measureHand(assignment[i], hand, timeMs, aspect));
    for (const slot of this.slots) {
      if (assignment.includes(slot)) continue;
      slot.missingFrames += 1;
      if (slot.missingFrames >= this.config.lostHandFrames && (slot.present || slot.pinching)) slot.resetTracking();
    }

    // 2) Mode transitions: resize (both pinching) > drag (one pinching) > none.
    this.updateMode(events, timeMs);

    // 3) Single-hand poses, highest priority first. A pose that is active keeps the later ones out.
    const single = valid.length === 1 ? assignment[0] : null;
    const pinchBusy = this.mode.kind !== "none" || this.slots.some((s) => s.pinching);
    const fistProgress = this.detectFist(events, timeMs, pinchBusy ? null : single, valid.length);
    const settling = pinchBusy || this.fistHold !== null || timeMs - this.lastPinchEndMs < this.config.afterPinchMs;
    const palmProgress = this.detectPalm(events, timeMs, single, settling);
    this.detectPoint(events, timeMs, single, settling || this.palmHold !== null);

    const views: HandView[] = valid.map((_, i) => ({ pinching: assignment[i].pinching }));
    return { events, label: this.label(timeMs), hands: views, holdProgress: Math.max(fistProgress, palmProgress) };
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
    this.fistHold = null;
    this.fistLatched = false;
    this.latchedFistMs = -Infinity;
    this.lastFistMs = -Infinity;
    this.pointHold = null;
    this.pointDir = null;
    this.pointSeenMs = -Infinity;
    this.lastPointMs = -Infinity;
    this.flash = null;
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

  private measureHand(slot: HandSlot, input: HandInput, timeMs: number, aspect: number): void {
    const hand = input.landmarks;
    slot.present = true;
    slot.missingFrames = 0;
    slot.palm = palmCentre(hand, aspect);
    slot.handSize = Math.max(1e-4, dist(hand[WRIST], hand[MIDDLE_MCP], aspect));
    slot.ratio = slot.ratioFilter.filter(dist(hand[THUMB_TIP], hand[INDEX_TIP], aspect) / slot.handSize, timeMs);
    slot.palmX = slot.palm.x / aspect;
    slot.pinchX = (screenX(hand[THUMB_TIP]) + screenX(hand[INDEX_TIP])) / 2;

    // In a fist the thumb also touches the index tip, but the index is folded into the palm.
    const indexCurled = isIndexCurled(hand, aspect, slot.handSize);
    if (!slot.pinching) {
      slot.enterCount = !indexCurled && slot.ratio < this.config.pinchEnterRatio ? slot.enterCount + 1 : 0;
      if (slot.enterCount >= this.config.pinchEnterFrames) {
        slot.pinching = true;
        slot.enterCount = 0;
        slot.exitCount = 0;
      }
    } else {
      slot.exitCount = indexCurled || slot.ratio > this.config.pinchExitRatio ? slot.exitCount + 1 : 0;
      if (slot.exitCount >= this.config.pinchExitFrames) {
        slot.pinching = false;
        slot.exitCount = 0;
        slot.consumed = false;
        this.lastPinchEndMs = timeMs;
      }
    }

    // Hand angle for hold stability: wrist → midpoint of middle MCP (9) and middle tip (12), aspect-corrected.
    // theta = 0 with fingers pointing straight up; positive when they lean toward the screen right.
    const fingerX = (screenX(hand[MIDDLE_MCP]) + screenX(hand[MIDDLE_TIP])) / 2;
    const fingerY = (hand[MIDDLE_MCP].y + hand[MIDDLE_TIP].y) / 2;
    const wristX = screenX(hand[WRIST]);
    const wristY = hand[WRIST].y;
    slot.theta = Math.atan2((fingerX - wristX) * aspect, wristY - fingerY);
    slot.openPalm = isOpenPalm(hand, aspect, slot.handSize);
    slot.fist = isFist(hand, aspect, slot.handSize);
    slot.palmFacing = isPalmFacing(input);
    slot.point = pointDirection(hand, aspect, slot.handSize);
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

  /** Continues `hold` if the same hand is still near its anchor, otherwise starts a new one here. */
  private track(hold: Hold | null, slot: HandSlot, timeMs: number, maxDrift: number, maxAngle = Infinity): Hold {
    const { x, y } = slot.palm ?? { x: 0, y: 0 };
    if (
      hold?.slot === slot &&
      Math.hypot(x - hold.anchorX, y - hold.anchorY) / slot.handSize <= maxDrift &&
      Math.abs(wrapAngle(slot.theta - hold.anchorTheta)) <= maxAngle
    ) {
      hold.lastSeenMs = timeMs;
      return hold;
    }
    return { slot, startMs: timeMs, lastSeenMs: timeMs, anchorX: x, anchorY: y, anchorTheta: slot.theta };
  }

  // --- Gesture E: closed fist -----------------------------------------------------
  /** `slot` is the only hand in view, or null when there is none or a pinch is active. Returns hold progress 0..1. */
  private detectFist(events: GestureEvent[], timeMs: number, slot: HandSlot | null, handCount: number): number {
    const { fistHoldMs, fistCooldownMs, fistReleaseMs, fistGraceMs, fistAfterPointMs, fistMaxDrift } = this.config;

    // Latch: one event per fist. Dropouts and a wrong palm side do not count as opening the hand.
    if (this.fistLatched) {
      if (this.slots.some((s) => s.present && s.missingFrames === 0 && s.fist)) this.latchedFistMs = timeMs;
      else if (timeMs - this.latchedFistMs >= fistReleaseMs) this.fistLatched = false;
    }

    const blocked =
      this.fistLatched ||
      timeMs - this.lastFistMs < fistCooldownMs ||
      timeMs - this.pointSeenMs < fistAfterPointMs;
    if (blocked || !slot?.fist || !slot.palmFacing) {
      // Ride out a frame or two of lost tracking, but never past a pinch or a second hand.
      const dropout = !blocked && handCount < 2 && !this.slots.some((s) => s.pinching);
      if (!this.fistHold || !dropout || timeMs - this.fistHold.lastSeenMs > fistGraceMs) this.fistHold = null;
      return this.fistHold ? Math.min(1, (this.fistHold.lastSeenMs - this.fistHold.startMs) / fistHoldMs) : 0;
    }

    this.fistHold = this.track(this.fistHold, slot, timeMs, fistMaxDrift);
    const progress = (timeMs - this.fistHold.startMs) / fistHoldMs;
    if (progress < 1) return progress;

    this.fistHold = null;
    this.fistLatched = true;
    this.latchedFistMs = timeMs;
    this.lastFistMs = timeMs;
    this.flash = { label: "FIST", untilMs: timeMs + this.config.fistLabelHoldMs };
    events.push({ type: "fist" });
    return 0;
  }

  // --- Gesture D: open-palm play / pause ------------------------------------------
  /** Returns hold progress 0..1. */
  private detectPalm(events: GestureEvent[], timeMs: number, slot: HandSlot | null, blocked: boolean): number {
    const isPalm = slot !== null && slot.openPalm;

    // Latch: after a toggle, require the pose to be left for a few frames (or the hand to go).
    if (this.palmLatched) {
      this.palmReleaseCount = isPalm ? 0 : this.palmReleaseCount + 1;
      if (this.palmReleaseCount >= this.config.palmReleaseFrames) this.palmLatched = false;
    }
    // Opening the hand after a fist is not a play / pause: that palm has to be lowered first.
    if (isPalm && this.justMadeFist(timeMs)) {
      this.palmLatched = true;
      this.palmReleaseCount = 0;
    }

    if (blocked || !isPalm || this.palmLatched || timeMs - this.lastPalmMs < this.config.palmCooldownMs) {
      this.palmHold = null;
      return 0;
    }

    this.palmHold = this.track(this.palmHold, slot, timeMs, this.config.palmMaxDrift, this.config.palmMaxAngleDrift);
    const progress = (timeMs - this.palmHold.startMs) / this.config.palmHoldMs;
    if (progress < 1) return progress;

    this.palmHold = null;
    this.palmLatched = true;
    this.palmReleaseCount = 0;
    this.lastPalmMs = timeMs;
    this.flash = { label: "PALM", untilMs: timeMs + this.config.palmLabelHoldMs };
    events.push({ type: "palm-toggle" });
    return 0;
  }

  // --- Gesture B: 4-way index point --------------------------------------------------
  private detectPoint(events: GestureEvent[], timeMs: number, slot: HandSlot | null, blocked: boolean): void {
    const direction = slot?.point ?? null;
    // Closing into a pinch passes through a pointing shape.
    const closing = slot !== null && slot.ratio < this.config.pinchExitRatio;
    if (blocked || !slot || direction === null || closing || this.justMadeFist(timeMs)) {
      this.pointHold = null;
      this.pointDir = null;
      return;
    }

    this.pointSeenMs = timeMs;
    this.pointHold = this.track(direction === this.pointDir ? this.pointHold : null, slot, timeMs, this.config.pointMaxDrift);
    this.pointDir = direction;
    if (timeMs - this.pointHold.startMs < this.config.pointHoldMs) return;
    if (timeMs - this.lastPointMs < this.config.pointCooldownMs) return;

    this.lastPointMs = timeMs;
    this.flash = { label: POINT_LABELS[direction], untilMs: timeMs + this.config.pointLabelHoldMs };
    events.push({ type: "point", direction });
  }

  /** The hand is opening after a fist fired (or still closed from it). */
  private justMadeFist(timeMs: number): boolean {
    return timeMs - this.latchedFistMs < this.config.afterFistMs;
  }

  private label(timeMs: number): GestureLabel {
    if (this.mode.kind === "resize") return "RESIZE WINDOW";
    if (this.mode.kind === "drag") return "PINCH DRAG";
    if (this.fistHold && this.fistHold.lastSeenMs - this.fistHold.startMs >= FIST_LABEL_DELAY_MS) return "FIST HOLD";
    if (this.palmHold) return "PALM HOLD";
    if (this.flash && timeMs < this.flash.untilMs) return this.flash.label;
    const anyHand = this.slots.some((s) => s.present && s.missingFrames < this.config.lostHandFrames);
    return anyHand ? "IDLE" : "NO HAND";
  }
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
