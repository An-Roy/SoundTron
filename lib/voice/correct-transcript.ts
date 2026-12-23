/**
 * Instant, on-device repair of speech-to-text mishearings for studio commands.
 *
 * Runs in the browser on every caption update (no network, well under 1 ms), so it costs the
 * fast route nothing. It combines three signals:
 *   1. Sound: a coarse phonetic key (voiced/unvoiced pairs merged, vowels dropped), so
 *      "town" ~ "down", "pigeon" ~ "pitch", "beet" ~ "beat".
 *   2. Context: a correction only fires where a studio command makes sense, e.g. a direction
 *      word next to a number, or "pitch" right before a direction ("pigeon town of 2").
 *   3. Memory: corrections that led to a successful command are learned (see `LearnedCorrections`)
 *      and applied directly next time.
 *
 * The library's own words (track titles, aliases, drum tags) are part of the vocabulary.
 */

export interface Correction {
  from: string;
  to: string;
}

export interface CorrectionResult {
  text: string;
  corrections: Correction[];
}

/**
 * misheard phrase (lowercase) -> replacement. Multi-word phrases ("pigeon town of") are applied
 * anywhere; single words ("town") only next to a number or studio word, so learning "town" -> "down"
 * never rewrites "downtown" or "the town".
 */
export type LearnedCorrections = Record<string, { to: string; hits: number }>;

export interface CorrectionVocabulary {
  /** Extra words that must never be "corrected" away and may be corrected towards (titles, tags...). */
  words: string[];
  learned?: LearnedCorrections;
}

// ---------------------------------------------------------------------------
// Phonetics
// ---------------------------------------------------------------------------

/** A coarse sound key: similar-sounding words get equal or near-equal keys. */
export function soundKey(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return "";
  w = w
    .replace(/^kn|^gn|^pn|^wr/, (m) => m[1])
    .replace(/ph/g, "f")
    .replace(/tch|ch|sh|dg|ge|gi|gy|j/g, "J")
    .replace(/ck|q|c(?=[aou])|c$/g, "k")
    .replace(/c/g, "s")
    .replace(/x/g, "ks")
    .replace(/th/g, "t")
    .replace(/gh/g, "")
    .replace(/[dt]/g, "T")
    .replace(/[bp]/g, "P")
    .replace(/[gk]/g, "K")
    .replace(/[szJ]/g, "S")
    .replace(/[fv]/g, "F")
    .replace(/[mn]/g, "N")
    .replace(/[lr]/g, "L");
  const first = w[0];
  // Keep a leading vowel marker, drop the other vowels and w/y/h, collapse repeats.
  const body = w
    .slice(1)
    .replace(/[aeiouywh]/g, "")
    .replace(/(.)\1+/g, "$1");
  const head = /[aeiouy]/.test(first) ? "A" : first.replace(/[wh]/, "");
  return (head + body).replace(/(.)\1+/g, "$1").toUpperCase();
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1 sound similarity of two words. The first sound must match (people hear onsets well). */
export function soundSimilarity(a: string, b: string): number {
  const ka = soundKey(a);
  const kb = soundKey(b);
  if (!ka || !kb || ka[0] !== kb[0]) return 0;
  return 1 - editDistance(ka, kb) / Math.max(ka.length, kb.length);
}

// ---------------------------------------------------------------------------
// Vocabulary and context
// ---------------------------------------------------------------------------

const NUMBER_WORDS = new Set(
  "zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred half couple few"
    .split(" "),
);

const isNumberToken = (t: string) => /^\d+(:\d+)?$/.test(t) || NUMBER_WORDS.has(t);

/** Words that are already right, and the targets corrections may produce. */
const STUDIO_WORDS = [
  "pitch", "down", "up", "semitone", "semitones", "step", "steps", "octave", "key", "reset",
  "drums", "drum", "beat", "beats", "loop", "kick", "snare", "trap", "house", "lofi", "lo-fi", "boom", "bap",
  "breakbeat", "punchy", "funky", "dusty", "chill", "dance", "club", "808",
  "load", "play", "run", "pull", "go", "jump", "skip", "start", "seconds", "second", "minute", "minutes",
  "soundtron", "track", "song", "higher", "lower",
  "master", "snippet", "snippets", "layer", "layers", "pad", "pads", "next", "previous", "cycle", "open", "close", "between",
  "transition", "transitions", "riser", "tape", "stop", "filter", "sweep", "crossfade", "fade", "echo", "breath", "bass", "swap", "cut",
];

/** Common English words that must never be rewritten (they are usually heard correctly). */
const KEEP = new Set(
  ("a an and the to of in on at by it is me my i you we with for from then also please can could would just so okay ok uh um like now that this " +
    "add give make put set use pair drop bring change turn take want lets let get have some more less bit little")
    .split(" "),
);

interface Rule {
  /** Correct towards this word. */
  to: string;
  /** Minimum sound similarity. */
  min: number;
  /** Whether the surrounding tokens make this word plausible here. */
  fits: (tokens: string[], i: number) => boolean;
}

const near = (tokens: string[], i: number, span: number, test: (t: string) => boolean) => {
  for (let j = Math.max(0, i - span); j <= Math.min(tokens.length - 1, i + span); j++) {
    if (j !== i && test(tokens[j])) return true;
  }
  return false;
};
const isDirection = (t: string) => t === "up" || t === "down";
/** Like `near`, but neighbours only need to sound like one of `words` ("trapped" counts as "trap"). */
const nearSound = (tokens: string[], i: number, span: number, words: string[], min = 0.7) =>
  near(tokens, i, span, (t) => words.some((w) => t === w || soundSimilarity(t, w) >= min));
const DRUM_WORDS = ["trap", "house", "lofi", "drum", "drums", "808", "punchy", "funky", "kick", "snare", "boom"];
const PITCH_CONTEXT = (t: string) => isDirection(t) || t === "semitones" || t === "steps" || t === "octave";

/** Ordered: later rules see the output of earlier ones ("town"->"down" lets "pigeon"->"pitch" fire). */
const RULES: Rule[] = [
  // Direction words next to a number or "pitch": "town of 2", "pitch it town", "dawn 3".
  { to: "down", min: 0.5, fits: (t, i) => near(t, i, 3, isNumberToken) || near(t, i, 3, (x) => x === "pitch") },
  // "up" is short, so its sound key is tiny: demand a closer match ("op", "uh p"), never "add".
  { to: "up", min: 0.99, fits: (t, i) => near(t, i, 3, isNumberToken) || near(t, i, 3, (x) => x === "pitch") },
  // "pigeon", "pitcher", "bitch", "peach" right before a direction / pitch unit.
  { to: "pitch", min: 0.6, fits: (t, i) => near(t, i, 3, PITCH_CONTEXT) },
  { to: "semitones", min: 0.5, fits: (t, i) => near(t, i, 2, isNumberToken) },
  { to: "steps", min: 0.6, fits: (t, i) => near(t, i, 2, isNumberToken) },
  { to: "seconds", min: 0.6, fits: (t, i) => near(t, i, 2, isNumberToken) },
  { to: "minute", min: 0.6, fits: (t, i) => near(t, i, 3, isNumberToken) },
  // Drum words after drum-ish context: "the trapped beet", "add a trap beat".
  { to: "beat", min: 0.66, fits: (t, i) => nearSound(t, i, 3, DRUM_WORDS) },
  { to: "trap", min: 0.6, fits: (t, i) => nearSound(t, i, 3, ["beat", "beats", "drums", "808", "loop"]) },
];

/** Whole-phrase fixes that speech engines produce constantly. */
const PHRASE_FIXES: Array<[RegExp, string]> = [
  [/\b(eight|8)\s*(oh|o|zero|0)\s*(eight|8)\b/g, "808"],
  [/\b(low|lo)[\s-]?(fi|fy|fly|five)\b/g, "lofi"],
  [/\bboom[\s-]?(bop|bob|bat|back)\b/g, "boom bap"],
  [/\b(sound\s?tron|sound\s?tran|sound\s?drone|sound\s?trawn)\b/g, "soundtron"],
  [/\bsemi[\s-]?(tones?|towns?|tunes?)\b/g, "semitones"],
  [/\bcement\s+(tones?|towns?)\b/g, "semitones"],
  [/\bhalf[\s-]?steps?\b/g, "semitones"],
];

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w:'\s-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Repairs a raw transcript. Returns the corrected text plus every substitution made,
 * so the UI can show them and successful ones can be learned.
 */
export function correctTranscript(raw: string, vocab: CorrectionVocabulary): CorrectionResult {
  const corrections: Correction[] = [];
  let text = raw.toLowerCase();

  // 1. Learned multi-word phrases first (longest first).
  const learned = Object.entries(vocab.learned ?? {}).sort((a, b) => b[0].length - a[0].length);
  const learnedSingles = new Map<string, string>();
  for (const [from, { to }] of learned) {
    if (!from.includes(" ")) {
      learnedSingles.set(from, to);
      continue;
    }
    const re = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g");
    if (re.test(text)) {
      text = text.replace(re, to);
      corrections.push({ from, to });
    }
  }

  // 2. Known whole-phrase fixes.
  for (const [re, to] of PHRASE_FIXES) {
    text = text.replace(re, (m) => {
      if (m !== to) corrections.push({ from: m, to });
      return to;
    });
  }

  // 3. Context-gated sound-alike rules, token by token.
  const known = new Set([...STUDIO_WORDS, ...vocab.words.map((w) => w.toLowerCase())]);
  const tokens = tokenize(text);
  const studioNear = (i: number) => near(tokens, i, 3, (t) => isNumberToken(t) || known.has(t));
  for (let i = 0; i < tokens.length; i++) {
    const to = learnedSingles.get(tokens[i]);
    if (to && to !== tokens[i] && studioNear(i)) {
      corrections.push({ from: tokens[i], to });
      tokens[i] = to;
    }
  }
  for (const rule of RULES) {
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      const stem = tok.replace(/(es|s|ed|ing)$/, "");
      if (tok === rule.to || known.has(tok) || KEEP.has(tok) || KEEP.has(stem) || isNumberToken(tok) || tok.length < 2) {
        continue;
      }
      const score = soundSimilarity(tok, rule.to);
      // Only if this target is the token's closest-sounding one ("beet" is a beat, not a pitch).
      const bestElsewhere = Math.max(...RULES.filter((r) => r.to !== rule.to).map((r) => soundSimilarity(tok, r.to)));
      if (score >= rule.min && score >= bestElsewhere && rule.fits(tokens, i)) {
        corrections.push({ from: tok, to: rule.to });
        tokens[i] = rule.to;
      }
    }
  }

  // 4. "down of 2", "up buy two" -> "down by 2" (after step 3 has fixed the direction word).
  for (let i = 1; i < tokens.length - 1; i++) {
    if (/^(of|buy|bye|my|bae)$/.test(tokens[i]) && isDirection(tokens[i - 1]) && isNumberToken(tokens[i + 1])) {
      corrections.push({ from: tokens[i], to: "by" });
      tokens[i] = "by";
    }
  }

  return { text: tokens.join(" "), corrections };
}

/** Builds the vocabulary from the library so titles and tags are never "corrected" away. */
export function vocabularyFrom(titlesAndTags: string[], learned?: LearnedCorrections): CorrectionVocabulary {
  const words = titlesAndTags.flatMap((s) => s.toLowerCase().split(/[\s-]+/)).filter(Boolean);
  return { words, learned };
}

// ---------------------------------------------------------------------------
// Learning (browser only)
// ---------------------------------------------------------------------------

const STORAGE_KEY = "soundtron.voice.learnedCorrections.v2";
const MAX_LEARNED = 200;

export function loadLearned(): LearnedCorrections {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: LearnedCorrections = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = v as { to?: unknown; hits?: unknown };
      if (typeof entry?.to === "string" && typeof entry.hits === "number") out[k] = { to: entry.to, hits: entry.hits };
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Learns from a command that worked: aligns the raw and corrected transcripts word by word and
 * stores each run of changed words as one entry ("pigeon town of" -> "pitch down by").
 * Returns the updated map (also persisted to localStorage).
 */
export function learnFromCommand(current: LearnedCorrections, raw: string, corrected: string): LearnedCorrections {
  const rawT = tokenize(raw);
  const fixT = tokenize(corrected);
  // Phrase fixes ("eight oh eight" -> "808") change the word count; those are built in, nothing to learn.
  if (rawT.length !== fixT.length) return current;
  const next: LearnedCorrections = { ...current };
  let changed = false;
  for (let i = 0; i < rawT.length; i++) {
    if (rawT[i] === fixT[i]) continue;
    let j = i;
    while (j + 1 < rawT.length && rawT[j + 1] !== fixT[j + 1]) j++;
    const from = rawT.slice(i, j + 1).join(" ");
    const to = fixT.slice(i, j + 1).join(" ");
    if (from.length <= 40) {
      next[from] = { to, hits: (next[from]?.to === to ? next[from].hits : 0) + 1 };
      changed = true;
    }
    i = j;
  }
  if (!changed) return current;
  const trimmed = Object.fromEntries(
    Object.entries(next)
      .sort((a, b) => b[1].hits - a[1].hits)
      .slice(0, MAX_LEARNED),
  );
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* storage full or blocked: learning is best-effort */
  }
  return trimmed;
}

export function clearLearned(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
