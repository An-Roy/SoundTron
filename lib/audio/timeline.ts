import type { MasterLayer, StudioSnapshot } from "@/types/audio";
import { layerEnd } from "./transitions";

/** Layout rules of the Master timeline, shared by mouse drags (MasterTimeline) and hand gestures (GesturePanel). */

/** Shortest stretch of time the timeline shows. */
const MIN_VIEW_SEC = 16;

/** A layer being moved or resized, shown on the timeline before it is committed to the engine. */
export interface LayerPreview {
  id: string;
  startSec: number;
  clipSec: number;
}

/** Seconds across the full width of the timeline. */
export function timelineViewSec(durationSec: number): number {
  return Math.max(MIN_VIEW_SEC, durationSec * 1.2);
}

/** Length of a beat while snapping is on and the Master tempo is known, else null. */
export function timelineBeatSec({ snapToBars, master }: StudioSnapshot): number | null {
  return snapToBars && master.bpm ? 60 / master.bpm : null;
}

interface SnapOptions {
  /** How near another edge has to be to pull. */
  reachSec: number;
  beatSec: number | null;
  /** The pin also pulls, unless null. */
  pinSec: number | null;
}

/**
 * How far to shift a layer so it lands on the nearest edge of another layer (or the pin) within reach,
 * else on the nearest beat. `edges` are the layer's edges that move together.
 */
export function snapOffset(
  layers: readonly MasterLayer[],
  id: string,
  edges: readonly number[],
  { reachSec, beatSec, pinSec }: SnapOptions,
): number {
  const targets = pinSec === null ? [0] : [0, pinSec];
  for (const other of layers) if (other.id !== id) targets.push(other.timelineStartSec, layerEnd(other));
  let best: number | null = null;
  for (const edge of edges) {
    for (const target of targets) {
      const delta = target - edge;
      if (Math.abs(delta) <= reachSec && (best === null || Math.abs(delta) < Math.abs(best))) best = delta;
    }
  }
  if (best !== null) return best;
  return beatSec ? Math.round(edges[0] / beatSec) * beatSec - edges[0] : 0;
}
