import { GoogleGenAI, ThinkingLevel, type GenerateContentResponse, type Part, type ThinkingConfig } from "@google/genai";
import libraryJson from "@/public/audio/library.json";
import { parseLibrary } from "@/lib/audio/library";
import {
  buildStudioActionJsonSchema,
  isEmptyStudioAction,
  parseGeminiStudioReply,
} from "@/lib/voice/studio-action-schema";
import { TRANSITION_IDS } from "@/types/audio";
import { buildConfirmation, buildSystemInstruction, describeStudioState } from "@/lib/voice/voice-prompt";
import {
  VOICE_AUDIO_MIME_TYPES,
  type VoiceAudioMimeType,
  type VoiceCommandRequest,
  type VoiceCommandResponse,
  type VoiceMasterLayer,
  type VoiceStudioContext,
} from "@/types/voice-command";

export const maxDuration = 30;

/**
 * Model ids; override with GEMINI_MODEL / GEMINI_FALLBACK_MODEL.
 * gemini-2.5-flash is closed to new API keys (404 "no longer available to new users", Dec 2026), so the
 * fast path is 3.5 Flash-Lite with minimal thinking, which Google names as its replacement.
 */
const MODEL = process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite";
/** Tried when the primary model is missing (404), overloaded (500/503) or too slow. */
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL ?? "gemini-3.6-flash";
/** ~6 MB of base64 = ~4.5 MB of audio, far more than a push-to-talk clip needs (16 kHz WAV is 32 KB/s). */
const MAX_AUDIO_BASE64_CHARS = 6_000_000;
const MAX_TEXT_CHARS = 500;
/** Per-attempt budgets (up to 3 attempts must fit maxDuration). A text parse normally answers in well under a second, so fail over fast. */
const TEXT_ATTEMPT_TIMEOUT_MS = 3_500;
const AUDIO_ATTEMPT_TIMEOUT_MS = 8_000;
/** The JSON answer is 20-80 tokens; a hard cap keeps a confused model from rambling. */
const MAX_OUTPUT_TOKENS = 256;

// The library is bundled at build time (reliable on Vercel, where /public is not on the function's disk).
const library = parseLibrary(libraryJson);
const systemInstruction = buildSystemInstruction(library);
const textSchema = buildStudioActionJsonSchema(library, { includeTranscript: false });
const audioSchema = buildStudioActionJsonSchema(library, { includeTranscript: true });

/** Disable (2.5) or minimise (3.x) thinking: this is a lookup task and thinking dominates latency. */
function thinkingConfigFor(model: string): ThinkingConfig {
  return model.startsWith("gemini-2.") ? { thinkingBudget: 0 } : { thinkingLevel: ThinkingLevel.MINIMAL };
}

let client: GoogleGenAI | null = null;
/** Lazily created so the key is only read on the server, at request time. */
function getClient(): GoogleGenAI {
  client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return client;
}

class AttemptTimeout extends Error {}

function statusOf(err: unknown): number {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : 0;
}

/** One Gemini call with its own timeout; aborted early by `cancel` or the browser going away. */
async function callModel(
  model: string,
  parts: Part[],
  kind: VoiceCommandRequest["kind"],
  clientSignal: AbortSignal,
  cancel: AbortSignal,
): Promise<GenerateContentResponse> {
  const timeoutMs = kind === "text" ? TEXT_ATTEMPT_TIMEOUT_MS : AUDIO_ATTEMPT_TIMEOUT_MS;
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, timeoutMs);
  const onAbort = () => abort.abort();
  clientSignal.addEventListener("abort", onAbort, { once: true });
  cancel.addEventListener("abort", onAbort, { once: true });
  const startedAt = Date.now();
  try {
    const result = await getClient().models.generateContent({
      model,
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseJsonSchema: kind === "text" ? textSchema : audioSchema,
        temperature: 0,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: thinkingConfigFor(model),
        abortSignal: abort.signal,
      },
    });
    console.info(`[voice-command] ${model} ${kind} answered in ${Date.now() - startedAt} ms`);
    return result;
  } catch (err) {
    if (!cancel.aborted) console.warn(`[voice-command] ${model} ${timedOut ? "timed out" : `failed (${statusOf(err)})`} after ${Date.now() - startedAt} ms`);
    throw timedOut ? new AttemptTimeout(`${model} timed out`) : err;
  } finally {
    clearTimeout(timer);
    clientSignal.removeEventListener("abort", onAbort);
    cancel.removeEventListener("abort", onAbort);
  }
}

/**
 * Hedged request: the primary and fallback models are asked at the same time and the first good
 * answer wins (the other call is cancelled). The free tier often answers 503 "high demand" after a
 * few seconds; asking in series made a ~1 s answer take 5-10 s. If both fail, the primary is retried once.
 */
async function generateWithFallback(
  parts: Part[],
  kind: VoiceCommandRequest["kind"],
  clientSignal: AbortSignal,
): Promise<GenerateContentResponse> {
  const isRetryable = (err: unknown) => err instanceof AttemptTimeout || [404, 429, 500, 503].includes(statusOf(err));
  const round = async (models: string[]) => {
    const cancel = new AbortController();
    try {
      return await Promise.any(models.map((model) => callModel(model, parts, kind, clientSignal, cancel.signal)));
    } finally {
      cancel.abort(); // stop the slower call
    }
  };

  const first = FALLBACK_MODEL && FALLBACK_MODEL !== MODEL ? [MODEL, FALLBACK_MODEL] : [MODEL];
  try {
    return await round(first);
  } catch (err) {
    const errors = err instanceof AggregateError ? err.errors : [err];
    if (clientSignal.aborted || !errors.some(isRetryable)) throw errors.find((e) => !isRetryable(e)) ?? errors[0];
    console.warn("[voice-command] all models busy, retrying the primary once");
  }
  try {
    return await round([MODEL]);
  } catch (err) {
    throw err instanceof AggregateError ? err.errors[0] : err; // keep the real status for the error message
  }
}

function reply(body: VoiceCommandResponse, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAudioMime(value: unknown): value is VoiceAudioMimeType {
  return typeof value === "string" && (VOICE_AUDIO_MIME_TYPES as readonly string[]).includes(value);
}

const MAX_CONTEXT_LAYERS = 60;
const MAX_LAYER_TITLE_CHARS = 80;

function parseLayer(raw: unknown): VoiceMasterLayer[] {
  if (!isRecord(raw)) return [];
  const { index, title, kind, timestampSec, endSec } = raw;
  const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 1) return [];
  if (typeof title !== "string" || (kind !== "sample" && kind !== "drums") || !isTime(timestampSec) || !isTime(endSec)) return [];
  return [{ index, title: title.slice(0, MAX_LAYER_TITLE_CHARS), kind, timestampSec, endSec }];
}

function parseContext(raw: unknown): VoiceStudioContext | undefined {
  if (!isRecord(raw)) return undefined;
  const str = (v: unknown) => (typeof v === "string" && v.length <= 200 ? v : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    currentTrackId: str(raw.currentTrackId),
    currentTrackBpm: num(raw.currentTrackBpm),
    currentStartSec: num(raw.currentStartSec),
    currentPitchSemitones: num(raw.currentPitchSemitones) ?? 0,
    currentDrumId: library.drumLoops.find((d) => d.id === raw.currentDrumId)?.id ?? null,
    currentTransitionId: TRANSITION_IDS.find((id) => id === raw.currentTransitionId) ?? "crossfade",
    masterLayers: Array.isArray(raw.masterLayers) ? raw.masterLayers.slice(0, MAX_CONTEXT_LAYERS).flatMap(parseLayer) : [],
  };
}

/** Validates the untrusted POST body. Returns an error string on failure. */
function parseRequest(raw: unknown): VoiceCommandRequest | string {
  if (!isRecord(raw)) return "Body must be a JSON object";
  const context = parseContext(raw.context);

  if (raw.kind === "text") {
    if (typeof raw.text !== "string" || raw.text.trim().length === 0) return "Type a command first";
    if (raw.text.length > MAX_TEXT_CHARS) return `Commands are limited to ${MAX_TEXT_CHARS} characters`;
    const rawText =
      typeof raw.rawText === "string" && raw.rawText.trim() && raw.rawText.length <= MAX_TEXT_CHARS
        ? raw.rawText.trim()
        : undefined;
    return { kind: "text", text: raw.text.trim(), rawText, context };
  }

  if (raw.kind === "audio") {
    // Accept "audio/webm;codecs=opus" style values by dropping the parameters.
    const mimeType = typeof raw.mimeType === "string" ? raw.mimeType.split(";")[0].trim().toLowerCase() : null;
    if (!isAudioMime(mimeType)) return "Unsupported audio format";
    if (typeof raw.audioBase64 !== "string" || raw.audioBase64.length === 0) return "The recording was empty";
    if (raw.audioBase64.length > MAX_AUDIO_BASE64_CHARS) return "The recording is too long; keep it under a minute";
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw.audioBase64)) return "The recording is not valid base64";
    const hint =
      typeof raw.hint === "string" && raw.hint.trim() && raw.hint.length <= MAX_TEXT_CHARS ? raw.hint.trim() : undefined;
    return { kind: "audio", audioBase64: raw.audioBase64, mimeType, hint, context };
  }

  return 'kind must be "audio" or "text"';
}

export async function POST(request: Request): Promise<Response> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return reply({ ok: false, error: "GEMINI_API_KEY is not set on the server" }, 500);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply({ ok: false, error: "Body must be valid JSON" }, 400);
  }

  const parsed = parseRequest(body);
  if (typeof parsed === "string") return reply({ ok: false, error: parsed }, 400);

  // Gemini sees the selected pads and the Master Track layers. The rest of the state (track, position,
  // pitch) is deliberately left out: it made the model echo current settings into fields the user never
  // mentioned. Relative pitch is resolved server-side from `context` instead.
  const state: Part[] = parsed.context ? [{ text: describeStudioState(parsed.context) }] : [];
  const parts: Part[] =
    parsed.kind === "audio"
      ? [
          ...state,
          {
            text:
              "The audio is the spoken command: transcribe it, then parse it. It may start with the wake " +
              'phrase "OK Sound" (or the end of it): ignore that, it is not part of the command.' +
              (parsed.hint
                ? ` The browser's own captions of it were ${JSON.stringify(parsed.hint)}; they are often wrong, trust the audio.`
                : ""),
          },
          { inlineData: { mimeType: parsed.mimeType, data: parsed.audioBase64 } },
        ]
      : [
          ...state,
          {
            // The raw speech is a few extra input tokens (no measurable latency) and lets Gemini
            // overrule a wrong on-device correction.
            text:
              parsed.rawText && parsed.rawText.toLowerCase() !== parsed.text.toLowerCase()
                ? `Command: ${JSON.stringify(parsed.text)}\nRaw speech: ${JSON.stringify(parsed.rawText)}`
                : `Command: ${JSON.stringify(parsed.text)}`,
          },
        ];

  let result: GenerateContentResponse;
  try {
    result = await generateWithFallback(parts, parsed.kind, request.signal);
  } catch (err) {
    if (request.signal.aborted) return reply({ ok: false, error: "Request cancelled" }, 499);
    if (err instanceof AttemptTimeout) {
      return reply({ ok: false, error: "Gemini took too long to answer; try again" }, 504);
    }
    // Log server-side only; never echo provider errors (they can include request details) to the client.
    console.error("[voice-command] Gemini request failed:", err instanceof Error ? err.message : err);
    const status = statusOf(err);
    if (status === 429) return reply({ ok: false, error: "Gemini rate limit hit; wait a moment and try again" }, 429);
    if (status === 401 || status === 403) return reply({ ok: false, error: "The Gemini API key was rejected" }, 502);
    if (status === 500 || status === 503) {
      return reply({ ok: false, error: "Gemini is overloaded right now; try again in a moment" }, 503);
    }
    return reply({ ok: false, error: "The voice agent could not reach Gemini" }, 502);
  }

  try {
    const text = result.text;
    if (!text) return reply({ ok: false, error: "Gemini returned an empty response" }, 502);

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return reply({ ok: false, error: "Gemini returned malformed JSON" }, 502);
    }

    const geminiReply = parseGeminiStudioReply(json, library, parsed.context?.currentPitchSemitones ?? 0);
    const { action } = geminiReply;
    const transcript = parsed.kind === "text" ? parsed.text : geminiReply.transcript;
    const message =
      isEmptyStudioAction(action) && !geminiReply.missingTrackName
        ? geminiReply.reply || "I didn't catch a studio command there."
        : buildConfirmation(action, library, parsed.context, geminiReply.missingTrackName);

    return reply({ ok: true, action, message, transcript });
  } catch (err) {
    console.error("[voice-command] Could not parse Gemini output:", err instanceof Error ? err.message : err);
    return reply({ ok: false, error: "Gemini returned an unexpected answer" }, 502);
  }
}
