# Midigen

Write chords, choose a feel, and get MIDI parts to drop into any DAW, sustain pedal included.

**To use it:** download `midigen.html` and open it in a browser. There's nothing to install, and it works offline.

## What it does

- **Chords:** type them (`Dm9 | G13 | Cmaj9 Am7`), tap them in from the key, or ask for a progression that suits the mood. Drag a chord's edge to change its length, or place it early or late.
- **Feel:** mood, groove, beat, tempo, swing and human feel all shape the notes. New take plays the same idea differently.
- **Parts:** piano, electric piano, organ, guitar, strings, pad, pluck, lead, bass, synth bass and drums, each with its own playing styles.
- **Sustain pedal:** goes out on CC 64 unless you choose another number, with your own up and down values. For instruments with no pedal, it can lengthen the notes instead.
- **Export:** one MIDI file with a track per part, or a file for each part. Load any instrument on each track in your DAW.

The sound in the browser is only a rough preview. Your DAW's instruments make the real one.

The timing, touch and pedalling are based on measurements of real performances: see [docs/feel.md](docs/feel.md).

## Working on it

Needs Node 20 or later, and no packages.

```sh
npm start        # http://localhost:4600, rebuilt on every refresh
npm test
npm run build    # writes midigen.html; commit it with your change
```

| File | What it holds |
| --- | --- |
| `src/theory.js` | Chord symbols, keys, voicings |
| `src/presets.js` | Instruments, styles, moods, grooves, beats, starting sketches |
| `src/feel.js` | What was measured from real players |
| `src/engine.js` | `generate(song)`: turns a song into notes and pedal moves |
| `src/midi.js` | Writes MIDI files |
| `src/audio.js` | The preview synth |
| `src/app.js`, `page.html`, `style.css` | The page |
