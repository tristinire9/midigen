# How Accompany writes a part

`src/listen.js` works out what the track is doing. `src/accompany.js` then chooses notes to go with it. Rules marked *judgement* are common practice turned into numbers by ear and by test, not taken from a source.

## Listening

| What it hears | How |
| --- | --- |
| Chords | Every half beat is compared with 13 kinds of chord on 12 roots: notes that belong count for a chord, notes that don't and notes that are missing count against it, and the lowest note favours its own root. The best path through the whole piece is then found, where changing chord costs least on a bar line, more halfway, more again on a beat, and most in between. Scoring segments against chord templates follows [Pardo and Birmingham (2002)](https://doi.org/10.1162/014892602760137167); preferring changes on strong beats follows [Temperley and Sleator (1999)](https://doi.org/10.1162/014892699559616) |
| Sustain | A held key counts in full. A note only the pedal holds counts for about a third, fading, and ends when the pedal lifts. So a broken chord is heard as one chord, and a pedal that's never lifted doesn't smear one into the next |
| Key | Seven bars at a time, matched to [Krumhansl and Kessler's (1982)](https://doi.org/10.1037/0033-295X.89.4.334) ratings of how well each note fits each key. Where the chords rest, and where the fifth chord leads, decide between a major key and the minor one that shares its notes |
| Tune | The highest note, unless a higher key is still held |
| Touch | Loudness bar by bar, how joined the notes are, how busy each bar is, swing, and how far each strike is from the beat |

On this app's own piano sketches, whose chords are known, it names the right root 93% of the time from one part alone. Many of the rest are two names for the same notes, such as F6 and Dm7. Those sketches are made by the same program, so expect less on real playing. That's why the chords can be corrected.

## Choosing notes

Every line is chosen as a whole. Each note has a cost, each step from one note to the next has a cost, and the cheapest line through the song is found, so a leap or a clash is taken only when it leads somewhere better.

| Rule | Where it's from |
| --- | --- |
| A bass lands on the chord's bass note when the chord changes, then moves by chord and scale notes, with a scale or semitone step into the next chord | [Yamaha](https://hub.yamaha.com/keyboards/k-how-to/what-to-do-when-theres-no-bass-player-part-2/), [Bass Magazine](https://bassmagazine.com/issues/issue-9/jazz-concepts-back-to-the-roots/), [Guitar World](https://www.guitarworld.com/lessons/guitarists-guide-playing-bass) |
| The bass stays at or under the track's lowest note | *Judgement* |
| Voices move as little as they can, keep notes both chords share, and don't cross | [Berklee](https://online.berklee.edu/takenote/voice-leading-paradigms-for-harmony-in-music-composition/), [Music in Terms of Science](https://arxiv.org/pdf/1209.3767) |
| No parallel fifths or octaves. Strict in Classical, looser in Pop, Jazz and Bossa, ignored in Rock, Funk, House and Reggae, where they're part of the sound | The same, with the loosening by *judgement* |
| Close intervals aren't written too low, or they turn to mud | Low interval limits, from [Sweetwater's table](https://www.sweetwater.com/insync/low-interval-limit/) |
| The third is always there. With only two voices, they're the third and seventh | [Open Music Theory](https://viva.pressbooks.pub/openmusictheory/chapter/jazz-voicings/) |
| Wide spacing at the bottom and closer at the top | [Sound On Sound](https://www.soundonsound.com/techniques/great-string-parts-budget) |
| A countermelody moves while the tune holds or rests, prefers to go the other way, and avoids doubling it | [Sound On Sound](https://www.soundonsound.com/techniques/great-string-parts-budget) on using the gaps; the rest is ordinary counterpoint |
| Nothing sits a semitone from what the track is holding, if there's another choice. Sevenths and ninths are added only where that's true | *Judgement* |
| Chords keep under the tune, or clear above it | *Judgement* |

## Playing it

- Notes land where the player's do, not on the grid, with a few milliseconds of their own. If the track swings, so do they.
- Loudness follows the track bar by bar, a little underneath it.
- Bowed, blown and pad sounds get the measured swells in [feel.md](feel.md). Pianos get a pedal that changes with the chords.
- If the track wasn't played to the song's tempo, chords can only change where something was struck. Every line still works, but its notes go where the player struck something, about as often as the line asks for. The styles' own rhythms need a beat, so there a groove follows the left hand and rhythmic chords land with the player.
- A chord can have a style of its own. The parts then play it with that style's usual line, rhythm and swing, and carry on as before at the next one.

## Mood and style

Mood changes loudness, register, how joined notes are, spacing and added notes. [Eerola, Friberg and Bresin (2013)](https://pmc.ncbi.nlm.nih.gov/articles/PMC3726864) varied these cues one at a time: lower and louder sounded more frightening, higher happier, softer more peaceful. But the two strongest cues were major or minor, then tempo, and a new part can't change either. So **Sad** on a bright, quick track will shade it, not turn it.

Style chooses the rhythm, the usual line, the swing if the track has none to follow, and how strict the voices are. The rhythms are the ones in `src/presets.js`, and are *judgement*.

## What it can't do

- It doesn't know song form, so it won't hold back for a verse or build to a chorus unless the track does.
- Chords past sevenths are heard as the seventh chord underneath.
- Nobody has compared its parts with ones written by arrangers. The tests check rules, not taste.
