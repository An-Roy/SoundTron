"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CommandRecorder, type CapturedCommand } from "@/lib/voice/command-recorder";
import { cleanCommand, findWakePhrase } from "@/lib/voice/wake-word";

// ---------------------------------------------------------------------------
// Web Speech API types (the constructor is not in TypeScript's DOM lib).
// ---------------------------------------------------------------------------
interface RecognitionResultEvent extends Event {
  readonly results: SpeechRecognitionResultList;
}
interface RecognitionErrorEvent extends Event {
  readonly error: string;
}
interface Recognizer extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: RecognitionResultEvent) => void) | null;
  onerror: ((e: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onaudiostart: (() => void) | null;
  onsoundstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onaudioend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerCtor = new () => Recognizer;
interface PhraseCtor {
  new (phrase: string, boost?: number): object;
}

function getRecognizer(): RecognizerCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// ---------------------------------------------------------------------------

/**
 * OFF: mic disabled (default). STANDBY: listening passively for "OK SoundTron".
 * ACTIVE: capturing the command after the wake word. THINKING: command sent, waiting for the studio.
 */
export type VoiceMode = "off" | "standby" | "active" | "thinking";

/** Silence after the last command word that ends the command. */
export const SILENCE_DEBOUNCE_MS = 1_500;
/** Hard cap on a command, measured from its first word. */
export const MAX_COMMAND_MS = 8_000;
/**
 * If nothing at all is said after the wake word, give up after this long. Chrome often delivers
 * the first command words several seconds late on a weak mic, so this must be generous.
 */
const NO_COMMAND_GRACE_MS = 7_000;
/** Restart delay after Chrome ends a session; grows when sessions keep dying immediately. */
const RESTART_BASE_MS = 150;
const RESTART_MAX_MS = 5_000;
/** Allowed backwards drift of `scanFrom` when earlier interim text is revised shorter. */
const SCAN_SLACK_CHARS = 8;
/** Consecutive hard failures (e.g. "network") before switching off. */
const MAX_FAILURES = 6;

/** A finished voice command: the browser's caption, plus the real audio when the mic recorder is running. */
export interface SpokenCommand {
  /** Browser speech-to-text of the command (wake phrase stripped). Often imperfect. */
  text: string;
  /** The recorded command audio (16 kHz WAV), for Gemini to hear directly. */
  audio: CapturedCommand | null;
}

interface UseVoiceAssistantOptions {
  /** Runs the finished command. The assistant returns to STANDBY when the promise settles. */
  onCommand: (command: SpokenCommand) => Promise<void>;
  /** Fired the moment the wake word is heard, and again when ACTIVE ends. */
  onActiveChange: (active: boolean) => void;
  onError: (message: string) => void;
  /** Words to bias the recognizer towards (Chrome 140+ contextual biasing), if supported. */
  biasPhrases?: string[];
  /** Diagnostics: every recognizer event, for the on-screen debug log. */
  onDebug?: (event: string) => void;
}

export interface VoiceAssistant {
  mode: VoiceMode;
  supported: boolean;
  /** Live command words (wake phrase stripped) while ACTIVE / THINKING. */
  command: string;
  /** Last few words heard in STANDBY, so it is visible that the mic is working. */
  standbyHeard: string;
  enable: () => void;
  disable: () => void;
  /** Abandons the current command and returns to STANDBY. */
  cancelCommand: () => void;
}

/**
 * Always-on "OK SoundTron" assistant on ONE continuously running SpeechRecognition:
 * the same session hears the wake word and the command, so "OK SoundTron load Neon Drift"
 * in one breath works and nothing is lost to a recognizer hand-off.
 */
export function useVoiceAssistant(options: UseVoiceAssistantOptions): VoiceAssistant {
  const [mode, setModeState] = useState<VoiceMode>("off");
  const [supported, setSupported] = useState(false);
  const [command, setCommand] = useState("");
  const [standbyHeard, setStandbyHeard] = useState("");

  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);
  const debug = useCallback((event: string) => optionsRef.current.onDebug?.(event), []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time capability probe after mount
    setSupported(getRecognizer() !== null);
  }, []);

  // Mutable machine state: recognizer callbacks must always see the latest values.
  const m = useRef({
    enabled: false,
    mode: "off" as VoiceMode,
    rec: null as Recognizer | null,
    /** Full text of the current recognizer session (finals + interim), rebuilt per result. */
    sessionText: "",
    /** STANDBY scans for the wake word from here (text before it was already handled). */
    scanFrom: 0,
    /** ACTIVE: where the wake word began in this session, or -1 if it was in an earlier session. */
    wakeAt: -1,
    /** ACTIVE: command words carried over from a session that Chrome ended mid-command. */
    carry: "",
    silenceTimer: null as number | null,
    maxTimer: null as number | null,
    restartTimer: null as number | null,
    restartDelay: RESTART_BASE_MS,
    sessionStartedAt: 0,
    failures: 0,
    phrasesRejected: false,
    /** Records command audio for Gemini; null when the mic could not be opened (captions only). */
    recorder: null as CommandRecorder | null,
    /** ACTIVE: the recorder is capturing this command and decides when it ends. */
    recording: false,
  });

  const setMode = useCallback((next: VoiceMode) => {
    const prev = m.current.mode;
    m.current.mode = next;
    setModeState(next);
    if (prev !== "active" && next === "active") optionsRef.current.onActiveChange(true);
    if (prev === "active" && next !== "active") optionsRef.current.onActiveChange(false);
  }, []);

  const clearCommandTimers = useCallback(() => {
    const s = m.current;
    if (s.silenceTimer !== null) window.clearTimeout(s.silenceTimer);
    if (s.maxTimer !== null) window.clearTimeout(s.maxTimer);
    s.silenceTimer = null;
    s.maxTimer = null;
  }, []);

  /** The command spoken so far: text after the wake word, plus any carried-over words. */
  const currentCommand = useCallback((): string => {
    const s = m.current;
    let tail = "";
    if (s.wakeAt >= 0) {
      // Re-find the wake word each time: interim text can be revised ("okay sound tron" -> "OK SoundTron").
      const wake = findWakePhrase(s.sessionText, Math.max(0, s.wakeAt - 20));
      tail = wake ? s.sessionText.slice(wake.end) : s.sessionText.slice(s.wakeAt);
    } else {
      tail = s.sessionText;
    }
    return cleanCommand(`${s.carry} ${tail}`.replace(/\s+/g, " "));
  }, []);

  const backToStandby = useCallback(() => {
    const s = m.current;
    clearCommandTimers();
    if (s.recording) s.recorder?.cancel();
    s.recording = false;
    s.carry = "";
    s.wakeAt = -1;
    s.scanFrom = s.sessionText.length; // ignore anything said while the command ran
    setCommand("");
    setMode(s.enabled ? "standby" : "off");
  }, [clearCommandTimers, setMode]);

  const finishCommand = useCallback(
    (captured?: CapturedCommand | null) => {
    const s = m.current;
    if (s.mode !== "active") return;
    if (s.recording && captured === undefined) {
      // A timer fired while recording: stop the recorder, which calls back with the audio.
      s.recorder?.finish();
      return;
    }
    s.recording = false;
    clearCommandTimers();
    const text = currentCommand();
    const audio = captured ?? null;
    debug(
      audio
        ? `command done: ${audio.durationSec.toFixed(1)} s of audio, caption "${text}"`
        : `command done: "${text}"`,
    );
    s.scanFrom = s.sessionText.length;
    s.wakeAt = -1;
    s.carry = "";
    if (!text && !audio) {
      optionsRef.current.onError("I heard “OK SoundTron” but no command. Say it again, then the command.");
      backToStandby();
      return;
    }
    setCommand(text);
    setMode("thinking"); // leaving ACTIVE restores the studio volume immediately
    optionsRef.current
      .onCommand({ text, audio })
      .catch(() => {
        /* the caller reports its own errors */
      })
      .finally(() => {
        if (m.current.mode === "thinking") backToStandby();
      });
    },
    [backToStandby, clearCommandTimers, currentCommand, debug, setMode],
  );

  const armSilenceTimer = useCallback(
    (ms: number) => {
      const s = m.current;
      if (s.silenceTimer !== null) window.clearTimeout(s.silenceTimer);
      s.silenceTimer = window.setTimeout(() => finishCommand(), ms);
    },
    [finishCommand],
  );

  const enterActive = useCallback(
    (wakeStart: number) => {
      const s = m.current;
      s.wakeAt = wakeStart;
      s.carry = "";
      setMode("active");
      setCommand(currentCommand());
      clearCommandTimers();
      // Preferred: record the real audio; the recorder's voice detector ends the command.
      const recorder = s.recorder;
      if (
        recorder?.ready &&
        recorder.begin(
          { silenceMs: SILENCE_DEBOUNCE_MS, maxSpeechMs: MAX_COMMAND_MS, noSpeechMs: NO_COMMAND_GRACE_MS },
          (captured) => finishCommand(captured),
        )
      ) {
        s.recording = true;
        // Safety net in case the mic stops delivering audio mid-command.
        s.maxTimer = window.setTimeout(() => finishCommand(), NO_COMMAND_GRACE_MS + MAX_COMMAND_MS + 1_000);
        return;
      }
      const cmd = currentCommand();
      if (cmd) s.maxTimer = window.setTimeout(() => finishCommand(), MAX_COMMAND_MS);
      armSilenceTimer(cmd ? SILENCE_DEBOUNCE_MS : NO_COMMAND_GRACE_MS);
    },
    [armSilenceTimer, clearCommandTimers, currentCommand, finishCommand, setMode],
  );

  const onResult = useCallback(
    (e: RecognitionResultEvent) => {
      const s = m.current;
      s.failures = 0;
      s.restartDelay = RESTART_BASE_MS;
      // Rebuild from the full list every time: browsers may resend and revise earlier results.
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += `${e.results[i][0]?.transcript ?? ""} `;
      s.sessionText = text.replace(/\s+/g, " ");
      // The transcript was rewritten much shorter (some engines reset their result list):
      // everything in it is new, so scan from the start again.
      if (s.sessionText.length + SCAN_SLACK_CHARS < s.scanFrom) s.scanFrom = 0;

      if (s.mode === "standby") {
        const recent = s.sessionText.slice(s.scanFrom).trim();
        setStandbyHeard(recent.split(" ").slice(-8).join(" "));
        // A little slack: the recognizer may shorten earlier text when it finalises it.
        const wake = findWakePhrase(s.sessionText, Math.max(0, s.scanFrom - SCAN_SLACK_CHARS));
        if (wake) {
          setStandbyHeard("");
          debug(`wake word in: "${s.sessionText.slice(wake.start, wake.end).trim()}"`);
          enterActive(wake.start);
        }
      } else if (s.mode === "active") {
        const cmd = currentCommand();
        setCommand(cmd);
        if (s.recording) return; // the recorder decides when the command ends
        // The 8 s cap starts at the first command word, so a slow recognizer cannot eat it.
        if (cmd && s.maxTimer === null) s.maxTimer = window.setTimeout(() => finishCommand(), MAX_COMMAND_MS);
        // The silence debounce only starts once the command has words.
        armSilenceTimer(cmd ? SILENCE_DEBOUNCE_MS : NO_COMMAND_GRACE_MS);
      }
    },
    [armSilenceTimer, currentCommand, debug, enterActive, finishCommand],
  );

  /** Lets onend restart the session without a self-referencing callback. */
  const restartRef = useRef<() => void>(() => {});

  const startSession = useCallback(() => {
    const s = m.current;
    const Ctor = getRecognizer();
    if (!Ctor || !s.enabled || s.rec) return;

    const rec = new Ctor();
    rec.lang = "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    const Phrase = (window as unknown as { SpeechRecognitionPhrase?: PhraseCtor }).SpeechRecognitionPhrase;
    const phrases = optionsRef.current.biasPhrases ?? [];
    if (Phrase && phrases.length && !s.phrasesRejected) {
      try {
        (rec as unknown as { phrases: object[] }).phrases = phrases.map((p) => new Phrase(p, 3));
      } catch {
        s.phrasesRejected = true;
      }
    }

    rec.onresult = (e) => {
      const last = e.results[e.results.length - 1];
      if (last?.isFinal) debug(`final: "${last[0]?.transcript.trim() ?? ""}"`);
      onResult(e);
    };
    rec.onaudiostart = () => debug("mic open (audiostart)");
    rec.onsoundstart = () => debug("sound detected");
    rec.onspeechstart = () => debug("speech detected");
    rec.onspeechend = () => debug("speech ended");
    rec.onaudioend = () => debug("mic closed (audioend)");
    rec.onerror = (e) => {
      debug(`error: ${e.error}`);
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (e.error === "phrases-not-supported") {
        s.phrasesRejected = true; // the next session starts without biasing
        return;
      }
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        s.failures = MAX_FAILURES + 1; // already reported here
        optionsRef.current.onError(
          "Microphone access is blocked. Click the mic icon in the address bar, allow it, then enable Voice AI again.",
        );
        return;
      }
      s.failures += 1;
    };
    rec.onend = () => {
      debug(`session ended after ${((performance.now() - s.sessionStartedAt) / 1000).toFixed(1)} s`);
      if (s.rec === rec) s.rec = null;
      if (!s.enabled) return;
      if (s.failures >= MAX_FAILURES) {
        if (s.failures === MAX_FAILURES) {
          optionsRef.current.onError("Voice AI switched off: the browser's speech service is not responding.");
        }
        s.enabled = false;
        clearCommandTimers();
        setMode("off");
        return;
      }
      // Mid-command: keep what was said so far, and continue in the next session.
      if (s.mode === "active") {
        s.carry = currentCommand();
        s.wakeAt = -1;
      }
      // Sessions that die instantly (e.g. offline) back off instead of spinning.
      const lived = performance.now() - s.sessionStartedAt;
      s.restartDelay = lived < 1_000 ? Math.min(RESTART_MAX_MS, s.restartDelay * 2) : RESTART_BASE_MS;
      s.restartTimer = window.setTimeout(() => {
        s.restartTimer = null;
        restartRef.current();
      }, s.restartDelay);
    };

    s.rec = rec;
    s.sessionText = "";
    s.scanFrom = 0;
    s.sessionStartedAt = performance.now();
    debug(phrases.length && Phrase && !s.phrasesRejected ? "session start (with word biasing)" : "session start");
    try {
      rec.start();
    } catch {
      s.rec = null;
      s.failures += 1;
    }
  }, [clearCommandTimers, currentCommand, debug, onResult, setMode]);

  useEffect(() => {
    restartRef.current = startSession;
  }, [startSession]);

  const stopAll = useCallback(() => {
    const s = m.current;
    s.enabled = false;
    clearCommandTimers();
    if (s.restartTimer !== null) window.clearTimeout(s.restartTimer);
    s.restartTimer = null;
    const rec = s.rec;
    s.rec = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.onaudiostart = rec.onsoundstart = rec.onspeechstart = rec.onspeechend = rec.onaudioend = null;
      try {
        rec.abort();
      } catch {
        /* already stopped */
      }
    }
    s.sessionText = "";
    s.scanFrom = 0;
    s.wakeAt = -1;
    s.carry = "";
    s.recording = false;
    s.recorder?.close();
    s.recorder = null;
  }, [clearCommandTimers]);

  const enable = useCallback(() => {
    const s = m.current;
    if (s.enabled) return;
    if (!getRecognizer()) {
      optionsRef.current.onError("Voice AI needs Chrome, Edge or Safari. You can still type commands.");
      return;
    }
    s.enabled = true;
    s.failures = 0;
    s.restartDelay = RESTART_BASE_MS;
    setStandbyHeard("");
    setCommand("");
    setMode("standby");
    startSession(); // inside the click: the browser asks for mic permission here
    // Also open the mic recorder, so Gemini can hear the command audio itself.
    const recorder = new CommandRecorder();
    s.recorder = recorder;
    recorder
      .open()
      .then(() => {
        if (s.recorder !== recorder) recorder.close();
        else debug("mic recorder ready: commands go to Gemini as audio");
      })
      .catch((err: unknown) => {
        if (s.recorder === recorder) s.recorder = null;
        recorder.close();
        debug(`mic recorder unavailable (${err instanceof Error ? err.message : "error"}): using captions only`);
      });
  }, [debug, setMode, startSession]);

  const disable = useCallback(() => {
    stopAll();
    setStandbyHeard("");
    setCommand("");
    setMode("off");
  }, [setMode, stopAll]);

  const cancelCommand = useCallback(() => {
    if (m.current.mode === "active") backToStandby();
  }, [backToStandby]);

  useEffect(() => {
    const s = m.current;
    return () => {
      const wasActive = s.mode === "active";
      stopAll();
      s.mode = "off";
      if (wasActive) optionsRef.current.onActiveChange(false);
    };
  }, [stopAll]);

  return { mode, supported, command, standbyHeard, enable, disable, cancelCommand };
}
