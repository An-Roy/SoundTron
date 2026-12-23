"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { CLIP_MAX_SEC, CLIP_MIN_SEC } from "@/lib/audio/master-track";
import { clamp, formatTime } from "@/lib/audio/time";
import { snapOffset, timelineBeatSec, timelineViewSec, type LayerPreview } from "@/lib/audio/timeline";
import { layerEnd, playsOnPast, transitionInfo } from "@/lib/audio/transitions";
import type { MasterLayer, MasterTransition, StudioSnapshot } from "@/types/audio";

interface MasterTimelineProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  /** A layer being moved or resized by hand gesture. */
  gesturePreview: LayerPreview | null;
}

/** Edges within this many pixels of another edge (or the pin) stick to it. */
const MAGNET_PX = 7;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300];

type Drag =
  | { kind: "pin"; sec: number }
  | { kind: "move" | "trim" | "trim-start"; id: string; grabSec: number; startSec: number; clipSec: number };

/**
 * The Master Track laid out left to right, one lane per snippet. Drag a snippet to choose when it
 * plays, drag its right edge to trim or repeat it (drums also have a front edge), and drag the ruler or the pin to move the pin.
 * A drag previews on screen and is sent to the engine on release, so playback is cut over only once.
 */
export function MasterTimeline({ engine, snapshot, gesturePreview }: MasterTimelineProps) {
  const { layers, masterTransitions, durationSec, selectedLayerId } = snapshot.master;
  const areaRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);

  // The scale follows the committed layout, so it holds still during a drag.
  const viewSec = timelineViewSec(durationSec);
  const percent = (sec: number) => `${(sec / viewSec) * 100}%`;
  const tickStep = TICK_STEPS.find((step) => viewSec / step <= 12) ?? 600;
  const ticks = Array.from({ length: Math.floor(viewSec / tickStep) + 1 }, (_, i) => i * tickStep);
  const beatSec = timelineBeatSec(snapshot);

  const width = () => areaRef.current?.getBoundingClientRect().width ?? 1;
  const secAt = (e: PointerEvent) => {
    const left = areaRef.current?.getBoundingClientRect().left ?? 0;
    return clamp(((e.clientX - left) / width()) * viewSec, 0, viewSec);
  };

  /** Nearest edge of another snippet (or the pin) within reach, else the nearest beat. `edges` move together. */
  const snap = (id: string, edges: number[]): number =>
    snapOffset(layers, id, edges, {
      reachSec: (MAGNET_PX / width()) * viewSec,
      beatSec,
      pinSec: engine.getMasterPositionSec(),
    });

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const layer = layers.find((l) => l.id === target.closest<HTMLElement>("[data-clip]")?.dataset.clip);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (layer) {
      engine.selectMasterLayer(layer.id);
      setDrag({
        kind: target.closest("[data-trim]") ? "trim" : target.closest("[data-trim-start]") ? "trim-start" : "move",
        id: layer.id,
        grabSec: secAt(e),
        startSec: layer.masterOffsetSec,
        clipSec: layer.clipSec,
      });
    } else if (target.closest("[data-pin]")) {
      setDrag({ kind: "pin", sec: Math.min(secAt(e), durationSec) });
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    if (drag.kind === "pin") {
      setDrag({ kind: "pin", sec: Math.min(secAt(e), durationSec) });
      return;
    }
    const layer = layers.find((l) => l.id === drag.id);
    if (!layer) return;
    const delta = secAt(e) - drag.grabSec;
    // Ignore the wobble of a plain click.
    if (Math.abs((delta / viewSec) * width()) < 3 && drag.startSec === layer.masterOffsetSec && drag.clipSec === layer.clipSec) return;
    if (drag.kind === "move") {
      const start = layer.masterOffsetSec + delta;
      setDrag({ ...drag, startSec: Math.max(0, start + snap(layer.id, [start, start + layer.clipSec])) });
    } else if (drag.kind === "trim-start") {
      const end = layerEnd(layer);
      const start = layer.masterOffsetSec + delta;
      const startSec = clamp(start + snap(layer.id, [start]), 0, end - CLIP_MIN_SEC);
      setDrag({ ...drag, startSec, clipSec: end - startSec });
    } else {
      const end = layerEnd(layer) + delta;
      const clipSec = end + snap(layer.id, [end]) - layer.masterOffsetSec;
      setDrag({ ...drag, clipSec: clamp(clipSec, CLIP_MIN_SEC, CLIP_MAX_SEC) });
    }
  };

  const onPointerUp = () => {
    if (!drag) return;
    if (drag.kind === "pin") engine.seekMaster(drag.sec);
    else if (drag.kind === "move") engine.moveMasterLayer(drag.id, drag.startSec);
    else if (drag.kind === "trim-start") engine.trimMasterDrumsStart(drag.id, drag.startSec);
    else engine.trimMasterLayer(drag.id, drag.clipSec);
    setDrag(null);
  };

  /** Arrow keys: left / right nudge by a beat (Shift: change the length), up / down change the selection. */
  const onClipKeyDown = (e: KeyboardEvent, layer: MasterLayer) => {
    const direction = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const step = direction * (beatSec ?? 0.1);
    if (direction !== 0 && e.shiftKey) engine.trimMasterLayer(layer.id, layer.clipSec + step);
    else if (direction !== 0) engine.moveMasterLayer(layer.id, layer.masterOffsetSec + step);
    else if (e.key === "ArrowDown") engine.cycleMasterLayer(1);
    else if (e.key === "ArrowUp") engine.cycleMasterLayer(-1);
    else if (e.key === "Delete") engine.removeMasterLayer(layer.id);
    else return;
    e.preventDefault();
  };

  return (
    <div className="well scroller relative h-[136px] min-w-0">
      <div
        ref={areaRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)}
        className="relative min-h-full select-none overflow-x-clip"
      >
        <div data-pin className="sticky top-0 z-20 h-5 cursor-col-resize touch-none border-b border-ink/30 bg-putty-dark" title="Click or drag to move the pin">
          {ticks.map((sec) => (
            <span
              key={sec}
              style={{ left: percent(sec) }}
              className="absolute inset-y-0 border-l border-ink/40 pl-1 text-[9px] leading-5 tabular-nums text-ink-soft"
            >
              {formatTime(sec)}
            </span>
          ))}
        </div>

        <ul aria-label="Snippets" role="listbox">
          {layers.map((layer, i) => {
            const incoming = masterTransitions.find((t) => t.toLayerId === layer.id) ?? null;
            const tapeStop =
              masterTransitions.find((t) => {
                const to = layers.find((l) => l.id === t.toLayerId);
                return t.fromLayerId === layer.id && t.type === "tape-stop" && to !== undefined && !playsOnPast(layer, to);
              }) ?? null;
            const riserSec = incoming?.type === "riser" ? Math.min(incoming.durationSec, layer.masterOffsetSec) : 0;
            const dragged = drag && drag.kind !== "pin" && drag.id === layer.id ? drag : gesturePreview?.id === layer.id ? gesturePreview : null;
            return (
              <li key={layer.id} role="presentation" className="relative h-7 border-b border-ink/15">
                {riserSec > 0 && !dragged && (
                  <svg
                    aria-hidden
                    viewBox="0 0 10 10"
                    preserveAspectRatio="none"
                    style={{ left: percent(layer.masterOffsetSec - riserSec), width: percent(riserSec) }}
                    className="pointer-events-none absolute inset-y-0.5 h-6"
                  >
                    <path d="M0 10Q7 9 10 0V10Z" fill="#9E3A4D" fillOpacity="0.75" />
                  </svg>
                )}
                <Clip
                  layer={layer}
                  number={i + 1}
                  incoming={incoming}
                  tapeStop={tapeStop}
                  peaks={engine.getMasterLayerPeaks(layer.id)}
                  startSec={dragged?.startSec ?? layer.masterOffsetSec}
                  clipSec={dragged?.clipSec ?? layer.clipSec}
                  viewSec={viewSec}
                  selected={layer.id === selectedLayerId}
                  onSelect={() => engine.selectMasterLayer(layer.id)}
                  onKeyDown={(e) => onClipKeyDown(e, layer)}
                />
              </li>
            );
          })}
        </ul>
        <Pin engine={engine} viewSec={viewSec} heldSec={drag?.kind === "pin" ? drag.sec : null} />
      </div>
      {layers.length === 0 && (
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center px-4 pt-5 text-center font-serif text-xl italic text-ink-soft">
          Grab a sample from the source deck and it lands here
        </p>
      )}
    </div>
  );
}

interface ClipProps {
  layer: MasterLayer;
  /** Counts from 1, as in the rack. What voice commands call this layer. */
  number: number;
  /** The transition into this layer, and the tape stop at its end, if any. */
  incoming: MasterTransition | null;
  tapeStop: MasterTransition | null;
  peaks: Float32Array | null;
  startSec: number;
  clipSec: number;
  viewSec: number;
  selected: boolean;
  onSelect: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

function Clip({ layer, number, incoming, tapeStop, peaks, startSec, clipSec, viewSec, selected, onSelect, onKeyDown }: ClipProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { kind, trackTitle, durationSec, pitchSemitones, muted } = layer;
  const wave = useMemo(() => (peaks ? peaksPath(peaks) : ""), [peaks]);
  const repeats = Math.ceil(clipSec / durationSec - 0.001);
  const fadeSec = incoming && transitionInfo(incoming.type).enter ? Math.min(incoming.durationSec, clipSec) : 0;
  const brakeSec = tapeStop ? Math.min(tapeStop.durationSec, clipSec) : 0;
  const pitch = pitchSemitones === 0 ? "" : ` ${pitchSemitones > 0 ? "+" : ""}${pitchSemitones} st`;

  // Selecting from the rack (or a gesture) brings the lane into view.
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  return (
    <div
      ref={ref}
      data-clip={layer.id}
      role="option"
      aria-selected={selected}
      aria-label={`${number}, ${trackTitle}, starts at ${formatTime(startSec, true)}, plays ${clipSec.toFixed(1)} seconds`}
      tabIndex={0}
      onFocus={onSelect}
      onKeyDown={onKeyDown}
      title={`Drag to move. Drag ${kind === "drums" ? "either edge" : "the right edge"} to trim or repeat.`}
      style={{ left: `${(startSec / viewSec) * 100}%`, width: `${(clipSec / viewSec) * 100}%` }}
      className={`absolute inset-y-0.5 cursor-grab touch-none scroll-mt-6 overflow-hidden rounded-[4px] border outline-none focus-visible:ring-2 focus-visible:ring-maroon-light active:cursor-grabbing ${
        selected
          ? "border-maroon-dark bg-maroon text-ivory shadow-[0_0_8px_rgba(158,58,77,0.55)]"
          : kind === "drums"
            ? "border-ink bg-[#4a3c32] text-ivory"
            : "border-ink/50 bg-[#cdbfa9] text-ink"
      } ${muted ? "opacity-50" : ""}`}
    >
      {Array.from({ length: repeats }, (_, i) => (
        <svg
          key={i}
          aria-hidden
          viewBox={`0 0 ${peaks?.length ?? 1} 2`}
          preserveAspectRatio="none"
          style={{ left: `${((i * durationSec) / clipSec) * 100}%`, width: `${(durationSec / clipSec) * 100}%` }}
          className={`absolute inset-y-0 h-full opacity-30 ${i > 0 ? "border-l border-dashed border-current" : ""}`}
        >
          <path d={wave} fill="currentColor" />
        </svg>
      ))}
      {fadeSec > 0 && (
        <svg
          aria-hidden
          viewBox="0 0 10 10"
          preserveAspectRatio="none"
          style={{ width: `${(fadeSec / clipSec) * 100}%` }}
          className="absolute inset-y-0 left-0 h-full"
        >
          <path d="M0 0H10L0 10Z" fill="#1E1916" fillOpacity="0.45" />
          <path d="M0 10L10 0" stroke="#F7EEDD" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      {brakeSec > 0 && (
        <svg
          aria-hidden
          viewBox="0 0 10 10"
          preserveAspectRatio="none"
          style={{ width: `${(brakeSec / clipSec) * 100}%` }}
          className="absolute inset-y-0 right-0 h-full"
        >
          <path d="M0 0Q9 1 10 10V0Z" fill="#1E1916" fillOpacity="0.6" />
          <path d="M0 0Q9 1 10 10" fill="none" stroke="#F7EEDD" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      <span className={`absolute inset-y-0 right-3 truncate ${kind === "drums" ? "left-3" : "left-1.5"} text-[10px] font-medium leading-[22px]`}>
        <b className="mr-1 font-semibold">{number}</b>
        {trackTitle}
        {pitch}
      </span>
      {kind === "drums" && (
        <span data-trim-start aria-hidden className="absolute inset-y-0 left-0 w-2 cursor-ew-resize border-r border-current/50 bg-current/25" />
      )}
      <span data-trim aria-hidden className="absolute inset-y-0 right-0 w-2 cursor-ew-resize border-l border-current/50 bg-current/25" />
    </div>
  );
}

/** Mirrored waveform outline in a `points` × 2 box. */
function peaksPath(peaks: Float32Array): string {
  const max = peaks.reduce((m, v) => Math.max(m, Math.abs(v)), 0.01);
  let d = "";
  peaks.forEach((v, x) => {
    const h = Math.max(0.03, (Math.abs(v) / max) * 0.95);
    d += `M${x} ${(1 - h).toFixed(2)}h.7v${(2 * h).toFixed(2)}h-.7z`;
  });
  return d;
}

/** The playhead. Moved straight in the DOM each frame, so playback never re-renders React. */
function Pin({ engine, viewSec, heldSec }: { engine: AudioEngine; viewSec: number; heldSec: number | null }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      if (ref.current) ref.current.style.left = `${((heldSec ?? engine.getMasterPositionSec()) / viewSec) * 100}%`;
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [engine, viewSec, heldSec]);

  return (
    <div ref={ref} aria-hidden className="pointer-events-none absolute inset-y-0 z-30 w-0">
      <div className="absolute inset-y-0 -left-px w-0.5 bg-maroon-light shadow-[0_0_5px_rgba(158,58,77,0.8)]" />
      <svg data-pin viewBox="0 0 14 18" className="pointer-events-auto sticky top-0 -ml-[7px] block h-[18px] w-3.5 cursor-col-resize touch-none">
        <path d="M1 1H13V10L7 17L1 10Z" fill="#6E1E2E" stroke="#F7EEDD" strokeWidth="1.2" />
      </svg>
    </div>
  );
}
