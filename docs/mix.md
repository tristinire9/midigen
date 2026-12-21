# Where the Mix and Master pointers come from

Midigen Mix measures; the rules in `src/mix.js` and `src/master.js` turn the measurements into pointers. Some rules rest on studies or published targets. Others are common engineering practice written as thresholds, and those are judgement calls.

## From studies and published targets

| Used for | What it says | Source |
| --- | --- | --- |
| Balance | In 62 mixed pop and rock songs, loudness against the whole mix averaged −3.6 LU for vocals (spread 1.3), −6.5 for drums (2.5), −8.1 for bass (3.0) and −5.0 for the rest (1.9) | [Ward and others, 2017](https://hagenw.github.io/pubs/ward_et_al-2017-estimating_loudness_balance_of_music_mixtures_using_source_separation.pdf) |
| Lead vocal and bass in the middle | Across mixes of the same songs by different engineers, vocal, kick and bass sat closest to centre, and bass was the narrowest | [De Man and others, 2014](https://archives.ismir.net/ismir2014/paper/000293.pdf) |
| Tone of a master | The average commercial recording falls about 5 dB an octave from 100 Hz to 4 kHz, then faster, with a hard cut near 60 Hz | [Pestana and others, 2013](https://joshreiss.github.io/documents/2013/Pestana%20Ma%20Reiss%20-%20AES135.pdf) |
| Streaming loudness and peaks | −14 LUFS, true peak under −1 dB, or under −2 dB for louder masters | [Spotify](https://support.spotify.com/artists/article/loudness-normalization/) |
| Loudness, range and true peak | How they're measured | ITU-R BS.1770, EBU Tech 3341 and 3342 |

A level pointer appears when a group is more than one and a half spreads from the average. 5 dB an octave per hertz is 2 dB an octave in the third-octave bands used here. How the curve bends above 4 kHz and below 60 Hz is an estimate, because the paper gives no numbers there.

## Practice, not proof

Low cuts for each instrument, the mud (200 to 400 Hz), harshness (2.5 to 4 kHz) and S ranges, every compressor setting, the punch and range limits, and which of two clashing tracks should give way. They're starting points to try by ear. The numbers are at the top of each rule in the code, so they're easy to change.

## Two tracks that clash

For each tenth of a second when both are playing, each track's bands are compared after its fader. A band clashes when it's within 10 dB of both tracks' own strongest bands and the two are within 8 dB of each other. A pointer appears when that happens at least 40% of the time.

## What it can't know

- It hears each track after the plug-ins before it, but not which plug-ins or settings those are. Compression pointers go by the result: how far peaks stand over the average, and how much loudness moves.
- Automation isn't followed. Each fader counts where it is now, for the whole song.
- The balance averages are from pop and rock. Classical, jazz and dance music are mixed differently.

## How it was checked

Loudness, range and peaks pass test signals from the EBU's documents, and match ffmpeg's `ebur128` on a minute of pink noise with a kick to within 0.1. The pointers have only been tried on made-up signals, not on real multitrack songs.
