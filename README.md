# SoundTron · Mark 1

A 100% client-side AR + Voice AI music sampling studio (Next.js App Router, TypeScript, Tailwind, Tone.js, wavesurfer.js).

## Phase 1: Audio engine (this build)

```bash
npm install wavesurfer.js tone @google/genai
npm run dev
```

Open http://localhost:3000. The studio is live straight away; your first click, tap or key press silently unlocks audio. Then:

- Pick a record from the **Track crate** (left rack), or drop `.mp3` / `.wav` files anywhere in the window. They stay in the
  crate until you reload the page (decoded locally, never uploaded).
- Drag the maroon grab window on the waveform; drag its edges to resize (2–45 s, default 0:15–0:30).
- On the deck, type a timestamp such as `1:55` and press **Cue**. Inside the window the playhead jumps; outside it the window moves there.
- **Pitch** (right rack): turn the dial to shift the track in semitones (−12…+12, tempo unchanged).
- **Drum pads** (right rack): layer a drum loop. It is tempo-matched to the track BPM and restarts on every grab-loop downbeat.
  Keep **Snap bars** on so the window is a whole number of bars and the drums stay in phase.

### Adding your own library audio

1. Put files in `public/audio/tracks/` or `public/audio/drums/`.
2. Add an entry to `public/audio/library.json` (see `types/audio.ts` for the schema). Drum loop tags must be in `DRUM_TAGS`.
3. Only add audio you have the rights to use.

`npm run generate:audio` regenerates the royalty-free demo tracks and drum loops.

## Phase 2: AR gesture engine

Press the **OPTICS** plate (bottom left). The mirrored feed fills the window with the 21 landmarks of up to two hands,
and a small pill at the top center names a gesture while it is active. Video never leaves the browser.

- **A · Pinch drag:** pinch thumb + index on one hand, then move it left / right to move the grab window.
- **B · Wrist flick:** keep your wrist still and flick your fingers quickly left / right for the previous / next
  tempo-compatible drum loop (700 ms cooldown; ignored while pinching or resizing).
- **C · Two-hand resize:** pinch with both hands, then spread them apart to lengthen the grab window or bring them
  together to shorten it (4–45 s in 0.1 s steps, around its centre; this turns *Snap bars* off). Pauses the drag.
- **D · Open palm:** hold one open palm (all five fingers spread) still toward the camera for ~400 ms to toggle
  play / pause. It latches: lower the palm (and wait 1.2 s) before it can toggle again. Ignored during A, B and C.

Hand tracking uses `@mediapipe/tasks-vision` Hand Landmarker (`numHands: 2`) on the WebGL delegate (CPU fallback). The browser
Tasks API's streaming mode is `runningMode: "VIDEO"` + `detectForVideo()` per animation frame (it has no separate `LIVE_STREAM`
mode). The Wasm runtime and model load from MediaPipe's CDN on first use. Stopping the camera or leaving the page cancels the
frame loop, stops every webcam track and closes the landmarker. Gesture thresholds live in `lib/gesture/gesture-recognizer.ts`.

## Phase 4: Control-room interface

- The camera fills the window. When it is off, the last frame fades into `AnalogBackdrop`, a turntable that turns while
  music plays. Click the name on the record label to name the session.
- Every module is always on screen, with no dropdowns or toggle switches: crate on the left,
  drum pads and pitch on the right, the deck along the bottom. The center stays clear for hands. The crate and pads
  scroll inside fixed bounds. Below 1024 px wide, the modules scroll under an open camera view.
- The **VOICE AI** plate reads `MIC LIVE` while it waits for "OK Sound" and `ON AIR` while it hears a command.
- Colors, grain and hardware materials (faceplate, keycap, pad, lamp, lcd, sign, fader) are in `app/globals.css`; shared
  class strings are in `components/studio/ui.ts`.

## Layout

```
app/                      Next.js routes (page renders <StudioShell/>)
components/studio/        Studio UI (client components)
hooks/useAudioEngine.ts   Engine lifecycle + silent AudioContext unlock + useSyncExternalStore binding
hooks/useHandGestures.ts  Webcam + Hand Landmarker frame loop + landmark drawing (Phase 2)
hooks/useFileDrop.ts      Window-wide audio file drop
hooks/useTrackCrate.ts    This session's uploaded files
lib/audio/                AudioEngine (Tone.js), library loader/validator, peaks, time utils
lib/gesture/              Gesture recognizer (pinch drag / wrist flick / two-hand resize), One Euro filter, landmarker loader
lib/studio/               applyStudioAction (used by the Phase 3 voice agent)
types/                    Shared TypeScript interfaces (audio.ts, studio-action.ts)
public/audio/             library.json + demo audio
scripts/                  Demo audio generator
```
