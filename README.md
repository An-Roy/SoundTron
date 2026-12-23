# SoundTron · Mark 2

A browser-based music sampling studio you can play with your hands and your voice. Grab samples from any track, layer
drums, and arrange a full production on a timeline, all by mouse, by camera gesture, or by saying "OK Sound".

Audio and hand tracking run entirely in the browser. The only server code is one Next.js API route, which passes voice and
typed commands to Gemini. Built with Next.js (App Router), TypeScript, Tailwind CSS, Tone.js, wavesurfer.js, MediaPipe and
`@google/genai`.

## Status

**Mark 1: complete**

- Audio engine: library and uploaded tracks, grab window, seeking, pitch, tempo-matched drums
- AR hand gestures
- Voice AI: spoken or typed commands turned into studio changes
- Control-room interface

**Mark 2: complete**

- **2A:** cleaner interface, the "OK Sound" wake word, a session name you can edit on the record label
- **2B:** Master Track with a timeline, transitions, and drums as their own layers
- **2C:** pointing and closed-fist gestures, and gestures that follow the open deck
- **2D:** hands-free arranging by voice, more transitions, and Track Crate / Master Track views

## Getting started

You need Node.js 20.9 or newer.

```bash
npm install
npm run dev
```

Open http://localhost:3000. Your first click, tap or key press unlocks audio.

Voice and typed commands need a Gemini API key. Put it in `.env.local`, which git ignores, and restart the server. Everything
else works without it.

```
GEMINI_API_KEY=your-key
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | none | Required for voice and typed commands |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Main model |
| `GEMINI_FALLBACK_MODEL` | `gemini-3.6-flash` | Asked at the same time; the first good answer wins |

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Serves the production build |
| `npm run lint` | ESLint |
| `npm run generate:audio` | Regenerates the royalty-free demo tracks and drum loops |

On Vercel, set `GEMINI_API_KEY` in the project's environment variables.

## Source deck

- **Track crate** (left): pick a record, or drop `.mp3` / `.wav` files (up to 100 MB each) anywhere in the window. Files are
  decoded in the browser, never uploaded, and stay in the crate until you reload.
- **Grab window:** drag the maroon window on the waveform, or its edges to resize it (2–45 s, default 0:15–0:30).
- **Cue:** type a timestamp such as `1:55`. Inside the window the playhead jumps; outside it the window moves there.
- **Pitch** (right): −12 to +12 semitones, with the tempo unchanged.
- **Drum pads** (right): press a pad to play its loop live, matched to the track's tempo. There are 13 loops. Keep **Snap bars**
  on so the window is a whole number of bars and the drums stay in phase.
- **Space bar** plays or pauses whichever deck is open.

## Master Track

**Grab to Master** adds the grab window, at its current pitch, to the end of the Master Track as a new layer.

Open the Master Track with **Open** in its rack or the **Master** key on the deck. Its rack expands, the crate shrinks, and the
timeline takes the waveform's place. **Close** or **Source** brings the Track Crate back. If one deck is playing when you
switch, the other takes over; with **Keep on** lit, the Master Track plays on while you browse, load and preview tracks.

### Timeline

- Each layer has its own lane and a number, which is also what voice commands call it.
- Drag a layer to move it. Drag its right edge to trim it, or past its end to repeat it. Drums can be dragged by either edge.
- Layers stick to each other's edges, and to beats while **Snap beats** is on.
- Drag the pin or click the ruler to choose where playback starts.
- With a layer focused: left / right arrows move it, Shift + arrows resize it, up / down change the active layer, Delete removes it.
- **Loop** repeats the arrangement. With it off, the pin returns to the start and stops.

### Drums on the Master Track

- The **+** on a drum pad puts that beat on the timeline. The first one runs to the end of the song. Another fills the rest if
  the drums stop short, or takes over from the pin with a one-bar Crossfade.
- Drums are stretched to the Master tempo, which comes from the oldest sample with a known BPM. Samples are not stretched.

### Transitions

Clicking a pad selects that transition and applies it to the active layer. The arrows only change the selection. A small lamp marks
the transition the active layer uses now. Transitions last ½, 1, 2 or 4 bars.

| Transition | What you hear |
| --- | --- |
| Cut | No transition |
| Crossfade | Even volume fade between the two layers |
| Filter | The old layer muffles away while the new one opens up |
| Bass swap | Both play together and the low end changes hands halfway |
| Echo out | The old layer drops out into echoes |
| Breath | Fades to silence, then the new layer rises |
| Riser | Filtered noise builds up and lands on the new layer |
| Tape stop | The old layer slows to a halt, then the new one hits |
| Filter sweep | A high-pass sweeps the old layer away while the new one opens through a low-pass |

Everything is made in the browser with Tone.js, with no extra audio files. Cut, Riser and Tape stop leave the layers edge to edge.
The others need both layers sounding: touching samples slide together to overlap, and for drums the earlier loop plays on longer.
A layer that carries on underneath the new one is not faded or stopped.

### Good to know

- The arrangement lasts until you reload the page. There is no undo, saving or export yet.

## Voice AI

Press the **VOICE AI** plate and allow the microphone. Say **"OK Sound"**, then your command. The plate reads `MIC LIVE` while it
waits and `ON AIR` while it listens; a command ends after 1.5 seconds of silence. Needs Chrome, Edge or Safari. You can also type
commands in the box below the plate in any browser.

| Say | Result |
| --- | --- |
| "Pull up Neon Drift at 30 seconds, pitch it down 2 semitones, and pair it with a punchy kick" | Loads, cues, pitches and adds drums |
| "Pitch it up one more" | Changes only the pitch |
| "Next drum pad" / "Switch to Midnight Trap" | Changes the drum pad |
| "Add this drum to the master track at 15 seconds" | Places the selected drum at 0:15 |
| "Cycle transition" / "Select the riser" | Changes the selected transition |
| "Add a tape stop between snippet 1 and snippet 2" | Puts a transition between two layers |
| "Open the master track" / "Close the master track" | Switches views |
| "Play" / "Stop" | Controls playback |

- A command changes only what it mentions.
- A drum added without a length cuts short any drum layer already playing at that moment. With a length ("for 8 seconds"), it
  plays on top instead.
- "This drum" and "a transition" mean the ones selected on the pads.
- Response time depends on Gemini. Expect about a second at best, and several when the service is busy.

**How it works:** the browser's speech recognition listens for the wake word. The recorded command then goes to
`/api/voice-command` with the selected pads and the list of Master Track layers. Gemini answers in a strict JSON schema, the
route checks every id and number, and `applyStudioAction` makes the changes. The `StudioAction` type is in
`types/studio-action.ts`; every field is optional.

## Hand gestures

Press the **OPTICS** plate. The mirrored camera feed fills the window, and a small pill at the top names the active gesture.
Gestures act on whichever deck is open.

| Gesture | Source deck | Master deck |
| --- | --- | --- |
| Pinch thumb + index, move left / right | Moves the grab window | Moves the active layer |
| Point left / right with only the index finger | Previous / next drum loop | Previous / next layer |
| Pinch with both hands, spread or squeeze | Resizes the grab window (4–45 s) | Resizes the active layer (0.5–180 s) |
| Hold an open palm still for 0.4 s | Play / pause | Play / pause |
| Hold a closed fist still for 0.5 s, palm side to the camera | Grabs the sample to the Master Track | Deletes the active layer (no undo) |

- Holding a point takes another step every 0.7 s. Pointing up or down does nothing.
- Open your hand between fists, and lower your palm between play / pause.
- Resizing the grab window by hand turns **Snap bars** off.
- Master deck changes preview on the timeline and apply when you let go.

## Privacy

- Camera video never leaves the browser. The hand-tracking model itself is downloaded from MediaPipe's CDN.
- Audio files you add are never uploaded.
- With Voice AI on, the browser's speech recognition may send microphone audio to its vendor's service to hear the wake word.
- Commands (the recording or the typed text) go to Gemini with the selected pads and the titles and times of your Master Track
  layers. The title of an uploaded track is its file name.

## Adding your own library audio

1. Put files in `public/audio/tracks/` or `public/audio/drums/`.
2. Add an entry to `public/audio/library.json` (see `types/audio.ts` for the schema). Drum loop tags must be in `DRUM_TAGS`.
3. Only add audio you have the rights to use.

Voice commands learn new tracks and drums from `library.json` the next time the app is built or the dev server reloads.

## Developer notes

- **Two clocks:** Tone's Transport drives the source deck, which restarts it whenever the grab window moves. The Master Track
  keeps its own timeline on the same AudioContext, so it can play on undisturbed (`lib/audio/master-track.ts`).
- **One view state:** the open rack, the bottom deck and the gestures all follow the engine's `deckMode`.
- **Cleanup:** turning the camera or mic off, or leaving the page, stops its tracks and releases the audio nodes and hand tracker.
- **Tuning:** gesture timings are in `lib/gesture/gesture-recognizer.ts`, hand shapes in `lib/gesture/hand-pose.ts`,
  transitions in `lib/audio/transitions.ts`, and the voice prompt in `lib/voice/voice-prompt.ts`.
- **Look:** colors and hardware materials are in `app/globals.css`, shared class strings in `components/studio/ui.ts`.

## Project layout

```
app/                      Page, layout, styles
app/api/voice-command/    Gemini voice agent route
components/studio/        Studio interface
hooks/                    Audio engine, hand gestures, voice assistant, file drop, track crate
lib/audio/                AudioEngine, MasterTrack, transitions, timeline rules, library loader
lib/gesture/              Gesture recognizer, hand poses, smoothing filter, model loader
lib/studio/               applyStudioAction: turns a command into studio changes
lib/voice/                Wake word, command recorder, transcript fixes, Gemini prompt and schema
types/                    Shared TypeScript interfaces
public/audio/             library.json, demo tracks and drum loops
scripts/                  Demo audio generator
```
