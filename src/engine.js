// Turns a song (chords, mood, groove, beat, parts, pedal) into notes and
// controller moves. Pure: the same song always gives the same music.
import { parseChord, detectKey, scaleOf, voice, near, mod12, noteName, usesFlats, parseProgression } from './theory.js';
import { PIANO, BAND, DRUMS, DRUM_FAMILY, gauss, wander, swell } from './feel.js';
import { shapePart } from './shape.js';
import { INSTRUMENTS, MOODS, GROOVES, BEATS, DRUM_NOTES, STARTERS } from './presets.js';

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
  return { id, inst, style: I.style, density: 1, octave: 0, level: 100, pedal: I.pedal, mute: false, ...over };
}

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

/** A progression that suits the mood, in the given key or a fitting default. */
export function suggest(mood, key, take, barLen) {
  const M = MOODS[mood];
  const k = key ?? { tonic: M.mode === 'major' ? 0 : 9, mode: M.mode };
  const flats = usesFlats({ tonic: k.tonic, mode: M.mode });
  return M.prog[take % M.prog.length].split(' ').map((x) => {
    const [, n, q] = /^(1[01]|\d)(.*)$/.exec(x);
    return { n: noteName(k.tonic + +n, flats) + q, len: barLen, nudge: 0 };
  });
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

function gridHits(step, from, to) {
  const out = [];
  for (let i = Math.ceil(from / step - EPS); i * step < to - EPS; i++) out.push({ t: i * step, d: step, acc: 1, i });
  return out;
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
    const out = { n: c.n, s0: at, e0: at + c.len, len: c.len, nudge: c.nudge || 0, chord: song.colour ? colourChord(parsed, mood.colour, scale) : parsed };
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
  const secs = (t) => (t * 60) / song.bpm;
  // Shared by every part, so the band speeds up, drags, swells and calms down together
  const drift = swell(rng(song.seed * 53 + 7), BAND.driftLag, pulse, total);
  const loud = swell(rng(song.seed * 97 + 3), PIANO.swellLag, 2, secs(total));
  const human = song.human / 50; // 1 is as loose as the players measured
  const ctx = { human, drift, loud: (t) => loud(secs(t)), song, mood, groove, beat, bar, scale, pulse, total, length, ms, tick, chords, warp };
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

function makePart(part, ctx) {
  const { song, mood, groove, ms, tick, chords, length, pulse, bar } = ctx;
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
    chords.forEach((c, i) => {
      if (c.chord.rest || c.e - c.s < EPS) return;
      const shift = part.octave * 12;
      if (I.bass) return bassLine(part, c, chords[i + 1] ?? chords[0], I, shift, ctx, emit, rand);
      if (part.style === 'melody') return melody(part, c, I, shift, ctx, emit, line);
      const lift = Math.round(mood.shift * 0.7);
      const notes = voice(c.chord, prev, {
        size: I.size, center: I.center + lift, lo: I.lo + Math.min(0, lift), hi: I.hi, open: mood.open && c.chord.iv.length > 2, rootless: false,
      });
      prev = notes;
      chordPart(part, c, notes.map((n) => n + shift), I, shift, ctx, emit, rand);
    });
  }

  // Groove, dynamics and human looseness. Notes struck together move together, and
  // each moment leans on the one before instead of jumping about at random.
  const times = [...new Set(raw.map((n) => Math.round(n.t * 96)))].sort((x, y) => x - y);
  const early = wander(rand, I.drums ? BAND.drumLag : PIANO.noteLag);
  const touch = wander(rand, PIANO.touchLag);
  const own = I.drums ? BAND.drumMs : PIANO.noteMs;
  const loose = new Map(times.map((k) => [k, { ms: clamp(early(), -2.2, 2.2) * own * human, v: touch() * PIANO.touch * human }]));
  const mid = raw.reduce((n, x) => n + x.p, 0) / raw.length;
  let notes = [];
  for (const n of raw) {
    const L = loose.get(Math.round(n.t * 96));
    const inBar = n.t % bar;
    const onPulse = Math.abs(n.t / pulse - Math.round(n.t / pulse)) < 0.01;
    const on8 = Math.abs(n.t * 2 - Math.round(n.t * 2)) < 0.01;
    // Measured drum loudness already knows the bar; everyone else gets it here
    const metric = n.set ? 1 : inBar < 0.01 ? 1.06 : onPulse ? 1 : on8 ? (1 + groove.ghost) / 2 : groove.ghost;
    const beatWeight = n.even ? 1 + (metric - 1) * 0.3 : metric;
    const phrase = Math.sin(((n.t % (bar * 4)) / (bar * 4)) * Math.PI) * 5 - 2 + ctx.loud(n.t) * 5 * human * mood.range;
    const accent = 1 + (n.v * beatWeight - 1) * mood.range;
    const line = I.drums ? 0 : clamp((n.p - mid) * PIANO.perSemitone, -6, 6);
    const late = I.drums && n.p === DRUM_NOTES.kick ? 0 : groove.late + (onPulse ? 0 : groove.off);
    const lean = ctx.drift(n.t) * BAND.driftMs * human;
    // The beat is what the ear holds on to, so it strays less than what's between
    const stray = onPulse && !I.drums ? clamp(L.ms, -10 * human, 10 * human) : L.ms;
    const t = clamp(tick(n.t) + Math.round(ms(late + lean + stray + n.delay)), 0, length - 1);
    // Fingers come up by the chord change, so nothing old is caught by the next pedal press
    const end = n.c ? Math.min(tick(n.t + n.d), n.c.end) : Math.min(t + ms(60), length);
    const base = n.set ? n.set + (I.vel - 88) + mood.vel * 0.7 + (n.v - 1) * 20 : (I.vel + mood.vel) * accent;
    const v = clamp(Math.round((base + phrase + L.v + line + n.lean) * (part.level / 100)), 1, 127);
    const p = Math.round(n.p);
    if (p < 0 || p > 127) continue;
    notes.push({ t, d: Math.max(Math.round(end) - t, 0), p, v, limit: n.c ? n.c.end : length });
  }
  const pedalled = part.pedal && !I.drums;
  const moves = pedalled ? pedal(ctx) : [];
  if (pedalled) {
    // Hands hold a new chord down until the foot is back to catch it
    for (let i = 1; i < moves.length; i++) {
      if (!moves[i].down) continue;
      for (const n of notes) if (n.t < moves[i].t && n.t > moves[i - 1].t - ms(80)) n.d = Math.max(n.d, Math.min(n.limit, moves[i].t + Math.round(ms(25))) - n.t);
    }
  }
  notes = tidy(notes.filter((n) => n.d >= 12).map(({ limit, ...n }) => n), length);

  const { out } = song.pedal;
  // Held sounds get their player's swells, joins and breaths; strums are already played in
  const fades = song.fades ?? { cc: 11, amount: 1 };
  let curve = [];
  if (I.fade && fades.amount) {
    const made = shapePart(notes, { inst: part.inst, amount: fades.amount, ppq: PPQ, length, msPerTick: () => 1 / ms(1) });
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
function pedal({ song, chords, length, ms, tick, bar, human, groove, drift }) {
  // The foot follows the hands: behind the beat when they are
  const foot = (t) => (t > 0 && t < length ? clamp(t + Math.round(ms(groove.late + drift(t / PPQ) * BAND.driftMs * human)), 1, length - 1) : t);
  const rand = rng(song.seed * 17 + 5); // one foot: the same for every part
  const marks = new Map(); // tick -> is there a chord to catch
  for (const c of chords) {
    marks.set(foot(c.tick), !c.chord.rest);
    const step = song.pedal.change === 'bar' ? bar : song.pedal.change === 'half' ? bar / 2 : 0;
    if (step && !c.chord.rest) {
      for (let i = Math.floor(c.s / step + EPS) + 1; i * step < c.e - EPS; i++) if (i * step > c.s + 0.25) marks.set(foot(tick(i * step)), true);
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

const RATE = [1, 0.5, 0.25]; // sparse, medium, busy

function chordPart(part, c, notes, I, shift, ctx, emit, rand) {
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
      emit(c, t, d, p, v, (list.length > 1 ? i / (list.length - 1) - 1 : 0) * across + clamp(finger, -30, 30), weight);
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
  const weak = (h) => Math.abs(h.t / pulse - Math.round(h.t / pulse)) > 0.01;
  const drop = (h) => weak(h) && rand() < mood.skip;
  const leftAt = (I.left ?? 45) + shift;
  const root = near(c.chord.bass, leftAt, 24);
  const fifth = near(c.chord.root + (c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0), root + 6, 24);
  const upper = notes.filter((n) => n > root + 2);

  if (style === 'hold') {
    const step = [span, bar, bar / 2][density];
    const hits = placed(gridHits(step, c.s, c.e), c, step);
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) roll(notes, h.t, Math.min(h.d, c.e - h.t), h.acc);
    if (c.chord.bass !== c.chord.root && I.left) under(c.s, span, root);
  } else if (style === 'pulse') {
    const step = density === 2 ? pulse / (pulse === 1.5 ? 3 : 2) : density === 1 ? pulse : pulse * 2;
    for (const h of placed(gridHits(step, c.s, c.e), c, step)) roll(notes, h.t, h.d * mood.legato, h.acc, mood.roll / 2);
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  } else if (style === 'short') {
    // Off the string: about half of each step sounds, and never long enough to swell
    const step = [pulse, 0.5, 0.25][density];
    for (const h of placed(gridHits(step, c.s, c.e), c, step)) if (!drop(h)) roll(notes, h.t, Math.min(h.d * 0.55, (0.3 * ctx.song.bpm) / 60), h.acc, 0);
  } else if (style === 'comp' || style === 'strum') {
    const swap = density === 2 ? beat.comp.replace(/\.\./g, '.x').replace(/--/g, '-x') : beat.comp;
    let hits = patternHits(swap, c.s, c.e);
    if (density === 0) hits = hits.filter((h, i) => i % 2 === 0);
    hits = vary(hits.filter((h) => !drop(h)), c, ctx, rand);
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
    // Left hand: root, then fifth halfway. Right hand: chord on the pulse, broken between
    const half = Math.min(bar / 2, span);
    placed(gridHits(half, c.s, c.e), c, half).forEach((h, i) => under(h.t, Math.min(h.d, c.e - h.t), i % 2 ? fifth : root, i % 2 ? 0.85 : 1));
    const step = [pulse, 0.5, 0.25][density];
    const seq = upper.length ? upper : notes;
    placed(gridHits(step, c.s, c.e), c, step).forEach((h, i) => {
      const beatNo = Math.round(((h.t - c.s0) % bar) / pulse * 100) / 100;
      if (i === 0) roll(seq, h.t, Math.min(pulse, c.e - h.t), 0.95);
      else if (Number.isInteger(beatNo) && beatNo % 2 === 0) roll(seq.slice(-2), h.t, Math.min(pulse, c.e - h.t), 0.92);
      else if (!drop(h)) emit(c, h.t, Math.min(held(h.d * 1.5), c.e - h.t), seq[(i * 2 + (i >> 2)) % seq.length], 0.86, 0, 0, true);
    });
  } else if (style === 'stride') {
    const step = density === 2 ? pulse / 2 : pulse;
    placed(gridHits(step, c.s, c.e), c, step).forEach((h, i) => {
      const n = Math.round(((h.t - c.s0) % bar) / step);
      const low = i === 0 || n === 0 || (bar === 4 && n % 2 === 0);
      if (low) under(h.t, h.d, i === 0 || n === 0 ? root - (root > 40 ? 12 : 0) : fifth - 12 < 31 ? fifth : fifth - 12, 1.05);
      else if (density || n === 1) roll(upper.length ? upper : notes, h.t, h.d * mood.legato, 0.88, mood.roll / 2);
    });
  } else {
    // Arpeggios: the chord spread over about an octave and a half
    const step = RATE[density];
    const tones = [...notes, ...notes.map((n) => n + 12)].filter((n) => n <= I.hi + shift + 4).slice(0, notes.length + 2);
    const down = tones.slice(1, -1).reverse();
    const run = { arpUp: tones, arpUpDown: [...tones, ...down], alberti: [notes[0], notes.at(-1), notes[1] ?? notes[0], notes.at(-1)] }[style];
    let last = -1;
    placed(gridHits(step, c.s, c.e), c, step).forEach((h, i) => {
      if (i && drop(h)) return;
      let p = run?.[i % run.length];
      if (!run) {
        const pool = tones.filter((n) => n !== last);
        p = i === 0 ? tones[0] : pool[Math.floor(rand() * pool.length)] ?? tones[0];
      }
      last = p;
      emit(c, h.t, Math.min(held(h.d), c.e - h.t), p, i % 4 === 0 ? 1.02 : 0.95, 0, 0, true);
    });
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  }
  for (const [t, d, p, v] of roots) emit(c, t, d, p, v, -(before.get(t) ?? 0));
}

// Players don't loop: now and then a weak hit is left out, or a quick one leads into the next
function vary(hits, c, { human, pulse }, rand) {
  const often = 0.12 * Math.min(1.5, human);
  const strong = (t) => Math.abs(t / pulse - Math.round(t / pulse)) < 0.01;
  const out = [];
  hits.forEach((h, i) => {
    if (i && !strong(h.t) && rand() < often) return;
    out.push(h);
    const next = hits[i + 1]?.t ?? c.e;
    if (next - h.t >= 1 && next < c.e && rand() < often) {
      h.d = Math.min(h.d, next - h.t - 0.25);
      out.push({ t: next - 0.25, d: 0.2, acc: 0.72 });
    }
  });
  return out;
}

function bassLine(part, c, next, I, shift, ctx, emit, rand) {
  const { mood, beat, bar, pulse, scale, human } = ctx;
  const lo = I.lo + shift;
  const hi = I.hi + shift;
  const root = near(c.chord.bass, I.center + shift - 2, lo, hi);
  const fifthIv = c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0;
  const fifth = near(c.chord.root + fifthIv, root + 4, lo, hi);
  const { style, density } = part;
  const base = 0.7 + mood.legato * 0.3;
  const len = () => clamp(base + gauss(rand) * 0.08 * human, 0.4, 1.02);
  if (style === 'roots') {
    const step = [c.e - c.s, bar, bar / 2][density];
    const hits = placed(gridHits(step, c.s, c.e), c, step);
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) emit(c, h.t, Math.min(h.d * len(), c.e - h.t), root, h.acc);
  } else if (style === 'follow') {
    let hits = patternHits(beat.bass, c.s, c.e);
    if (density === 0) hits = hits.filter((h) => h.acc > 1 || Number.isInteger(h.t));
    placed(vary(hits, c, ctx, rand), c, 0.5).forEach((h, i, all) => {
      const colour = density === 2 && i > 0 && rand() < 0.45;
      const p = colour ? (rand() < 0.5 ? near(c.chord.bass, root + 12, lo, hi) : fifth) : i === all.length - 1 && i > 1 && density ? fifth : root;
      emit(c, h.t, Math.min(h.d * len(), c.e - h.t), p, h.acc);
    });
  } else if (style === 'rootFifth') {
    const step = [bar / 2, bar / 2, pulse][density];
    placed(gridHits(step, c.s, c.e), c, step).forEach((h, i) => {
      emit(c, h.t, h.d * len(), i % 2 ? fifth : root, i % 2 ? 0.92 : 1);
      if (density === 1 && step > 1) emit(c, h.t + step - 0.5, 0.45, i % 2 ? root : fifth, 0.78);
    });
  } else if (style === 'octaves') {
    const step = RATE[density];
    const top = root + 12 <= hi + 5 ? root + 12 : root;
    placed(gridHits(step, c.s, c.e), c, step).forEach((h, i) => emit(c, h.t, h.d * 0.8 * len(), i % 2 ? top : root, i % 2 ? 0.88 : 1.03));
  } else {
    // Walking: root on arrival, chord and scale steps between, then a step into the next chord
    const step = density === 0 ? pulse * 2 : pulse;
    const hits = placed(gridHits(step, c.s, c.e), c, step);
    const tones = c.chord.iv.map((v) => mod12(c.chord.root + v));
    const goal = next.chord.rest ? root : near(next.chord.bass, root, lo, hi);
    let p = root;
    hits.forEach((h, i) => {
      if (i === 0) p = root;
      else if (i === hits.length - 1) {
        const side = p > goal ? 1 : -1;
        p = goal + side * (scale.includes(mod12(goal + side * 2)) && rand() < 0.4 ? 2 : 1);
      } else {
        const dir = goal === root ? (rand() < 0.5 ? 1 : -1) : goal > p ? 1 : -1;
        const pool = i % 2 === 0 ? tones : [...scale, ...tones];
        let q = p + dir;
        while (!pool.includes(mod12(q)) || (i % 2 === 0 && Math.abs(q - p) < 2)) q += dir;
        if (q > hi || q < lo) { q = p - dir; while (!pool.includes(mod12(q))) q -= dir; }
        p = q;
      }
      p = clamp(p, lo, hi + 2);
      emit(c, h.t, h.d * 0.95 * len(), p, i % 2 ? 1.04 : 0.98);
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
    if (!line.rhythm.length) line.rhythm.push(0);
  }
  const r = line.rand;
  const tones = c.chord.iv.map((v) => mod12(c.chord.root + v));
  const steps = [...scale.filter((s) => tones.includes(s) || !tones.some((t) => !scale.includes(t) && [1, 11].includes(mod12(t - s)))), ...tones];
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
  const { song, beat, total, bar, human } = ctx;
  const { density } = part;
  const feel = DRUMS[DRUM_FAMILY[song.beat]];
  const role = (piece) => (piece === 'kick' ? 'kick' : ['snare', 'rim', 'clap'].includes(piece) ? 'snare' : 'hat');
  // set is the loudness drummers give this piece on this sixteenth
  const hit = (piece, t, v = 1, soft = 0) => {
    const [vel, late] = feel?.[role(piece)] ?? [];
    const pos = Math.round((t % bar) * 4) % 16;
    const foot = piece === 'pedalhat' ? -12 : null; // the foot comes down ahead of the hands
    emit(null, t, 0.2, DRUM_NOTES[piece], v, (foot ?? late?.[pos] ?? 0) * Math.min(1.2, human));
    if (vel) raw.at(-1).set = (piece === 'pedalhat' ? 58 : vel[pos]) - soft + gauss(rand) * 5 * human;
  };
  const taken = new Set();
  for (const [piece, pattern] of Object.entries(beat.kit)) {
    for (const h of patternHits(pattern, 0, total)) {
      const cym = piece === 'hat' || piece === 'ride';
      if (density === 0 && cym && !Number.isInteger(h.t)) continue;
      taken.add(`${role(piece)}${h.t}`);
      hit(piece, h.t, h.acc * (feel || !cym ? 1 : 0.78));
      if (density === 2 && piece === 'hat' && rand() < 0.4 && pattern[Math.round(h.t * 4 + 1) % pattern.length] === '.') hit('hat', h.t + 0.25);
    }
  }
  // Ghost notes: the quiet snare taps between the main hits
  const ghosts = beat.kit.snare && feel ? [0, 0.12, 0.24][density] * Math.min(1, human) * (song.beat === 'funk' || song.beat === 'hiphop' ? 1.4 : 0.7) : 0;
  const filled = density && total >= bar * 4;
  for (let s = 1; s < (filled ? total - 1 : total) * 4; s += 2) {
    const t = s / 4;
    if (!taken.has(`snare${t}`) && rand() < ghosts) hit('snare', t, 1, 4);
  }
  if (filled) {
    // A short fill to turn the loop around, never quite the same
    const shape = [[[1, 72], [0.75, 80], [0.5, 92], [0.25, 108]], [[0.75, 84], [0.5, 74], [0.25, 104]], [[0.5, 90], [0.25, 106]]][Math.floor(rand() * 3)];
    for (const [back, v] of shape) if (!taken.has(`snare${total - back}`)) { emit(null, total - back, 0.2, DRUM_NOTES[beat.kit.snare ? 'snare' : 'rim']); raw.at(-1).set = v + gauss(rand) * 5 * human; }
  }
}
