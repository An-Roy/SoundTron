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
- **B · Index point:** put out only your index finger and point. Left / right picks the previous / next tempo-compatible
  drum loop. Pointing up, down or diagonally does nothing.
  Holding the point takes another step every 700 ms.
- **C · Two-hand resize:** pinch with both hands, then spread them apart to lengthen the grab window or bring them
  together to shorten it (4–45 s in 0.1 s steps, around its centre; this turns *Snap bars* off). Pauses the drag.
- **D · Open palm:** hold one open palm (all five fingers spread) still toward the camera for ~400 ms to toggle
  play / pause. It latches: lower the palm (and wait 1.2 s) before it can toggle again. Ignored during A, C and E.
- **E · Closed fist:** hold a fist still, palm side to the camera, for ~500 ms to grab the current window and pitch onto the
  Master Track. One fist grabs once: open your hand before the next grab. Opening it straight into a palm does not play / pause.

On the **Master deck** the same gestures work on the active layer instead of the source deck. The change shows on the timeline
as you move and is applied when you let go.

- **Point** left / right picks the previous / next layer (it wraps around).
- **Pinch drag** moves the layer along the timeline. It sticks to other layers' edges, and to beats while **Snap beats** is on.
- **Two-hand resize** makes the layer longer or shorter from its right edge (0.5–180 s). Past its own length it repeats.
- **Closed fist** deletes the active layer, and the next one becomes active. There is no undo.
- **Open palm** plays / pauses the Master Track.

If two poses compete, the order is C, A, E, D, B. B, D and E need a single hand in view.

Hand tracking uses `@mediapipe/tasks-vision` Hand Landmarker (`numHands: 2`) on the WebGL delegate (CPU fallback). The browser
Tasks API's streaming mode is `runningMode: "VIDEO"` + `detectForVideo()` per animation frame (it has no separate `LIVE_STREAM`
mode). The Wasm runtime and model load from MediaPipe's CDN on first use. Stopping the camera or leaving the page cancels the
frame loop, stops every webcam track and closes the landmarker. Gesture timings live in
`lib/gesture/gesture-recognizer.ts`, hand shapes in `lib/gesture/hand-pose.ts`.

## Mark 2B: Master Track

Arrange samples from different tracks into one master track.

- **Grab to Master** (deck) puts the grab window, at the current pitch, at the end of the Master Track as a new snippet. In
  code, call `grabCurrentSampleToMaster()` from `useAudioEngine()`.
- **Source / Master** (deck) choose what the bottom panel shows, and which deck the space bar and open palm control.
- **Timeline** (Master deck): one lane per snippet. Drag a snippet to choose when it plays; drag its right edge to trim it,
  or past its end to repeat it. Drag the pin or click the ruler to choose where playback starts. Snippets stick to each
  other's edges, and to beats while **Snap beats** is on. Arrow keys nudge the focused snippet; Shift + arrows resize it.
- **Loop** repeats the arrangement; with it off, the pin returns to the start and stops.
- **Transitions** (right rack) set how the selected snippet takes over from the one before it: Cut, Smooth, Filter,
  Bass swap, Echo out or Breath, over ½ to 4 bars. If the two touch, the snippet and everything after it slide earlier so
  they overlap by that length. Snippets that carry on underneath are not faded. Presets live in `lib/audio/transitions.ts`.
- The **Master track** rack (left) has mute, volume and remove for each snippet. **Keep on** leaves the Master Track
  playing while you browse, load and preview tracks.
- **Drums as snippets:** the **+** on a drum pad puts that beat on the timeline in its own lane, behind the samples. The
  first beat runs to the end of the song. Another one fills the rest if the drums stop short, or takes over from the pin if
  they do not, with a one-bar Smooth transition. Drag either edge to resize it. (Hitting the pad itself still plays the
  beat live over whichever deck is playing.)
- Drums are stretched to the Master tempo, which comes from the oldest sample with a known BPM. Samples are not stretched.
- The arrangement lasts until the page is reloaded.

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
lib/audio/                AudioEngine and MasterTrack (Tone.js), library loader/validator, peaks, time utils
lib/gesture/              Gesture recognizer (pinch, resize, fist, palm, point), hand poses, One Euro filter, landmarker loader
lib/studio/               applyStudioAction (used by the Phase 3 voice agent)
types/                    Shared TypeScript interfaces (audio.ts, studio-action.ts)
public/audio/             library.json + demo audio
scripts/                  Demo audio generator
```
