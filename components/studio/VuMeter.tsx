"use client";

import { useEffect, useRef } from "react";
import type * as ToneNS from "tone";

const MIN_DB = -30;
const MAX_DB = 3;
const SWEEP_DEG = 46;
/** Fraction of the remaining distance the needle covers per frame: gives it some mechanical weight. */
const NEEDLE_EASE = 0.16;

const angleFor = (db: number) => {
  const t = Math.min(1, Math.max(0, (db - MIN_DB) / (MAX_DB - MIN_DB)));
  return -SWEEP_DEG + t * SWEEP_DEG * 2;
};
const point = (deg: number, radius: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: (60 + Math.sin(rad) * radius).toFixed(1), y: (66 - Math.cos(rad) * radius).toFixed(1) };
};
const arc = (from: number, to: number, radius: number) => {
  const a = point(from, radius);
  const b = point(to, radius);
  return `M${a.x} ${a.y}A${radius} ${radius} 0 0 1 ${b.x} ${b.y}`;
};
const MARKS = [-30, -20, -10, -5, 0];

/** Needle meter on the studio's master output. The needle is moved directly, so React never re-renders per frame. */
export function VuMeter() {
  const needleRef = useRef<SVGGElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    let release = () => {};

    void import("tone").then((tone) => {
      if (cancelled) return;
      const meter: ToneNS.Meter = new tone.Meter({ smoothing: 0.7 });
      const destination = tone.getDestination();
      destination.connect(meter);
      release = () => {
        try {
          destination.disconnect(meter);
        } catch {
          /* already disconnected */
        }
        meter.dispose();
      };

      let angle = -SWEEP_DEG;
      const tick = () => {
        const value = meter.getValue();
        const target = angleFor(typeof value === "number" ? value : value[0]);
        angle += (target - angle) * NEEDLE_EASE;
        needleRef.current?.setAttribute("transform", `rotate(${angle.toFixed(2)} 60 66)`);
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      release();
    };
  }, []);

  return (
    <svg
      viewBox="0 0 120 58"
      aria-hidden
      className="h-[52px] shrink-0 rounded-[4px] border border-ink/60 bg-[#f6e9cd] shadow-[inset_0_2px_6px_rgba(74,40,20,0.4),0_1px_0_#fffdf8]"
    >
      <path d={arc(-SWEEP_DEG, angleFor(0), 44)} fill="none" stroke="#1E1916" strokeWidth="1" />
      <path d={arc(angleFor(0), SWEEP_DEG, 44)} fill="none" stroke="#6E1E2E" strokeWidth="4" />
      {MARKS.map((db) => {
        const a = point(angleFor(db), 41);
        const b = point(angleFor(db), 47);
        const label = point(angleFor(db), 53);
        return (
          <g key={db}>
            <path d={`M${a.x} ${a.y}L${b.x} ${b.y}`} stroke="#1E1916" strokeWidth="1" />
            <text x={label.x} y={label.y} textAnchor="middle" dominantBaseline="middle" fontSize="7" fill="#1E1916" className="font-mono">
              {Math.abs(db)}
            </text>
          </g>
        );
      })}
      <text x="60" y="42" textAnchor="middle" fontSize="11" fill="#5C5046" className="font-serif" fontStyle="italic">
        output
      </text>
      <g ref={needleRef} transform={`rotate(${-SWEEP_DEG} 60 66)`}>
        <path d="M60 66V21" stroke="#6E1E2E" strokeWidth="1.4" />
      </g>
      <circle cx="60" cy="62" r="8" fill="#2A201B" />
    </svg>
  );
}
