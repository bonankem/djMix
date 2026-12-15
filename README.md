# DUMMY BEAT — The Automatic DJ Studio

Import your music, press **Play**. DUMMY BEAT analyses every track and mixes them like a DJ.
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

**Decks** (default) is the native two-deck workstation (`src/workstation/`, engine in `src/audio/dj/`): stacked real-audio waveforms, Deck A | mixer | Deck B, effects/sampler, an **Auto-DJ panel**, and the library along the bottom (it never covers the decks and can be resized). **Player** is the hands-free queue player. Both share one `AudioContext` and the same output routing (main/headphone devices, split mode, cue mix). Songs load from the library (double-click, A/B buttons, drag) into the deck that is not live, or by dropping files on a deck.

**Auto-DJ** (header *Autopilot* button or the panel) really operates the decks: it finds the playing deck, picks the next song (compatibility of tempo/key/energy/genre plus the chosen vibe), loads it onto the idle deck, plans a hand-over at a phrase boundary, starts the incoming deck beat-matched (tempo within ±8 %, beats phase-locked), moves the crossfader and swaps the bass, then repeats. Songs do not all play start to finish: play length varies by vibe, energy and chance (or pick Short/Medium/Long/Full), and an incoming song can come in past its intro, at its drop, at its first vocal or at its high-energy section. The panel shows the real state (selecting, loading, preparing, waiting for the phrase boundary, mixing…), the next song and why it was chosen, the plan and a countdown. You can pause it, skip, lock or choose the next song (the library has a NEXT button), and switch it off at any moment: nothing is paused or cut, the decks are yours at once. Tempo changes and beat alignment glide; they never jump.

**All music** (header) is a non-blocking drawer: search (title, artist, album, genre, BPM, key), filters (match quality, BPM range, key, energy, genre, recently added/played, not analysed), sorting, 🎧 private preview, load to deck A/B (or Next/Now in Auto DJ), multi-select → "Play these next". Virtualised list. There are no playlists yet.

**Compatibility %** (`src/audio/compat.ts`, unit-tested) compares each track with what the audience is hearing now. Eight components, each from real analysis; components with no data are left out and weights renormalised:
BPM (22%, half/double-time aware) · key (18%, Camelot distance) · energy progression (14%) · transition window (14%, outro×intro overlap) · vocal overlap risk (10%, mid-range proxy) · beat-grid reliability (10%) · genre (7%, file tags only) · loudness (5%).
Hard clashes cap the score (tempo clash ≤ 55 %, key clash ≤ 65 %). Colour bands: green 85+, light green 70–84, orange 50–69, red <50. "Best overall" ranks by score × transition-window quality, so a track with no clean entry loses to a slightly lower one with room to mix. Categories: best overall / BPM / harmonic / energy / vocal-safe / most creative. Tap a % for the breakdown.

Not done yet: genre *estimation from audio* (tags only), phrase-level structure labels beyond intro/outro (verse/chorus/drop), true vocal detection, incremental/worker scoring (scoring runs on the main thread; fine for thousands of tracks, revisit for very large libraries).

**Drum machine** (the *DRUMS* button next to the library switch): 14 individually playable pads (kick, snare, clap, closed/open hat, low/high tom, rimshot, crash, ride, percussion, shaker, conga, bongo) on the keyboard (A S D F G H J K L Q W E R T by default, remappable; Shift = soft; ` mutes) or the mouse/touch (click lower on a pad = harder). Six synthesised kits (acoustic, electronic, afrobeat, amapiano, house, hip-hop) are rendered once and preloaded; any pad can take a local audio file. The drums have their own bus, so their volume never moves a deck and many simultaneous hits cannot clip. LOCK snaps hits to the playing deck's 16ths (never more than 45 ms) and makes the optional pattern view (step grid, record, swing, saved patterns) follow the deck tempo.

**Skips are hidden**: seeking inside a playing song (deck overview click, memory/hot cues, jump ±beats, Player scrubbing) cross-fades the old and new spots under a rising/falling sweep, and ordinary seeks land in time with the beat. *SKIP FX* switches it off.

## Shortcuts
`Space` play/pause · `→`/`N` next · `←`/`P` previous · `↑↓` volume · `M` mute · `S` shuffle · `A` auto-arrange · `H` history · `,` settings

## Extra: Get music (YouTube ? your folder ? DUMMY BEAT)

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
- The Studio (drums, tags, FX) applies to the Player's Auto DJ engine, not to the deck workstation.
- There are no named playlists in the app, so tag "assignment" is by collection.

## Polish, accessibility and reliability (Phase 5)

Checked in real Edge against the running app (axe-core, phone 390 px / tablet 820 px / desktop, soak and large-library runs):

- **Accessibility:** axe-core reports 0 violations on the Auto DJ screen, every Studio tab, Settings and All music. Closed drawers are `inert` (never focusable), opening a drawer moves focus into it and closing returns it to the opener, text contrast is raised to WCAG AA, the step sequencer and pads have proper names, there is one `h1`, and tap targets are at least 32 px. Reduced-motion is respected.
- **Responsive:** the header wraps on phones (tabs get their own row), the page no longer overflows horizontally at 390 px or 820 px, and the Decks console reflows to a single column on phones.
- **Large libraries:** with 3000 analysed tracks All music opens in well under a second, only ~13 rows are in the DOM, search is deferred so typing never waits, and scoring the whole library takes about 50 ms. A one-off ~0.3 s main-thread task when the list first opens is expected; playback is not on the main thread and kept going.
- **Reliability:** corrupt, empty and non-audio files are rejected or marked failed with a message and never block playback; files without tags get a readable title from the file name; 40 rapid skips leave no leaked object URLs; a 100 s soak with energetic mixes, drums, effects and stutter bursts completed 8 automatic transitions with no stall, no freeze, no leak and a flat heap.

**Still true:** background tabs may throttle timers (the drum scheduler uses a 0.2 s look-ahead, so a hidden tab that is not playing audio could drop steps); the Decks console keeps its own audio engine; Bluetooth latency and dual-output behaviour depend on the OS and browser.

## Folder import & uninterrupted playback

**Pick your main music folder once.** Use *Import a folder* (start screen, the set toolbar, the header on the deck view) or drop a folder on the window. DUMMY BEAT scans every subfolder (hidden and system folders are skipped), shows how it will organise things, then imports in the background.

- `Music/Party Songs/Amapiano/song.mp3` becomes collection **Party Songs**, genre **Amapiano** (the folder genre wins over the file's tag; you can change either). Deeper folders keep their full path. If the folder you chose is itself one collection, choose *It is one collection* in the dialog.
- Original paths and file names are stored with each song. Files are **only read**: never copied, moved, renamed or modified. Removing a song from the library never deletes a file.
- Duplicates (same name, size and modified time) are skipped. Choosing the same folder again adds only what is new, which is also how an interrupted import is resumed.
- Unsupported or unreadable files are listed with their path and the reason. Formats a browser cannot decode (for example WMA) are counted separately from non-music files.
- *All music* now has Folders, Collections, Genres, Artists, Albums, Recently added, Recently played and Playlists. You can rename a collection, set a genre, build playlists (a song can be in many; they store ids only) and remove entries.
- Songs from folder imports live in the library, not in the play queue. Auto DJ draws on the whole library, and *Play* with an empty queue starts from it.

### How it stays fast
Tags, duration and a 96 px thumbnail are read in a worker, in the background, and cached in IndexedDB. The library list is virtualised. Nothing is decoded to show the library. Beat/key analysis runs afterwards in the existing analysis worker: the song that is playing and the queue first, the rest of the library after, and background work waits during the seconds in which a track is loading or a mix is running. You can play before analysis finishes.

### Zero-interruption playback: what is guaranteed, and how it was tested
- The incoming track is loaded on the idle deck and verified (file opened, decodable, ready) before anything is handed over. A track that fails to open or decode is marked and skipped; the current track is never replaced by it.
- If the transition planner throws or returns unusable numbers, a plain equal-power crossfade is used. If nothing playable is ready, the current track plays to its natural end. When the queue has nothing left, Auto DJ picks another playable library song.
- A watchdog resumes a suspended AudioContext and restarts a stalled deck. Import, analysis, search, recommendations and every panel run in isolation: an exception in one is contained (panels are wrapped so a drawing error cannot unmount the app and stop the music).
- Tested in Edge against the production build (`tests/e2e/folder-import.e2e.mjs`, 54 checks): 1,200 songs in 120 nested folders imported while music played (no gap, longest main-thread task under 300 ms); duplicates; an import cancelled and resumed to exactly the right total; corrupt, empty, unsupported and hidden files; reload with folder handles restored; a missing permission and the Reconnect flow; a corrupt next track, a next track that cannot be opened, a 9 s slow load, a planner that throws on damaged data, a suspended AudioContext, an externally paused deck, an output device disappearing, removal of the playing song; and a 120 s library-driven session (56 transitions) with no gap and no memory growth.

### Second test pass (reliability.e2e.mjs) — what it found and what is verified
`tests/e2e/reliability.e2e.mjs` (+ `gen-fixtures.mjs`) drives the production build in real Edge and measures **actual silence on the master output** (an analyser at the end of the engine graph) while the engine reports "playing". It is separate from `npm test`; its header explains how to run it.

Bugs it found, now fixed:
- A **truncated file** fired `canplay`, was mixed in, and left the engine "playing" in silence. Incoming files are now checked against the analysed length (`src/audio/mediaCheck.ts`) and rejected before they can be heard.
- If the system paused the audible element (audio focus, headset/media key), the watchdog ignored it. It now asks the element to play again a few times, then shows the real paused state.
- Background analysis did O(library) work per song and wrote the store twice per song. It now walks a cursor list and writes in half-second batches; Music Mode search over 2,400 songs dropped from ~650–1000 ms to ~110–430 ms per query.
- Folder import now sizes its batches to a time budget (longest main-thread task during a 2,406-file import: 134–157 ms, was ~770 ms measured around the same step).

Passing in that run (Edge, headless, synthetic WAV fixtures): 2,406 files / 14-level nesting / duplicates / empty, corrupt and unsupported files / interrupted-then-resumed import; corrupt, truncated, missing, throwing and NaN-analysis incoming tracks; a throwing recommender; a 40 s slow-opening file; suspended AudioContext; simulated device-list change; Music Mode and search during playback; a 5-minute soak (20 track changes, longest silence 24 ms, no leaked object URLs).

Honest caveats: the last full pass of the failure-injection group had one timing flake in my harness (a seek ignored during an earlier mix); I fixed the harness but did **not** re-run it afterwards. The soak is minutes, not hours. Analysis runs at about 1–3 songs/s while music plays because it deliberately waits around every mix, so a 2,400-song library needs a long background session to finish; playback never waits for it. Choosing a folder through a plain `<input webkitdirectory>` (Firefox/Safari fallback) makes the browser build the whole file list at once, a one-off pause of ~1 s per couple of thousand files that the app cannot avoid.

### Limits (please read)
- **Folder access after a reload.** Chromium browsers (Chrome, Edge) remember the folder, but ask for permission again after a restart. Your library is still there; press **Reconnect** once. Other browsers cannot keep folder access at all: they use a plain folder chooser, the files exist only for that session, and choosing the folder again reconnects the library without duplicating anything.
- If you move or rename files outside DUMMY BEAT, those songs show an error until you re-import the folder.
- Real Bluetooth hardware was **not** tested. The device-loss test simulates the browser reporting the device missing; a real headset can still add its own latency or drop audio that no web page can see.
- Background tabs and sleeping computers are throttled by the browser/OS; very long sessions in a hidden tab are not guaranteed. The 120 s session above is not a multi-hour soak.
- "Zero interruption" means no gap was observed in these tests; it cannot be promised for every file, disk or device.
