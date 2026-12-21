# Midigen

A small desktop app for Windows, Mac and Linux. Write chords and get MIDI parts that sound played, or open a MIDI file you already have and fix its timing and sustain pedal.

## Get it

Every change to the app builds fresh installers: on GitHub, open **Actions**, then **Desktop app**, then the latest run, and download your system's file from **Artifacts**.

| System | File |
| --- | --- |
| Windows | `Midigen_…-setup.exe` |
| Mac (12 or later, Intel and Apple) | `Midigen_…_universal.dmg` |
| Linux | `.AppImage` or `.deb` |

The installers aren't signed with a paid certificate, so Windows and Mac warn you the first time. On Windows choose **More info**, then **Run anyway**. On Mac, allow it in **System Settings › Privacy & Security**.

`midigen.html` is the same app in one file, for any browser.

## Create

- Type chords (`Dm9 | G13 | Cmaj9 Am7`), click them in, or ask for some that suit the mood. Drag a chord's edge to change its length.
- Mood, groove and beat shape every part. **New take** plays the same song a little differently, and **Fine-tune** has human feel, swing and key.
- **Export** saves one MIDI file with a track per part, or a file each. The sustain pedal goes out on CC 64 unless you pick another number there.

## Fix a MIDI

Drop in a file and say what the instrument is. Midigen:

- pulls notes that are out of place back in, and keeps the player's lean, drift, swing, grace notes and small differences
- adds missing pedal changes where chords run together, moves badly timed ones, removes flutters, and plays the pedal in if there's none (piano and electric piano)
- gives a part that's exactly on the grid a player's timing
- leaves the timing alone, and says so, when a part wasn't played to the file's tempo

Everything else in the file is kept as it was. Compare **Fixed** with **Original** before you export.

### With Studio One

1. Export the part from Studio One as a MIDI file.
2. Drop it on **Fix a MIDI**, choose the instrument, and export.
3. Drag the fixed file back onto the track.

## Where the feel comes from

Timing, touch and pedalling are based on measurements of real performances: see [docs/feel.md](docs/feel.md).

## Working on it

Needs Node 20 or later. The desktop app also needs [Rust and Tauri's system packages](https://v2.tauri.app/start/prerequisites/).

```sh
npm start                # in a browser, http://localhost:4600, rebuilt on every refresh
npm test
npm run build            # writes midigen.html; commit it with your change
npm install && npm run desktop         # the desktop app
npm run desktop:build    # its installer, for the system you're on
```

| File | What it holds |
| --- | --- |
| `src/theory.js` | Chord symbols, keys, voicings |
| `src/presets.js` | Instruments, styles, moods, grooves, beats, starting sketches |
| `src/feel.js` | What was measured from real players |
| `src/engine.js` | `generate(song)`: turns a song into notes and pedal moves |
| `src/fix.js` | `fixPart(notes, cc, opts)`: repairs a played part |
| `src/read.js`, `src/midi.js` | Read and write MIDI files |
| `src/audio.js` | The preview synth |
| `src/app.js`, `src/fixpage.js` | The two pages |
| `src-tauri/` | The desktop window and its Save dialog |
