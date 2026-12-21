// The steps of a master, in order, each checked against what was heard on the main output.
import { centre, hz, near } from './mix.js';

export const GOALS = {
  streaming: { name: 'Streaming, −14 LUFS', lo: -15, hi: -13, at: -14 },
  loud: { name: 'Loud, about −9 LUFS', lo: -10.5, hi: -7.5, at: -9 },
  open: { name: 'Open and dynamic, about −18 LUFS', lo: -20, hi: -16, at: -18 },
};
export const masterGoals = () => JSON.stringify(Object.entries(GOALS).map(([id, g]) => ({ id, name: g.name })));

// The average commercial recording falls about 5 dB an octave from 100 Hz to 4 kHz, then faster,
// and is cut hard below 60 Hz (Pestana and others, 2013). In third-octave bands that's 2 dB an octave.
export const TARGET = Array.from({ length: 30 }, (_, i) => {
  const f = centre(i);
  const oct = Math.log2(f / 1000);
  if (f < 60) return -2 * Math.log2(60 / 1000) - 9 * Math.log2(60 / f);
  return -2 * oct - (f > 4000 ? 1.5 * Math.log2(f / 4000) ** 2 : 0);
});
const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;

/** How far each region sits from the average record, in dB, once overall level is set aside */
export function against(bands) {
  const used = bands.map((b, i) => [b - TARGET[i], centre(i)]).filter(([, f]) => f > 45 && f < 13000);
  const level = mean(used.map((x) => x[0]));
  const region = (name, lo, hi) => ({ name, lo, hi, off: mean(used.filter(([, f]) => f >= lo && f < hi).map((x) => x[0])) - level });
  return [region('Bass', 45, 140), region('Low mids', 140, 450), region('Mids', 450, 1800), region('Upper mids', 1800, 5600), region('Highs', 5600, 13000)];
}

const good = (says) => ({ status: 'good', says });
const look = (says, how) => ({ status: 'look', says, how });

/** Reads { report, goal } and returns the steps. The person ticks them; nothing here ticks itself. */
export function masterSteps(json) {
  const { report: r, goal } = JSON.parse(json);
  const g = GOALS[goal] ?? GOALS.streaming;
  const step = (id, title, how, check) => ({ id, title, how, status: r ? 'you' : 'wait', says: '', ...(r && check ? check() : {}) });
  const ceiling = r && r.lufs > -13 ? -2 : -1;
  return JSON.stringify({
    seconds: r?.seconds ?? 0,
    facts: r ? [['Loudness', `${near(r.lufs, 0.1)} LUFS`], ['Loudest part', `${near(r.loudest, 0.1)} LUFS`], ['True peak', `${near(r.true_peak, 0.1)} dBTP`], ['Punch', `${near(r.crest)} dB`]] : [],
    regions: r ? against(r.bands).map(({ name, off }) => ({ name, off })) : [],
    steps: [
      step('mix', 'Start from a finished mix', 'Play the whole song with nothing on the main output yet. Leave 3 to 6 dB of room above the peaks. If one instrument bothers you, fix it in the mix, not here.', () => (r.seconds < 60
        ? look(`Heard ${near(r.seconds)} seconds so far.`, 'Play the song from start to end, so the loudest and quietest parts both count.')
        : r.clips ? look(`It clips: ${r.clips} samples hit full scale.`, 'Turn down the main output, or whatever is feeding it too hard, and play it again.') : good(`Heard ${Math.floor(r.seconds / 60)} min ${near(r.seconds % 60)} s, with no clipping.`))),
      step('reference', 'Line up a reference', 'Pick a released song in the same style. Put it on a track that skips your master chain, and turn it down until it’s as loud as yours. Louder always seems better, so matching matters.'),
      step('tone', 'Balance the tone', 'Use Pro EQ with wide, gentle moves of 1 to 2 dB, and a low cut at 25 to 30 Hz. If you need more than 3 dB, go back to the mix.', () => {
        const off = against(r.bands).sort((a, b) => Math.abs(b.off) - Math.abs(a.off)).filter((x) => Math.abs(x.off) > 4);
        if (!off.length) return good('The balance is close to the average released record.');
        const [a] = off;
        return look(off.slice(0, 2).map((x) => `${x.name} ${near(Math.abs(x.off))} dB ${x.off > 0 ? 'over' : 'under'} the average record`).join('. ') + '.', `Try ${a.off > 0 ? 'cutting' : 'adding'} 1 to 2 dB with a wide bell near ${hz(Math.sqrt(a.lo * a.hi))}, then compare with your reference. Styles differ, so trust the reference over the average.`);
      }),
      step('glue', 'Glue it with light compression', 'Try 1.5:1 to 2:1, attack 30 ms, release on auto or about 100 ms, and only 1 to 2 dB of gain reduction. Match the level and bypass it: if it isn’t better, leave it off.', () => (r.crest < 8
        ? look(`Peaks stand only ${near(r.crest)} dB over the average, so it’s already squeezed.`, 'Skip this step, or ease off the compressor and limiter that are on now.')
        : r.range > 12 && goal !== 'open' ? look(`Loudness moves by ${near(r.range)} LU, which is a lot for a pop or rock song.`, 'Raise the quiet sections with volume automation first. Compress after that.')
          : good(`Peaks stand ${near(r.crest)} dB over the average, and loudness moves by ${near(r.range)} LU.`))),
      step('stereo', 'Check the stereo and mono', 'Press the Mono switch on the main output. The vocal, bass and drums should stay as strong. Keep everything below about 120 Hz in the middle.', () => (r.correlation < 0.1
        ? look(`Left and right have little in common (correlation ${near(r.correlation, 0.1)}).`, 'Turn down any widener, then look for a track that vanishes in mono.')
        : r.low_side > 0.12 ? look('The low end differs between left and right.', 'Make it mono below 120 Hz, and check the bass and kick tracks for stereo effects.')
          : Math.abs(r.lean) > 1.5 ? look(`The ${r.lean > 0 ? 'right' : 'left'} side is ${near(Math.abs(r.lean), 0.1)} dB louder overall.`, 'Check the panning in the mix. Two parts on the same side is the usual cause.')
            : good(`The low end is centred, and the sides fold down well (correlation ${near(r.correlation, 0.1)}).`))),
      step('loudness', 'Set the loudness', `Put a limiter last. Raise its input until the loudness reads about ${near(g.at)} LUFS, with no more than 3 dB of limiting on the loudest hits.`, () => {
        if (r.lufs >= g.lo && r.lufs <= g.hi) return good(`${near(r.lufs, 0.1)} LUFS, right for this goal.`);
        const by = g.at - r.lufs;
        if (by > 0) return look(`${near(r.lufs, 0.1)} LUFS, ${near(by, 0.5)} dB under the goal.`, r.true_peak + by > ceiling + 4 ? `Raise the limiter’s input about ${near(by, 0.5)} dB. That will push peaks hard, so get part of it from the mix: turn down whatever peaks highest.` : `Raise the limiter’s input about ${near(by, 0.5)} dB.`);
        return look(`${near(r.lufs, 0.1)} LUFS, ${near(-by, 0.5)} dB over the goal.`, `Lower the limiter’s input about ${near(-by, 0.5)} dB.${goal === 'streaming' ? ' Spotify would turn it down to −14 anyway, so the extra squeeze buys nothing there.' : ''}`);
      }),
      step('peaks', 'Set the peak ceiling', 'Set the limiter’s ceiling to −1 dB with true peak on. Spotify suggests −2 dB if the song is louder than −14 LUFS, because encoding pushes peaks up.', () => (r.true_peak > -0.9
        ? look(`True peak is ${near(r.true_peak, 0.1)} dBTP.`, `Lower the limiter’s ceiling to ${near(ceiling)} dB.`)
        : r.true_peak > ceiling + 0.1 ? look(`True peak is ${near(r.true_peak, 0.1)} dBTP. That’s fine at −14 LUFS, but this is louder.`, 'Spotify suggests −2 dB for songs this loud. Many released records stay at −1, so it’s your call.')
          : good(`True peak is ${near(r.true_peak, 0.1)} dBTP.`))),
      step('listen', 'Listen somewhere else', 'Try headphones, a phone, and the car, all at low volume. Note what bothers you in more than one place, and fix only that.'),
      step('ends', 'Check the start and end', 'Leave a moment of silence before the first sound, and let the last one ring out fully before the fade ends. Listen for clicks.'),
      step('export', 'Export', 'Export a 24-bit WAV at the song’s own sample rate. Only add dither if you need a 16-bit copy, and only once. Then listen to the exported file from start to end.'),
    ],
  });
}
