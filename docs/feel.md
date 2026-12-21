# How Midigen gets its feel

The timing, touch and pedalling come from measuring real players, not from guesswork.

| Source | What it is | Licence |
| --- | --- | --- |
| [MAESTRO v3.0.0](https://magenta.tensorflow.org/datasets/maestro) | 1,276 piano performances recorded on Disklaviers, with key velocities and pedal | CC BY-NC-SA 4.0 |
| [Groove MIDI Dataset v1.0.0](https://magenta.tensorflow.org/datasets/groove) | 1,150 drum takes played to a click; the 4/4 beats are used | CC BY 4.0 |

Only averages and spreads were taken, into `src/feel.js`. No recorded notes are in this repository. MAESTRO is licensed for non-commercial use, so check its terms before selling anything built on these numbers.

## What was measured, and what Midigen does

The Midigen column measures its exported files with the same script, at the default Human feel (50%) on a straight groove.

| Piano | Players, median (middle half) | Midigen, median (middle half) |
| --- | --- | --- |
| First to last note of a chord | 22 ms (13 to 34) | 23 ms (16 to 31) |
| Top note ahead of the middle ones | 7 ms (-1 to 17) | 4 ms (-6 to 13) |
| Top note louder than the middle ones | 10 (3 to 18) | 13 (9 to 17) |
| Looseness of single notes in an even run | 9 ms (7 to 16) | 8 ms (7 to 9) |
| Spread of loudness in a run | 6.6 (5.0 to 8.6) | 7.3 (6.3 to 8.3) |
| Key held, as a share of the step | 0.90 (0.62 to 1.16) | 0.95 (0.82 to 1.07) |
| Pedal up after the new chord | 21 ms (-22 to 68) | 27 ms (6 to 47) |
| Pedal back down after the new chord | 145 ms (81 to 240) | 144 ms (120 to 167) |

- Drums: each piece has its own usual loudness and lateness on every sixteenth, by style. Backbeats sit near 125 while ghost notes sit around 35 to 50, and ghosts land 10 to 25 ms late.
- Errors wander instead of jumping: each one leans on the one before, and the whole band shares a slow drift.

## Where it differs on purpose, or falls short

- Swells of loud and soft are gentler than in concert music (about 7 against 12.6), so a loop sits steadily in a mix.
- Real players vary more from piece to piece than one setting can show. Moods, grooves and Human feel cover some of that.
- Bass, guitar, strings and synth parts use the piano's measurements for touch and timing. No recordings of those instruments were studied.
- The reggae beat borrows funk's drum feel, because Groove has only four matching reggae takes. Four on the floor uses pop's. Waltz and six-eight use no measured drum feel, because only 4/4 takes were studied.

## Doing it again

Download the two MIDI archives from the pages above, unpack them, then:

```sh
node scripts/study/piano.js path/to/maestro-v3.0.0
node scripts/study/drums.js path/to/groove
node scripts/study/drums-tight.js path/to/groove
node scripts/study/make.js /tmp/mine          # Midigen's own playing
node scripts/study/piano.js /tmp/mine/piano   # measured the same way
node scripts/study/drums.js /tmp/mine/drums
```

## Fixing a take without flattening it

`src/fix.js` splits each note's distance from the grid into the player's overall lean, their slow drift, and what's left. Lean and drift are kept, within limits. What's left passes almost untouched while it's as small as the players above, and is pulled in harder the further out it is.

`test/fix.test.js` knocks good takes about by 32 ms and checks that they come back at least 38% closer to the original, still with natural looseness. `node scripts/study/check-fix.js path/to/groove` runs it over 436 real drum takes: the typical spread goes from 20 to 12 ms, and 69 takes are judged not to follow the click and left alone. Some of those may be tight takes in rhythms it doesn't recognise.
