// Turns a song (chords, mood, groove, beat, parts, pedal) into notes and
// controller moves. Pure: the same song always gives the same music.
import { parseChord, detectKey, scaleOf, voice, near, mod12, parseProgression } from './theory.js';
import { PIANO, BAND, DRUMS, DRUM_FAMILY, gauss, wander, swell } from './feel.js';
import { shapePart } from './shape.js';
import { INSTRUMENTS, MOODS, GROOVES, BEATS, DRUM_NOTES, STARTERS, SHARED, PLAYING, HOWS, styleIn, stylesFor, playedIn } from './presets.js';
import { holdOver, shareOut, leadAll } from './voicing.js';

export const PPQ = 480;

export const barOf = (beat) => BEATS[beat].meter[0] * unitOf(beat);
/** One beat of the time signature, in quarter notes. */
export const unitOf = (beat) => 4 / BEATS[beat].meter[1];

export function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const EPS = 1e-6;

/** A part with its instrument's usual settings. */
export function newPart(inst, id, over = {}) {
  const I = INSTRUMENTS[inst];
  const style = over.style ?? I.style;
  return { id, inst, style, density: 1, octave: 0, level: 100, pedal: I.pedal && !DRY.includes(style), mute: false, ...over };
}

// A held pedal would undo short notes and smear quick runs, so the foot comes off for these
const DRY = ['short', 'fancy'];

export function starterSong(id) {
  const s = STARTERS[id];
  return {
    title: s.name, bpm: s.bpm, mood: s.mood, groove: s.groove, beat: s.beat,
    swing: Math.round(GROOVES[s.groove].swing8 * 100), human: 50, colour: false, key: 'auto', seed: 1, programs: true,
    chords: parseProgression(s.text, barOf(s.beat), unitOf(s.beat)).chords,
    pedal: { cc: 64, on: 127, off: 0, gap: 140, change: 'chord', out: 'cc', smooth: true },
    parts: s.parts.map((p, i) => newPart(p.inst, i + 1, p)),
  };
}

export function songKey(song) {
  if (song.key && song.key !== 'auto') {
    const [tonic, mode] = song.key.split(':');
    return { tonic: +tonic, mode };
  }
  return detectKey(song.chords.map((c) => ({ chord: parseChord(c.n), len: c.len })));
}

// Adds the mood's extra notes to a plain major or minor triad, staying in key
function colourChord(chord, wants, scale) {
  if (chord.rest || !['0,4,7', '0,3,7'].includes(chord.iv.join())) return chord;
  const add = [];
  for (const w of wants) {
    const hit = (w === 7 ? [10, 11] : [14]).find((v) => scale.includes(mod12(chord.root + v)));
    if (hit) add.push(hit);
  }
  return { ...chord, iv: [...chord.iv, ...add] };
}

/** Pattern hits inside [from, to), in quarter notes from the start of the song. */
function patternHits(pattern, from, to) {
  const out = [];
  for (let s = Math.ceil(from * 4 - EPS); s < to * 4 - EPS; s++) {
    const c = pattern[s % pattern.length];
    if (c !== 'x' && c !== 'X') continue;
    let d = 1;
    while (d < pattern.length && pattern[(s + d) % pattern.length] === '-') d++;
    out.push({ t: s / 4, d: d / 4, acc: c === 'X' ? 1.1 : 0.95 });
  }
  return out;
}

/** Even steps inside [from, to), counted afresh from every bar line so they never drift across the bar. */
function gridHits(step, from, to, bar) {
  const out = [];
  for (let b = Math.floor(from / bar + EPS); b * bar < to - EPS; b++) {
    for (let i = 0; i * step < bar - EPS; i++) {
      const t = b * bar + i * step;
      if (t > from - EPS && t < to - EPS) out.push({ t, d: Math.min(step, bar - i * step), acc: 1 });
    }
  }
  return out;
}

const isOn = (t, pulse) => Math.abs(t / pulse - Math.round(t / pulse)) < 0.01;

// A chord's beats, starting with the moment it arrives wherever that is
function beatsOf(c, pulse) {
  const at = [c.s];
  for (let k = Math.floor(c.s / pulse + EPS) + 1; k * pulse < c.e - EPS; k++) at.push(k * pulse);
  return at.map((t, i) => ({ t, d: (at[i + 1] ?? c.e) - t }));
}

// Splits one beat into even steps that stay on the bar's own grid
function split(h, step) {
  const at = [h.t];
  for (let k = Math.floor(h.t / step + EPS) + 1; k * step < h.t + h.d - EPS; k++) at.push(k * step);
  return at.map((t, i) => ({ t, d: (at[i + 1] ?? h.t + h.d) - t }));
}

// Scale notes that don't rub against the chord, and the chord's own
function passing(chord, scale) {
  const tones = chord.iv.map((v) => mod12(chord.root + v));
  return { tones, steps: [...scale.filter((s) => tones.includes(s) || !tones.some((t) => !scale.includes(t) && [1, 11].includes(mod12(t - s)))), ...tones] };
}

// Notes a bass can lean on under a chord. One a semitone below a note of the chord grinds against it,
// even octaves apart, so those are out: E under Dm9, which has an F, or B under Cmaj7.
function firm(chord, scale) {
  const tones = chord.iv.map((v) => mod12(chord.root + v));
  const near = (p, by) => tones.includes(mod12(p + by));
  const fits = (p) => p === mod12(chord.bass) || (!near(p, 1) && (tones.includes(p) || !near(p, -1)));
  return { tones: tones.filter(fits), steps: [...new Set([mod12(chord.bass), ...tones, ...scale])].filter(fits) };
}

/** Where the bar divides in two, on a beat: 2 and 2 in 4/4, 2 and 1 in 3/4. */
const halfOf = (bar, pulse) => Math.ceil(bar / pulse / 2 - EPS) * pulse;

/** Which step of its bar a hit is. */
const stepIn = (t, bar, step) => Math.round((((t % bar) + bar) % bar) / step);

// Beats like house and reggae leave out the one on purpose; the rest are built on it
const offbeat = (pattern) => !/x/i.test(pattern[0]);

// The busy version of a comping pattern keeps its accents. On-beat patterns get the eighths
// that have room around them; off-beat ones get an echo, so the beat itself stays empty.
function busier(pattern) {
  const hit = (s) => /x/i.test(pattern[(s + pattern.length) % pattern.length]);
  return [...pattern].map((ch, s) => {
    if (hit(s)) return ch;
    if (offbeat(pattern)) return hit(s - 1) ? 'x' : ch;
    return s % 2 === 0 && !hit(s - 1) && !hit(s + 1) ? 'x' : ch;
  }).join('');
}

// A chord that changes inside a bar is played as it changes, not at the pattern's next hit
function arrive(hits, c, pattern, bar) {
  const mid = !isOn(c.s, bar);
  if (!mid || offbeat(pattern) || !hits.length || hits[0].t < c.s + EPS) return hits;
  return [{ t: c.s, d: hits[0].t - c.s, acc: 1 }, ...hits];
}

// A chord pulled early or pushed late takes its first hit with it
function placed(hits, c, step) {
  if (!hits.length || Math.abs(c.s - c.s0) > EPS) {
    const rest = hits.filter((h) => Math.abs(h.t - c.s0) > EPS && h.t > c.s + EPS);
    const until = rest[0]?.t ?? c.e;
    return [{ t: c.s, d: Math.min(until - c.s, Math.max(step, hits[0]?.d ?? step)), acc: 1.05, i: 0 }, ...rest];
  }
  return hits;
}

const inSixteenths = (beat) => [beat.comp, beat.bass, ...Object.values(beat.kit)].some((p) => [...p].some((ch, s) => s % 2 && /x/i.test(ch)));

// A sketch's band brings its beat along, if that's in the song's time signature
function lookOf(style, song) {
  const S = STARTERS[style];
  if (!S) return null;
  const beatId = BEATS[S.beat].meter.join() === BEATS[song.beat].meter.join() ? S.beat : song.beat;
  return { style, beatId, beat: BEATS[beatId], sixteenths: inSixteenths(BEATS[beatId]) };
}

/** The part as it plays on a chord: its style, and how busy it is. */
export function playsOn(part, chord) {
  const own = chord.parts?.[part.id]?.plays;
  if (stylesFor(part.inst).includes(own)) return { ...part, style: own };
  if (PLAYING[chord.style]) return { ...part, style: styleIn(chord.style, part.inst) };
  return STARTERS[chord.style] ? playedIn(chord.style, part) : part;
}

/**
 * What a part plays on a chord, and how. The chord's word to this one part comes first, then its word
 * to everyone, then what the part usually plays. What and how are looked up apart, so neither changes the other.
 */
function askedOf(part, chord) {
  const I = INSTRUMENTS[part.inst];
  const how = HOWS[chord.parts?.[part.id]?.how] ?? HOWS[chord.how] ?? null;
  let plays = playsOn(part, chord);
  // Cinematic comes to different notes when it's short: driving ones, not held
  if (plays.style === 'cinematic') plays = { ...plays, style: how?.short ? 'drive' : I.bass ? 'roots' : I.long ? 'hold' : 'arpUpDown' };
  return { part: plays, how, dry: !!how?.short || (plays.style !== part.style && DRY.includes(plays.style)) };
}

/** Makes every part of the song. Everything in the result is in ticks. */
export function generate(song) {
  const mood = MOODS[song.mood];
  const groove = GROOVES[song.groove];
  const beat = BEATS[song.beat];
  const bar = barOf(song.beat);
  const key = songKey(song);
  const scale = scaleOf(key);
  const pulse = beat.meter[1] === 8 ? 1.5 : 1; // the beat you'd tap your foot to
  const total = song.chords.reduce((n, c) => n + c.len, 0);
  const length = Math.round(total * PPQ);
  const sixteenths = inSixteenths(beat);
  const ms = (n) => (n * song.bpm * PPQ) / 60000;

  // Swing: stretches the first half of each pair and squeezes the second
  const swing8 = beat.meter[1] === 8 ? 0.5 : (song.swing ?? groove.swing8 * 100) / 100;
  const bend = (t, size, at) => {
    const n = Math.floor(t / size + EPS);
    const p = Math.max(0, t / size - n);
    return (n + (p < 0.5 ? p * 2 * at : at + (p - 0.5) * 2 * (1 - at))) * size;
  };
  const warp = (t) => bend(bend(t, 0.5, groove.swing16), 1, swing8);
  const tick = (t) => clamp(Math.round(warp(t) * PPQ), 0, length);

  let at = 0;
  const chords = song.chords.map((c) => {
    const parsed = parseChord(c.n) ?? { rest: true, iv: [] };
    const look = lookOf(c.style, song);
    const out = { n: c.n, s0: at, e0: at + c.len, len: c.len, nudge: c.nudge || 0, look, asks: { style: c.style, how: c.how, parts: c.parts }, chord: song.colour ? colourChord(parsed, mood.colour, scale) : parsed };
    at += c.len;
    return out;
  });
  chords.forEach((c, i) => {
    const room = Math.min(c.len, chords[i - 1]?.len ?? 0) / 2;
    c.s = i ? c.s0 + clamp(c.nudge, -room, c.len / 2) : 0;
  });
  chords.forEach((c, i) => {
    c.e = chords[i + 1]?.s ?? total;
    c.tick = tick(c.s);
    c.end = tick(c.e);
  });
  // Stretches in one style, for the drums, which play across the chords
  const stretches = [];
  for (const { s0, e0, look } of chords) {
    const last = stretches.at(-1);
    if (last && last.look?.style === look?.style) last.to = e0;
    else stretches.push({ from: s0, to: e0, look, beat: look?.beat ?? beat, beatId: look?.beatId ?? song.beat });
  }
  const stretchAt = (t) => stretches.find((x) => t < x.to - EPS) ?? stretches.at(-1);
  const secs = (t) => (t * 60) / song.bpm;
  // Shared by every part, so the band speeds up, drags, swells and calms down together
  const drift = swell(rng(song.seed * 53 + 7), BAND.driftLag, pulse, total);
  const loud = swell(rng(song.seed * 97 + 3), PIANO.swellLag, 2, secs(total));
  const human = song.human / 50; // 1 is as loose as the players measured
  // Building tension grows over four bars at a time, or what's left, and lets go on the next downbeat
  const climb = bar * 4;
  const climbs = Math.max(1, Math.round(total / climb));
  const rise = (t) => {
    const k = Math.min(climbs - 1, Math.floor(t / climb + EPS));
    return clamp((t - k * climb) / ((k === climbs - 1 ? total : (k + 1) * climb) - k * climb), 0, 1);
  };
  // Two players showing off at once is a mess, so those with the same style take a bar each
  const asked = new Map(song.parts.map((p) => [p.id, chords.map((c) => askedOf(p, c.asks))]));
  chords.forEach((c, i) => { c.i = i; });
  const chordAt = (t) => {
    let [lo, hi] = [0, chords.length - 1];
    while (lo < hi) { const k = (lo + hi + 1) >> 1; if (chords[k].s0 <= t + EPS) lo = k; else hi = k - 1; }
    return chords[lo];
  };
  const ask = (part, c) => asked.get(part.id)[c.i];
  const myTurn = (part, t) => {
    const c = chordAt(t);
    const all = song.parts.filter((p) => ask(p, c).part.style === part.style && !INSTRUMENTS[p.inst].bass && !INSTRUMENTS[p.inst].drums && (!p.mute || p.id === part.id));
    return all[Math.floor(t / bar + EPS) % all.length]?.id === part.id;
  };
  const quickest = 15000 / song.bpm < 85 ? 0.5 : 0.25; // sixteenths, while hands can keep up
  const ctx = { rise, myTurn, ask, chordAt, quickest, human, drift, loud: (t) => loud(secs(t)), song, mood, groove, beat, bar, scale, pulse, sixteenths, total, length, ms, tick, chords, warp, stretches, stretchAt };
  ctx.shares = share(ctx);
  // What each chord has in it so far, for the next part to fit around
  ctx.sounding = chords.map((c, i) => song.parts.filter((p) => !p.mute).map((p) => ctx.shares[i].get(p.id)).filter((n) => n !== undefined));
  const parts = song.parts.map((p) => makePart(p, ctx));
  // Drums live on channel 10; everyone else gets the next free channel
  let ch = 0;
  for (const p of parts) {
    if (p.drums) { p.channel = 10; continue; }
    ch = (ch % 16) + 1;
    if (ch === 10) ch = 11;
    p.channel = ch;
  }
  return { song, parts, chords, key, length, bar: bar * PPQ, meter: beat.meter };
}

/** Louder and softer, in decibels, as a part was asked to be. Chords in a row asked the same make one arc. */
function forceOf(part, { chords, ask, tick }) {
  const runs = [];
  for (const c of chords) {
    const { how } = ask(part, c);
    if (runs.length && runs.at(-1).how === how) runs.at(-1).to = tick(c.e);
    else runs.push({ how, from: tick(c.s), to: tick(c.e) });
  }
  if (!runs.some((x) => x.how)) return null;
  return (t) => {
    const { how, from, to } = runs.find((x) => t < x.to) ?? runs.at(-1);
    if (!how) return 0;
    const [a, b, c] = how.arc ?? [0, 0, 0];
    const x = clamp((t - from) / (to - from), 0, 1) * 2;
    const ease = (y) => (1 - Math.cos(y * Math.PI)) / 2;
    return (how.db ?? 0) + (x < 1 ? a + (b - a) * ease(x) : b + (c - b) * ease(x - 1));
  };
}

/**
 * Players with one note each make up the chords between them, so no two parts are written without
 * the other. A muted one keeps its note: muting is for listening, and shouldn't change the rest.
 * Returns, for each chord, each part's pitch by its id.
 */
function share({ song, chords, mood, ask }) {
  const bassed = song.parts.some((p) => INSTRUMENTS[p.inst].bass);
  const seen = new Map();
  const rows = [];
  const out = chords.map(() => new Map());
  chords.forEach((c, i) => {
    if (c.chord.rest) return;
    const players = song.parts.filter((p) => INSTRUMENTS[p.inst].one && !INSTRUMENTS[p.inst].bass && SHARED.includes(ask(p, c).part.style)).map((p) => {
      const I = INSTRUMENTS[p.inst];
      return { id: p.id, center: clamp(I.center + p.octave * 12 + mood.shift * 0.4, I.lo + 5, I.hi - 5), lo: I.lo, hi: I.hi };
    }).sort((a, b) => a.center - b.center);
    if (!players.length) return;
    const same = `${c.n} ${players.map((p) => p.id)}`;
    if (!seen.has(same)) seen.set(same, shareOut(c.chord, players, bassed));
    rows.push({ i, players, all: seen.get(same) });
  });
  if (rows.length) leadAll(rows.map((r) => r.all), (k) => chords[rows[k].i].chord.bass).forEach((v, k) => rows[k].players.forEach((p, j) => out[rows[k].i].set(p.id, v[j])));
  return out;
}

/**
 * Fits a part's chord around what other parts already hold. A note a semitone from one of theirs, there or
 * an octave up, is left to whoever else has it, or moved an octave if nobody does.
 */
function makeRoom(notes, others, chord, part, { song }) {
  if (!others.length) return notes;
  const bassed = song.parts.some((p) => INSTRUMENTS[p.inst].bass && !p.mute && p.id !== part.id);
  const rubs = (n) => others.some((m) => [1, 13].includes(Math.abs(n - m)));
  const { lo, hi } = INSTRUMENTS[part.inst];
  const shift = part.octave * 12;
  const out = [...notes];
  for (const n of notes) {
    if (!rubs(n)) continue;
    const at = out.indexOf(n);
    const covered = others.some((m) => mod12(m - n) === 0) || (bassed && mod12(n) === mod12(chord.bass));
    const moved = [n - 12, n + 12].find((q) => q >= lo + shift && q <= hi + shift && !rubs(q) && !out.some((m) => Math.abs(m - q) < 2));
    if (covered && out.length > 2) out.splice(at, 1);
    else if (moved !== undefined) out[at] = moved;
  }
  return out.sort((a, b) => a - b);
}

function makePart(part, ctx) {
  const { song, groove, ms, tick, chords, length, pulse, bar, ask, chordAt, mood } = ctx;
  const I = INSTRUMENTS[part.inst];
  const rand = rng(song.seed * 7919 + part.id * 104729);
  const { human } = ctx;
  const raw = [];
  // delay is in ms; lean is extra loudness for this note within its chord;
  // even marks a note in a flowing run, where players shape the line and hardly mark the beat
  const emit = (c, t, d, p, v = 1, delay = 0, lean = 0, even = false) => raw.push({ c, t, d, p, v, delay, lean, even });

  if (I.drums) drums(part, ctx, emit, rand, raw);
  else {
    let prev = null;
    const line = { last: null };
    const held = []; // chords to hold on through where they share notes
    chords.forEach((c, i) => {
      if (c.chord.rest || c.e - c.s < EPS) return;
      const shift = part.octave * 12;
      const { part: how, how: manner } = ask(part, c);
      const holds = I.long && !manner?.short && how.density < 2 && how.style === (I.bass ? 'roots' : 'hold');
      const hold = (notes) => held.push({ from: c.s, to: c.e, notes, c, density: how.density });
      const here = c.look ? { ...ctx, ...c.look } : ctx;
      if (I.bass && holds) return hold([bassRoot(c, I, shift)]);
      if (I.bass) return bassLine(how, c, chords[i + 1] ?? chords[0], I, shift, here, emit, rand);
      if (how.style === 'melody') return melody(how, c, I, shift, here, emit, line);
      const mine = ctx.shares[i].get(part.id);
      if (mine !== undefined) return holds ? hold([mine]) : chordPart(how, c, [mine], I, shift, here, emit, rand, line);
      const lift = Math.round(mood.shift * 0.7);
      const notes = voice(c.chord, prev, {
        size: I.one ? 3 : I.size, center: I.center + lift, lo: I.lo + Math.min(0, lift), hi: I.hi, open: mood.open && !I.one && c.chord.iv.length > 2, rootless: false,
      });
      prev = notes; // the hand leads on from the whole chord, whatever it leaves to others
      const kept = makeRoom(notes.map((n) => n + shift), ctx.sounding[i], c.chord, part, ctx).map((n) => n - shift);
      if (!part.mute) ctx.sounding[i].push(...kept.map((n) => n + shift));
      if (holds) return hold(kept.map((n) => n + shift));
      chordPart(how, c, kept.map((n) => n + shift), I, shift, here, emit, rand, line);
    });
    sustain(held, I, ctx, emit, rand, raw);
  }

  // Groove, dynamics and human looseness. Notes struck together move together, and
  // each moment leans on the one before instead of jumping about at random.
  const times = [...new Set(raw.map((n) => Math.round(n.t * 96)))].sort((x, y) => x - y);
  const early = wander(rand, I.drums ? BAND.drumLag : PIANO.noteLag);
  const touch = wander(rand, PIANO.touchLag);
  const own = I.drums ? BAND.drumMs : PIANO.noteMs;
  const loose = new Map(times.map((k) => [k, { ms: clamp(early(), -2.2, 2.2) * own * human, v: touch() * PIANO.touch * human }]));
  // The band can breathe around the beat, but not wander off it, least of all when notes come fast
  const reach = Math.min(16 * human, (60000 / song.bpm / 4) * 0.15);
  const tether = (x) => (reach ? reach * Math.tanh(x / reach) : 0);
  const mid = raw.reduce((n, x) => n + x.p, 0) / raw.length;
  const force = forceOf(part, ctx);
  // Where the next note starts, for playing that joins every one up
  const starts = [...new Set(raw.map((n) => n.t))].sort((x, y) => x - y);
  const following = new Map(starts.map((t, i) => [t, starts.slice(i + 1, i + 4).find((x) => x > t + 0.05)]));
  let notes = [];
  for (const n of raw) {
    const L = loose.get(Math.round(n.t * 96));
    const { how } = ask(part, n.c ?? chordAt(n.t));
    const range = mood.range * (how?.range ?? 1);
    const inBar = n.t % bar;
    const onPulse = Math.abs(n.t / pulse - Math.round(n.t / pulse)) < 0.01;
    const on8 = Math.abs(n.t * 2 - Math.round(n.t * 2)) < 0.01;
    // Measured drum loudness already knows the bar; everyone else gets it here
    const metric = n.set ? 1 : inBar < 0.01 ? 1.06 : onPulse ? 1 : on8 ? (1 + groove.ghost) / 2 : groove.ghost;
    const beatWeight = n.even ? 1 + (metric - 1) * 0.3 : metric;
    const phrase = Math.sin(((n.t % (bar * 4)) / (bar * 4)) * Math.PI) * 5 - 2 + ctx.loud(n.t) * 5 * human * mood.range;
    const accent = 1 + (n.v * beatWeight - 1) * range;
    const line = I.drums ? 0 : clamp((n.p - mid) * PIANO.perSemitone, -6, 6);
    const late = I.drums && n.p === DRUM_NOTES.kick ? 0 : groove.late + (onPulse ? 0 : groove.off);
    const lean = ctx.drift(n.t) * BAND.driftMs * human;
    // The beat is what the ear holds on to, so it strays less than what's between
    const stray = onPulse && !I.drums ? clamp(L.ms, -10 * human, 10 * human) : L.ms;
    const t = clamp(tick(n.t) + Math.round(ms(late + tether(lean + stray) + n.delay)), 0, length - 1);
    // Fingers come up by the chord change, so nothing old is caught by the next pedal press
    const stop = n.c ? n.until ?? n.c.end : length;
    let end = n.c ? Math.min(tick(n.t + n.d), stop) : Math.min(t + ms(60), length);
    if (n.c && how?.short) end = Math.min(end, t + Math.max(ms(70), Math.min((end - t) * how.short, ms(how.most))));
    if (n.c && how?.smooth) end = Math.max(end, Math.min(stop, tick(following.get(n.t) ?? n.c.e)));
    const base = n.set ? n.set + (I.vel - 88) + mood.vel * 0.7 + (n.v - 1) * 20 : (I.vel + mood.vel) * accent;
    const v = clamp(Math.round((base + phrase + L.v + line + n.lean + (force ? force(t) * 3 : 0)) * (part.level / 100)), 1, 127);
    let p = Math.round(n.p);
    // Nobody can play below or above their instrument
    if (I.one) { while (p < I.lo) p += 12; while (p > I.hi) p -= 12; }
    if (p < 0 || p > 127) continue;
    notes.push({ t, d: Math.max(Math.round(end) - t, 0), p, v, limit: stop });
  }
  const pedalled = part.pedal && !I.drums;
  const moves = pedalled ? pedal(ctx, (c) => ask(part, c).dry) : [];
  if (pedalled) {
    // Hands hold a new chord down until the foot is back to catch it
    for (let i = 1; i < moves.length; i++) {
      if (!moves[i].down) continue;
      for (const n of notes) if (n.t < moves[i].t && n.t > moves[i - 1].t - ms(80)) n.d = Math.max(n.d, Math.min(n.limit, moves[i].t + Math.round(ms(25))) - n.t);
    }
  }
  notes = tidy(notes.filter((n) => n.d >= 12).map(({ limit, ...n }) => n), length);

  if (I.one) for (let i = 0; i + 1 < notes.length; i++) notes[i].d = Math.max(10, Math.min(notes[i].d, notes[i + 1].t - notes[i].t));

  const { out } = song.pedal;
  // Held sounds get their player's swells, joins and breaths; strums are already played in
  const fades = song.fades ?? { cc: 11, amount: 1 };
  let curve = [];
  if (I.fade && fades.amount) {
    const made = shapePart(notes, { inst: part.inst, amount: fades.amount, ppq: PPQ, length, msPerTick: () => 1 / ms(1), ties: true, force });
    notes = tidy(made.notes, length);
    curve = made.curve;
  }
  return {
    id: part.id, inst: part.inst, name: I.name, gm: I.gm, sound: I.sound, drums: !!I.drums, mute: part.mute,
    notes: pedalled && out === 'notes' ? tidy(ringOn(notes, moves, length), length) : notes,
    // What you hear: the pedal played out as note lengths
    heard: pedalled ? tidy(ringOn(notes, moves, length), length) : notes,
    pedal: moves,
    cc: [...(pedalled && out === 'cc' ? footwork(moves, ctx) : []), ...curve.map((e) => ({ t: e.t, cc: fades.cc, v: e.v }))],
    curve,
  };
}

// Chords on a sound that doesn't die away. Only the notes that change are played.
function sustain(held, I, { song, bar, human, tick }, emit, rand, raw) {
  const kept = holdOver(held, {
    most: I.long * (held.some((s) => s.density) ? 1 : 1.5), secs: (from, to) => ((to - from) * 60) / song.bpm, bar,
  });
  let down = [];
  for (const n of kept) {
    const { c, notes } = held[n.i];
    down = down.filter((o) => o.to > n.from + EPS);
    const over = down.filter((o) => o.from < n.from - EPS).length;
    down.push(n);
    const top = notes.length > 1 && n.p === Math.max(...notes);
    // One that joins others already sounding comes in under them
    emit(c, n.from, n.to - n.from, n.p, 1 - 0.1 * (over / notes.length), clamp(gauss(rand) * 7, -14, 14) * human, (top ? PIANO.topLoud / 2 : 0) + gauss(rand) * 3 * human);
    raw.at(-1).until = tick(n.to);
  }
}

// One pitch can't sound twice at once: the earlier note stops where the next begins
export function tidy(notes, length) {
  const last = new Map();
  const out = [];
  for (const n of [...notes].sort((a, b) => a.t - b.t || b.d - a.d)) {
    const before = last.get(n.p);
    if (before && before.t + before.d > n.t) {
      if (n.t - before.t < 12) { before.v = Math.max(before.v, n.v); before.d = Math.max(before.d, n.t + n.d - before.t); continue; }
      before.d = n.t - before.t;
    }
    const m = { ...n, d: Math.min(n.d, length - n.t) };
    last.set(n.p, m);
    out.push(m);
  }
  return out;
}

/**
 * Pedal moves: up just after each new chord lands, so the old one is still
 * ringing as the new one starts, then down again once it's clear.
 */
function pedal({ song, chords, length, ms, tick, bar, pulse, human, groove, drift }, dry) {
  // The foot follows the hands: behind the beat when they are
  const foot = (t) => (t > 0 && t < length ? clamp(t + Math.round(ms(groove.late + drift(t / PPQ) * BAND.driftMs * human)), 1, length - 1) : t);
  const rand = rng(song.seed * 17 + 5); // one foot: the same for every part
  const marks = new Map(); // tick -> is there a chord to catch
  for (const c of chords) {
    const catches = !c.chord.rest && !dry(c); // the foot stays off where notes are short
    marks.set(foot(c.tick), catches);
    const step = song.pedal.change === 'bar' ? bar : song.pedal.change === 'half' ? halfOf(bar, pulse) : 0;
    if (step && catches) {
      for (const h of gridHits(step, c.s, c.e, bar)) if (h.t > c.s + 0.25) marks.set(foot(tick(h.t)), true);
    }
  }
  const at = [...marks].sort((a, b) => a[0] - b[0]);
  const out = [];
  let down = false;
  at.forEach(([t, catches], i) => {
    const room = ((at[i + 1]?.[0] ?? length) - t) / 2; // quick changes need quick feet
    const gap = Math.max(1, Math.min(room, ms(song.pedal.gap * (1 + clamp(gauss(rand), -1.5, 1.5) * 0.25 * Math.min(1, human)))));
    const wait = Math.min(1, human) * clamp(PIANO.pedalLift + gauss(rand) * PIANO.pedalSpread, -20, 70);
    if (down) out.push({ t: Math.max(out.at(-1).t + 1, t + Math.round(Math.min(ms(wait), gap * 0.6))), down: false });
    down = false;
    const press = i === 0 && t === 0 ? 0 : Math.max((out.at(-1)?.t ?? 0) + 1, t + Math.round(gap));
    if (catches && press < (at[i + 1]?.[0] ?? length)) { out.push({ t: press, down: true }); down = true; }
  });
  if (down) out.push({ t: length, down: false });
  return out;
}

// The controller messages for those moves. A real pedal travels, so instruments that
// read half-pedalling hear it pass through; a plain on/off pedal switches midway.
export function footwork(moves, { song, ms, length }) {
  const { cc, on, off, smooth } = song.pedal;
  const out = [];
  moves.forEach((m, i) => {
    const [from, to] = m.down ? [off, on] : [on, off];
    const room = Math.min(m.t - (moves[i - 1]?.t ?? 0), (moves[i + 1]?.t ?? Infinity) - m.t) / 2;
    const travel = smooth && m.t > 0 && m.t < length ? Math.min(ms(20), room) : 0;
    if (travel < 4) return out.push({ t: m.t, cc, v: to });
    for (const [at, share] of [[-1, 0.2], [-0.4, 0.42], [0, 0.6], [0.5, 0.85], [1, 1]]) {
      const v = Math.round(from + (to - from) * share);
      const t = Math.round(m.t + at * travel);
      if (v !== out.at(-1)?.v) out.push({ t, cc, v });
    }
  });
  return out;
}

// Holds each note for as long as the pedal would have held it
export function ringOn(notes, moves, length) {
  return notes.map((n) => {
    const end = n.t + n.d;
    let down = false;
    for (const m of moves) {
      if (m.t > end || (m.t === end && !m.down)) {
        return down ? { ...n, d: Math.max(n.d, m.t - n.t) } : n;
      }
      down = m.down;
    }
    return down ? { ...n, d: length - n.t } : n;
  });
}

const rate = (density, pulse) => [pulse, 0.5, 0.25][density]; // sparse, medium, busy

function chordPart(part, c, notes, I, shift, ctx, emit, rand, line) {
  const { mood, beat, pulse, bar, human } = ctx;
  const { style, density } = part;
  const span = c.e - c.s;
  // A bass note under a rolled chord starts the roll
  const before = new Map();
  const roots = [];
  const under = (t, d, p, v) => roots.push([t, d, p, v]);
  // Fingers never land quite together: the top note leads and sings, the rest sit under it
  const roll = (list, t, d, v = 1, spread = mood.roll) => {
    // Rolled now and then, not every time. A roll leads up to the beat, so the top note, which
    // carries the tune, lands on it. Starting there instead would leave the tune behind.
    const across = rand() < 0.3 ? Math.min(60, spread * (list.length - 1)) : 0;
    if (across) before.set(t, across);
    list.forEach((p, i) => {
      const top = i === list.length - 1 && i > 0;
      const finger = top ? clamp(gauss(rand) * PIANO.chordMs * 0.4 - PIANO.topEarly, -16, 0) * human : gauss(rand) * PIANO.chordMs * human;
      const weight = (top ? PIANO.topLoud : i ? 0 : PIANO.bassLoud) + gauss(rand) * 5 * human;
      emit(c, t, d, p, v, (list.length > 1 ? i / (list.length - 1) - 1 : 0) * across + clamp(finger, -22 * human, 22 * human), weight);
    });
  };
  // How long a key stays down before the next one: sometimes short of it, sometimes past it
  const held = (d) => d * clamp(PIANO.hold * (0.45 + mood.legato * 0.6) + gauss(rand) * PIANO.holdSpread * 0.7 * human, 0.3, 1.4);
  // On weak beats a player often touches only part of the chord
  const some = (h, list) => (weak(h) && list.length > 2 && rand() < 0.4 * Math.min(1, human) ? list.slice(1) : list);
  const strum = (list, t, d, v) => {
    const gap = Math.max(7, mood.roll * 0.7) * (1 + gauss(rand) * 0.2 * human); // no two strokes at one speed
    // The pick is on its way before the beat, so the top string lands on it either way
    const start = list.at(-1) > list[0] ? -gap * (list.length - 1) : 0;
    list.forEach((p, i) => emit(c, t, d, p, v, start + i * gap + gauss(rand) * 1.5 * human, gauss(rand) * 4 * human - i));
  };
  const weak = (h) => !isOn(h.t, pulse);
  const drop = (h) => weak(h) && rand() < mood.skip;
  const leftAt = (I.left ?? 45) + shift;
  const root = near(c.chord.bass, leftAt, 24);
  const fifth = near(c.chord.root + (c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0), root + 6, 24);
  const upper = notes.filter((n) => n > root + 2);

  const half = halfOf(bar, pulse);
  const grid = (step) => placed(gridHits(step, c.s, c.e, bar), c, step);

  if (FINGERS[style]) FINGERS[style]({ part, c, notes, I, shift, ctx, emit, under, rand, line, roll, held, root, fifth, upper, half });
  else if (style === 'hold') {
    const hits = density ? grid(density === 1 ? bar : half) : [{ t: c.s, d: span, acc: 1 }];
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) roll(notes, h.t, Math.min(h.d, c.e - h.t), h.acc);
    if (c.chord.bass !== c.chord.root && I.left) under(c.s, span, root);
  } else if (style === 'pulse') {
    const step = density === 2 ? pulse / (pulse === 1.5 ? 3 : 2) : density === 1 ? pulse : Math.min(bar, pulse * 2);
    for (const h of grid(step)) roll(notes, h.t, h.d * mood.legato, h.acc, mood.roll / 2);
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  } else if (style === 'short') {
    // Off the string: about half of each step sounds, and never long enough to swell
    for (const h of grid(rate(density, pulse))) if (!drop(h)) roll(notes, h.t, Math.min(h.d * 0.55, (0.3 * ctx.song.bpm) / 60), h.acc, 0);
  } else if (style === 'drive') {
    for (const h of driving(grid, density, ctx)) roll(notes.slice(-3), h.t, h.d, h.acc, 0);
    if (I.left) for (const h of grid(bar)) under(h.t, pulse, root, 1.1);
  } else if (style === 'comp' || style === 'strum') {
    const swap = density === 2 ? busier(beat.comp) : beat.comp;
    let hits = patternHits(swap, c.s, c.e);
    if (density === 0) hits = hits.filter((h, i) => i % 2 === 0);
    hits = vary(arrive(hits.filter((h) => !drop(h)), c, swap, bar), c, ctx, rand);
    hits = placed(hits, c, 0.5);
    hits.forEach((h) => {
      const d = Math.min(h.d * (style === 'strum' ? 1 : mood.legato), c.e - h.t);
      if (style === 'strum') {
        const up = Math.round(h.t * 4) % 4 === 2; // off-beats are upstrokes
        strum(up ? [...notes].reverse().slice(0, 4) : notes, h.t, d, up ? h.acc * 0.88 : h.acc);
      } else roll(some(h, notes), h.t, d, h.acc, mood.roll / 3);
    });
    if (I.left && style === 'comp') under(c.s, Math.min(span, bar) * 0.9, root, 0.95);
  } else if (style === 'ballad') {
    // Left hand: root, then fifth halfway (on three in 3/4). Right hand: chord on the pulse, broken between
    grid(half).forEach((h, i) => under(h.t, Math.min(h.d, c.e - h.t), i % 2 ? fifth : root, i % 2 ? 0.85 : 1));
    const seq = upper.length ? upper : notes;
    grid(rate(density, pulse)).forEach((h, i) => {
      const beatNo = Math.round(((h.t % bar) / pulse) * 100) / 100;
      if (i === 0) roll(seq, h.t, Math.min(pulse, c.e - h.t), 0.95);
      else if (Number.isInteger(beatNo) && beatNo % 2 === 0) roll(seq.slice(-2), h.t, Math.min(pulse, c.e - h.t), 0.92);
      else if (!drop(h)) emit(c, h.t, Math.min(held(h.d * 1.5), c.e - h.t), seq[(i * 2 + (i >> 2)) % seq.length], 0.86, 0, 0, true);
    });
  } else if (style === 'stride') {
    const step = density === 2 ? 0.5 : pulse;
    grid(step).forEach((h, i) => {
      const n = stepIn(h.t, bar, step);
      const low = i === 0 || n === 0 || (bar === 4 && n % 2 === 0);
      if (low) under(h.t, h.d, i === 0 || n === 0 ? root - (root > 40 ? 12 : 0) : fifth - 12 < 31 ? fifth : fifth - 12, 1.05);
      else if (density || n === 1) roll(upper.length ? upper : notes, h.t, h.d * mood.legato, 0.88, mood.roll / 2);
    });
  } else {
    // Arpeggios: the chord spread over about an octave and a half
    const step = rate(density, pulse);
    const tones = [...notes, ...notes.map((n) => n + 12)].filter((n) => n <= I.hi + shift + 4).slice(0, notes.length + 2);
    const down = tones.slice(1, -1).reverse();
    const [low, high, inner] = [notes[0], notes.at(-1), notes[1] ?? notes[0]];
    // Alberti figures come in fours; three to a beat or a bar needs its own shape
    const perBeat = Math.round(pulse / step);
    const figure = perBeat === 3 ? [low, inner, high] : perBeat % 3 && Math.round(bar / step) % 4 === 0 ? [low, high, inner, high] : [low, high, inner, high, inner, high];
    const run = { arpUp: tones, arpUpDown: [...tones, ...down], alberti: figure }[style];
    let last = -1;
    let from = 0;
    grid(step).forEach((h, i) => {
      if (i && isOn(h.t, bar)) from = i; // the shape starts again with the bar
      if (i && drop(h)) return;
      let p = run?.[(i - from) % run.length];
      if (!run) {
        const pool = tones.filter((n) => n !== last);
        p = i === 0 ? tones[0] : pool[Math.floor(rand() * pool.length)] ?? tones[0];
      }
      last = p;
      emit(c, h.t, Math.min(held(h.d), c.e - h.t), p, weak(h) ? 0.95 : 1.02, 0, 0, true);
    });
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  }
  for (const [t, d, p, v] of roots) emit(c, t, d, p, v, -(before.get(t) ?? 0));
}

// Repeated notes that push a scene along. In four, accents in threes pull against the beat.
function driving(grid, density, { bar, pulse, quickest }) {
  const step = [pulse, 0.5, quickest][density];
  return grid(step).map((h) => {
    const n = stepIn(h.t, bar, 0.5);
    const strong = bar === 4 && density ? [0, 3, 6].includes(n) && isOn(h.t, 0.5) : isOn(h.t, pulse);
    return { ...h, acc: strong ? 1.12 : 0.86 };
  });
}

// Finger work. A beat at a time, so every figure starts on a beat whatever the time signature.
const FINGERS = {
  // One soft touch of the chord, then single notes and pairs with room around them
  light({ part, c, notes, I, ctx, emit, under, rand, roll, held, root, fifth, half }) {
    const { pulse, bar, mood } = ctx;
    if (I.left) beatsOf(c, half).forEach((h, i) => isOn(h.t % bar, half) || !i ? under(h.t, h.d, i % 2 ? fifth : root, i % 2 ? 0.7 : 0.82) : 0);
    const order = notes.length > 3 ? [1, 3, 2, 3, 0, 2] : [0, 2, 1, 2];
    let k = part.id; // players of the same chord start from different notes
    beatsOf(c, pulse).forEach((b, i) => split(b, part.density && !I.slow ? 0.5 : pulse).forEach((h, j) => {
      const p = notes[order[k++ % order.length] % notes.length];
      if (!i && !j && !I.solo) return roll(notes.slice(-3), h.t, b.d, 0.8);
      if (j && part.density < 2 && rand() < 0.22 + mood.skip) return;
      const pair = !j && !I.solo && rand() < 0.35 ? notes.find((n) => Math.abs(n - p) > 2 && Math.abs(n - p) < 10) : undefined;
      const d = Math.min(I.solo ? held(h.d) : h.d * 1.8, c.e - h.t);
      emit(c, h.t, d, p, j ? 0.74 : 0.82, 0, 0, true);
      if (pair !== undefined) emit(c, h.t, d, pair, 0.72, 0, 0, true);
    }));
  },

  // Runs, broken chords and turns over a held chord, each beat landing on a chord note
  fancy({ part, c, notes, I, shift, ctx, emit, rand, line, held, root, half }) {
    const { pulse, bar, scale, myTurn, quickest } = ctx;
    const { tones, steps } = passing(c.chord, scale);
    if (I.left) for (const h of split({ t: c.s, d: c.e - c.s }, bar)) emit(c, h.t, h.d * 0.97, root, 0.92);
    if (!I.solo) for (const h of split({ t: c.s, d: c.e - c.s }, bar)) for (const p of notes.slice(0, 2)) emit(c, h.t, h.d * 0.95, p, 0.74);
    const hi = I.hi + shift;
    const lo = Math.min(hi - 14, I.solo ? I.center + shift - 5 : notes[1] + 2);
    const seek = (p, dir, pool) => {
      let q = p + dir;
      while (!pool.includes(mod12(q))) q += dir;
      return q;
    };
    const step = Math.max(quickest, part.density && !I.slow ? 0.25 : 0.5);
    let p = line.last ?? near(tones[0], Math.round((lo + hi) / 2));
    let dir = line.dir ?? 1;
    beatsOf(c, pulse).forEach((b, i) => {
      if (p > hi - 4) dir = -1; else if (p < lo + 3) dir = 1; else if (rand() < 0.25) dir = -dir;
      // Every beat begins on a chord note; the first of a chord takes the nearest, so lines join up
      p = i === 0 && tones.includes(mod12(p + dir)) ? p + dir : seek(p, dir, tones);
      if (p > hi) p = seek(hi + 1, -1, tones);
      if (p < lo) p = seek(lo - 1, 1, tones);
      if (!myTurn(part, b.t)) {
        // Someone else has the run: long notes underneath it
        if (i === 0 || isOn(b.t % bar, half)) emit(c, b.t, Math.min(half, c.e - b.t), p, 0.82);
        return;
      }
      const slots = split(b, step);
      // Now and then the line rests on a note at the end of the bar, to breathe
      if (part.density < 2 && i && b.t % bar >= bar - pulse - EPS && rand() < 0.4) return emit(c, b.t, b.d * 0.9, p, 1, 0, 0, true);
      const kind = rand();
      const centre = p;
      slots.forEach((h, j) => {
        if (j) {
          if (kind < 0.25) p = j % 2 === 0 ? centre : seek(centre, j % 4 === 1 ? 1 : -1, steps); // a turn around the note
          else p = seek(p, dir, kind < 0.6 ? tones : steps);
          if (p > hi || p < lo) { dir = -dir; p = seek(seek(p, dir, steps), dir, steps); }
        }
        emit(c, h.t, Math.min(held(h.d), c.e - h.t), p, j ? 0.88 : 1.04, 0, 0, true);
      });
    });
    line.last = p;
    line.dir = dir;
  },

  // High, soft chord notes over a quiet bed: drops, pairs and little ripples
  tinkle({ part, c, notes, I, shift, ctx, emit, under, rand, roll, root }) {
    const { pulse, bar, scale, myTurn, quickest } = ctx;
    const { density } = part;
    for (const h of split({ t: c.s, d: c.e - c.s }, bar)) {
      if (I.left) under(h.t, h.d, root, 0.8);
      if (!I.solo) roll(notes.slice(0, 3), h.t, h.d, 0.72);
    }
    const hi = Math.min(108, I.hi + shift + (I.pedal || !I.fade ? 12 : 5));
    const { tones, steps } = passing(c.chord, scale);
    const pool = [];
    for (let p = Math.max(hi - 19, Math.min(hi - 11, notes.at(-1) + 1)); p <= hi; p++) if (tones.includes(mod12(p))) pool.push(p);
    const beats = beatsOf(c, pulse);
    let quiet = true;
    beats.forEach((b, i) => {
      if (!myTurn(part, b.t)) return;
      if (isOn(b.t, bar)) quiet = true;
      const last = i === beats.length - 1 || isOn(b.t + b.d, bar);
      const chance = [0.35, 0.6, 0.95][density] * (isOn(b.t, bar) ? 0.5 : 1);
      if (rand() > chance && !(last && quiet)) return; // but no bar goes by without one
      quiet = false;
      const at = Math.floor(rand() * pool.length);
      const ripple = density && !I.slow && rand() < (density === 2 ? 0.6 : 0.35);
      const slots = split(b, ripple ? Math.max(quickest, 0.25) : rand() < 0.5 ? 0.5 : pulse);
      const dir = at > pool.length / 2 ? -1 : 1;
      slots.forEach((h, j) => {
        const p = pool[clamp(at + dir * j, 0, pool.length - 1)];
        if (j && p === pool[clamp(at + dir * (j - 1), 0, pool.length - 1)]) return;
        emit(c, h.t, Math.min(j === slots.length - 1 ? pulse : h.d * 1.5, c.e - h.t), p, 0.74 - j * 0.03, 0, 0, true);
      });
      // A quick flick into the note from its neighbour
      if (!ripple && !I.slow && b.t > c.s + EPS && rand() < 0.3) {
        const above = [1, 2].map((n) => pool[at] + n).find((n) => steps.includes(mod12(n)));
        if (above) emit(c, b.t, 0.02, above, 0.6, -60, 0, true); // over as the note itself lands
      }
    });
  },

  // Rocks between the halves of the chord, faster, louder and higher until the phrase lets go
  build({ part, c, notes, I, shift, ctx, emit, roll, root, fifth }) {
    const { pulse, rise, quickest } = ctx;
    const speeds = [pulse, 0.5, Math.max(quickest, part.density && !I.slow ? 0.25 : 0.5)];
    beatsOf(c, pulse).forEach((b, i) => {
      const r = rise(b.t);
      const v = 0.72 + r * 0.5;
      const list = [...notes];
      for (let k = Math.floor(r * 3); k > 0; k--) if (list[0] + 12 <= I.hi + shift) { list.push(list.shift() + 12); list.sort((x, y) => x - y); }
      const cut = Math.max(1, list.length >> 1);
      const step = speeds[Math.min(2, Math.floor(r * 3 + (part.density === 2 ? 0.7 : 0)))];
      if (I.left && (i === 0 || r >= 0.5 || Math.round(b.t / pulse) % 2 === 0)) emit(c, b.t, b.d * (r < 0.5 ? 1 : 0.8), i % 2 && r < 0.5 ? fifth : root, v);
      if (!i && !I.solo) roll(list, b.t, step === pulse ? b.d : step, v, 0);
      split(b, step).forEach((h, j) => {
        if (!i && !j && !I.solo) return;
        const high = step === pulse ? i % 2 : j % 2;
        const half = I.solo ? [high ? list.at(-1) : list.at(-2) ?? list[0]] : high ? list.slice(cut) : list.slice(0, cut);
        for (const p of half) emit(c, h.t, h.d * 0.95, p, v * (j ? 0.94 : 1.04), 0, 0, true);
      });
    });
  },
};

// Players don't loop: now and then a weak hit is left out, or a quick one leads into the next
function vary(hits, c, { human, pulse, sixteenths }, rand) {
  const often = 0.12 * Math.min(1.5, human);
  const lead = sixteenths ? 0.25 : 0.5; // sixteenths only where the beat has them
  const out = [];
  hits.forEach((h, i) => {
    if (i && !isOn(h.t, pulse) && rand() < often) return;
    out.push(h);
    const next = hits[i + 1]?.t ?? c.e;
    if (next - h.t >= 1 && next < c.e && rand() < often) {
      h.d = Math.min(h.d, next - h.t - lead);
      out.push({ t: next - lead, d: lead * 0.8, acc: 0.72 });
    }
  });
  return out;
}

const bassRoot = (c, I, shift) => near(c.chord.bass, I.center + shift - 2, I.lo + shift, I.hi + shift);

function bassLine(part, c, next, I, shift, ctx, emit, rand) {
  const { song, mood, beat, bar, pulse, scale, human, rise, quickest } = ctx;
  const lo = I.lo + shift;
  const hi = I.hi + shift;
  const root = bassRoot(c, I, shift);
  const fifthIv = c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0;
  const { tones, steps } = firm(c.chord, scale);
  // The root again if the fifth would grind, as it does under a flat sixth or thirteenth
  // Down here a step away from the piano's left hand is only mud
  const lefts = song.parts.filter((x) => !x.mute && x.id !== part.id && INSTRUMENTS[x.inst].left).map((x) => near(c.chord.bass, INSTRUMENTS[x.inst].left + x.octave * 12, 0, 127));
  const clear = (p) => !lefts.some((l) => p !== l && Math.abs(p - l) < 3);
  const solid = (p) => (steps.includes(mod12(p)) && clear(p) ? p : root);
  const fifth = solid(near(c.chord.root + fifthIv, root + 4, lo, hi));
  const { style, density } = part;
  const base = 0.7 + mood.legato * 0.3;
  const len = () => clamp(base + gauss(rand) * 0.08 * human, 0.4, 1.02);
  const half = halfOf(bar, pulse);
  const grid = (step) => placed(gridHits(step, c.s, c.e, bar), c, step);
  if (style === 'drive') {
    for (const h of driving(grid, density, ctx)) emit(c, h.t, h.d, root, h.acc);
  } else if (style === 'roots') {
    const hits = density ? grid(density === 1 ? bar : half) : [{ t: c.s, d: c.e - c.s, acc: 1 }];
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) emit(c, h.t, Math.min(h.d * len(), c.e - h.t), root, h.acc);
  } else if (style === 'follow') {
    let hits = patternHits(beat.bass, c.s, c.e);
    if (density === 0) hits = hits.filter((h) => h.acc > 1 || isOn(h.t, pulse));
    placed(vary(arrive(hits, c, beat.bass, bar), c, ctx, rand), c, 0.5).forEach((h, i, all) => {
      const colour = density === 2 && i > 0 && rand() < 0.45;
      const p = colour ? (rand() < 0.5 ? near(c.chord.bass, root + 12, lo, hi) : fifth) : i === all.length - 1 && i > 1 && density ? fifth : root;
      emit(c, h.t, Math.min(h.d * len(), c.e - h.t), p, h.acc);
    });
  } else if (style === 'rootFifth') {
    const step = density === 2 ? pulse : half;
    grid(step).forEach((h, i) => {
      const odd = i > 0 && stepIn(h.t, bar, step) % 2 === 1;
      emit(c, h.t, h.d * len(), odd ? fifth : root, odd ? 0.92 : 1);
      if (density === 1 && h.d >= 1 && h.t + h.d < c.e + EPS) emit(c, h.t + h.d - 0.5, 0.45, odd ? root : fifth, 0.78);
    });
  } else if (style === 'arpUp') {
    const third = solid(near(c.chord.root + (c.chord.iv.find((v) => v >= 2 && v <= 5) ?? 0), root + 15, lo, hi + 5));
    const run = [root, fifth > root ? fifth : root, root + 12 <= hi + 5 ? root + 12 : root, third > root ? third : root];
    let from = 0;
    grid(rate(density, pulse)).forEach((h, i) => {
      if (isOn(h.t, bar)) from = i;
      emit(c, h.t, h.d * len(), run[(i - from) % run.length], isOn(h.t, pulse) ? 1 : 0.86);
    });
  } else if (style === 'light') {
    // The root, then a quiet touch of the fifth or octave halfway
    beatsOf(c, half).forEach((h, i) => {
      if (i && !density) return;
      emit(c, h.t, h.d * len(), i % 2 ? (rand() < 0.6 ? fifth : near(c.chord.bass, root + 12, lo, hi)) : root, i ? 0.74 : 0.86);
      if (density === 2 && h.d >= 1) emit(c, h.t + h.d - 0.5, 0.4, fifth, 0.66);
    });
  } else if (style === 'fancy') {
    // Octaves and fifths in eighths, then a quick climb into each new bar or chord
    const goal = next.chord.rest ? root : near(next.chord.bass, root, lo, hi);
    const step = Math.max(quickest, density ? 0.25 : 0.5);
    const beats = beatsOf(c, pulse);
    beats.forEach((b, i) => {
      const end = i === beats.length - 1;
      if (i && (end || (isOn(b.t + b.d, bar) && rand() < 0.4))) {
        const slots = split(b, step);
        const to = end ? goal : root;
        const line = [];
        const dir = to - slots.length * 2 < lo ? -1 : 1; // come from below, unless there's no room
        for (let p = to - dir; line.length < slots.length; p -= dir) if (steps.includes(mod12(p))) line.unshift(p);
        slots.forEach((h, j) => emit(c, h.t, h.d * 0.9 * len(), clamp(line[j], lo, hi + 5), j ? 0.86 : 1));
        return;
      }
      split(b, 0.5).forEach((h, j) => {
        const p = !j ? (i % 2 ? fifth : root) : rand() < 0.5 ? near(c.chord.bass, root + 12, lo, hi) : fifth;
        emit(c, h.t, h.d * 0.85 * len(), p, j ? 0.84 : 1.02);
        if (density === 2 && step === 0.25 && j && rand() < 0.4) emit(c, h.t + 0.25, 0.2, p, 0.7);
      });
    });
  } else if (style === 'build') {
    // The root, struck more often and harder as the phrase climbs
    const top = near(c.chord.bass, root + 12, lo, hi);
    beatsOf(c, pulse).forEach((b, i) => {
      const r = rise(b.t);
      if (r < 0.25 && i && !isOn(b.t % bar, half)) return;
      const step = r < 0.5 ? pulse : r < 0.8 || !density ? 0.5 : quickest;
      split(b, step).forEach((h, j) => emit(c, h.t, h.d * 0.85, r > 0.8 && j % 2 ? top : root, (0.76 + r * 0.42) * (j ? 0.93 : 1)));
    });
  } else if (style === 'octaves') {
    const step = rate(density, pulse);
    const top = root + 12 <= hi + 5 ? root + 12 : root;
    // Low then high, or low, high, high where the beat or bar comes in threes
    const group = Math.round((density ? pulse : bar) / step);
    grid(step).forEach((h, i) => {
      const n = stepIn(h.t, bar, step);
      const up = i > 0 && (group === 3 ? n % 3 : n % 2) > 0;
      emit(c, h.t, h.d * 0.8 * len(), up ? top : root, up ? 0.88 : 1.03);
    });
  } else {
    // Walking: root on arrival, chord and scale steps between, then the closest firm note to the next chord
    const hits = grid(density === 0 ? Math.min(bar, pulse * 2) : pulse);
    const goal = next.chord.rest ? root : near(next.chord.bass, root, lo, hi);
    const strong = tones.length > 1 ? tones : steps;
    let p = root;
    hits.forEach((h, i) => {
      if (i === 0) p = root;
      else if (i === hits.length - 1) {
        const side = p > goal ? 1 : -1;
        const ways = [1, 2, -1, -2, 3, 4, 5, -5, -3, -4].map((by) => goal + side * by).filter((q) => q >= lo && q <= hi && steps.includes(mod12(q)) && clear(q));
        // Not the note just played, if there's another way in
        const fresh = ways.filter((q) => q !== p);
        p = (fresh.length > 1 && Math.abs(fresh[1] - goal) < 3 && rand() < 0.3 ? fresh[1] : fresh[0]) ?? ways[0] ?? root;
      } else {
        const dir = goal === root ? (rand() < 0.5 ? 1 : -1) : goal > p ? 1 : -1;
        const pool = i % 2 === 0 ? strong : steps;
        let q = p + dir;
        while (!pool.includes(mod12(q)) || !clear(q) || (i % 2 === 0 && Math.abs(q - p) < 2)) q += dir;
        if (q > hi || q < lo) { q = p - dir; while (!pool.includes(mod12(q)) || !clear(q)) q -= dir; }
        p = q > hi || q < lo ? root : q;
      }
            emit(c, h.t, h.d * 0.95 * len(), p, bar === 4 && stepIn(h.t, bar, pulse) % 2 ? 1.04 : 0.98); // two and four lead in 4/4
      if (density === 2 && rand() < 0.35 && h.d >= 1 && i < hits.length - 1) emit(c, h.t + 0.5, 0.3, p, 0.72);
    });
  }
}

// A tune: a two-bar rhythm that comes back, chord notes on strong beats, steps between
function melody(part, c, I, shift, ctx, emit, line) {
  const { song, mood, scale, pulse, bar, human } = ctx;
  if (!line.rhythm) {
    const r = rng(song.seed * 31 + part.id);
    line.rand = r;
    line.rhythm = [];
    const step = 0.5;
    const chance = [0.22, 0.48, 0.8][part.density] * (1 - mood.skip);
    for (let t = 0; t < bar * 2 - EPS; t += step) {
      const strong = Math.abs(t % bar) < EPS;
      const onPulse = Math.abs(t / pulse - Math.round(t / pulse)) < EPS;
      if (r() < (strong ? 0.9 : onPulse ? chance + 0.2 : chance)) line.rhythm.push(t);
    }
    // An off-beat note leans on the beat before or after it, or the tune loses its footing
    const all = new Set(line.rhythm);
    line.rhythm = line.rhythm.filter((t) => {
      const beat = Math.floor(t / pulse + EPS) * pulse;
      return isOn(t, pulse) || all.has(beat) || all.has((beat + pulse) % (bar * 2));
    });
    if (!line.rhythm.length) line.rhythm.push(0);
  }
  const r = line.rand;
  const { tones, steps } = passing(c.chord, scale);
  const lo = I.lo + shift + 2;
  const hi = I.hi + shift - 6;
  const home = clamp(I.center + shift + mood.shift, lo + 5, hi - 5);
  const loop = bar * 2;
  const times = [];
  for (let k = Math.floor(c.s / loop); k * loop < c.e; k++) for (const t of line.rhythm) times.push(k * loop + t);
  const hits = placed(times.filter((t) => t >= c.s - EPS && t < c.e - EPS).map((t) => ({ t, d: 0.5, acc: 1 })), c, 0.5);
  let p = line.last ?? near(tones[1] ?? tones[0], home);
  hits.forEach((h, i) => {
    const until = hits[i + 1]?.t ?? c.e;
    const strong = i === 0 || until - h.t >= pulse;
    const pool = strong ? tones : steps;
    const dir = p > home + 7 ? -1 : p < home - 7 ? 1 : r() < 0.5 ? 1 : -1;
    if (!(strong && pool.includes(mod12(p)) && r() < 0.3)) {
      let q = p + dir;
      while (!pool.includes(mod12(q))) q += dir;
      if (!strong && r() < 0.15) { q += dir; while (!pool.includes(mod12(q))) q += dir; }
      p = q;
    }
    emit(c, h.t, Math.min((until - h.t) * clamp(0.6 + mood.legato * 0.38 + gauss(r) * 0.12 * human, 0.35, 1.08), bar), p, strong ? 1.03 : 0.94, 0, 0, true);
  });
  line.last = p;
}

function drums(part, ctx, emit, rand, raw) {
  const { total, bar, human, pulse, rise, quickest, stretches, stretchAt, ask, chordAt, chords } = ctx;
  // What's asked for can change from chord to chord
  const at = (t) => {
    const p = ask(part, chordAt(t)).part;
    const [light, fancy, build] = ['light', 'fancy', 'build'].map((s) => s === p.style);
    return { light, fancy, build, density: fancy ? 2 : light ? Math.max(0, p.density - 1) : p.density };
  };
  const feelAt = (t) => DRUMS[DRUM_FAMILY[stretchAt(t).beatId]];
  const role = (piece) => (piece === 'kick' ? 'kick' : ['snare', 'rim', 'clap'].includes(piece) ? 'snare' : 'hat');
  // set is the loudness drummers give this piece on this sixteenth
  const hit = (piece, t, v = 1, soft = 0) => {
    const [vel, late] = feelAt(t)?.[role(piece)] ?? [];
    const pos = Math.round((t % bar) * 4) % 16;
    const foot = piece === 'pedalhat' ? -12 : null; // the foot comes down ahead of the hands
    emit(null, t, 0.2, DRUM_NOTES[piece], v, (foot ?? late?.[pos] ?? 0) * Math.min(1.2, human));
    if (vel) raw.at(-1).set = (piece === 'pedalhat' ? 58 : vel[pos]) - soft + gauss(rand) * 5 * human;
  };
  // How much louder or softer this moment is: light playing is soft, and tension grows
  const push = (t, { light, build } = at(t)) => (light ? -20 : build ? rise(t) * 26 - 16 : 0);
  const lift = () => { const n = raw.at(-1); if (n.set) n.set += push(n.t); else n.v *= 1 + push(n.t) / 88; };
  const taken = new Set();
  for (const { from, to, beat, beatId } of stretches) for (const [part0, pattern] of Object.entries(beat.kit)) {
    const feel = DRUMS[DRUM_FAMILY[beatId]];
    for (const h of patternHits(pattern, from, to)) {
      const { light, build, density } = at(h.t);
      const piece = light && ['snare', 'clap'].includes(part0) ? 'rim' : part0;
      // Tension starts with the kick and cymbals, and the snare joins later
      if (build && role(piece) === 'snare' && rise(h.t) < 0.25) continue;
      const cym = piece === 'hat' || piece === 'ride';
      if (density === 0 && cym && !isOn(h.t, pulse)) continue;
      taken.add(`${role(piece)}${h.t}`);
      hit(piece, h.t, h.acc * (feel || !cym ? 1 : 0.78));
      lift();
      if (density === 2 && piece === 'hat' && rand() < 0.4 && pattern[Math.round(h.t * 4 + 1) % pattern.length] === '.') hit('hat', h.t + 0.25);
    }
  }
  // Ghost notes: the quiet snare taps between the main hits
  const ghosts = ({ beat, beatId }, { light, fancy, build, density }) => (beat.kit.snare && DRUMS[DRUM_FAMILY[beatId]] && !light && !build ? [0, 0.12, 0.24][density] * Math.min(1, human) * (beatId === 'funk' || beatId === 'hiphop' ? 1.4 : 0.7) * (fancy ? 1.6 : 1) : 0);
  const last = at(total - EPS);
  const filled = last.density && !last.light && !last.build && total >= bar * 4;
  for (let s = 1; s < (filled ? total - 1 : total) * 4; s += 2) {
    const t = s / 4;
    if (!taken.has(`snare${t}`) && rand() < ghosts(stretchAt(t), at(t))) hit('snare', t, 1, 4);
  }
  const drumAt = (t) => DRUM_NOTES[stretchAt(t).beat.kit.snare || at(t).build ? 'snare' : 'rim'];
  const all = chords.map((c) => at(c.s0));
  if (all.some((x) => x.build)) {
    // A roll that doubles up as the phrase runs out
    for (let k = 0; k * 0.25 < total - EPS; k++) {
      const t = k * 0.25;
      const r = rise(t);
      const { build, density } = at(t);
      if (!build || r < 0.5 || t % (r < 0.75 || !density ? 0.5 : quickest) || taken.has(`snare${t}`)) continue;
      emit(null, t, 0.2, drumAt(t));
      raw.at(-1).set = 38 + (r - 0.5) * 130 + (isOn(t, pulse) ? 8 : 0) + gauss(rand) * 4 * human;
    }
  }
  if (all.some((x) => x.fancy)) {
    // A quick answer on the last beat of every other bar
    for (let end = bar * 2; end < total - EPS; end += bar * 2) {
      for (let t = end - pulse; t < end - EPS; t += quickest) {
        if (!at(t).fancy || taken.has(`snare${t}`) || rand() < 0.25) continue;
        emit(null, t, 0.2, drumAt(t));
        raw.at(-1).set = 60 + (1 - (end - t) / pulse) * 36 + gauss(rand) * 5 * human;
      }
    }
  }
  if (filled) {
    // A short fill to turn the loop around, never quite the same
    const shape = [[[1, 72], [0.75, 80], [0.5, 92], [0.25, 108]], [[0.75, 84], [0.5, 74], [0.25, 104]], [[0.5, 90], [0.25, 106]]][Math.floor(rand() * 3)];
    for (const [back, v] of shape) if (!taken.has(`snare${total - back}`)) { emit(null, total - back, 0.2, drumAt(total - back)); raw.at(-1).set = v + gauss(rand) * 5 * human; }
  }
}
