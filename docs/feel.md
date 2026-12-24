# How Midigen gets its feel

The timing, touch and pedalling come from measuring real players, not from guesswork.

| Source | What it is | Licence |
| --- | --- | --- |
| [MAESTRO v3.0.0](https://magenta.tensorflow.org/datasets/maestro) | 1,276 piano performances recorded on Disklaviers, with key velocities and pedal | CC BY-NC-SA 4.0 |
| [Groove MIDI Dataset v1.0.0](https://magenta.tensorflow.org/datasets/groove) | 1,150 drum takes played to a click; the 4/4 beats are used | CC BY 4.0 |
| [URMP](https://labsites.rochester.edu/air/projects/URMP.html) | Solo takes by string, wind and brass players, with loudness over time | See its page |
| [GuitarSet](https://github.com/marl/GuitarSet) | Guitarists accompanying to a click, each string recorded on its own | CC BY 4.0 |

Only averages and spreads were taken, into `src/feel.js`. No recorded notes are in this repository. MAESTRO is licensed for non-commercial use, so check its terms before selling anything built on these numbers.

## What was measured, and what Midigen does

The Midigen column measures its exported files with the same script, at the default Human feel (50%) on a straight groove.

| Piano | Players, median (middle half) | Midigen, median (middle half) |
| --- | --- | --- |
| First to last note of a chord | 22 ms (13 to 34) | 20 ms (14 to 28) |
| Top note ahead of the middle ones | 7 ms (-1 to 17) | 4 ms (-3 to 11) |
| Top note louder than the middle ones | 10 (3 to 18) | 13 (9 to 17) |
| Looseness of single notes in an even run | 9 ms (7 to 16) | 5 ms (4 to 6) |
| Spread of loudness in a run | 6.6 (5.0 to 8.6) | 7.3 (6.3 to 8.3) |
| Key held, as a share of the step | 0.90 (0.62 to 1.16) | 0.95 (0.82 to 1.07) |
| Pedal up after the new chord | 21 ms (-22 to 68) | 33 ms (9 to 52) |
| Pedal back down after the new chord | 145 ms (81 to 240) | 147 ms (123 to 173) |

- Drums: each piece has its own usual loudness and lateness on every sixteenth, by style. Backbeats sit near 125 while ghost notes sit around 35 to 50, and ghosts land 10 to 25 ms late.
- Errors wander instead of jumping: each one leans on the one before, and the whole band shares a slow drift.

## Where it differs on purpose, or falls short

- Timing is held closer to the beat than solo pianists play. The band's drift and each player's looseness together stay within about 16 ms at the default Human feel, less at quick tempos, so the chosen beat stays clear. A groove's own lag, such as Laid back, comes on top.
- The top note keeps the beat. A rolled chord or a strum leads up to it instead of starting there, and notes on the beat stray less than the ones between, because a tune that lands late sounds like a mistake.
- Swells of loud and soft are gentler than in concert music (about 7 against 12.6), so a loop sits steadily in a mix.
- Real players vary more from piece to piece than one setting can show. Moods, grooves and Human feel cover some of that.
- Bass, guitar, strings, winds, brass and synth parts use the piano's measurements for touch and timing against the beat. Only their fades and strums were measured on their own.
- The reggae beat borrows funk's drum feel, because Groove has only four matching reggae takes. Four on the floor uses pop's. Waltz and six-eight use no measured drum feel, because only 4/4 takes were studied.

## Shaping each instrument

A piano note is settled the moment it's struck. A bowed or blown note isn't, which is why the same MIDI sounds dead on strings. `src/shape.js` adds what the player would do after the note starts, written as a controller curve (CC 11 unless changed).

| What was measured | Players | What Midigen does |
| --- | --- | --- |
| A long string note before a rest | Swells to its loudest about 40% of the way in, then fades 6 to 7 dB | The same curve |
| A long string note into another | Dips about 2.5 dB, then leans into the next | The same curve, and the notes overlap by 30 ms so samplers play a slur |
| Long wind notes | Flatter, about 1 dB of movement, fading 4 to 5 dB before a rest | The same curve |
| Long brass notes | Nothing in common when joined; fade about 6 dB before a rest | Level, then the fade |
| Short notes | Between the two sets of takes: 31 to 46% of string notes, 54 to 57% on winds, 37 to 52% on brass, often several in a row. No swell in common | Left as short as they were written, and level. Accents apply from the start of the note |
| The last note of a phrase | Softer: 4 dB on strings, 2.6 on winds, 1.5 on brass | The same |
| Time between breaths | Nine phrases in ten are under 6 s on brass, 7 s on winds, with some past 13 s | A breath is added after 8.5 s on brass and 13 s on winds, in one-note lines |
| Gap between strings in a strum | 7.6 ms (5 to 11), much the same at any tempo | The same, for chords that were blocked |
| Strum direction | Down on 87 to 93% of beats, up on about 85% of in-between sixteenths | Down on the beat, up between |

Two common tips didn't hold up, so they aren't used: these players didn't reliably get louder as they went higher, and guitar upstrokes had as many strings as downstrokes.

The curves were then checked against 14 takes that weren't used to make them. The average shape came out the same for strings and winds. But a single note is up to the player: the curve explains only a little of how any one note really moved (correlation 0.3 for strings and winds, 0.1 for brass). So it's a believable starting point, not a copy of a performance, and riding the controller yourself is still better. If a part already has moves on CC 1, 2, 7 or 11, Midigen leaves them alone.

A note counts as short under a quarter of a second, or under 0.6 seconds if it's let go before three quarters of the way to the next. Notes with a clear gap after them, 30 ms for the quickest, are never joined into slurs. That dividing line is judgement: the recordings show short and long notes, but not what the player meant.

Not measured, only judgement: the slow bloom on pads, the gentle phrase swell on organ, letting go 25 ms early before a repeated note, and strums getting a little softer string by string.

## Doing it again

Download the two MIDI archives from the pages above, unpack them, then:

```sh
node scripts/study/piano.js path/to/maestro-v3.0.0
node scripts/study/drums.js path/to/groove
node scripts/study/drums-tight.js path/to/groove
node scripts/study/make.js /tmp/mine          # Midigen's own playing
node scripts/study/piano.js /tmp/mine/piano   # measured the same way
node scripts/study/drums.js /tmp/mine/drums
python3 scripts/study/held-notes.py path/to/urmp
```

## Fixing a take without flattening it

`src/fix.js` splits each note's distance from the grid into the player's overall lean, their slow drift, and what's left. Lean and drift are kept, within limits. What's left passes almost untouched while it's as small as the players above, and is pulled in harder the further out it is.

`test/fix.test.js` knocks good takes about by 32 ms and checks that they come back at least 38% closer to the original, still with natural looseness. `node scripts/study/check-fix.js path/to/groove` runs it over 436 real drum takes: the typical spread goes from 20 to 12 ms, and 69 takes are judged not to follow the click and left alone. Some of those may be tight takes in rhythms it doesn't recognise.

## Fixing a band

`fixBand` repairs parts in the light of each other. They share the rhythm they line up to, the band's distance from the beat, its slow drift, and the harmony the pedal follows. Drums and bass count for more when working out where the band is. Each player keeps their own lean, up to 12 ms, and half of the small differences between notes that land together. When everyone drifts it's kept as feel; when one player does it alone it's treated as a slip. With no click to go by, the others close up to the drummer.

In `test/fix.test.js`, eight three-piece takes knocked about by 28 ms come back at least 15% closer to each other than when each part is fixed alone.

## Hearing the tempo of a part

When a part doesn't follow the song's tempo, `src/tempo.js` listens for its own. It works in milliseconds: it tries every speed from 50 to 190 BPM on 8 seconds at a time, and scores how well the notes agree on the beat, what divides it, and how beats pair into bars.

| Tried on | Result |
| --- | --- |
| 250 real drum takes from Groove, 4/4, played to a click | 60% exact, 18% half or double (the same grid), 2% called drifting, 6% no answer, 14% another level of the beat, mostly 3 for 2. For nearly all of that last group the right tempo is the second one offered |
| How close the exact ones were | Within 0.05% for nine in ten |
| 40 made piano takes drifting up to 8% either way | 38 called drifting, 35 of those within 6% of the typical tempo or its double |
| 450 runs of random notes | No tempo made up |

It goes by the first 90 seconds. The time signature is only told as three or four in a bar, so six-eight is often heard as one of those. Concert piano mostly gets no answer, because its tempo bends too far.

## Holding on across chords

`holdOver` in `src/voicing.js` decides which notes carry on when the chord changes, for sounds that don't die away. All of this is *judgement*, except where it uses the measured fades above.

- A note in both chords is held. It's only taken again once it has lasted as long as its player can keep it up: 8 seconds for a solo string or brass, 12 for winds and choir, 14 for a string section, 24 for synths and 30 for organ. Sparse parts hold half as long again.
- Where to take it again is chosen by looking at everything still to come: on a chord change if there is one, otherwise a bar line, never just before the note ends anyway, and not where the others in the part start again too.
- A part has one fade controller for all its notes, so the dip between chords shrinks with the share of notes that change. A note joining held ones is struck a little softer.
- Notes that change overlap a little: 30 ms for bowed and blown sounds, 140 ms for pads, 20 ms for organ.
