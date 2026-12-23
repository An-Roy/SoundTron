import type { MasterLayer, SnippetTransition, TransitionPreset } from "@/types/audio";
import { clamp } from "./time";

/** Snippets whose edges are this close count as touching. */
const TOUCH_SEC = 0.05;
/** Automation resolution: straight segments per fade. */
const STEPS = 24;

export const TRANSITION_MIN_SEC = 0.1;
export const TRANSITION_MAX_SEC = 16;

/**
 * Where a snippet's sound stands at one moment of a transition.
 * `open` runs from muffled (0) to full range (1); `thin` from full bass (0) to no bass (1).
 */
interface Shape {
  gain: number;
  open: number;
  thin: number;
  echo: number;
}

export interface TransitionInfo {
  id: TransitionPreset;
  name: string;
  description: string;
  /** Shape of the snippet coming in / going out, by progress 0–1. */
  enter: (x: number) => Partial<Shape>;
  leave: (x: number) => Partial<Shape>;
}

/** 0 before `from`, 1 after `to`, straight in between. */
const ramp = (x: number, from: number, to: number) => clamp((x - from) / (to - from), 0, 1);
const riseEqualPower = (x: number) => Math.sin((x * Math.PI) / 2);
const fallEqualPower = (x: number) => Math.cos((x * Math.PI) / 2);

export const TRANSITIONS: readonly TransitionInfo[] = [
  {
    id: "cut",
    name: "Cut",
    description: "No transition: the snippet starts dead on its edge",
    enter: () => ({}),
    leave: () => ({}),
  },
  {
    id: "smooth",
    name: "Smooth",
    description: "Even crossfade from one snippet to the next",
    enter: (x) => ({ gain: riseEqualPower(x) }),
    leave: (x) => ({ gain: fallEqualPower(x) }),
  },
  {
    id: "filter",
    name: "Filter",
    description: "The old snippet muffles away while the new one opens up",
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0, 0.5)), open: x }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.5, 1)), open: 1 - x }),
  },
  {
    id: "bass",
    name: "Bass swap",
    description: "Both play together and the low end changes hands halfway",
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0, 0.35)), thin: 1 - ramp(x, 0.45, 0.55) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.65, 1)), thin: ramp(x, 0.45, 0.55) }),
  },
  {
    id: "echo",
    name: "Echo out",
    description: "The old snippet drops out into echoes under the new one",
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0.1, 0.6)) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.4, 0.7)), echo: 0.7 * ramp(x, 0, 0.3) * (1 - ramp(x, 0.7, 0.95)) }),
  },
  {
    id: "breath",
    name: "Breath",
    description: "Fades to silence, then the new snippet rises",
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0.5, 1)) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0, 0.5)) }),
  },
];

const PRESETS = new Map(TRANSITIONS.map((t) => [t.id, t]));

/** One automation point, in arrangement seconds. */
export interface PlanPoint extends Shape {
  t: number;
}

/** Everything needed to play one snippet: where it sits, and how its sound moves. */
export interface LayerPlan {
  startSec: number;
  endSec: number;
  /** Length of one repeat. */
  loopSec: number;
  /** In time order. Before the first point the first values hold; after the last, the last do. */
  points: PlanPoint[];
}

export const layerEnd = (layer: MasterLayer) => layer.timelineStartSec + layer.clipSec;

/** Length of the whole arrangement. */
export const arrangementEnd = (layers: readonly MasterLayer[]) => layers.reduce((end, l) => Math.max(end, layerEnd(l)), 0);

const NEUTRAL: Shape = { gain: 1, open: 1, thin: 0, echo: 0 };

/**
 * Works out each snippet's automation from the layout alone.
 *
 * A snippet's transition describes how it takes over from the one before. "The one before" is any
 * snippet that started earlier and ends while the new one plays (or right where it begins). Snippets
 * that carry on underneath are left alone, so stacking still works. Samples and drums are separate
 * lines: a sample never hands over to a drum loop, or the other way round.
 */
export function planLayers(layers: readonly MasterLayer[]): Map<string, LayerPlan> {
  return new Map(layers.map((layer) => [layer.id, planLayer(layer, layers)]));
}

function planLayer(layer: MasterLayer, layers: readonly MasterLayer[]): LayerPlan {
  const startSec = layer.timelineStartSec;
  const endSec = layerEnd(layer);
  const fades: Array<{ from: number; length: number; shape: TransitionInfo["enter"] }> = [];

  const enter = PRESETS.get(layer.transition.preset);
  if (enter && enter.id !== "cut") {
    fades.push({ from: startSec, length: Math.min(layer.transition.durationSec, layer.clipSec), shape: enter.enter });
  }

  // The latest arrival is the one this snippet hands over to.
  const next = layers
    .filter((other) => other.transition.preset !== "cut" && takesOverFrom(other, layer))
    .reduce<MasterLayer | null>((a, b) => (a && a.timelineStartSec >= b.timelineStartSec ? a : b), null);
  const leave = next && PRESETS.get(next.transition.preset);
  if (next && leave) {
    const length = Math.min(next.transition.durationSec, layer.clipSec);
    fades.push({ from: endSec - length, length, shape: leave.leave });
  }

  const times = new Set<number>();
  for (const { from, length } of fades) {
    for (let i = 0; i <= STEPS; i++) times.add(from + (i / STEPS) * length);
  }
  const points = [...times]
    .sort((a, b) => a - b)
    .map((t) => {
      const point: PlanPoint = { t, ...NEUTRAL };
      for (const { from, length, shape } of fades) {
        const s = { ...NEUTRAL, ...shape(clamp((t - from) / length, 0, 1)) };
        point.gain *= s.gain;
        point.open = Math.min(point.open, s.open);
        point.thin = Math.max(point.thin, s.thin);
        point.echo = Math.max(point.echo, s.echo);
      }
      return point;
    });
  return { startSec, endSec, loopSec: layer.durationSec, points: points.length > 0 ? points : [{ t: startSec, ...NEUTRAL }] };
}

function takesOverFrom(next: MasterLayer, previous: MasterLayer): boolean {
  if (next.id === previous.id || next.kind !== previous.kind || previous.timelineStartSec >= next.timelineStartSec) return false;
  const end = layerEnd(previous);
  return end >= next.timelineStartSec - TOUCH_SEC && end <= layerEnd(next) + 1e-6;
}

/** The plan's values at any moment, interpolated between points. */
export function planAt({ points }: LayerPlan, t: number): PlanPoint {
  const after = points.findIndex((p) => p.t > t);
  if (after === 0) return { ...points[0], t };
  if (after === -1) return { ...points[points.length - 1], t };
  const a = points[after - 1];
  const b = points[after];
  const k = (t - a.t) / (b.t - a.t);
  const mix = (x: number, y: number) => x + (y - x) * k;
  return { t, gain: mix(a.gain, b.gain), open: mix(a.open, b.open), thin: mix(a.thin, b.thin), echo: mix(a.echo, b.echo) };
}

/**
 * Sets a snippet's transition. Two snippets can only blend while both sound, so when the snippet
 * touches the one before it, it slides to overlap by exactly the transition length, and everything
 * after it moves along. Drums never slide off the grid: the earlier loop plays on for the length of
 * the transition instead. A snippet the user has placed apart, or stacked, stays where it is.
 */
export function withTransition(
  layers: readonly MasterLayer[],
  id: string,
  transition: SnippetTransition,
): MasterLayer[] {
  const target = layers.find((l) => l.id === id);
  if (!target) return [...layers];
  const overlapOf = (t: SnippetTransition) => (t.preset === "cut" ? 0 : t.durationSec);
  const start = target.timelineStartSec;
  const joined = layers
    .filter((l) => {
      const reach = Math.min(overlapOf(target.transition), l.clipSec, target.clipSec);
      return takesOverFrom(target, l) && layerEnd(l) <= start + reach + TOUCH_SEC;
    })
    .reduce<MasterLayer | null>((a, b) => (a && layerEnd(a) >= layerEnd(b) ? a : b), null);

  if (joined && target.kind === "drums") {
    const clipSec = start + Math.min(overlapOf(transition), target.clipSec) - joined.timelineStartSec;
    return layers.map((l) => (l.id === id ? { ...l, transition } : l.id === joined.id ? { ...l, clipSec } : l));
  }

  const shift = joined
    ? layerEnd(joined) - Math.min(overlapOf(transition), joined.clipSec, target.clipSec) - start
    : 0;
  return layers.map((l) => {
    const moves = l.id === id || (l.kind === target.kind && l.timelineStartSec >= start && l.id !== joined?.id);
    return {
      ...l,
      timelineStartSec: moves ? Math.max(0, l.timelineStartSec + shift) : l.timelineStartSec,
      transition: l.id === id ? transition : l.transition,
    };
  });
}
