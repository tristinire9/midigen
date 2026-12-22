// Works out the chords of MIDI that's already there, so new parts can be added that fit it.
import { parseChord, detectKey, noteName, usesFlats, mod12 } from './theory.js';
import { INSTRUMENTS, BEATS } from './presets.js';

// Plainer chords win unless the extra note is really there
const KINDS = [['', 0], ['m', 0], ['7', 0.1], ['m7', 0.1], ['maj7', 0.1], ['dim', 0.12], ['m7b5', 0.14], ['sus4', 0.16], ['aug', 0.2]]
  .map(([q, cost]) => ({ q, cost, iv: parseChord(`C${q}`).iv }));

// How long each note of the scale sounds in a stretch, and which is lowest
function weigh(notes, from, to) {
  const pc = new Array(12).fill(0);
  let all = 0;
  const low = new Array(12).fill(0);
  const inside = [];
  for (const [t, d, p] of notes) {
    // A note played just before the line belongs to what comes after it
    const over = Math.min(t + d, to) - Math.max(t, from);
    if (over <= 0 || (over < d * 0.25 && over < (to - from) / 8)) continue;
    pc[mod12(p)] += over;
    all += over;
    inside.push([p, over]);
  }
  if (!all) return null;
  const bottom = Math.min(...inside.map((n) => n[0]));
  for (const [p, over] of inside) if (p < bottom + 7) low[mod12(p)] += over;
  const lows = low.reduce((a, b) => a + b, 0);
  return { pc: pc.map((x) => x / all), low: low.map((x) => x / lows) };
}

function name(w) {
  let best = null;
  for (let root = 0; root < 12; root++) for (const k of KINDS) {
    const tones = k.iv.map((v) => mod12(root + v));
    const has = (v) => w.pc[mod12(root + v)];
    const fit = tones.reduce((s, t) => s + w.pc[t], 0);
    // Each tone that's missing counts against it, the root and third most
    const missing = k.iv.reduce((s, v) => s + (has(v) > 0.03 ? 0 : v === 7 ? 0.08 : 0.22), 0);
    const score = fit - missing - k.cost + w.low[root] * 0.35 + has(0) * 0.1;
    if (!best || score > best.score) best = { root, q: k.q, score };
  }
  return best;
}

/**
 * parts: [{ inst, notes: [[t, d, p, v]] }] at 960 ticks to a beat; bar in ticks. Returns
 * { chords: [{ n, len, nudge }], bar, bars, more }: the bar the music starts in, from 1,
 * how many bars were read, and whether it went on past them.
 */
export function fitChords({ parts, bar }, most = 64) {
  const notes = parts.filter((p) => !INSTRUMENTS[p.inst]?.drums).flatMap((p) => p.notes);
  if (!notes.length) throw new Error('There are no notes to read chords from. Drums don’t have any.');
  const slack = bar / 32; // players start a little early
  const first = Math.floor((Math.min(...notes.map((n) => n[0])) + slack) / bar);
  const last = Math.max(first + 1, Math.ceil((Math.max(...notes.map((n) => n[0] + n[1])) - slack * 4) / bar));
  const until = Math.min(last, first + most);
  const found = [];
  for (let b = first; b < until; b++) {
    const [from, mid, to] = [b * bar, b * bar + bar / 2, (b + 1) * bar];
    const whole = weigh(notes, from - slack, to - slack);
    const halves = [weigh(notes, from - slack, mid - slack), weigh(notes, mid - slack, to - slack)];
    const one = whole && name(whole);
    const two = halves.map((h) => h && name(h));
    // Two chords in a bar only when both are clearer than one
    const same = !two[0] || !two[1] || two[0].root === two[1].root;
    if (!same && Math.min(two[0].score, two[1].score) > one.score + 0.07) found.push({ ...two[0], len: bar / 2 }, { ...two[1], len: bar / 2 });
    else found.push(one ? { ...one, len: bar } : { rest: true, len: bar });
  }
  const sounding = found.filter((f) => !f.rest).map((f) => ({ chord: parseChord(noteName(f.root) + f.q), len: f.len }));
  const flats = usesFlats(detectKey(sounding));
  return { chords: found.map((f) => ({ n: f.rest ? 'NC' : noteName(f.root, flats) + f.q, len: f.len / 960, nudge: 0 })), bar: first + 1, bars: until - first, more: last > until };
}

/** A beat in this meter: the one now, if it fits */
export function fitBeat(now, meter) {
  const fits = (id) => BEATS[id]?.meter.join() === meter.join();
  return fits(now) ? now : Object.keys(BEATS).find((id) => id === 'pop' && fits(id)) ?? Object.keys(BEATS).find(fits) ?? now;
}

/** Sets a sketch to play along with some parts, on channels they don't use */
export function fitSketch(json) {
  const { sketch, parts, bar, meter } = JSON.parse(json);
  const f = fitChords({ parts, bar });
  const used = new Set(parts.map((p) => p.channel));
  const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => !used.has(c) && c !== 10);
  const beat = fitBeat(sketch.beat, meter);
  const mine = sketch.parts.map((p) => ({ ...p, channel: INSTRUMENTS[p.inst].drums && !used.has(10) ? 10 : free.shift() ?? 0 }));
  return JSON.stringify({
    tune: { ...sketch, beat, key: 'auto', chords: f.chords, parts: mine }, bar: f.bar,
    says: `Read the chords from ${f.bars} bar${f.bars === 1 ? '' : 's'}${f.more ? ', which is as many as it can take' : ''}. Check them, then choose the parts to add.`,
  });
}
