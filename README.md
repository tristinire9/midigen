# Midigen

A small desktop app for Windows, Mac and Linux, and a plug-in for Studio One. Write chords and get MIDI parts that sound played, or take MIDI you already have and fix its timing, sustain pedal and fades, several instruments at a time. Point it at a part you have, and it writes a bass, strings or more to go with it. The plug-in does all of that inside your song. In Studio One it also gives mixing pointers and guides you through a master.

## Get it

Every change to the app builds a fresh Windows installer and plug-in (for Mac and Linux, see [Working on it](#working-on-it)): on GitHub, open **Actions**, then **Desktop app**, then the latest run, and download your system's file from **Artifacts**.

| System | File |
| --- | --- |
| Windows | `Midigen_…-setup.exe` |
| Mac (12 or later, Intel and Apple) | `Midigen_…_universal.dmg` |
| Linux | `.AppImage` or `.deb` |

The installers aren't signed with a paid certificate, so Windows and Mac warn you the first time. On Windows choose **More info**, then **Run anyway**. On Mac, allow it in **System Settings › Privacy & Security**.

`midigen.html` is the same app in one file, for any browser.

Midigen opens on a menu. Each thing it does has a page of its own, and **Menu** takes you back.

## Create

- Type chords (`Dm9 | G13 | Cmaj9 Am7`) or click them in where the text cursor is. For a chord over another bass note, type it (`G/F#`) or pick the **Bass note** of the selected chord. **Suggest some** adds chords after the selected one that suit your progression and lead into what comes next. Undo and click again for another idea.
- Select a chord, or several with Shift or Ctrl (Cmd on Mac), and pick a **Style** to have only those played like a film score, a lo-fi loop, a jazz trio and so on. The chords, tempo and swing stay as they are.
- Drag a chord's edge to change its length. Chords sharing a bar change on its beats, so two in 3/4 last 2 and 1.
- Mood, groove and beat shape every part. **New take** plays the same song a little differently, and **Fine-tune** has human feel, swing and key.
- **Playing** sets how the whole band plays: simple chords, arpeggios, light or fancy finger work, tinkles, or building tension. Each instrument does it in its own way, and players with the same finger work take turns. Change one part on its own under Parts, where **More** has how busy it is.
- **Export** saves one MIDI file with a track per part, or a file each. The sustain pedal goes out on CC 64 unless you pick another number there.

## Accompany

Drop in a MIDI file, such as a piano, and add parts to go with it.

- It hears the chords, key, tune, touch, pedal and timing. If it gets a chord wrong, type the right one and the parts follow.
- For each new part, choose the instrument, mood and style, and what it plays: a walking or melodic bass, held chords, a countermelody, short repeated notes and more.
- **New take** writes a part again, a little differently. **Export** saves the new parts, to drag in beside your own.

[docs/accompany.md](docs/accompany.md) has the music theory it follows, and where it falls short.

## Fix a MIDI

Drop in a file and say what each instrument is. Midigen:

- fixes every part together, so the players tighten up with each other and not only with the beat
- pulls notes that are out of place back in, and keeps each player's lean, drift, swing, grace notes and small differences
- adds missing pedal changes where chords run together, moves badly timed ones, removes flutters, and plays the pedal in if there's none (piano and electric piano)
- gives strings, brass, winds, pads and organ the swells and fades of real players, joins their slurs, adds breaths to long wind and brass lines, and strums blocked guitar chords
- gives a part that's exactly on the grid a player's timing
- leaves the timing alone when a part wasn't played to the file's tempo, and works out what tempo it was played at

Everything else in the file is kept as it was. Compare **Fixed** with **Original** before you export.

## The Studio One plug-ins

`Midigen.vst3` holds two plug-ins:

- **Midigen**, an instrument, has Create, Accompany, Edit and Fix MIDI. It makes no sound of its own: it plays MIDI out to your instruments.
- **Midigen Mix**, an effect, goes on tracks and on the main output. It leaves the sound alone and listens, for the Mix and Master pages.

Either window has the menu. Mix and Master are only there in Studio One (called Fender Studio Pro since 2026), because they rely on what it tells plug-ins about each channel.

**Neither has been run in Studio One yet.** They pass tests in a VST3 host written for them, which plays a band through the built plug-ins and answers as Studio One would, on Windows, Mac and Linux. The steps below come from how Studio One routes other plug-ins, so menus may differ.

### Install

From **Actions › Desktop app › latest run › Artifacts**, download `Midigen-Plugin` for your system, unzip it, and copy `Midigen.vst3` to:

| System | Folder |
| --- | --- |
| Windows | `C:\Program Files\Common Files\VST3` |
| Mac | `/Library/Audio/Plug-Ins/VST3` |
| Linux | `~/.vst3` |

It isn't signed with a paid certificate. If Mac blocks it, run `xattr -dr com.apple.quarantine /Library/Audio/Plug-Ins/VST3/Midigen.vst3` in Terminal. Then restart Studio One.

### Create parts in your song

1. Drag **Midigen** in from Instruments, open it and choose **Create**.
2. Write or pick chords, then set the mood, groove and beat. Everything on the app's Create page is here: each instrument's own playing styles, sustain pedal, swells, swing, key and richer chords.
3. For each part, add an instrument track with the sound you want, set its input to **Midigen** on that part's channel (shown beside it), and turn on its monitor button.
4. Press play. The parts follow your song's tempo.

Under **In your song**, choose the bar it starts at and how many times it goes round. Each time round is played a little differently. If your song isn't in the beat's time signature, it tells you.

Drag the right-hand end of a chord to change its length, down to half a beat. What follows moves along with it. A long song scrolls sideways, and **−** and **+** zoom.

To keep the result, record onto those tracks and untick **Play in the song**. Or use **Save MIDI**, which includes the pedal and swells, and drag the file in.

Parts keep off channels your other parts are using. If you put one there yourself, it plays instead of what's there.

### Add parts to go with a track

1. Set the track's output to **Midigen**, on a channel of its own, and play it through once. Or open a MIDI file of it.
2. Open **Accompany**. Under **Go with**, pick the track, or **Everything** to go with all you've sent.
3. Add a part, then choose its instrument, mood, style and what it plays. The picture shows the track in grey and each new part in its colour.
4. Click a chord in the picture to put it right. Shift-click or Ctrl-click (Cmd on Mac) selects several.
5. For each new part, add an instrument track with the sound you want, set its input to **Midigen** on the channel shown, and turn on its monitor button.

Under **Chords** you can:

- type another name, pick one under **Change to**, or pick a bass note
- give the selected chords a **Style** of their own, which every part plays them in
- **Delete** a chord (or press Delete). The chord before it carries on instead, so the rest stays in time with your track
- drag the edge between two chords, or **Split**, **Join** and **Silence** them
- **Type them all**, for a whole chord chart at once

**Undo** takes back changes to chords and parts. **−** and **+** zoom the picture, and it scrolls along as the song plays.

If you play the track in again or change a chord, the new parts follow. **More** has how busy it is, octave, **New take** and **Edit by hand**. A part you've changed by hand is left alone until you change its settings.

Midigen remembers the track once it has heard it, so you can set its output back to its own instrument. If you do, choose **Original**, so new parts follow your timing and not the fixed one.

To keep the result, record onto the new tracks, or use **Save MIDI** and drag the file in at the start of your song.

Drag the window's bottom-right corner to resize it. The size is kept with your song.

### Add parts to go with a vocal

1. Drag **Midigen Mix** from Effects onto your vocal track (Studio One only), and play the song through once.
2. In **Accompany**, pick the vocal under **Go with**. It's given chords that suit it, and what was sung shows in white.
3. Add parts as above. They follow those chords and keep off notes that clash with the vocal.
4. Under **Chords**, **Shuffle chords** gives another set that suits the vocal each click. If you change a chord yourself and it clashes, it's marked in pink, and **Fix clashes** changes only those. With several chords selected, only they change.

For a melody that comes as MIDI, pick its track and tick **Just a melody**. If you have other tracks too, **Everything** goes by their chords and keeps new parts out of the vocal's way.

**Create** goes with the same vocal: a row under **Chords** has the same two buttons for the chords you've made there. Its parts play softer under the voice and save their runs for the gaps. Untick **Go with** there to leave the vocal out.

It hears one voice at a time, so use a dry lead vocal, not stacked harmonies or a track with lots of reverb. If you change the vocal or the song's tempo, play it through and choose **Read it again**.

### Edit notes and how they sound

1. Set a MIDI track's output to **Midigen** and play it once, or open a file. A part from Create can come here too: **Parts › More › Edit by hand**.
2. Open **Edit** and choose the part.
3. Change the notes. Drag to move them, drag an end to change its length, and double-click to add one. **Draw notes** lets you drag out new ones. Drag round several to change them together.
4. Pick a graph under the notes and draw on it:

| Graph | What it changes |
| --- | --- |
| Loudness | How hard each note is struck |
| Swell | How a held note grows and fades |
| Vibrato | The mod wheel |
| Pitch bend | Scoops up to a note, and falls off it |
| Pedal | When the sustain pedal is down |

Below each graph are ready-made shapes, such as **Rise and fall** or **Scoop up**. Select some notes and click one. **Each note** shapes every note by itself instead of the whole phrase.

Your version plays instead of the track from then on, and playing the track again doesn't undo it. **Before** plays the part as it came, and **Start again** drops your changes. **Save MIDI** writes what you hear.

**Add parts that fit** reads the chords of the parts you have and opens Create with them, on channels nothing else is using. Check the chords first: extra notes such as ninths are left out, and busy music can be misread.

Swell, vibrato, pitch bend and pedal belong to the whole channel, as MIDI has it. If two notes sound at once, a curve moves both.

### Fix several instruments at once

1. Drag **Midigen** in from Instruments, open it and choose **Fix MIDI**.
2. On each MIDI track you want fixed, set the output to **Midigen** and give it a channel of its own: 1 for piano, 2 for bass, 10 for drums, and so on.
3. Play the song through once. Midigen lists each part with its guess at the instrument. Correct any that are wrong.
4. For each part, add an instrument track with the sound you want, set its input to **Midigen** on the same channel, and turn on its monitor button.
5. Play again. Switch between **Fixed** and **Original** to compare. Record onto those tracks to keep the result as MIDI.

If a part wasn't played to your song's tempo, its timing is left alone and Midigen says what tempo it sounds like, and the time signature if it's sure. It lists what to change in Studio One so the timing fix can work: keep your tracks at their own speed, set the tempo, and line the first strong beat up with a bar. Midigen can't change your song's tempo itself. Use **Undo** in Studio One if you don't like the result.

Prefer files? **Save fixed MIDI** writes one file with a track per part, to drag onto your tracks. **Open a MIDI file** works too, without step 2.

### Mix

1. Drag **Midigen Mix** from Effects to the end of each track's inserts, after its EQ and compressor.
2. Play the song through once.
3. Open any Midigen window, choose **Mix**, and select tracks in Studio One. The page follows your selection. Untick **Follow Studio One's selection** to pick them by hand.

Each track shows its loudness, peaks, punch, range, fader and tone, then pointers on level, EQ, compression, peaks and stereo, most important first. It also says which tracks compete for the same frequencies. If it has guessed an instrument wrong, correct it at the top right of the track.

Made changes? Play the song again and the numbers follow. **Measure again** starts from nothing.

### Master

1. Drag **Midigen Mix** onto the Main channel, in the **Post** section, after everything else.
2. Play the song through, and choose **Master** in any Midigen window.
3. Pick a loudness to aim for, then work down the ten steps. Each one says how to do it and, where it can be measured, whether it looks good. Tick them off as you go; the ticks are saved with your song.

The pointers are places to start, not rules. [docs/mix.md](docs/mix.md) says which come from research and which are common practice.

### Good to know

- What Midigen Mix heard isn't saved with the song, so play it through after opening one. Your ticks and instrument choices are saved.
- Edit a track and play that stretch again, and Midigen listens again. Soloing one part doesn't lose the others. What it heard is saved with your song.
- Short notes stay short: only held notes get swells and slurs. Midigen goes by the lengths in your MIDI, so for spiccato, staccato or pizzicato pick that sound in your instrument too.
- **Fades** go out on CC 11. If your instrument doesn't respond, try CC 1 under **Fine-tune**: many orchestral libraries use the mod wheel.
- If the pedal or fades don't reach your instrument live, use **Save fixed MIDI**. Not every DAW passes controllers on from a VST3 plug-in.
- Some samples speak late, soft strings most of all. Under **More**, **Sound starts late by** sends that part's notes sooner to make up for it.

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
plugin/bundle.sh         # the Studio One plug-in, in plugin/out
cargo build --manifest-path plugin/Cargo.toml && cargo test --manifest-path plugin/Cargo.toml
```

| File | What it holds |
| --- | --- |
| `src/theory.js` | Chord symbols, keys, voicings |
| `src/presets.js` | Instruments, styles, moods, grooves, beats, starting sketches |
| `src/feel.js` | What was measured from real players |
| `src/engine.js` | `generate(song)`: turns a song into notes and pedal moves |
| `src/fix.js` | `fixBand(players, opts)`: repairs parts together |
| `src/shape.js` | Fades, slurs, breaths and strums |
| `src/read.js`, `src/midi.js` | Read and write MIDI files |
| `src/vocal.js` | Turns a voice's pitch into notes, says which chords clash with it, and makes room for it |
| `src/suggest.js` | Suggests chords, and fits them to a vocal |
| `src/create.js` | The Create page, as the plug-in asks for it |
| `src/fit.js` | Reads chords from MIDI, so new parts fit it |
| `src/listen.js` | Hears a track's chords, key, tune, pedal and timing |
| `src/accompany.js` | Writes a part to go with it |
| `src/tempo.js` | Hears what tempo a part was played at, and says how to match the song to it |
| `src/mix.js`, `src/master.js` | Mixing pointers and the steps of a master |
| `src/audio.js` | The preview synth |
| `src/app.js`, `src/bandpage.js`, `src/fixpage.js` | The pages: Create, Accompany and Fix a MIDI |
| `src-tauri/` | The desktop window and its Save dialog |
| `plugin/` | The plug-in: `song.rs` listens, `brain.rs` runs `src/` to repair, `player.rs` plays it back, `window.rs` has the menu, `createpage.rs`, `accompanypage.rs`, `editpage.rs`, `fixpage.rs` and `mixpage.rs` the pages. `create.rs` holds the sketch and adds its music to what plays, `accompany.rs` keeps written parts in step with their track, and `laid.rs` changes the chords it goes by, and `edit.rs` changes notes and curves by hand. For Midigen Mix, `ear.rs` listens, `meter.rs` measures, `sing.rs` follows a voice's pitch, `desk.rs` asks Studio One about each channel, and `advice.rs` runs the rules. `tests/host.rs` loads them as a DAW would |
