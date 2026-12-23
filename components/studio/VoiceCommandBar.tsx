"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useVoiceAssistant, type SpokenCommand, type VoiceMode } from "@/hooks/useVoiceAssistant";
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
import type { StudioAction } from "@/types/studio-action";
import type { VoiceCommandRequest, VoiceCommandResponse, VoiceStudioContext } from "@/types/voice-command";
import { FIELD, KEY, LABEL } from "./ui";

interface VoiceSlots {
  /** MIC / ON AIR hardware plate: turns the always-on assistant on and off. */
  micPlate: ReactNode;
  /** Live transcript window and the typed command line. */
  talkback: ReactNode;
}

interface VoiceCommandBarProps {
  engine: AudioEngine;
  snapshot: StudioSnapshot;
  /** Places the voice modules on the desk. */
  children: (slots: VoiceSlots) => ReactNode;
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
  "lofi", "boom bap", "breakbeat", "house", "OK Sound", "drum pad", "next drum pad", "master track",
  "open the master track", "close the master track", "transition", "tape stop", "riser", "crossfade", "filter sweep",
  "snippet", "between snippet",
];

/** Text commands answer in about a second; audio (not used by this bar) needs longer. */
const TEXT_TIMEOUT_MS = 12_000;
const AUDIO_TIMEOUT_MS = 25_000;

type Indicator = VoiceMode | "typing-thinking";
const THINKING_INDICATOR = { sign: "THINKING", glass: "sign-ready", lamp: "lamp-on animate-pulse" };
const INDICATOR: Record<Indicator, { sign: string; glass: string; lamp: string }> = {
  off: { sign: "MIC OFF", glass: "", lamp: "" },
  standby: { sign: "MIC LIVE", glass: "sign-ready", lamp: "lamp-on" },
  active: { sign: "ON AIR", glass: "sign-lit", lamp: "lamp-on animate-pulse" },
  thinking: THINKING_INDICATOR,
  "typing-thinking": THINKING_INDICATOR,
};

/** Text color in the transcript window. */
const STATUS_STYLES: Record<Status["tone"], string> = {
  ok: "",
  warn: "text-[#f2cf95]",
  error: "text-[#f4b3b3]",
};

const tenths = (sec: number) => Math.round(sec * 10) / 10;

function contextFrom(snapshot: StudioSnapshot): VoiceStudioContext {
  return {
    currentTrackId: snapshot.track?.id ?? null,
    currentTrackBpm: snapshot.track?.bpm ?? null,
    currentStartSec: snapshot.track ? tenths(snapshot.region.startSec) : null,
    currentPitchSemitones: snapshot.pitchSemitones,
    currentDrumId: snapshot.selectedDrumId,
    currentTransitionId: snapshot.selectedTransitionId,
    masterLayers: snapshot.master.layers.map((l, i) => ({
      index: i + 1,
      title: l.trackTitle,
      kind: l.kind,
      timestampSec: tenths(l.masterOffsetSec),
      endSec: tenths(l.masterOffsetSec + l.clipSec),
    })),
  };
}

/**
 * Always-on voice bar for the Gemini voice agent.
 *
 * OFF -> (click "Enable Voice AI") -> STANDBY: the mic listens passively for "OK Sound",
 * -> ACTIVE: live captions of the command (wake word stripped), ends after 1.5 s of silence or 8 s
 * -> THINKING: command sent ->
 * back to STANDBY automatically. The text box is a fallback that works in any state.
 *
 * Owns the voice state and hands its two modules to `children`, which decides where they sit.
 */
export function VoiceCommandBar({ engine, snapshot, children }: VoiceCommandBarProps) {
  const [thinking, setThinking] = useState(false);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  /** The words that were sent, kept on screen while Gemini thinks. */
  const [sentText, setSentText] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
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

        const before = engine.getSnapshot();
        // Loading a track stops the Master Track unless it is kept on; either way the sound carries on.
        const wasPlaying = before.isPlaying || (before.master.isPlaying && !before.master.keepPlaying);
        const result = await applyStudioAction(engine, data.action);
        // Transport words ("play", "stop") are not part of StudioAction: handle them here.
        const said = `${payload.kind === "text" ? payload.text : ""} ${data.transcript ?? ""}`;
        const transport = transportIntent(said, data.action);
        let transportDone: "Playing" | "Stopped" | null = null;
        if (transport === "stop") {
          engine.pauseAll();
          transportDone = "Stopped";
        } else if (transport === "play" || (wasPlaying && result.applied.includes("trackId"))) {
          if (canPlay(engine.getSnapshot())) {
            engine.playSelectedDeck();
            if (transport === "play") transportDone = "Playing";
          } else if (transport === "play") {
            result.warnings.push("Nothing is loaded to play yet");
          }
        }
        if (controller.signal.aborted) return;
        // The engine clamps a start past the end of the track; say so instead of claiming the exact time.
        const after = engine.getSnapshot();
        if (
          data.action.startTimeSec !== undefined &&
          after.track &&
          result.applied.includes("startTimeSec") &&
          Math.abs(after.region.startSec - data.action.startTimeSec) > 1
        ) {
          result.warnings.push(
            `${after.track.title} is only ${formatTime(after.track.durationSec)}, so the grab starts at ${formatTime(after.region.startSec)}`,
          );
        }
        const nothingApplied = result.applied.length === 0 && transportDone === null;
        // The server words the source deck changes; the pads and the Master Track report what they really did.
        const done = [data.message, ...result.messages].filter(Boolean).join(". ");
        const message =
          result.applied.length === 0 && transportDone
            ? transportDone
            : transportDone === "Playing" && !/\bplaying\b/i.test(done)
              ? `${done}, playing`
              : done;
        // Learning: on-device fixes that led to a clean, working command are remembered.
        if (!nothingApplied && result.warnings.length === 0 && corrections.length > 0 && payload.kind === "text" && payload.rawText) {
          learnedRef.current = learnFromCommand(learnedRef.current, payload.rawText, payload.text);
          setLearned(learnedRef.current);
        }
        setStatus({
          tone: result.warnings.length > 0 || nothingApplied ? "warn" : "ok",
          text:
            result.warnings.length === 0
              ? message
              : message
                ? `${message} (${result.warnings.join("; ")})`
                : result.warnings.join("; "),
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
        engine.pauseAll();
        setStatus({ tone: "ok", text: "Stopped" });
      } else if (canPlay(engine.getSnapshot())) {
        engine.playSelectedDeck();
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

  const voice = useVoiceAssistant({ onCommand, onActiveChange, onError: onVoiceError, biasPhrases });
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

  const micPlate = (
    <button
      type="button"
      onClick={voiceOn ? voice.disable : voice.enable}
      disabled={!voice.supported}
      aria-pressed={voiceOn}
      aria-label={voiceOn ? "Turn Voice AI off" : "Turn Voice AI on"}
      title={voice.supported ? (voiceOn ? "Turn Voice AI off" : "Turn Voice AI on") : "Voice AI needs Chrome, Edge or Safari"}
      data-latched={voiceOn}
      className={`flex min-w-0 flex-col gap-1 p-1.5 text-left ${KEY}`}
    >
      <span className="flex w-full items-center justify-between px-0.5">
        <span className={LABEL}>Voice AI</span>
        <span aria-hidden className={`lamp ${indicator.lamp}`} />
      </span>
      <span role="status" className={`sign w-full px-1 py-1 text-center text-[13px] font-semibold tracking-[0.08em] ${indicator.glass}`}>
        {indicator.sign}
      </span>
    </button>
  );

  const learnedCount = Object.keys(learned).length;
  const smallAction = "shrink-0 text-[10px] underline underline-offset-2 opacity-80 hover:opacity-100";
  const forgetFixes = learnedCount > 0 && (
    <button
      type="button"
      onClick={() => {
        clearLearned();
        learnedRef.current = {};
        setLearned({});
      }}
      className={smallAction}
      title={`Forget learned word fixes:\n${Object.entries(learned)
        .map(([from, v]) => `${from} → ${v.to}`)
        .join("\n")}`}
    >
      Forget {learnedCount} {learnedCount === 1 ? "fix" : "fixes"}
    </button>
  );
  const transcript = (() => {
    if (voice.mode === "active") {
      return (
        <>
          <p className="min-w-0 flex-1">
            {voice.command ? (
              <>
                <CorrectedText text={liveFix.text} corrections={liveFix.corrections} />
                <span className="ml-0.5 animate-pulse">▍</span>
                {liveFix.corrections.length > 0 && <span className="block text-[10px] opacity-70">heard: {voice.command}</span>}
              </>
            ) : (
              "Listening. Go ahead…"
            )}
          </p>
          <button type="button" onClick={voice.cancelCommand} className={smallAction}>
            Cancel
          </button>
        </>
      );
    }
    if (sentText !== null) {
      return (
        <p className="min-w-0 flex-1">
          <span className="opacity-70">Sent: </span>
          {sentText}
        </p>
      );
    }
    if (status) {
      return (
        <>
          <div className={`min-w-0 flex-1 ${STATUS_STYLES[status.tone]}`}>
            <p>{status.text}</p>
            {status.transcript && <p className="text-[10px] opacity-70">Heard: “{status.transcript}”</p>}
            {status.corrections && status.corrections.length > 0 && (
              <p className="text-[10px] opacity-70">Fixed: {status.corrections.map((c) => `${c.from} → ${c.to}`).join(", ")}</p>
            )}
          </div>
          <button type="button" onClick={() => setStatus(null)} className={smallAction}>
            Clear
          </button>
        </>
      );
    }
    if (voice.mode === "standby") {
      return (
        <>
          <p className="min-w-0 flex-1">
            Say “OK Sound”, then your command.
            {voice.standbyHeard && <span className="block truncate opacity-70">hearing: {voice.standbyHeard}</span>}
          </p>
          {forgetFixes}
        </>
      );
    }
    return (
      <>
        <p className="min-w-0 flex-1 opacity-80">Mic is off. Turn on Voice AI, or type a command below.</p>
        {forgetFixes}
      </>
    );
  })();

  const talkback = (
    <div className="flex flex-col gap-2">
      <div aria-live="polite" className="lcd scroller flex h-[52px] items-start gap-2 px-2.5 py-1.5 text-[11px] leading-[1.35]">
        {transcript}
      </div>
      <form onSubmit={onSubmit} className="flex gap-2">
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={500}
          placeholder="Neon Drift, pitch down 2"
          aria-label="Type a studio command"
          className={`h-8 min-w-0 flex-1 px-2.5 text-xs ${FIELD}`}
        />
        <button
          type="submit"
          disabled={thinking || voice.mode === "active" || text.trim().length === 0}
          className={`h-7 px-3 text-xs font-medium ${KEY}`}
        >
          Send
        </button>
      </form>
    </div>
  );

  return <>{children({ micPlate, talkback })}</>;
}

/** Renders text with auto-corrected words highlighted. */
function CorrectedText({ text, corrections }: { text: string; corrections: Correction[] }) {
  const fixed = new Set(corrections.flatMap((c) => c.to.split(" ")));
  return (
    <span>
      {text.split(" ").map((word, i) => (
        <span key={i} className={fixed.has(word) ? "rounded-sm bg-maroon-light/60 px-0.5" : undefined}>
          {i > 0 ? " " : ""}
          {word}
        </span>
      ))}
    </span>
  );
}

/** Whether the selected deck has anything to play. */
function canPlay({ deckMode, master, track }: StudioSnapshot): boolean {
  return deckMode === "master" ? master.layers.length > 0 : track !== null;
}

/**
 * "play" / "stop" in a command, which StudioAction has no field for. In commands about the pads or the
 * Master Track those words usually mean something else ("add a tape stop", "drop it at the start"), so
 * there they only count when spoken as a step of their own ("... and play it", "stop and ...").
 */
function transportIntent(said: string, action: StudioAction): "play" | "stop" | null {
  const t = said.toLowerCase().replace(/\btape[\s-]?stop(s|ped|ping)?\b/g, " ");
  if (action.drumAction || action.addDrumToMaster || action.transitionAction || action.addTransitionBetween || action.masterView) {
    const step = /(?:^|\b(?:and|then)\s+|[,.;]\s*)(play|stop|pause)\b/.exec(t);
    return step ? (step[1] === "play" ? "play" : "stop") : null;
  }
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
