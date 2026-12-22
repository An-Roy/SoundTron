"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useVoiceAssistant, type SpokenCommand, type VoiceMode } from "@/hooks/useVoiceAssistant";
import { VoiceDiagnostics, type DiagnosticEvent } from "./VoiceDiagnostics";
import type { AudioEngine } from "@/lib/audio/audio-engine";
import { formatTime } from "@/lib/audio/time";
import { applyStudioAction } from "@/lib/studio/apply-studio-action";
import {
  clearLearned,
  correctTranscript,
  learnFromCommand,
  loadLearned,
  vocabularyFrom,
  type Correction,
  type LearnedCorrections,
} from "@/lib/voice/correct-transcript";
import type { StudioSnapshot } from "@/types/audio";
import type { VoiceCommandRequest, VoiceCommandResponse, VoiceStudioContext } from "@/types/voice-command";

interface VoiceCommandBarProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
}

interface Status {
  tone: "ok" | "warn" | "error";
  text: string;
  transcript?: string;
  /** On-device fixes applied to what the browser heard. */
  corrections?: Correction[];
}

/** Always-useful bias words; the library's titles and tags are added at runtime. */
const BASE_BIAS_PHRASES = [
  "pitch", "pitch it down", "pitch it up", "semitones", "seconds", "minute", "drums", "beat", "trap", "808",
  "lofi", "boom bap", "breakbeat", "house", "OK SoundTron",
];

/** Text commands answer in about a second; audio (not used by this bar) needs longer. */
const TEXT_TIMEOUT_MS = 12_000;
const AUDIO_TIMEOUT_MS = 25_000;

type Indicator = VoiceMode | "typing-thinking";
const INDICATOR: Record<Indicator, { label: string; dot: string; pill: string }> = {
  off: { label: "MIC OFF", dot: "bg-zinc-500", pill: "border-zinc-700 text-zinc-400" },
  standby: {
    label: "STANDBY (“Say OK SoundTron”)",
    dot: "bg-emerald-400",
    pill: "border-emerald-400/40 bg-emerald-400/5 text-emerald-200",
  },
  active: {
    label: "LISTENING...",
    dot: "animate-ping bg-rose-400",
    pill: "border-rose-400 bg-rose-500/20 text-rose-100 shadow-[0_0_18px_rgba(251,113,133,0.45)]",
  },
  thinking: { label: "THINKING...", dot: "animate-pulse bg-amber-300", pill: "border-amber-300/60 bg-amber-300/10 text-amber-100" },
  "typing-thinking": {
    label: "THINKING...",
    dot: "animate-pulse bg-amber-300",
    pill: "border-amber-300/60 bg-amber-300/10 text-amber-100",
  },
};

const STATUS_STYLES: Record<Status["tone"], string> = {
  ok: "border-cyan-500/40 bg-cyan-500/10 text-cyan-100",
  warn: "border-amber-400/40 bg-amber-400/10 text-amber-100",
  error: "border-rose-500/40 bg-rose-500/10 text-rose-200",
};

function contextFrom(snapshot: StudioSnapshot): VoiceStudioContext {
  return {
    currentTrackId: snapshot.track?.id ?? null,
    currentTrackBpm: snapshot.track?.bpm ?? null,
    currentStartSec: snapshot.track ? Math.round(snapshot.region.startSec * 10) / 10 : null,
    currentPitchSemitones: snapshot.pitchSemitones,
    currentDrumLoopId: snapshot.drumLoop?.id ?? null,
  };
}

/**
 * Always-on voice bar for the Gemini voice agent.
 *
 * OFF -> (click "Enable Voice AI") -> STANDBY: the mic listens passively for "OK SoundTron",
 * -> ACTIVE: live captions of the command (wake word stripped), ends after 1.5 s of silence or 8 s
 * -> THINKING: command sent ->
 * back to STANDBY automatically. The text box is a fallback that works in any state.
 */
export function VoiceCommandBar({ engine, snapshot }: VoiceCommandBarProps) {
  const [thinking, setThinking] = useState(false);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  /** The words that were sent, kept on screen while Gemini thinks. */
  const [sentText, setSentText] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const [debugEvents, setDebugEvents] = useState<DiagnosticEvent[]>([]);
  const [lastVoice, setLastVoice] = useState<{ heard: string; sent: string; corrections: string } | null>(null);
  const onDebug = useCallback((text: string) => {
    setDebugEvents((prev) => [...prev.slice(-79), { at: Date.now(), text }]);
  }, []);
  const snapshotRef = useRef(snapshot);
  const [learned, setLearned] = useState<LearnedCorrections>({});
  const learnedRef = useRef<LearnedCorrections>({});

  useEffect(() => {
    // localStorage is only available after mount.
    const stored = loadLearned();
    learnedRef.current = stored;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate from storage once
    setLearned(stored);
  }, []);

  const library = snapshot.library;
  const libraryWords = useMemo(
    () => [
      ...(library?.tracks.flatMap((t) => [t.title, t.artist, ...t.aliases]) ?? []),
      ...(library?.drumLoops.flatMap((d) => [d.name, ...d.tags]) ?? []),
    ],
    [library],
  );
  const vocab = useMemo(() => vocabularyFrom(libraryWords, learned), [libraryWords, learned]);
  const biasPhrases = useMemo(
    () => [...BASE_BIAS_PHRASES, ...(library?.tracks.map((t) => t.title) ?? [])],
    [library],
  );

  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const send = useCallback(
    async (payload: VoiceCommandRequest, corrections: Correction[] = []) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const timer = window.setTimeout(
        () => controller.abort(),
        payload.kind === "text" ? TEXT_TIMEOUT_MS : AUDIO_TIMEOUT_MS,
      );
      setThinking(true);

      try {
        const res = await fetch("/api/voice-command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        const data = (await res.json().catch(() => null)) as VoiceCommandResponse | null;
        if (!data) throw new Error(`The voice agent answered with HTTP ${res.status}`);
        if (!data.ok) {
          setStatus({ tone: "error", text: data.error, transcript: payload.kind === "text" ? payload.text : undefined });
          return;
        }

        const wasPlaying = engine.getSnapshot().isPlaying;
        const result = await applyStudioAction(engine, data.action);
        // Transport words ("play", "stop") are not part of StudioAction: handle them here.
        const said = `${payload.kind === "text" ? payload.text : ""} ${data.transcript ?? ""}`;
        const transport = transportIntent(said);
        let transportDone: "Playing" | "Stopped" | null = null;
        if (transport === "stop") {
          engine.pause();
          transportDone = "Stopped";
        } else if (transport === "play" || (wasPlaying && result.applied.includes("trackId"))) {
          if (engine.getSnapshot().track) {
            engine.play();
            if (transport === "play") transportDone = "Playing";
          } else if (transport === "play") {
            result.warnings.push("Nothing is loaded to play yet");
          }
        }
        if (controller.signal.aborted) return;
        // The engine clamps a start past the end of the track; say so instead of claiming the exact time.
        const after = engine.getSnapshot();
        if (
          data.action.startTimeSec !== null &&
          after.track &&
          result.applied.includes("startTimeSec") &&
          Math.abs(after.region.startSec - data.action.startTimeSec) > 1
        ) {
          result.warnings.push(
            `${after.track.title} is only ${formatTime(after.track.durationSec)}, so the grab starts at ${formatTime(after.region.startSec)}`,
          );
        }
        const nothingApplied = result.applied.length === 0 && transportDone === null;
        const message =
          result.applied.length === 0 && transportDone
            ? transportDone
            : transportDone === "Playing" && !/play/i.test(data.message)
              ? `${data.message}, playing`
              : data.message;
        // Learning: on-device fixes that led to a clean, working command are remembered.
        if (!nothingApplied && result.warnings.length === 0 && corrections.length > 0 && payload.kind === "text" && payload.rawText) {
          learnedRef.current = learnFromCommand(learnedRef.current, payload.rawText, payload.text);
          setLearned(learnedRef.current);
        }
        setStatus({
          tone: result.warnings.length > 0 || nothingApplied ? "warn" : "ok",
          text: result.warnings.length > 0 ? `${message} (${result.warnings.join("; ")})` : message,
          transcript: payload.kind === "text" && payload.rawText ? payload.rawText : data.transcript || undefined,
          corrections,
        });
      } catch (err) {
        if (controller.signal.aborted && abortRef.current !== controller) return; // superseded
        setStatus({
          tone: "error",
          text: controller.signal.aborted
            ? "The voice agent took too long; try again"
            : err instanceof Error
              ? err.message
              : "The voice command failed",
        });
      } finally {
        window.clearTimeout(timer);
        if (abortRef.current === controller) {
          abortRef.current = null;
          setThinking(false);
          setSentText(null);
        }
      }
    },
    [engine],
  );

  /** "play" / "stop" on their own run instantly on the device: no AI round trip needed. */
  const runLocalTransport = useCallback(
    (said: string): boolean => {
      const intent = pureTransport(said);
      if (!intent) return false;
      if (intent === "stop") {
        engine.pause();
        setStatus({ tone: "ok", text: "Stopped" });
      } else if (engine.getSnapshot().track) {
        engine.play();
        setStatus({ tone: "ok", text: "Playing" });
      } else {
        setStatus({ tone: "warn", text: "Nothing is loaded to play yet" });
      }
      return true;
    },
    [engine],
  );

  const vocabRef = useRef(vocab);
  useEffect(() => {
    vocabRef.current = vocab;
  }, [vocab]);

  /** Voice command finished: send the audio (preferred) or the auto-corrected captions. */
  const onCommand = useCallback(
    async ({ text: spoken, audio }: SpokenCommand) => {
      setStatus(null);
      // Captions can lag behind the audio ("play" of "play neon drift"), so only trust them alone.
      if (!audio && runLocalTransport(spoken)) return;
      if (audio) {
        // Gemini hears the real audio; the browser captions only go along as a hint.
        setSentText(spoken ? `${spoken} (sending your voice)` : "(sending your voice)");
        setLastVoice({ heard: spoken || "-", sent: `${audio.durationSec.toFixed(1)} s of audio`, corrections: "Gemini transcribes" });
        await send({
          kind: "audio",
          audioBase64: audio.wavBase64,
          mimeType: "audio/wav",
          hint: spoken || undefined,
          context: contextFrom(snapshotRef.current),
        });
        return;
      }
      const fixed = correctTranscript(spoken, vocabRef.current);
      setSentText(fixed.text);
      setLastVoice({
        heard: spoken,
        sent: fixed.text,
        corrections: fixed.corrections.length ? fixed.corrections.map((c) => `${c.from} → ${c.to}`).join(", ") : "none needed",
      });
      await send(
        {
          kind: "text",
          text: fixed.text,
          rawText: fixed.corrections.length > 0 ? spoken : undefined,
          context: contextFrom(snapshotRef.current),
        },
        fixed.corrections,
      );
    },
    [runLocalTransport, send],
  );

  // Studio audio is never ducked: Mark 1 assumes headphones, so the music cannot bleed into the mic.
  const onActiveChange = useCallback((active: boolean) => {
    if (active) setStatus(null);
  }, []);

  const onVoiceError = useCallback((message: string) => setStatus({ tone: "error", text: message }), []);

  const voice = useVoiceAssistant({ onCommand, onActiveChange, onError: onVoiceError, biasPhrases, onDebug });
  const voiceOn = voice.mode !== "off";

  // Live corrected captions of the command, recomputed per caption update (<1 ms).
  const liveFix = useMemo(() => correctTranscript(voice.command, vocab), [voice.command, vocab]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const command = text.trim();
    if (!command || thinking || voice.mode === "active") return;
    setStatus(null);
    if (runLocalTransport(command)) {
      setText("");
      return;
    }
    setSentText(command);
    void send({ kind: "text", text: command, context: contextFrom(snapshotRef.current) });
  };

  const indicator = INDICATOR[voice.mode === "off" || voice.mode === "standby" ? (thinking ? "typing-thinking" : voice.mode) : voice.mode];

  return (
    <section aria-label="Voice commands" className="flex flex-col gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={voiceOn ? voice.disable : voice.enable}
          disabled={!voice.supported}
          aria-pressed={voiceOn}
          title={voice.supported ? undefined : "Voice AI needs Chrome, Edge or Safari"}
          className={`rounded-lg border px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
            voiceOn
              ? "border-zinc-600 text-zinc-300 hover:border-zinc-400"
              : "border-cyan-500/60 bg-cyan-500/15 text-cyan-100 hover:bg-cyan-500/25"
          }`}
        >
          {voiceOn ? "Disable Voice AI" : "Enable Voice AI"}
        </button>

        <span
          role="status"
          aria-live="polite"
          className={`flex items-center gap-2 rounded-full border px-3 py-1.5 font-mono text-xs tracking-wide transition ${indicator.pill}`}
        >
          <span aria-hidden className="relative flex h-2.5 w-2.5">
            <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${indicator.dot}`} />
            <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${indicator.dot.replace(/animate-\S+/, "")}`} />
          </span>
          {indicator.label}
        </span>

        <form onSubmit={onSubmit} className="flex min-w-48 flex-1 gap-2">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={500}
            placeholder="…or type: run Neon Drift with the trap 808 beat, pitch down 2, go to 40 seconds"
            aria-label="Type a studio command"
            className="min-w-0 flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={thinking || voice.mode === "active" || text.trim().length === 0}
            className="rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-200 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {thinking ? "Thinking…" : "Send"}
          </button>
        </form>
      </div>

      {voice.mode === "standby" && (
        <p className="truncate px-1 text-xs text-zinc-500">
          Mic on, waiting for “OK SoundTron”.
          {voice.standbyHeard && <span className="ml-2 italic text-zinc-600">hearing: {voice.standbyHeard}</span>}
        </p>
      )}

      {voice.mode === "active" && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-rose-400/50 bg-rose-500/10 px-3 py-2 shadow-[0_0_24px_rgba(251,113,133,0.25)]">
          <div className="flex items-center justify-between gap-3">
            <span className="animate-pulse font-mono text-xs font-semibold tracking-widest text-rose-200">
              LISTENING FOR COMMAND...
            </span>
            <button type="button" onClick={voice.cancelCommand} className="text-xs text-rose-200/70 hover:text-rose-100">
              Cancel
            </button>
          </div>
          <p className="min-h-6 text-base leading-snug">
            {voice.command ? (
              <>
                <CorrectedText text={liveFix.text} corrections={liveFix.corrections} />
                <span className="ml-0.5 animate-pulse text-rose-200">▍</span>
                {liveFix.corrections.length > 0 && (
                  <span className="mt-0.5 block text-xs text-zinc-400">heard: {voice.command}</span>
                )}
              </>
            ) : (
              <span className="text-zinc-400">Go ahead…</span>
            )}
          </p>
        </div>
      )}

      {sentText !== null && voice.mode !== "active" && (
        <p className="px-1 text-sm text-cyan-100">
          <span className="mr-2 font-mono text-[10px] uppercase tracking-widest text-zinc-500">Sent</span>
          {sentText}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3 px-1 text-xs text-zinc-500">
        {Object.keys(learned).length > 0 && (
          <button
            type="button"
            onClick={() => {
              clearLearned();
              learnedRef.current = {};
              setLearned({});
            }}
            className="hover:text-zinc-300"
            title={Object.entries(learned)
              .map(([from, v]) => `${from} → ${v.to}`)
              .join("\n")}
          >
            {Object.keys(learned).length} learned word fixes · reset
          </button>
        )}
      </div>

      <VoiceDiagnostics
        events={debugEvents}
        voiceMode={voice.mode}
        studioPlaying={snapshot.isPlaying}
        lastHeard={lastVoice?.heard ?? null}
        lastSent={lastVoice?.sent ?? null}
        lastCorrections={lastVoice?.corrections ?? null}
        onClear={() => setDebugEvents([])}
      />

      <div aria-live="polite" className="min-h-0">
        {status && (
          <div className={`flex items-start justify-between gap-3 rounded-lg border px-3 py-1.5 text-sm ${STATUS_STYLES[status.tone]}`}>
            <div className="min-w-0">
              <p>{status.text}</p>
              {status.transcript && <p className="text-xs opacity-60">Heard: “{status.transcript}”</p>}
              {status.corrections && status.corrections.length > 0 && (
                <p className="text-xs opacity-70">
                  Fixed: {status.corrections.map((c) => `${c.from} → ${c.to}`).join(", ")}
                </p>
              )}
            </div>
            <button type="button" onClick={() => setStatus(null)} className="shrink-0 text-xs opacity-70 hover:opacity-100">
              Dismiss
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** Renders text with auto-corrected words highlighted. */
function CorrectedText({ text, corrections }: { text: string; corrections: Correction[] }) {
  const fixed = new Set(corrections.flatMap((c) => c.to.split(" ")));
  return (
    <span className="text-zinc-100">
      {text.split(" ").map((word, i) => (
        <span key={i} className={fixed.has(word) ? "rounded bg-cyan-400/15 px-0.5 text-cyan-200" : undefined}>
          {i > 0 ? " " : ""}
          {word}
        </span>
      ))}
    </span>
  );
}

/** "play" / "stop" in a command, which StudioAction has no field for. */
function transportIntent(said: string): "play" | "stop" | null {
  const t = said.toLowerCase();
  if (/\b(stop|pause|halt|kill it|cut it)\b/.test(t)) return "stop";
  if (/\b(play|playing|start|run|resume|spin|put on|drop it|hit it)\b/.test(t)) return "play";
  return null;
}

/** A command that is ONLY play/stop ("play", "stop it", "pause the music"), or null. */
function pureTransport(said: string): "play" | "stop" | null {
  const t = said.toLowerCase().replace(/[.,!?]/g, " ").replace(/\s+/g, " ").trim();
  const m = /^(?:please |ok |okay )?(play|start|resume|stop|pause)(?: it| playing| the (?:track|loop|beat|music|song))?(?: please| now)?$/.exec(t);
  if (!m) return null;
  return m[1] === "stop" || m[1] === "pause" ? "stop" : "play";
}
