"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type * as ToneNS from "tone";
import { KEY } from "./ui";

export interface DiagnosticEvent {
  at: number;
  text: string;
}

interface AudioReadout {
  contextState: string;
  sampleRate: number;
  outputDb: number;
  masterDb: number;
  masterMuted: boolean;
  sink: string;
  /** False when the audio clock stopped moving: the sound card / driver stalled the output. */
  clockMoving: boolean;
}

interface DeviceReadout {
  input: string;
  output: string;
}

interface VoiceDiagnosticsProps {
  events: DiagnosticEvent[];
  voiceMode: string;
  studioPlaying: boolean;
  lastHeard: string | null;
  lastSent: string | null;
  lastCorrections: string | null;
  onClear: () => void;
  /** Extra action shown under the log. */
  footer?: ReactNode;
}

const fmtDb = (db: number) => (db > -100 ? `${db.toFixed(1)} dB` : "silent");

/**
 * Signal log: a bounded live readout for debugging on real hardware: is the studio actually producing sound,
 * which mic and output the browser is using, and every speech recognizer event.
 */
export function VoiceDiagnostics({ events, voiceMode, studioPlaying, lastHeard, lastSent, lastCorrections, onClear, footer }: VoiceDiagnosticsProps) {
  const [audio, setAudio] = useState<AudioReadout | null>(null);
  const [devices, setDevices] = useState<DeviceReadout | null>(null);
  const [copied, setCopied] = useState(false);
  const toneRef = useRef<typeof ToneNS | null>(null);

  // Meter on Tone's master output: what the studio sends to the sound card, after master volume.
  useEffect(() => {
    let cancelled = false;
    let meter: ToneNS.Meter | null = null;
    let timer: number | null = null;
    let lastClock = -1;

    void import("tone").then((tone) => {
      if (cancelled) return;
      toneRef.current = tone;
      meter = new tone.Meter({ smoothing: 0.6 });
      tone.getDestination().connect(meter);
      timer = window.setInterval(() => {
        const ctx = tone.getContext().rawContext as AudioContext & { sinkId?: string | { type: string } };
        const dest = tone.getDestination();
        const level = meter?.getValue();
        const sinkId = ctx.sinkId;
        const clockMoving = ctx.currentTime !== lastClock;
        lastClock = ctx.currentTime;
        setAudio({
          clockMoving,
          contextState: ctx.state,
          sampleRate: ctx.sampleRate,
          outputDb: typeof level === "number" ? level : -Infinity,
          masterDb: dest.volume.value,
          masterMuted: dest.mute,
          sink: sinkId === undefined ? "default" : typeof sinkId === "string" ? sinkId || "default" : sinkId.type,
        });
      }, 250);
    });

    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      if (meter) {
        try {
          toneRef.current?.getDestination().disconnect(meter);
        } catch {
          /* already disconnected */
        }
        meter.dispose();
      }
    };
  }, []);

  const readDevices = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const pick = (kind: MediaDeviceKind) => {
        const all = list.filter((d) => d.kind === kind);
        const def = all.find((d) => d.deviceId === "default") ?? all[0];
        return def?.label || (all.length ? "(names hidden until mic permission is granted)" : "none found");
      };
      setDevices({ input: pick("audioinput"), output: pick("audiooutput") });
    } catch {
      setDevices({ input: "unavailable", output: "unavailable" });
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async device probe
    void readDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", readDevices);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", readDevices);
  }, [readDevices, voiceMode]);

  const resumeAudio = () => {
    void toneRef.current?.getContext().resume();
  };

  const report = () =>
    [
      `SoundTron voice diagnostics (${new Date().toISOString()})`,
      `Browser: ${navigator.userAgent}`,
      `Voice mode: ${voiceMode}, studio ${studioPlaying ? "PLAYING" : "stopped"}`,
      audio
        ? `Audio: context ${audio.contextState} @ ${audio.sampleRate} Hz, studio output ${fmtDb(audio.outputDb)}, clock ${audio.clockMoving ? "moving" : "STALLED"}, master ${audio.masterDb.toFixed(1)} dB${audio.masterMuted ? " (muted)" : ""}, sink ${audio.sink}`
        : "Audio: (no readout)",
      devices ? `Mic: ${devices.input}\nOutput: ${devices.output}` : "Devices: (no readout)",
      `Last heard: ${lastHeard ?? "-"}`,
      `Last sent: ${lastSent ?? "-"}`,
      `Corrections: ${lastCorrections ?? "-"}`,
      "Events:",
      ...events.map((e) => `  ${new Date(e.at).toLocaleTimeString()}  ${e.text}`),
    ].join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const playing = audio !== null && Number.isFinite(audio.outputDb) && audio.outputDb > -60;

  const rows: Array<[label: string, value: ReactNode]> = [
    ["Output", audio ? `${fmtDb(audio.outputDb)}${playing ? ", sound is leaving the app" : ""}` : "…"],
    [
      "Audio",
      <>
        {audio
          ? `${audio.contextState}, ${audio.sampleRate} Hz, clock ${audio.clockMoving ? "moving" : "STALLED"}, device ${audio.sink}`
          : "…"}
        {audio && audio.contextState !== "running" && (
          <button type="button" onClick={resumeAudio} className="ml-2 underline">
            resume
          </button>
        )}
      </>,
    ],
    ["Master", audio ? `${audio.masterDb.toFixed(1)} dB${audio.masterMuted ? " (muted)" : ""}` : "…"],
    ["Mic", devices?.input ?? "…"],
    ["Speakers", devices?.output ?? "…"],
    ["Heard", lastHeard ?? "-"],
    ["Sent", lastSent ?? "-"],
    ["Fixes", lastCorrections ?? "-"],
  ];

  return (
    <section aria-label="Signal log" className="faceplate faceplate-metal shrink-0 p-2">
      <div className="flex items-center justify-between px-1 pb-1.5">
        <h2 className="font-serif text-lg leading-none">Signal log</h2>
        <div className="flex gap-1.5">
          <button type="button" onClick={copy} className={`h-6 px-2 text-[10px] ${KEY}`}>
            {copied ? "Copied" : "Copy"}
          </button>
          <button type="button" onClick={onClear} className={`h-6 px-2 text-[10px] ${KEY}`}>
            Clear
          </button>
        </div>
      </div>
      <div className="lcd scroller h-[72px] short:h-[38px] px-2 py-1.5 text-[10px] leading-snug">
        <dl className="grid grid-cols-[3.6rem_minmax(0,1fr)] gap-x-2">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="opacity-65">{label}</dt>
              <dd className="break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-1.5 border-t border-current/25 pt-1.5">
          {events.length === 0 ? (
            <p className="opacity-65">Speech events appear here once the mic is live.</p>
          ) : (
            events
              .slice()
              .reverse()
              .map((e, i) => (
                <p key={`${e.at}-${i}`} className="break-words">
                  <span className="opacity-65">{new Date(e.at).toLocaleTimeString()}</span> {e.text}
                </p>
              ))
          )}
        </div>
        {footer && <div className="mt-1.5 border-t border-current/25 pt-1.5">{footer}</div>}
      </div>
    </section>
  );
}
