"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type * as ToneNS from "tone";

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
}

const fmtDb = (db: number) => (Number.isFinite(db) ? `${db.toFixed(1)} dB` : "silent");

/**
 * Collapsible live readout for debugging on real hardware: is the studio actually producing sound,
 * which mic and output the browser is using, and every speech recognizer event.
 */
export function VoiceDiagnostics({ events, voiceMode, studioPlaying, lastHeard, lastSent, lastCorrections, onClear }: VoiceDiagnosticsProps) {
  const [open, setOpen] = useState(false);
  const [audio, setAudio] = useState<AudioReadout | null>(null);
  const [devices, setDevices] = useState<DeviceReadout | null>(null);
  const [copied, setCopied] = useState(false);
  const toneRef = useRef<typeof ToneNS | null>(null);

  // Meter on Tone's master output: what the studio sends to the sound card, after master volume.
  useEffect(() => {
    if (!open) return;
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
  }, [open]);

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
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- async device probe while the panel is open
    void readDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", readDevices);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", readDevices);
  }, [open, readDevices, voiceMode]);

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

  return (
    <div className="px-1 text-xs">
      <button type="button" onClick={() => setOpen((o) => !o)} className="text-zinc-500 hover:text-zinc-300">
        {open ? "Hide diagnostics" : "Diagnostics"}
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2 rounded-lg border border-zinc-800 bg-zinc-950/70 p-3 font-mono text-[11px] text-zinc-300">
          <div className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1">
            <span className="text-zinc-500">Studio output</span>
            <span className={playing ? "text-emerald-300" : "text-zinc-400"}>
              {audio ? `${fmtDb(audio.outputDb)} ${playing ? "(sound is leaving the app)" : ""}` : "…"}
            </span>
            <span className="text-zinc-500">Transport</span>
            <span>{studioPlaying ? "playing" : "stopped (press Play loop to test sound)"}</span>
            <span className="text-zinc-500">Audio context</span>
            <span className={audio && audio.contextState !== "running" ? "text-amber-300" : ""}>
              {audio
                ? `${audio.contextState}, ${audio.sampleRate} Hz, clock ${audio.clockMoving ? "moving" : "STALLED"}, output device: ${audio.sink}`
                : "…"}
              {audio && audio.contextState !== "running" && (
                <button type="button" onClick={resumeAudio} className="ml-2 underline">
                  resume
                </button>
              )}
            </span>
            <span className="text-zinc-500">Master volume</span>
            <span>{audio ? `${audio.masterDb.toFixed(1)} dB${audio.masterMuted ? " (muted)" : ""}` : "…"}</span>
            <span className="text-zinc-500">Mic in use</span>
            <span>{devices?.input ?? "…"}</span>
            <span className="text-zinc-500">Sound output</span>
            <span>{devices?.output ?? "…"}</span>
            <span className="text-zinc-500">Last heard</span>
            <span>{lastHeard ?? "-"}</span>
            <span className="text-zinc-500">Sent to AI</span>
            <span>{lastSent ?? "-"}</span>
            <span className="text-zinc-500">Corrections</span>
            <span>{lastCorrections ?? "-"}</span>
          </div>
          <div className="max-h-40 overflow-y-auto border-t border-zinc-800 pt-2">
            {events.length === 0 ? (
              <p className="text-zinc-600">No recognizer events yet. Enable Voice AI.</p>
            ) : (
              events
                .slice()
                .reverse()
                .map((e, i) => (
                  <p key={`${e.at}-${i}`}>
                    <span className="text-zinc-600">{new Date(e.at).toLocaleTimeString()}</span> {e.text}
                  </p>
                ))
            )}
          </div>
          <div className="flex gap-3">
            <button type="button" onClick={copy} className="text-cyan-300 hover:text-cyan-100">
              {copied ? "Copied" : "Copy report"}
            </button>
            <button type="button" onClick={onClear} className="text-zinc-500 hover:text-zinc-300">
              Clear log
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
