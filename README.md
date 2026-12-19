# SoundTron · Mark 1

A 100% client-side AR + Voice AI music sampling studio (Next.js App Router, TypeScript, Tailwind, Tone.js, wavesurfer.js).

## Phase 1: Audio engine (this build)

```bash
npm install wavesurfer.js tone @google/genai
npm run dev
```

Open http://localhost:3000, click **Enter the studio** (unlocks the AudioContext), then:

- Pick a library track or drop an `.mp3` / `.wav` onto the drop zone (decoded locally, never uploaded).
- Drag the cyan **GRAB** window on the waveform; drag its edges to resize (2–45 s, default 0:15–0:30).
- Type a timestamp such as `1:55` and press **Go**. Inside the window the playhead jumps; outside it the window moves there.
- Pitch-shift the track in semitones (−12…+12, tempo unchanged).
- Layer a drum loop. It is tempo-matched to the track BPM and restarts on every grab-loop downbeat.
  Keep **Snap loop to bars** on so the window is a whole number of bars and the drums stay in phase.

### Adding your own library audio

1. Put files in `public/audio/tracks/` or `public/audio/drums/`.
2. Add an entry to `public/audio/library.json` (see `types/audio.ts` for the schema). Drum loop tags must be in `DRUM_TAGS`.
3. Only add audio you have the rights to use.

`npm run generate:audio` regenerates the royalty-free demo tracks and drum loops.

## Phase 2: AR gesture engine

Click **Enable AR camera** (bottom of the studio). A mirrored picture-in-picture preview opens bottom-right with the
21 landmarks of up to two hands and a HUD badge (`IDLE`, `PINCH DRAG`, `RESIZE WINDOW (Xs)`, `FLICK NEXT`, `FLICK PREV`,
`PALM HOLD` with a progress bar, `PALM — PLAYING` / `PALM — PAUSED`, `NO HAND`). Video never leaves the browser.

- **A · Pinch drag:** pinch thumb + index on one hand, then move it left / right to move the GRAB window.
- **B · Wrist flick:** keep your wrist still and flick your fingers quickly left / right for the previous / next
  tempo-compatible drum loop (700 ms cooldown; ignored while pinching or resizing).
- **C · Two-hand resize:** pinch with both hands, then spread them apart to lengthen the GRAB window or bring them
  together to shorten it (4–45 s in 0.1 s steps, around its centre; this turns *Snap loop to bars* off). Pauses the drag.
- **D · Open palm:** hold one open palm (all five fingers spread) still toward the camera for ~400 ms to toggle
  play / pause. It latches: lower the palm (and wait 1.2 s) before it can toggle again. Ignored during A, B and C.

Hand tracking uses `@mediapipe/tasks-vision` Hand Landmarker (`numHands: 2`) on the WebGL delegate (CPU fallback). The browser
Tasks API's streaming mode is `runningMode: "VIDEO"` + `detectForVideo()` per animation frame (it has no separate `LIVE_STREAM`
mode). The Wasm runtime and model load from MediaPipe's CDN on first use. Stopping the camera or leaving the page cancels the
frame loop, stops every webcam track and closes the landmarker. Gesture thresholds live in `lib/gesture/gesture-recognizer.ts`.

## Layout

```
app/                      Next.js routes (page renders <StudioShell/>)
components/studio/        Studio UI (client components)
hooks/useAudioEngine.ts   Engine lifecycle + AudioContext unlock + useSyncExternalStore binding
hooks/useHandGestures.ts  Webcam + Hand Landmarker frame loop + landmark drawing (Phase 2)
lib/audio/                AudioEngine (Tone.js), library loader/validator, peaks, time utils
lib/gesture/              Gesture recognizer (pinch drag / wrist flick / two-hand resize), One Euro filter, landmarker loader
lib/studio/               applyStudioAction (used by the Phase 3 voice agent)
types/                    Shared TypeScript interfaces (audio.ts, studio-action.ts)
public/audio/             library.json + demo audio
scripts/                  Demo audio generator
```
