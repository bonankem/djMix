# AFTERBEAT — The Automatic DJ Studio

Import your music, press **Play**. AFTERBEAT analyses every track and mixes them like a DJ.
Everything runs locally in the browser: no account, no server, no upload.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build
npm test           # DSP + planner/sequencer unit tests (synthetic audio with known tempo/key)
```

Stack: React 18, TypeScript, Vite, Tailwind CSS, Web Audio API, IndexedDB, zustand.

## What is real (and how it was verified)

| Feature | Implementation |
|---|---|
| **BPM + beat grid** | Spectral-flux onset envelope (bass-weighted) → comb-filter tempo search with 0.01 BPM refinement. Tested on synthetic tracks: tempo exact, grid within ~3 ms. |
| **Key** | Chroma from 8192-pt FFT frames → Krumhansl–Schmuckler profiles → Camelot code. Estimate; bare triads can come out as the relative key. |
| **Energy / loudness** | Gated RMS loudness, brightness, bass share, tempo → 0..1 energy; per-track normalisation gain. |
| **Intro / outro / phrases** | From the energy curve, snapped to 16-beat phrases counted from the estimated downbeat. |
| **Vocal activity** | **Proxy only**: mid-range (300–3400 Hz) dominance over time. Used to avoid starting a mix over dense mid-range sections. It cannot truly detect singing. |
| **Crossfade** | Equal-power curves with a small mid-mix dip, scheduled on the audio clock (`setValueCurveAtTime`). |
| **EQ mixing** | Per-deck low-shelf / mid / high-shelf. Bass is swapped mid-transition, outgoing highs are softened. |
| **Tempo matching** | Incoming deck's `playbackRate` with `preservesPitch` (≤ ±8%, half/double-time aware). Beyond that it falls back to a plain crossfade and says so. |
| **Beat alignment** | Incoming deck starts on a downbeat, then is phase-locked to the outgoing deck (silent seek, then ≤2% rate nudges). In a real-browser test the measured offset was median ~2 ms / worst ~10 ms. **Not sample-accurate** — media elements cannot be scheduled to a sample. |
| **Sequencing** | Greedy transition scoring (tempo gap incl. half/double, Camelot distance, energy arc, genre, recency). Locked tracks keep their slot; Auto DJ fills the rest. |
| **Limiter** | `DynamicsCompressorNode` (−3 dB, 20:1, 2 ms attack) on the master bus. A safety limiter, not a mastering brickwall. |
| **Memory** | Playback streams from two `<audio>` elements; only the current and next file are open. Analysis decodes one file at a time at 22 kHz in a worker-fed pipeline and discards the PCM. |
| **Persistence** | Track metadata, analysis, queue, locks, settings and (optionally) the audio blobs live in IndexedDB. |

Known limits: constant-tempo assumption; tempo may be read at half/double time; files over 25 min skip analysis (plain crossfades); formats depend on what your browser can decode (MP3/WAV/M4A/AAC/OGG verified in Chrome).

## Layout

```
src/audio/engine.ts            Web Audio graph, decks, scheduling, phase lock, cleanup
src/audio/transition.ts        Transition planner (timing, duration, tempo, curves)
src/audio/sequencer.ts         Playlist sequencing / re-planning around locks
src/audio/analysis/            FFT, DSP (BPM/key/energy/sections), worker, decode runner
src/lib/                       IndexedDB, tag readers (ID3/MP4/Ogg), file picker
src/store/useStore.ts          Library, queue, import pipeline, persistence, engine host
src/components/                UI
tests/                         DSP + planner tests
```

## Audio devices & private preview (Phase 1)

Header → headphones icon. Pick a **main output** (speaker) and a separate **headphone output**; the 🎧 button on a playlist row, or **Preview** on *Up next*, auditions a track in the headphones only (Up next starts at the planned mix entry point). Implementation: `src/audio/output.ts` (graph + devices), `src/audio/outputLogic.ts` (pure, unit-tested).

| Piece | How it works | Limits |
|---|---|---|
| Main output | `AudioContext.setSinkId` | Chrome/Edge 110+. Firefox/Safari play on the system default. |
| Headphones | master-independent cue bus → `MediaStreamDestination` → `<audio>.setSinkId` | Needs a second output the browser can open; extra hop + Bluetooth ≈ 100–300 ms, **not sample-locked** to the main output. |
| Split mode | main mix LEFT / preview RIGHT of one stereo output (mono each) | For browsers with no routing, with a splitter cable. |
| Device loss | `devicechange` → status, fall back to system default, auto-reconnect | Two Bluetooth outputs at once is up to your OS. |

A preview is never sent to the main output: it is blocked (and the Audio devices panel opens) unless a valid second device or split mode is set. `npm test` covers the routing rules; the browser behaviour was checked end-to-end in Edge (playback uninterrupted during previews, rapid preview switching, device selection on real outputs). Whether sound actually comes out of a given Bluetooth headset has to be confirmed by ear with the built-in test tones.

## Screens, All music & compatibility (Phase 2)

**Decks** (default) is the two-deck console (`public/deck.html`, embedded same-origin); **Auto DJ** is the hands-free player. The console stays running when you switch screens. AFTERBEAT owns the library and analysis; songs are loaded onto the decks from **All music** (the deck gets AFTERBEAT's analysed BPM and first-beat grid) or by dropping a file on a deck (it is imported, analysed, then loaded). Limitation: the deck console has its own audio engine, so the headphone/device routing and the Auto-DJ engine do not apply to it yet.

**All music** (header) is a non-blocking drawer: search (title, artist, album, genre, BPM, key), filters (match quality, BPM range, key, energy, genre, recently added/played, not analysed), sorting, 🎧 private preview, load to deck A/B (or Next/Now in Auto DJ), multi-select → "Play these next". Virtualised list. There are no playlists yet.

**Compatibility %** (`src/audio/compat.ts`, unit-tested) compares each track with what the audience is hearing now. Eight components, each from real analysis; components with no data are left out and weights renormalised:
BPM (22%, half/double-time aware) · key (18%, Camelot distance) · energy progression (14%) · transition window (14%, outro×intro overlap) · vocal overlap risk (10%, mid-range proxy) · beat-grid reliability (10%) · genre (7%, file tags only) · loudness (5%).
Hard clashes cap the score (tempo clash ≤ 55 %, key clash ≤ 65 %). Colour bands: green 85+, light green 70–84, orange 50–69, red <50. "Best overall" ranks by score × transition-window quality, so a track with no clean entry loses to a slightly lower one with room to mix. Categories: best overall / BPM / harmonic / energy / vocal-safe / most creative. Tap a % for the breakdown.

Not done yet: genre *estimation from audio* (tags only), phrase-level structure labels beyond intro/outro (verse/chorus/drop), true vocal detection, incremental/worker scoring (scoring runs on the main thread; fine for thousands of tracks, revisit for very large libraries).

## Shortcuts
`Space` play/pause · `→`/`N` next · `←`/`P` previous · `↑↓` volume · `M` mute · `S` shuffle · `A` auto-arrange · `H` history · `,` settings

## Extra: Get music (YouTube ? your folder ? AFTERBEAT)

A browser page cannot save files or talk to YouTube, so the same dev server also exposes a small API (`server/index.mjs`, no dependencies) that wraps **yt-dlp** and **ffmpeg**. One command runs everything:

```bash
winget install yt-dlp.yt-dlp Gyan.FFmpeg   # once (macOS: brew install yt-dlp ffmpeg)
npm run dev
```

Open **Get music** in the header, choose a folder (Browse opens a native folder dialog), search or paste a link and press **Get**. The track is saved as MP3 with title, artist and cover art, then added to your set and analysed like any other file. "Add everything already in this folder" imports a folder you've built up before.

- Only fetch audio you own or have permission to use (your uploads, Creative Commons, royalty-free). Downloading other people's content can violate YouTube's Terms of Service and copyright law; the panel asks you to confirm this.
- The API is served only on localhost, accepts same-origin requests only, runs yt-dlp without a shell, accepts only YouTube links and absolute folder paths, and serves only audio files by plain filename from the chosen folder.

## Smart Auto-DJ (Phase 3)

- **Next-track suggestions** rank the whole analysed library against the playing track (BPM, key, energy, window, vocals, grid, genre, loudness). Recently played tracks are avoided; "Another" swaps in the next best and never re-suggests a declined pick. A locked next track is never overridden.
- **Smart timeline** shows green / light / orange / red transition zones, the top three best exit windows, a blue "prepare" band, and cue markers. Hover or tap any point to see why it scores as it does.
- **Countdowns** ("Preview next in…", "Prepare next track in…") and a readiness chip. The Preparation setting only changes suggestions; the engine always preloads and arms about 5.5 s ahead.
- **Automatic cues**: intro, first beat, first phrase, first vocal, drops, breakdown, instrumental, mix-in, outro. They are editable (drag, double-click/right-click to delete, add at playhead), saved locally, and become the deck console's hot-cue pads.
- **Limits**: vocal detection is a mid-range proxy; verse/chorus are not detected; the deck console has its own audio engine, so Phase 1 headphone routing does not apply to it.

## Studio: effects, drums, pads, DJ tags, mix personalities (Phase 4)

Open it with **Studio** in the header or the quick-tool buttons under the player (Auto DJ screen). It is a side panel that never pauses the music. Everything plays through the Auto DJ engine's master limiter.

- **Effects** (one insert on the deck mix): filter sweep (low/high-pass), echo, ping-pong delay, reverb, flanger, phaser, stutter, beat repeat, vinyl stop, tape stop, brake, backspin, noise sweep, build-up, bass drop. Echo/delay times follow the playing track's tempo; pads and effects can snap to the next beat or bar.
- **Drums**: 10 voices, 4×4 and 4×8 step grid, 10 presets, swing, per-voice volume / mute / solo, own samples per voice, saved patterns, live triggering. While the track has a trustworthy beat grid the pattern is derived from that grid and the live playback rate, so it follows tempo changes. Without a grid it free-runs at the BPM you set.
- **Pads**: 12 pads (air horn, siren, crowd cheer, scratch, impact, riser, downlifter, drum fill, plus slots for your own samples), keys `1 2 3 4 / Q W E R / Z X C V`, beat/bar quantise, optional Web MIDI (notes 36–47).
- **DJ tags**: import audio or record with the mic, several collections, per-tag volume / fades / reverb / echo / pitch, private preview (uses the headphone route; it tells you when none is set), manual "before next track / next instrumental / during the mix", and automatic placement (start of set, before a track, mid-transition, instrumental part, before an energy lift) that avoids vocal-looking sections, lands on a bar, and dips the music underneath.
- **Mix personalities**: Smooth, Club, Festival, Radio, Chill. Each sets the mix length, a one-tap transition effect (clean, echo out, bass swap, festival, smooth fade, quick cut, energy build), whether a light drum groove fades in over the blend, and tag frequency. Switch on "Apply to automatic transitions" to let it run.

**Honest limits**
- Built-in drums, pads and the riser are synthesised, not recorded. The crowd and siren are imitations.
- Effects act on the whole deck mix, not a single deck.
- Browsers can't play audio backwards, so Backspin is an approximation (speed drop, jump back two bars, scratch sound). Vinyl/tape stop and brake change the real deck speed and are refused during a transition.
- Beat sync relies on media-element position, which is accurate to a few ms, not sample-locked.
- Vocal avoidance uses the mid-range vocal proxy, not true vocal detection.
- The Decks console (iframe) has its own audio engine, so the Studio only works with Auto DJ.
- There are no named playlists in the app, so tag "assignment" is by collection.
#   d j M i x  
 
## Polish, accessibility and reliability (Phase 5)

Checked in real Edge against the running app (axe-core, phone 390 px / tablet 820 px / desktop, soak and large-library runs):

- **Accessibility:** axe-core reports 0 violations on the Auto DJ screen, every Studio tab, Settings and All music. Closed drawers are `inert` (never focusable), opening a drawer moves focus into it and closing returns it to the opener, text contrast is raised to WCAG AA, the step sequencer and pads have proper names, there is one `h1`, and tap targets are at least 32 px. Reduced-motion is respected.
- **Responsive:** the header wraps on phones (tabs get their own row), the page no longer overflows horizontally at 390 px or 820 px, and the Decks console reflows to a single column on phones.
- **Large libraries:** with 3000 analysed tracks All music opens in well under a second, only ~13 rows are in the DOM, search is deferred so typing never waits, and scoring the whole library takes about 50 ms. A one-off ~0.3 s main-thread task when the list first opens is expected; playback is not on the main thread and kept going.
- **Reliability:** corrupt, empty and non-audio files are rejected or marked failed with a message and never block playback; files without tags get a readable title from the file name; 40 rapid skips leave no leaked object URLs; a 100 s soak with energetic mixes, drums, effects and stutter bursts completed 8 automatic transitions with no stall, no freeze, no leak and a flat heap.

**Still true:** background tabs may throttle timers (the drum scheduler uses a 0.2 s look-ahead, so a hidden tab that is not playing audio could drop steps); the Decks console keeps its own audio engine; Bluetooth latency and dual-output behaviour depend on the OS and browser.
