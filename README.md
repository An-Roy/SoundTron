# SoundTron · Mark 1

A 100% client-side AR + Voice AI music sampling studio (Next.js App Router, TypeScript, Tailwind, Tone.js, wavesurfer.js).

## Phase 1: Audio engine (this build)

```bash
npm install wavesurfer.js tone @google/genai
npm run dev
```

Open http://localhost:3000, click **Enter the studio** (unlocks the AudioContext), then:

- Pick a library track or drop an `.mp3` / `.wav` onto the drop zone (decoded locally, never uploaded).
- Drag the cyan **GRAB** window on the waveform; drag its edges to resize (2–30 s, default 0:15–0:30).
- Type a timestamp such as `1:55` and press **Go**. Inside the window the playhead jumps; outside it the window moves there.
- Pitch-shift the track in semitones (−12…+12, tempo unchanged).
- Layer a drum loop. It is tempo-matched to the track BPM and restarts on every grab-loop downbeat.
  Keep **Snap loop to bars** on so the window is a whole number of bars and the drums stay in phase.

### Adding your own library audio

1. Put files in `public/audio/tracks/` or `public/audio/drums/`.
2. Add an entry to `public/audio/library.json` (see `types/audio.ts` for the schema). Drum loop tags must be in `DRUM_TAGS`.
3. Only add audio you have the rights to use.

`npm run generate:audio` regenerates the royalty-free demo tracks and drum loops.

## Layout

```
app/                      Next.js routes (page renders <StudioShell/>)
components/studio/        Studio UI (client components)
hooks/useAudioEngine.ts   Engine lifecycle + AudioContext unlock + useSyncExternalStore binding
lib/audio/                AudioEngine (Tone.js), library loader/validator, peaks, time utils
lib/studio/               applyStudioAction (used by the Phase 3 voice agent)
types/                    Shared TypeScript interfaces (audio.ts, studio-action.ts)
public/audio/             library.json + demo audio
scripts/                  Demo audio generator
```
