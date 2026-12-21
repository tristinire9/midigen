// Turns what the plug-in measured on each track into mixing pointers. Where the numbers come
// from is in docs/mix.md. Tone is given as third-octave bands, each a share of the track in dB.

export const centre = (i) => 1000 * 2 ** ((i - 16) / 3);
export const hz = (f) => (f >= 950 ? `${+(f / 1000).toFixed(f < 9500 ? 1 : 0)} kHz` : `${Math.round(f / (f < 100 ? 5 : 10)) * (f < 100 ? 5 : 10)} Hz`);
export const near = (v, step = 1) => { const n = Math.round(v / step) * step; return `${+n.toFixed(1)}`.replace('-', '−'); };
const signed = (v, step) => (v > 0 ? '+' : '') + near(v, step);
const sum = (list) => 10 * Math.log10(list.reduce((s, x) => s + 10 ** (x / 10), 0) || 1e-12);
const mean = (list) => list.reduce((s, x) => s + x, 0) / list.length;

/** The bands whose centres lie between two frequencies */
export const between = (bands, lo, hi) => bands.filter((_, i) => centre(i) >= lo * 0.95 && centre(i) <= hi * 1.05);
// How strong a region is for its place: finished mixes fall about 2 dB an octave in these bands
const lift = (bands, lo, hi) => { const l = bands.map((b, i) => [b + (2 * (i - 16)) / 3, centre(i)]).filter(([, f]) => f >= lo * 0.95 && f <= hi * 1.05); return mean(l.map((x) => x[0])); };

/** What a track can be. `group` is whose level it shares, `low` is where it stops being useful. */
export const ROLES = {
  lead: { name: 'Lead vocal', group: 'vocals', low: 80, words: /\b(lead ?vo\w*|main ?vo\w*|vocals?|vox|voice|singer|rap|verse|chorus vo\w*|ld ?v\w*)\b/ },
  backing: { name: 'Backing vocals', group: 'vocals', low: 120, words: /\b(bg?v'?s?|bvs?|back\w* ?(vo\w*|sing\w*)|harmon(y|ies)|choir|doubles?|ad ?libs?|oohs?|aahs?)\b/ },
  kick: { name: 'Kick', group: 'drums', low: 30, words: /\b(kick|kik|bd|bass ?drum|kck)\b/ },
  snare: { name: 'Snare or clap', group: 'drums', low: 90, words: /\b(snare|snr|sd|claps?|rim\w*)\b/ },
  toms: { name: 'Toms', group: 'drums', low: 60, words: /\b(toms?|floor ?tom)\b/ },
  cymbals: { name: 'Hats and cymbals', group: 'drums', low: 200, words: /\b(hats?|hi-?hats?|hh|cymbals?|ride|crash|overheads?|oh|shakers?|tamb\w*)\b/ },
  drums: { name: 'Whole drum kit', group: 'drums', low: 30, words: /\b(drums?|kit|beat|perc\w*|loops?|breaks?|rooms?)\b/ },
  bass: { name: 'Bass', group: 'bass', low: 30, words: /\b(bass|sub|808s?|bs|moog)\b/ },
  acoustic: { name: 'Acoustic guitar', group: 'other', low: 80, words: /\b(ac\w* ?(gtr|guitars?)|ac(oustic)?|nylon|ukulele|uke|banjo|mandolin)\b/ },
  guitar: { name: 'Electric guitar', group: 'other', low: 80, words: /\b(gtrs?|guitars?|e?gtr|riff|strat|tele|amp|electric)\b/ },
  keys: { name: 'Piano or keys', group: 'other', low: 40, words: /\b(piano|pno|keys?|rhodes|wurl\w*|organ|clav\w*|ep|b3)\b/ },
  strings: { name: 'Strings, brass or winds', group: 'other', low: 60, words: /\b(strings?|str|violins?|violas?|cell(o|i)|orch\w*|brass|horns?|trumpets?|trombones?|sax\w*|flutes?|clarinets?|oboes?|winds?)\b/ },
  pad: { name: 'Pad', group: 'other', low: 120, words: /\b(pads?|atmos?\w*|ambien\w*|drones?|textures?)\b/ },
  synth: { name: 'Synth', group: 'other', low: 60, words: /\b(synths?|syn|lead|arps?|plucks?|stabs?|saw|seq\w*)\b/ },
  other: { name: 'Something else', group: 'other', low: 30, words: /(?!)/ },
};
export const mixRoles = () => JSON.stringify(Object.entries(ROLES).map(([id, r]) => ({ id, name: r.name })));

/** Goes by the track's name, then by its sound */
export function guessRole(name, r) {
  const words = ` ${name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[_\-.#\d]+/g, ' ')} `;
  // "Bass drum", "bass guitar", "synth bass" and "backing vocals" each hold another role's word
  if (/\b808/.test(name.toLowerCase())) return 'bass';
  if (/\bbass\b(?! ?drum)/.test(words)) return 'bass';
  for (const id of ['backing', 'kick', 'snare', 'toms', 'cymbals', 'acoustic', 'guitar', 'keys', 'pad', 'strings', 'drums', 'bass', 'lead', 'synth']) if (ROLES[id].words.test(words)) return id;
  if (!r) return 'other';
  const low = sum(between(r.bands, 25, 160));
  if (low > -1.5) return r.crest > 11 ? 'kick' : 'bass';
  if (sum(between(r.bands, 4000, 20000)) > -2) return 'cymbals';
  return 'other';
}

// Average loudness against the whole mix, and the spread between songs, in 62 mixed pop and
// rock songs (Ward and others, 2017)
export const BALANCE = {
  vocals: { name: 'Vocals', at: -3.6, spread: 1.3 },
  drums: { name: 'Drums', at: -6.5, spread: 2.5 },
  bass: { name: 'Bass', at: -8.1, spread: 3 },
  other: { name: 'Everything else', at: -5, spread: 1.9 },
};

// Loudness range that starts to sound uneven for each kind of part, and how to even it out
const EVEN = {
  lead: [8, 'Try 3:1, attack 10 ms, release 80 ms, and lower the threshold until loud words dip 3 to 6 dB. If one line still jumps out, turn that clip down first.'],
  backing: [7, 'Try 4:1, attack 5 ms, release 80 ms, for 4 to 6 dB of gain reduction. Backing parts can be held tighter than the lead.'],
  bass: [6, 'Try 4:1, attack 25 ms, release 100 ms, for 3 to 6 dB of gain reduction, so every note holds the bottom up.'],
  acoustic: [9, 'Try 3:1, attack 20 ms, release 100 ms, for 2 to 4 dB of gain reduction.'],
  guitar: [9, 'Try 3:1, attack 20 ms, release 100 ms, for 2 to 4 dB. Distorted guitar is already even, so check the arrangement first.'],
  keys: [11, 'Try 2:1, attack 25 ms, release 150 ms, for 2 to 3 dB of gain reduction.'],
};
const DRUM = new Set(['kick', 'snare', 'toms', 'drums']);

const eq = (text, how, weight) => ({ area: 'EQ', text, how, weight });

function tone(role, r) {
  const out = [];
  const { bands } = r;
  const low = ROLES[role].low;
  const under = sum(bands.filter((_, i) => centre(i) < low * 0.8));
  if (under > (low < 50 ? -12 : -20)) {
    out.push(eq(`There’s rumble under ${hz(low)} that this part doesn’t need.`, `Turn on Pro EQ’s low cut and raise it to about ${hz(low)}. Stop when you hear the part get thinner, then back off a little.`, under > -10 ? 6 : 4));
  }
  const body = !['kick', 'bass', 'toms', 'cymbals'].includes(role);
  if (body) {
    const mud = lift(bands, 200, 400) - lift(bands, 630, 2500);
    if (mud > 8) out.push(eq(`It’s heavy around 200 to 400 Hz, which makes a mix sound muddy.`, `Cut 2 to 4 dB with a wide bell (Q about 1) near ${hz(centre(loudest(bands, 200, 400)))}. Judge it with the other tracks playing.`, 4 + Math.min(2, (mud - 8) / 4)));
  }
  if (['lead', 'backing', 'guitar', 'synth', 'cymbals', 'acoustic', 'strings'].includes(role)) {
    const harsh = lift(bands, 2500, 4000) - (lift(bands, 1000, 1600) + lift(bands, 6300, 8000)) / 2;
    if (harsh > 7) out.push(eq('It pushes hard between 2.5 and 4 kHz, where ears tire fastest.', `Cut 2 to 3 dB near ${hz(centre(loudest(bands, 2500, 4000)))}, or use a dynamic band there so it only dips on harsh moments.`, 4.5));
  }
  if (role === 'lead' || role === 'backing') {
    const ess = lift(bands, 5000, 10000) - lift(bands, 1000, 4000);
    if (ess > 3) out.push(eq('The S sounds are strong.', `Add a de-esser near ${hz(centre(loudest(bands, 5000, 10000)))} and lower its threshold until it takes 3 to 5 dB off each S. Put it after the compressor.`, 5));
    if (role === 'lead' && lift(bands, 8000, 16000) - lift(bands, 1000, 4000) < -16) out.push(eq('It’s dull above 8 kHz.', 'Add 2 to 3 dB with a high shelf at 10 kHz. If the S sounds get sharp, de-ess after it.', 3));
  }
  // One narrow band standing over its neighbours
  if (!['bass', 'kick', 'toms', 'cymbals'].includes(role)) {
    const ring = bands.map((b, i) => (centre(i) > 240 && centre(i) < 8500 ? [b - mean([bands[i - 3], bands[i - 2], bands[i + 2], bands[i + 3]]), i] : [0, i])).sort((a, b) => b[0] - a[0])[0];
    if (ring[0] > 11) out.push(eq(`One spot near ${hz(centre(ring[1]))} stands well above the rest.`, 'If it rings or honks when you solo it, cut 3 to 5 dB there with a narrow bell (Q about 5). If it’s just the notes being played, leave it.', 3));
  }
  return out;
}
const loudest = (bands, lo, hi) => bands.map((b, i) => [centre(i) >= lo * 0.95 && centre(i) <= hi * 1.05 ? b : -999, i]).sort((a, b) => b[0] - a[0])[0][1];

function dynamics(role, r) {
  const out = [];
  const even = EVEN[role];
  if (even && r.range > even[0] && r.active >= 10) out.push({ area: 'Compression', text: `Its level wanders by ${near(r.range)} LU, so quiet moments may get lost.`, how: even[1], weight: 5 + Math.min(2, (r.range - even[0]) / 4) });
  if (DRUM.has(role)) {
    if (r.crest < 8) out.push({ area: 'Compression', text: `The hits only stand ${near(r.crest)} dB over the average, so the punch is getting flattened.`, how: 'Slow the compressor’s attack to 20 to 30 ms so each hit gets through, or raise the threshold. With no compressor on, try a transient shaper.', weight: 5 });
    else if (r.crest > 20) out.push({ area: 'Compression', text: `The hits jump ${near(r.crest)} dB over the average.`, how: 'Try 4:1, attack 10 ms, release 60 ms, for 3 to 5 dB of gain reduction, to bring out the body between hits.', weight: 3.5 });
  } else if (role !== 'cymbals' && role !== 'pad' && r.crest < 6 && r.range < 3 && r.active >= 10) {
    out.push({ area: 'Compression', text: `It’s already very even: peaks sit just ${near(r.crest)} dB over the average.`, how: 'It doesn’t need more compression. If it sounds lifeless, ease the threshold up.', weight: 2.5 });
  }
  if (r.spike > 6) out.push({ area: 'Peaks', text: `A few stray peaks go ${near(r.spike)} dB over the usual ones.`, how: 'Turn those moments down with clip gain, or catch them with a limiter taking 3 dB at most. Any compressor after that will work more smoothly.', weight: 3.5 });
  return out;
}

function level(role, r) {
  if (r.clips > 0 || r.peak >= 0) return [{ area: 'Peaks', text: `It goes past full scale (${signed(r.peak, 0.1)} dB).`, how: 'Turn down the clip or the output of the plug-in before this one, until peaks stay under −6 dB. Then bring the fader up to match.', weight: 9 }];
  if (r.peak < -30) return [{ area: 'Level', text: `The signal is very quiet before the fader (peaks at ${near(r.peak)} dB).`, how: 'Raise the clip gain until peaks reach about −12 dB, so compressors and amp models have something to work with.', weight: 4 }];
  return [];
}

function stereo(role, r, pan) {
  const out = [];
  if (r.correlation < -0.2) out.push({ area: 'Stereo', text: 'The left and right sides cancel each other, so it will fade or vanish on a mono speaker.', how: 'Flip the polarity of one side with Mixtool and listen in mono. If a widener is on, turn it down.', weight: 7 });
  if ((role === 'bass' || role === 'kick') && r.low_side > 0.15) out.push({ area: 'Stereo', text: 'Its lowest notes differ between left and right, which weakens them.', how: 'Make it mono below about 120 Hz, or take the chorus or widener off the low end.', weight: 5 });
  if (['bass', 'kick', 'lead'].includes(role) && pan != null && Math.abs(pan - 0.5) > 0.08) out.push({ area: 'Stereo', text: `It’s panned ${pan < 0.5 ? 'left' : 'right'}. This kind of part nearly always sits in the middle.`, how: 'Bring the pan back to centre, unless it’s off to the side on purpose.', weight: 4 });
  else if (Math.abs(r.lean) > 4 && ['bass', 'kick', 'lead', 'drums'].includes(role) && Math.abs(r.lean) < 59) out.push({ area: 'Stereo', text: `The ${r.lean > 0 ? 'right' : 'left'} side is ${near(Math.abs(r.lean))} dB louder.`, how: 'Even out the two sides, or make the track mono if it was one microphone.', weight: 3.5 });
  return out;
}

// Which of two tracks should make room. Lower gives way.
const FIRST = ['lead', 'kick', 'bass', 'snare', 'drums', 'backing', 'toms', 'guitar', 'keys', 'synth', 'acoustic', 'strings', 'cymbals', 'other', 'pad'];

/**
 * Reads { tracks: [{ id, name, role, chosen, kind, muted, fader, pan, report }], clashes: [{ a, b, from, to, share }] }.
 * A track with no role has it guessed. `kind` is 'track' or 'bus'; faders are in dB, or null if unknown.
 */
export function mixPointers(json) {
  const { tracks, clashes } = JSON.parse(json);
  for (const t of tracks) t.role = ROLES[t.role] ? t.role : guessRole(t.name, t.report);
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const loud = (t) => t.report.lufs + (t.fader ?? 0);

  // Buses hold tracks that are already counted
  const heard = tracks.filter((t) => t.report && !t.muted && t.kind === 'track');
  const whole = sum(heard.map(loud));
  const groups = Object.entries(BALANCE).map(([id, g]) => {
    const own = heard.filter((t) => ROLES[t.role].group === id);
    return { id, ...g, count: own.length, now: own.length ? sum(own.map(loud)) - whole : null };
  }).filter((g) => g.count);
  // Against a mix of only one or two kinds of part, these averages mean nothing
  const judged = groups.length >= 3;
  const faders = heard.every((t) => t.fader != null);

  const out = tracks.filter((t) => t.chosen).map((t) => {
    const role = ROLES[t.role];
    const r = t.report;
    const base = { id: t.id, name: t.name, role: t.role, roleName: role.name };
    if (!r) return { ...base, facts: [], points: [], waiting: true };
    const points = [...level(t.role, r), ...tone(t.role, r), ...dynamics(t.role, r), ...stereo(t.role, r, t.pan)];

    const g = judged && !t.muted && t.kind === 'track' && groups.find((x) => x.id === role.group);
    if (g) {
      const off = g.now - g.at;
      if (Math.abs(off) > g.spread * 1.5) {
        const move = Math.min(4, Math.max(1, Math.round(Math.abs(off) * 2) / 2));
        const them = g.count > 1 ? `${g.name === 'Everything else' ? 'The other instruments' : g.name} together sit` : 'It sits';
        points.push({
          area: 'Level', weight: 6 + Math.min(2, Math.abs(off) / 5),
          text: `${them} ${near(Math.abs(g.now))} LU ${g.now > 0 ? 'above' : 'below'} the whole mix. Finished pop and rock mixes average ${near(Math.abs(g.at))} below.`,
          how: `Try ${g.count > 1 ? 'all of them' : 'the fader'} ${off > 0 ? 'down' : 'up'} about ${near(move, 0.5)} dB, then listen quietly: ${g.id === 'vocals' ? 'you should still catch every word' : 'nothing should jump out or drop away'}.`,
        });
      }
    }
    const rank = (x) => FIRST.indexOf(x.role);
    const mine = clashes.filter((c) => c.a === t.id || c.b === t.id).map((c) => ({ ...c, with: byId.get(c.a === t.id ? c.b : c.a) }))
      .filter((c) => c.with && !c.with.muted && !t.muted).sort((a, b) => b.share - a.share).slice(0, 2);
    for (const c of mine) {
      const where = c.to / c.from < 1.3 ? `near ${hz(c.from)}` : `between ${hz(c.from)} and ${hz(c.to)}`;
      const middle = hz(Math.sqrt(c.from * c.to));
      const yields = rank(t) > rank(c.with) || (rank(t) === rank(c.with) && t.id > c.with.id);
      const pair = [t.role, c.with.role].sort().join();
      const how = pair === 'bass,kick'
        ? `Pick one to own the very bottom. Cut the other 2 to 4 dB at ${middle}, and add a compressor on the bass keyed from the kick so it dips 2 to 3 dB on each hit.`
        : yields ? `Cut this track 2 to 3 dB with a wide bell near ${middle}. Panning the two apart helps as well.` : `Leave this one alone and cut ${c.with.name} 2 to 3 dB near ${middle}.`;
      points.push({ area: 'EQ', text: `It competes with ${c.with.name} ${where}, ${near(c.share * 100, 5)}% of the time they play together.`, how, weight: yields || pair === 'bass,kick' ? 5.5 : 3 });
    }
    points.sort((a, b) => b.weight - a.weight);
    return {
      ...base, waiting: false, bands: r.bands,
      facts: [['Loudness', `${near(r.lufs, 0.1)} LUFS`], ['Peak', `${near(r.peak, 0.1)} dB`], ['Punch', `${near(r.crest)} dB`], ['Range', `${near(r.range)} LU`], ['Fader', t.fader == null ? 'unknown' : t.fader < -90 ? 'off' : `${signed(t.fader, 0.1)} dB`]],
      points: points.slice(0, 6).map(({ area, text, how }) => ({ area, text, how })),
    };
  });
  return JSON.stringify({
    tracks: out,
    balance: judged ? groups.map((g) => ({ name: g.name, now: g.now, at: g.at, spread: g.spread })) : [],
    note: judged ? (faders ? '' : 'Your faders can’t be read here, so levels are from before them.') : 'Level pointers appear once at least three kinds of part, such as vocals, drums and bass, have been heard.',
  });
}
