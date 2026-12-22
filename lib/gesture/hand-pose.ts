import type { HandInput, HandPoint, PointDirection } from "@/types/gesture";

/**
 * Single-frame hand pose tests (open palm, closed fist, index point). Pure geometry: no timing, no state.
 * Lengths are compared with the hand's own size, so they do not depend on distance from the camera.
 */

/** MediaPipe hand landmark indices. */
export const WRIST = 0;
export const THUMB_IP = 3;
export const THUMB_TIP = 4;
export const INDEX_MCP = 5;
export const INDEX_PIP = 6;
export const INDEX_TIP = 8;
export const MIDDLE_MCP = 9;
export const MIDDLE_PIP = 10;
export const MIDDLE_TIP = 12;
export const RING_MCP = 13;
export const PINKY_MCP = 17;

type Finger = readonly [mcp: number, pip: number, tip: number];
const INDEX: Finger = [INDEX_MCP, INDEX_PIP, INDEX_TIP];
const OTHER_FINGERS: readonly Finger[] = [
  [MIDDLE_MCP, MIDDLE_PIP, MIDDLE_TIP],
  [RING_MCP, 14, 16],
  [PINKY_MCP, 18, 20],
];
const PALM_POINTS = [WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP] as const;

/** An extended fingertip is at least this much farther from the wrist than its middle joint. */
const EXTENDED_REACH = 1.15;
/** A curled fingertip is nearer to the wrist than its middle joint, by this factor. */
const CURLED_REACH = 0.95;
/**
 * Longest knuckle-to-tip distance of a curled finger (× hand size). A fist measures about 0.2; in a
 * pinch the index tip reaches out to the thumb, which keeps it well above this.
 */
const CURLED_LENGTH = 0.42;
/** In a fist the thumb rests on the fingers: its tip is this close to the index or middle joint (× hand size). */
const TUCKED_THUMB = 0.6;
/** Shortest index knuckle-to-tip vector that counts as pointing (× hand size). Rules out pointing at the camera. */
const POINT_MIN_LENGTH = 0.6;
/** Horizontal has to beat vertical by this factor, so a diagonal or upright finger points nowhere. */
const POINT_AXIS_DOMINANCE = 1.5;

/** Mirrored x, matching what the user sees. */
export function screenX(p: HandPoint): number {
  return 1 - p.x;
}

/** Isotropic distance between two raw landmarks. */
export function dist(a: HandPoint, b: HandPoint, aspect: number): number {
  return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

/** Palm centre in screen coords with x scaled by aspect (isotropic units). */
export function palmCentre(hand: readonly HandPoint[], aspect: number): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const i of PALM_POINTS) {
    x += screenX(hand[i]);
    y += hand[i].y;
  }
  return { x: (x / PALM_POINTS.length) * aspect, y: y / PALM_POINTS.length };
}

function reach(hand: readonly HandPoint[], [, pip, tip]: Finger, aspect: number): number {
  return dist(hand[WRIST], hand[tip], aspect) / Math.max(1e-4, dist(hand[WRIST], hand[pip], aspect));
}

function isCurled(hand: readonly HandPoint[], finger: Finger, aspect: number, handSize: number): boolean {
  return (
    reach(hand, finger, aspect) < CURLED_REACH && dist(hand[finger[0]], hand[finger[2]], aspect) < handSize * CURLED_LENGTH
  );
}

/** The index finger is folded into the palm, so a thumb lying next to its tip is a fist and not a pinch. */
export function isIndexCurled(hand: readonly HandPoint[], aspect: number, handSize: number): boolean {
  return isCurled(hand, INDEX, aspect, handSize);
}

/** All four fingers curled with the thumb tucked over them (thumbs-up is not a fist). Either side of the hand. */
export function isFist(hand: readonly HandPoint[], aspect: number, handSize: number): boolean {
  if (!isIndexCurled(hand, aspect, handSize)) return false;
  if (!OTHER_FINGERS.every((finger) => isCurled(hand, finger, aspect, handSize))) return false;
  const thumb = hand[THUMB_TIP];
  const thumbGap = Math.min(dist(thumb, hand[INDEX_PIP], aspect), dist(thumb, hand[MIDDLE_PIP], aspect));
  return thumbGap < handSize * TUCKED_THUMB;
}

/**
 * True when the palm side faces the camera, from the turning direction wrist → index knuckle → pinky
 * knuckle, which is opposite for the two hands. MediaPipe names the real hand in raw camera images.
 */
export function isPalmFacing({ landmarks, handedness }: HandInput): boolean {
  const wrist = landmarks[WRIST];
  const index = landmarks[INDEX_MCP];
  const pinky = landmarks[PINKY_MCP];
  const turn = (index.x - wrist.x) * (pinky.y - wrist.y) - (index.y - wrist.y) * (pinky.x - wrist.x);
  if (handedness === "Right") return turn < 0;
  if (handedness === "Left") return turn > 0;
  return true; // unknown hand: rely on the finger test alone
}

/**
 * Where the index finger points on the mirrored screen, or null unless ONLY the index finger is
 * extended, long enough on screen, and clearly horizontal. The thumb may do as it likes.
 */
export function pointDirection(hand: readonly HandPoint[], aspect: number, handSize: number): PointDirection | null {
  if (reach(hand, INDEX, aspect) < EXTENDED_REACH) return null;
  if (!OTHER_FINGERS.every((finger) => isCurled(hand, finger, aspect, handSize))) return null;

  const dx = (screenX(hand[INDEX_TIP]) - screenX(hand[INDEX_MCP])) * aspect;
  const dy = hand[INDEX_TIP].y - hand[INDEX_MCP].y;
  if (Math.hypot(dx, dy) < handSize * POINT_MIN_LENGTH) return null;
  if (Math.abs(dx) <= Math.abs(dy) * POINT_AXIS_DOMINANCE) return null;
  return dx > 0 ? "right" : "left";
}

/**
 * All five fingers extended and the hand spread toward the camera (not edge-on):
 *  - index…pinky: tip clearly farther from the wrist than its PIP, and the finger is long
 *    relative to the palm (not curled toward the camera);
 *  - thumb: tip away from the index MCP and farther from the pinky MCP than the thumb IP is;
 *  - knuckle line (index MCP → pinky MCP) wide relative to hand size.
 */
export function isOpenPalm(hand: readonly HandPoint[], aspect: number, handSize: number): boolean {
  for (const finger of [INDEX, ...OTHER_FINGERS]) {
    if (reach(hand, finger, aspect) < EXTENDED_REACH) return false;
    if (dist(hand[finger[0]], hand[finger[2]], aspect) < handSize * 0.55) return false;
  }
  if (dist(hand[THUMB_TIP], hand[INDEX_MCP], aspect) < handSize * 0.45) return false;
  if (dist(hand[THUMB_TIP], hand[PINKY_MCP], aspect) <= dist(hand[THUMB_IP], hand[PINKY_MCP], aspect)) return false;
  return dist(hand[INDEX_MCP], hand[PINKY_MCP], aspect) >= handSize * 0.45;
}
