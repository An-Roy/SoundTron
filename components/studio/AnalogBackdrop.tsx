import { useState } from "react";

/** Camera-off stage: a large turntable in the open center, over drifting sound waves. */

const VIEW_W = 1600;
const VIEW_H = 900;

const GROOVES = Array.from({ length: 17 }, (_, i) => 118 + i * 8.5);
/** Strobe dots around the platter edge, as on a direct-drive deck. */
const STROBE = Array.from({ length: 96 }, (_, i) => {
  const angle = (i / 96) * Math.PI * 2;
  return { x: (Math.cos(angle) * 288).toFixed(1), y: (Math.sin(angle) * 288).toFixed(1) };
});

/** One sine line, two view-widths long and periodic over one, so sliding it by one width loops seamlessly. */
function wavePath(baseline: number, amplitude: number, cycles: number, phase: number): string {
  const step = 20;
  const points: string[] = [];
  for (let x = 0; x <= VIEW_W * 2; x += step) {
    const t = (x / VIEW_W) * Math.PI * 2;
    const y = baseline + Math.sin(t * cycles + phase) * amplitude * (0.65 + 0.35 * Math.sin(t + phase));
    points.push(`${x} ${y.toFixed(1)}`);
  }
  return `M${points.join("L")}`;
}

const WAVES = Array.from({ length: 7 }, (_, i) => ({
  d: wavePath(350, 60 + i * 26, 2, i * 0.35),
  maroon: i % 3 === 0,
  seconds: 80 + i * 14,
}));

interface AnalogBackdropProps {
  playing: boolean;
  /** The live camera is on top: take the hidden name field out of reach of clicks and the Tab key. */
  covered: boolean;
}

export function AnalogBackdrop({ playing, covered }: AnalogBackdropProps) {
  return (
    <div inert={covered} className="stage-paper @container-size absolute inset-0 overflow-hidden">
      <svg aria-hidden viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="xMidYMin slice" className="h-full w-full">
        {WAVES.map((wave) => (
          <path
            key={wave.seconds}
            d={wave.d}
            fill="none"
            stroke={wave.maroon ? "#6E1E2E" : "#1E1916"}
            strokeOpacity={wave.maroon ? 0.34 : 0.14}
            strokeWidth={wave.maroon ? 2 : 1.4}
            className="analog-wave"
            style={{ animationDuration: `${wave.seconds}s` }}
          />
        ))}

        <g transform="translate(800 350)">
          {/* Platter */}
          <circle r="306" cy="8" fill="#2E1C12" fillOpacity="0.16" />
          <circle r="302" fill="#DDD2C0" stroke="#1E1916" strokeOpacity="0.45" strokeWidth="1.5" />
          <g className={`spin-origin ${playing ? "animate-platter-slow" : ""}`}>
            <circle r="288" fill="none" />
            {STROBE.map((dot, i) => (
              <circle key={i} cx={dot.x} cy={dot.y} r="3.2" fill="#1E1916" fillOpacity="0.42" />
            ))}
          </g>
          {/* Record */}
          <circle r="272" fill="#3A2D26" />
          {GROOVES.map((r) => (
            <circle key={r} r={r} fill="none" stroke="#F4EFE6" strokeOpacity="0.1" strokeWidth="1" />
          ))}
          <path d="M0 0L-88 -257A272 272 0 0 1 10 -272Z" fill="#F4EFE6" fillOpacity="0.09" />
          <path d="M0 0L88 257A272 272 0 0 1 -10 272Z" fill="#F4EFE6" fillOpacity="0.07" />
          {/* Label: only the dashed rim turns, so the track name (HTML, below) stays upright and editable */}
          <g className={`spin-origin ${playing ? "animate-platter-slow" : ""}`}>
            <circle r="98" fill="#6E1E2E" />
            <circle r="90" fill="none" stroke="#F4EFE6" strokeOpacity="0.5" strokeDasharray="22 6.27" />
          </g>
          <path d="M-62 14H-14M14 14H62" stroke="#F4EFE6" strokeOpacity="0.4" />
          <circle r="7" fill="#E8E0D2" stroke="#1E1916" strokeWidth="1.5" />
          {/* Tonearm, parked beside the record until the music starts */}
          <g transform="translate(286 -236)">
            <circle r="40" fill="#E8E0D2" stroke="#1E1916" strokeOpacity="0.55" strokeWidth="1.5" />
            <g className="transition-transform duration-1000 ease-in-out" style={{ transform: `rotate(${playing ? 27 : 8}deg)` }}>
              <path d="M0 -58V210L-26 268" fill="none" stroke="#1E1916" strokeWidth="9" strokeLinejoin="round" />
              <path d="M0 -58V210L-26 268" fill="none" stroke="#CFC3B0" strokeWidth="5.5" strokeLinejoin="round" />
              <rect x="-14" y="-78" width="28" height="30" rx="4" fill="#3A2D26" />
              <rect x="-42" y="258" width="22" height="38" rx="3" fill="#6E1E2E" stroke="#2F0A12" transform="rotate(24 -31 277)" />
            </g>
            <circle r="17" fill="#CFC3B0" stroke="#1E1916" strokeOpacity="0.6" strokeWidth="1.5" />
          </g>
        </g>
      </svg>
      <DiskLabel />
    </div>
  );
}

const MAX_NAME_LENGTH = 40;
const DEFAULT_NAME = "Untitled Session";

/** Name size in drawing units: short names are large, long ones shrink to fit the label's width. */
function nameSize(name: string): number {
  return Math.min(34, Math.max(15, 340 / Math.max(1, name.length)));
}

/**
 * Editable session name and credit, laid over the record label. `--u` is one drawing unit of the SVG
 * on screen (it is fitted with "slice"), so the text follows the label at every window size.
 */
function DiskLabel() {
  const [name, setName] = useState("");

  return (
    <div className="absolute left-1/2 top-[calc(350*var(--u))] text-ivory [--u:max(100cqw/1600,100cqh/900)]">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        // Typing here must never reach the studio's window-level shortcuts (space = play / pause).
        onKeyDown={(e) => {
          e.stopPropagation();
          if ((e.key === "Enter" || e.key === "Escape") && !e.nativeEvent.isComposing) e.currentTarget.blur();
        }}
        onKeyUp={(e) => e.stopPropagation()}
        maxLength={MAX_NAME_LENGTH}
        placeholder={DEFAULT_NAME}
        aria-label="Session name"
        title={name || "Name your track"}
        autoComplete="off"
        spellCheck={false}
        style={{ fontSize: `calc(${nameSize(name || DEFAULT_NAME).toFixed(1)} * var(--u))` }}
        className="absolute left-[calc(-74*var(--u))] top-[calc(-54*var(--u))] h-[calc(42*var(--u))] w-[calc(148*var(--u))] cursor-text text-ellipsis rounded-[3px] border-b border-transparent bg-transparent p-0 text-center font-serif leading-none text-ivory caret-ivory outline-none transition-colors placeholder:text-ivory/75 hover:border-ivory/45 focus:border-ivory/80 focus:bg-maroon-dark/45"
      />
      <p className="pointer-events-none absolute left-[calc(-70*var(--u))] top-[calc(26*var(--u))] w-[calc(140*var(--u))] whitespace-nowrap text-center font-serif text-[calc(16*var(--u))] italic leading-none text-ivory/75">
        Powered by SoundTron
      </p>
    </div>
  );
}
