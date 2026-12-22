"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { PITCH_MAX, PITCH_MIN } from "@/lib/audio/audio-engine";
import { clamp } from "@/lib/audio/time";
import type { StudioSnapshot } from "@/types/audio";
import { KEY, TITLE } from "./ui";

interface PitchControlProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

/** The dial turns 11° per semitone: ±132° from 12 o'clock over the full range. */
const DEG_PER_STEP = 11;
const STEPS = Array.from({ length: PITCH_MAX - PITCH_MIN + 1 }, (_, i) => PITCH_MIN + i);
const polar = (deg: number, r: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: (70 + Math.sin(rad) * r).toFixed(1), y: (66 - Math.cos(rad) * r).toFixed(1) };
};

/** Real-time pitch shift of the main track in semitones (tempo is unchanged), plus the track level. */
export function PitchControl({ engine, snapshot }: PitchControlProps) {
  const pitch = snapshot.pitchSemitones;
  const label = pitch > 0 ? `+${pitch}` : `${pitch}`;

  return (
    <section aria-label="Pitch" className="faceplate faceplate-oxblood shrink-0 px-3 pb-2.5 pt-2.5">
      <div className="flex items-start justify-between">
        <h2 className={TITLE}>Pitch</h2>
        <p className="lcd px-2 py-1 text-right text-lg leading-none tabular-nums">
          {label}
          <span className="ml-1.5 text-[10px]">semitones</span>
        </p>
      </div>

      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => engine.setPitch(pitch - 1)}
          disabled={pitch <= PITCH_MIN}
          aria-label="Pitch down one semitone"
          className={`h-10 w-10 shrink-0 text-lg ${KEY}`}
        >
          −
        </button>
        <SemitoneDial value={pitch} onChange={(next) => engine.setPitch(next)} />
        <button
          type="button"
          onClick={() => engine.setPitch(pitch + 1)}
          disabled={pitch >= PITCH_MAX}
          aria-label="Pitch up one semitone"
          className={`h-10 w-10 shrink-0 text-lg ${KEY}`}
        >
          +
        </button>
      </div>

      <div className="flex items-center gap-2.5">
        <label className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="text-[10px] font-medium uppercase tracking-[0.12em] text-ivory/85">Level</span>
          <input
            type="range"
            min={-36}
            max={6}
            step={1}
            value={snapshot.trackVolumeDb}
            onChange={(e) => engine.setTrackVolume(Number(e.currentTarget.value))}
            aria-label="Track volume"
            className="fader min-w-0 flex-1 text-ivory/40"
          />
          <span className="w-11 text-right text-[11px] tabular-nums">{snapshot.trackVolumeDb} dB</span>
        </label>
        <button
          type="button"
          onClick={() => engine.setPitch(0)}
          disabled={pitch === 0}
          aria-label="Reset pitch"
          className={`h-7 px-2 text-[10px] ${KEY}`}
        >
          Reset
        </button>
      </div>
    </section>
  );
}

/** Stepped rotary selector: drag around it, click a tick, or use the arrow keys. */
function SemitoneDial({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  const svgRef = useRef<SVGSVGElement | null>(null);

  const stepAt = (e: PointerEvent): number | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + (rect.height * 66) / 124);
    // Too close to the spindle for the angle to mean anything.
    if (Math.hypot(dx, dy) < 8) return null;
    return clamp(Math.round((Math.atan2(dx, -dy) * 180) / Math.PI / DEG_PER_STEP), PITCH_MIN, PITCH_MAX);
  };

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const next = stepAt(e);
    if (next !== null && next !== value) onChange(next);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const next = stepAt(e);
    // Crossing the gap at the bottom must not jump from one end stop to the other.
    if (next !== null && next !== value && Math.abs(next - value) <= PITCH_MAX) onChange(next);
  };
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    const next =
      e.key === "ArrowUp" || e.key === "ArrowRight"
        ? value + 1
        : e.key === "ArrowDown" || e.key === "ArrowLeft"
          ? value - 1
          : e.key === "Home"
            ? PITCH_MIN
            : e.key === "End"
              ? PITCH_MAX
              : null;
    if (next === null) return;
    e.preventDefault();
    onChange(clamp(next, PITCH_MIN, PITCH_MAX));
  };

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 140 124"
      role="slider"
      tabIndex={0}
      aria-label="Pitch in semitones"
      aria-valuemin={PITCH_MIN}
      aria-valuemax={PITCH_MAX}
      aria-valuenow={value}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onKeyDown={onKeyDown}
      className="h-[124px] w-[140px] short:-mt-4 short:h-[106px] short:w-[120px] cursor-grab touch-none select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ivory/70 active:cursor-grabbing"
    >
      <defs>
        <linearGradient id="dial-cap" x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor="#FFFAF0" />
          <stop offset="0.5" stopColor="#E3D8C6" />
          <stop offset="1" stopColor="#B7A890" />
        </linearGradient>
      </defs>
      {STEPS.map((step) => {
        const major = step % 6 === 0;
        const deg = step * DEG_PER_STEP;
        const a = polar(deg, 46);
        const b = polar(deg, major ? 54 : 51);
        const passed = value !== 0 && (value > 0 ? step >= 0 && step <= value : step <= 0 && step >= value);
        const text = polar(deg, 61);
        return (
          <g key={step}>
            <path
              d={`M${a.x} ${a.y}L${b.x} ${b.y}`}
              stroke="#F7EEDD"
              strokeOpacity={passed || major ? 1 : 0.5}
              strokeWidth={passed ? 2.6 : 1.2}
            />
            {major && (
              <text x={text.x} y={text.y} textAnchor="middle" dominantBaseline="middle" fontSize="8.5" fill="#F7EEDD" className="font-mono">
                {step > 0 ? `+${step}` : step}
              </text>
            )}
          </g>
        );
      })}
      <circle cx="70" cy="70" r="41" fill="#23070D" fillOpacity="0.55" />
      <g transform={`rotate(${value * DEG_PER_STEP} 70 66)`}>
        {/* Knurled skirt */}
        <circle cx="70" cy="66" r="38" fill="none" stroke="#2A201B" strokeWidth="5" strokeDasharray="2.4 1.58" />
        <circle cx="70" cy="66" r="36" fill="#2A201B" />
        <path d="M70 31V46" stroke="#F7EEDD" strokeWidth="3" strokeLinecap="round" />
      </g>
      <circle cx="70" cy="66" r="23" fill="url(#dial-cap)" stroke="#1E1916" strokeOpacity="0.7" />
      <circle cx="70" cy="66" r="17.5" fill="none" stroke="#1E1916" strokeOpacity="0.16" />
    </svg>
  );
}
