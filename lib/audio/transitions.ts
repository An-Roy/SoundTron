import type { MasterLayer, MasterTransition, TransitionId } from "@/types/audio";
import { clamp } from "./time";

/** Layers whose edges are this close count as touching. */
const TOUCH_SEC = 0.05;
/** Automation resolution: straight segments per fade. */
const STEPS = 24;
/** A riser needs at least this much room before its layer comes in. */
const RISER_MIN_SEC = 0.1;

export const TRANSITION_MIN_SEC = 0.1;
export const TRANSITION_MAX_SEC = 16;

/**
 * Where a layer's sound stands at one moment of a transition.
 * `open` runs from muffled (0) to full range (1). `thin` runs from full bass (0) to no bass (1), and
 * above 1 the cut climbs on into the mids.
 */
interface Shape {
  gain: number;
  open: number;
  thin: number;
  echo: number;
}

type Fade = (x: number) => Partial<Shape>;

export interface TransitionInfo {
  id: TransitionId;
  name: string;
  description: string;
  /** Both layers sound during the transition, so touching layers are moved to overlap by its length. */
  overlaps: boolean;
  /** Shape of the layer coming in / going out, by progress 0–1. Absent: that layer is left alone. */
  enter?: Fade;
  leave?: Fade;
}

/** 0 before `from`, 1 after `to`, straight in between. */
const ramp = (x: number, from: number, to: number) => clamp((x - from) / (to - from), 0, 1);
const riseEqualPower = (x: number) => Math.sin((x * Math.PI) / 2);
const fallEqualPower = (x: number) => Math.cos((x * Math.PI) / 2);

/** In the order of TRANSITION_IDS. */
export const TRANSITIONS: readonly TransitionInfo[] = [
  {
    id: "cut",
    name: "Cut",
    description: "No transition: the layer starts dead on its edge",
    overlaps: false,
  },
  {
    id: "crossfade",
    name: "Crossfade",
    description: "Even volume fade from one layer to the next",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(x) }),
    leave: (x) => ({ gain: fallEqualPower(x) }),
  },
  {
    id: "filter",
    name: "Filter",
    description: "The old layer muffles away while the new one opens up",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0, 0.5)), open: x }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.5, 1)), open: 1 - x }),
  },
  {
    id: "bass",
    name: "Bass swap",
    description: "Both play together and the low end changes hands halfway",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0, 0.35)), thin: 1 - ramp(x, 0.45, 0.55) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.65, 1)), thin: ramp(x, 0.45, 0.55) }),
  },
  {
    id: "echo",
    name: "Echo out",
    description: "The old layer drops out into echoes under the new one",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0.1, 0.6)) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.4, 0.7)), echo: 0.7 * ramp(x, 0, 0.3) * (1 - ramp(x, 0.7, 0.95)) }),
  },
  {
    id: "breath",
    name: "Breath",
    description: "Fades to silence, then the new layer rises",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0.5, 1)) }),
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0, 0.5)) }),
  },
  {
    id: "riser",
    name: "Riser",
    description: "A sweep of filtered noise builds up and lands on the new layer",
    overlaps: false,
  },
  {
    id: "tape-stop",
    name: "Tape stop",
    description: "The old layer slows to a halt like a braked record, then the new one hits",
    overlaps: false,
    // The slowdown itself is `LayerPlan.brakeSec`; this only takes the last rumble away.
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.85, 1)) }),
  },
  {
    id: "filter-sweep",
    name: "Filter sweep",
    description: "The new layer opens up through a low-pass while a high-pass sweeps the old one away",
    overlaps: true,
    enter: (x) => ({ gain: riseEqualPower(ramp(x, 0, 0.4)), open: x }),
    // Rises exponentially, which the ear hears as an even sweep.
    leave: (x) => ({ gain: fallEqualPower(ramp(x, 0.6, 1)), thin: 18 ** x - 1 }),
  },
];

const INFO = new Map(TRANSITIONS.map((t) => [t.id, t]));

export function transitionInfo(id: TransitionId): TransitionInfo {
  return INFO.get(id) ?? TRANSITIONS[0];
}

/** One automation point, in arrangement seconds. */
export interface PlanPoint extends Shape {
  t: number;
}

/** Everything needed to play one layer: where it sits, and how its sound moves. */
export interface LayerPlan {
  startSec: number;
  endSec: number;
  /** Length of one repeat. */
  loopSec: number;
  /** Over this long, up to `endSec`, playback slows from full speed to a standstill. 0: no tape stop. */
  brakeSec: number;
  /** In time order. Before the first point the first values hold; after the last, the last do. */
  points: PlanPoint[];
}

/** When a riser sounds, in arrangement seconds. */
export interface RiserPlan {
  startSec: number;
  endSec: number;
}

export const layerEnd = (layer: MasterLayer) => layer.masterOffsetSec + layer.clipSec;

/** Length of the whole arrangement. */
export const arrangementEnd = (layers: readonly MasterLayer[]) => layers.reduce((end, l) => Math.max(end, layerEnd(l)), 0);

const NEUTRAL: Shape = { gain: 1, open: 1, thin: 0, echo: 0 };

/**
 * Works out each layer's automation from the layout and its transitions.
 *
 * The outgoing side of a transition is its `fromLayerId`. When that layer runs straight into the new
 * one, so do any others stacked with it, and they leave the same way. Layers that carry on underneath
 * the new one are left alone, so stacking still works.
 */
export function planLayers(layers: readonly MasterLayer[], transitions: readonly MasterTransition[]): Map<string, LayerPlan> {
  return new Map(layers.map((layer) => [layer.id, planLayer(layer, layers, transitions)]));
}

function planLayer(layer: MasterLayer, layers: readonly MasterLayer[], transitions: readonly MasterTransition[]): LayerPlan {
  const startSec = layer.masterOffsetSec;
  const endSec = layerEnd(layer);
  const fades: Array<{ from: number; length: number; shape: Fade }> = [];
  let brakeSec = 0;

  const incoming = transitions.find((t) => t.toLayerId === layer.id);
  const enter = incoming && transitionInfo(incoming.type).enter;
  if (incoming && enter) fades.push({ from: startSec, length: Math.min(incoming.durationSec, layer.clipSec), shape: enter });

  for (const transition of outgoingTransitions(layer, layers, transitions)) {
    const length = Math.min(transition.durationSec, layer.clipSec);
    const { leave } = transitionInfo(transition.type);
    if (leave) fades.push({ from: endSec - length, length, shape: leave });
    if (transition.type === "tape-stop") brakeSec = Math.max(brakeSec, length);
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
  return { startSec, endSec, loopSec: layer.durationSec, brakeSec, points: points.length > 0 ? points : [{ t: startSec, ...NEUTRAL }] };
}

/** The transitions this layer goes out through: those that name it, else the one it is stacked into. */
function outgoingTransitions(
  layer: MasterLayer,
  layers: readonly MasterLayer[],
  transitions: readonly MasterTransition[],
): MasterTransition[] {
  const byId = new Map(layers.map((l) => [l.id, l]));
  const named = transitions.filter((t) => {
    const to = byId.get(t.toLayerId);
    return t.fromLayerId === layer.id && to !== undefined && !playsOnPast(layer, to);
  });
  if (named.length > 0) return named;

  let latest: { transition: MasterTransition; startSec: number } | null = null;
  for (const transition of transitions) {
    const to = byId.get(transition.toLayerId);
    const from = transition.fromLayerId === null ? undefined : byId.get(transition.fromLayerId);
    if (!to || !from || !takesOverFrom(to, from) || !takesOverFrom(to, layer)) continue;
    if (!latest || to.masterOffsetSec > latest.startSec) latest = { transition, startSec: to.masterOffsetSec };
  }
  return latest ? [latest.transition] : [];
}

/** Risers build up to the moment their layer comes in, as far as there is room before it. */
export function planRisers(layers: readonly MasterLayer[], transitions: readonly MasterTransition[]): Map<string, RiserPlan> {
  const plans = new Map<string, RiserPlan>();
  for (const { id, type, toLayerId, durationSec } of transitions) {
    if (type !== "riser") continue;
    const endSec = layers.find((l) => l.id === toLayerId)?.masterOffsetSec ?? 0;
    const startSec = Math.max(0, endSec - durationSec);
    if (endSec - startSec >= RISER_MIN_SEC) plans.set(id, { startSec, endSec });
  }
  return plans;
}

/** True when `layer` is still sounding after `next` has ended, i.e. it runs on underneath. */
export function playsOnPast(layer: MasterLayer, next: MasterLayer): boolean {
  return layerEnd(layer) > layerEnd(next) + 1e-6;
}

/** True when `previous` runs straight into `next`. Samples and drums are separate lines. */
function takesOverFrom(next: MasterLayer, previous: MasterLayer): boolean {
  if (next.id === previous.id || next.kind !== previous.kind || previous.masterOffsetSec >= next.masterOffsetSec) return false;
  return layerEnd(previous) >= next.masterOffsetSec - TOUCH_SEC && !playsOnPast(previous, next);
}

/** The layer that `id` follows on its own line, even across a gap. Null when it comes first. */
export function predecessorOf(layers: readonly MasterLayer[], id: string): MasterLayer | null {
  const target = layers.find((l) => l.id === id);
  if (!target) return null;
  return layers
    .filter((l) => l.id !== id && l.kind === target.kind && l.masterOffsetSec < target.masterOffsetSec && !playsOnPast(l, target))
    .reduce<MasterLayer | null>((a, b) => (a && layerEnd(a) >= layerEnd(b) ? a : b), null);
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

/** Layers together with the transitions between them. */
export interface Arrangement {
  layers: MasterLayer[];
  masterTransitions: MasterTransition[];
}

/** A transition to put on a layer; "cut" takes the current one off. */
export interface TransitionRequest {
  id: string;
  type: TransitionId;
  fromLayerId: string | null;
  toLayerId: string;
  durationSec: number;
}

/**
 * Sets the transition into a layer, replacing the one it had. Two layers can only blend while both
 * sound, so when the layer touches the one before it, it slides to overlap by exactly the transition
 * length (or back to the edge, for transitions that need no overlap), and everything after it moves
 * along. Drums never slide off the grid: the earlier loop plays on for the length of the transition
 * instead. A layer the user has placed apart, or stacked, stays where it is.
 */
export function withTransition({ layers, masterTransitions }: Arrangement, request: TransitionRequest): Arrangement {
  const { id, type, fromLayerId, toLayerId, durationSec } = request;
  const target = layers.find((l) => l.id === toLayerId);
  if (!target) return { layers, masterTransitions };
  const previous = masterTransitions.find((t) => t.toLayerId === toLayerId);
  const others = masterTransitions.filter((t) => t !== previous);
  const transitions = type === "cut" ? others : [...others, { id, type, fromLayerId, toLayerId, durationSec }];

  const start = target.masterOffsetSec;
  const oldOverlap = previous && transitionInfo(previous.type).overlaps ? previous.durationSec : 0;
  const joined = layers
    .filter((l) => takesOverFrom(target, l) && layerEnd(l) <= start + Math.min(oldOverlap, l.clipSec, target.clipSec) + TOUCH_SEC)
    .reduce<MasterLayer | null>((a, b) => (a && layerEnd(a) >= layerEnd(b) ? a : b), null);
  if (!joined) return { layers, masterTransitions: transitions };

  const from = layers.find((l) => l.id === fromLayerId);
  const overlap = transitionInfo(type).overlaps && from && takesOverFrom(target, from) ? durationSec : 0;

  if (target.kind === "drums") {
    const clipSec = start + Math.min(overlap, target.clipSec) - joined.masterOffsetSec;
    return { layers: layers.map((l) => (l.id === joined.id ? { ...l, clipSec } : l)), masterTransitions: transitions };
  }

  const shift = layerEnd(joined) - Math.min(overlap, joined.clipSec, target.clipSec) - start;
  return {
    layers: layers.map((l) => {
      const moves = l.id === toLayerId || (l.kind === target.kind && l.masterOffsetSec >= start && l.id !== joined.id);
      return moves ? { ...l, masterOffsetSec: Math.max(0, l.masterOffsetSec + shift) } : l;
    }),
    masterTransitions: transitions,
  };
}

/**
 * Keeps transitions attached to layers that still make sense after a change to the layout. One whose
 * incoming layer is gone goes too. One whose outgoing layer is gone, now comes later, or was moved away
 * (`movedId`) picks up whichever layer comes before instead.
 */
export function relinkTransitions({ layers, masterTransitions }: Arrangement, movedId?: string): MasterTransition[] {
  return masterTransitions.flatMap((transition) => {
    const to = layers.find((l) => l.id === transition.toLayerId);
    if (!to) return [];
    const from = layers.find((l) => l.id === transition.fromLayerId);
    if (from && from.masterOffsetSec < to.masterOffsetSec) {
      const moved = movedId === from.id || movedId === to.id;
      if (!moved || from.kind !== to.kind || takesOverFrom(to, from)) return [transition];
    }
    const fromLayerId = predecessorOf(layers, to.id)?.id ?? null;
    return [fromLayerId === transition.fromLayerId ? transition : { ...transition, fromLayerId }];
  });
}
