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

export function AnalogBackdrop({ playing }: { playing: boolean }) {
  return (
    <div aria-hidden className="stage-paper absolute inset-0 overflow-hidden">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="xMidYMin slice" className="h-full w-full">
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
          {/* Label */}
          <g className={`spin-origin ${playing ? "animate-platter-slow" : ""}`}>
            <circle r="98" fill="#6E1E2E" />
            <circle r="90" fill="none" stroke="#F4EFE6" strokeOpacity="0.4" />
            <text y="-32" textAnchor="middle" fill="#F7EEDD" className="font-serif" fontSize="38">
              SoundTron
            </text>
            <text y="48" textAnchor="middle" fill="#F7EEDD" fillOpacity="0.85" className="font-serif" fontSize="24" fontStyle="italic">
              Mark 1
            </text>
            <path d="M-62 14H-14M14 14H62" stroke="#F4EFE6" strokeOpacity="0.4" />
          </g>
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
    </div>
  );
}
