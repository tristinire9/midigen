// The singer. Turns a pitch track of a voice into notes, says how a chord sits with what's sung,
// and keeps the parts out of the voice's way. Times are in ticks, whatever they are.
import { mod12, noteName, near } from './theory.js';

// Moving between two pitches has to be worth this many semitone-frames of being wrong. Frames are
// 10 ms, so a real note of 80 ms gets through, and vibrato, which comes back sooner, doesn't.
const MOVE = 5;
const HUSH = 3; // into or out of silence
const LOWEST = 36;
const HIGHEST = 88;

// How far a singer's own tuning sits from the piano's, in semitones. Each pitch is taken with those
// around it, over about one turn of vibrato, which would otherwise hide it.
function lean(frames) {
  let [x, y, all] = [0, 0, 0];
  frames.forEach((f, i) => {
    if (!f.p) return;
    const round = frames.slice(Math.max(0, i - 9), i + 10).filter((g) => g.p && Math.abs(g.p - f.p) < 1.6);
    if (round.length < 15) return;
    const p = round.reduce((n, g) => n + g.p, 0) / round.length;
    x += Math.cos(p * 2 * Math.PI) * f.w;
    y += Math.sin(p * 2 * Math.PI) * f.w;
    all += f.w;
  });
  return all && Math.hypot(x, y) / all > 0.25 ? Math.atan2(y, x) / (2 * Math.PI) : 0;
}

/**
 * Notes from a pitch track. frames: [[place, tick, pitch, clear, level]], one every 10 ms where
 * there was a pitch, with place counting them, pitch in MIDI numbers with decimals, clear from 0 to
 * 1 and level in dB. Returns [{ t, d, p, v }], one at a time.
 */
export function notesFromVoice(track) {
  const loud = track.map((f) => f[4]).sort((a, b) => a - b);
  const top = loud[Math.floor(loud.length * 0.95)] ?? 0;
  const heard = track.filter(([, , p, clear, level]) => clear >= 0.6 && level > top - 35 && p >= LOWEST - 0.5 && p <= HIGHEST + 0.5);
  if (heard.length < 8) return [];
  // Silence goes back in between, though no more than it takes to end a note
  const frames = [];
  let was = null;
  for (const [place, t, p, clear, level] of heard) {
    const gap = was ? place - was.place - 1 : 0;
    const wide = was ? (t - was.t) / (place - was.place) : 0;
    for (let i = 1; i <= Math.min(gap, 40); i++) frames.push({ t: was.t + wide * i, p: 0 });
    was = { place, t };
    frames.push({ t, p, w: clear, level });
  }
  const off = lean(frames);

  // The likeliest path through the semitones and silence, which is state 0
  const N = HIGHEST - LOWEST + 2;
  let cost = new Float64Array(N);
  const from = [];
  for (const f of frames) {
    let best = 1;
    for (let s = 2; s < N; s++) if (cost[s] < cost[best]) best = s;
    const next = new Float64Array(N);
    const back = new Uint8Array(N);
    const rest = cost[best] + HUSH < cost[0];
    next[0] = (rest ? cost[best] + HUSH : cost[0]) + (f.p ? 1.5 : 0);
    back[0] = rest ? best : 0;
    const enter = Math.min(cost[best] + MOVE, cost[0] + HUSH);
    const via = cost[best] + MOVE < cost[0] + HUSH ? best : 0;
    for (let s = 1; s < N; s++) {
      const stay = cost[s] <= enter;
      next[s] = (stay ? cost[s] : enter) + (f.p ? Math.min(Math.abs(f.p - off - (LOWEST + s - 1)), 2.5) : 0.7);
      back[s] = stay ? s : via;
    }
    from.push(back);
    cost = next;
  }
  let s = cost.indexOf(Math.min(...cost));
  const path = new Array(frames.length);
  for (let i = frames.length - 1; i >= 0; i--) { path[i] = s; s = from[i][s]; }

  let notes = [];
  for (let i = 0; i < path.length;) {
    let j = i;
    while (j < path.length && path[j] === path[i]) j++;
    if (path[i]) {
      const inside = frames.slice(i, j).filter((f) => f.p);
      const level = inside.reduce((n, f) => n + f.level, 0) / Math.max(1, inside.length);
      notes.push({ from: i, to: j, p: LOWEST + path[i] - 1, level, real: inside.length });
    }
    i = j;
  }
  // A scoop into a note belongs to it, and so does a moment heard an octave out or a deep wobble
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    const long = n.to - n.from;
    if (long >= 9) continue;
    const next = notes[i + 1]?.from === n.to ? notes[i + 1] : null;
    const last = notes[i - 1]?.to === n.from ? notes[i - 1] : null;
    const scoop = next && Math.abs(next.p - n.p) <= 2 && next.to - next.from > long * 2;
    const slip = [next, last].find((m) => m && Math.abs(m.p - n.p) === 12);
    const into = last && next && last.p === next.p ? last : scoop ? next : slip;
    if (!into) continue;
    into.from = Math.min(into.from, n.from);
    into.to = Math.max(into.to, n.to);
    notes.splice(i, 1);
  }
  // Which can leave one note in two pieces
  notes = notes.reduce((out, n) => {
    const last = out.at(-1);
    if (last?.p === n.p && last.to === n.from) { last.to = n.to; last.real += n.real; } else out.push(n);
    return out;
  }, []);
  notes = notes.filter((n) => n.real >= 7);
  const at = (i) => Math.round(i < frames.length ? frames[i].t : frames.at(-1).t + (frames.at(-1).t - frames.at(-2).t));
  return notes.map((n) => ({ t: at(n.from), d: Math.max(1, at(n.to) - at(n.from)), p: n.p, v: Math.round(Math.min(115, Math.max(45, 100 + (n.level - top) * 2))) }));
}

/** The top line of some notes, one at a time, for a melody that comes as MIDI. */
export function topLine(notes) {
  const out = [];
  for (const n of [...notes].sort((a, b) => a.t - b.t || b.p - a.p)) {
    const last = out.at(-1);
    if (last && n.t < last.t + last.d) {
      if (n.p <= last.p) continue;
      last.d = n.t - last.t;
      if (last.d < 1) out.pop();
    }
    out.push({ ...n });
  }
  return out;
}

/** What was heard, in words */
export function describeVocal(notes) {
  if (!notes.length) return 'No notes heard yet. Play the song through once, then read it again.';
  const name = (p) => `${noteName(p, true)}${Math.floor(p / 12) - 1}`;
  const all = notes.map((n) => n.p);
  return `Heard ${notes.length} note${notes.length === 1 ? '' : 's'}, from ${name(Math.min(...all))} to ${name(Math.max(...all))}.`;
}

// How badly a note sung over a chord rubs, from 0 for a chord note to 1.2
function rub(chord, p) {
  const r = mod12(p - chord.root);
  const has = (v) => chord.iv.some((x) => mod12(x) === mod12(v));
  if (has(r)) return 0;
  if (r === 2) return 0.1; // a ninth
  if (r === 10) return 0.4;
  if (r === 11) return has(10) ? 1.2 : has(4) ? 0.3 : 0.8; // a major seventh, sweet over a major chord
  if (r === 1) return 1.2;
  return has(r - 1) ? 1 : has(r + 1) ? 0.9 : 0.2;
}

/** What's sung in a stretch, as [{ p, w }]. Long notes and ones on the beat count most; quick passing ones hardly do. */
export function sungIn(vocal, from, to, ppq) {
  const out = [];
  for (const n of vocal) {
    if (n.t >= to) break;
    const over = Math.min(n.t + n.d, to) - Math.max(n.t, from);
    // One sung just ahead of a chord, or let go just after it, belongs to its neighbour
    if (over <= 0 || (over < ppq / 4 && over < n.d / 2)) continue;
    const on = Math.abs(n.t / ppq - Math.round(n.t / ppq)) < 0.15;
    out.push({ p: n.p, w: (over / ppq) * (n.d >= ppq ? 1.3 : n.d < ppq / 2 ? (on ? 0.6 : 0.3) : 1) });
  }
  return out;
}

/** How much a chord rubs against what's sung over it: 0 is not at all, and past ROUGH you'd hear it. */
export function roughness(chord, sung) {
  const all = sung.reduce((n, s) => n + s.w, 0);
  if (!all || !chord || chord.rest) return 0;
  return sung.reduce((n, s) => n + rub(chord, s.p) * s.w, 0) / all;
}
export const ROUGH = 0.34;

/** What a voicing pays for each of its notes that would sit on the voice, for `voice` in theory.js */
export function offTheVoice(sung) {
  const all = sung.reduce((n, s) => n + s.w, 0);
  if (!all) return undefined;
  return (p) => sung.reduce((n, s) => {
    const by = p - s.p;
    return n + (s.w / all) * (Math.abs(by) === 1 ? 7 : Math.abs(by) <= 2 ? 4 : by > 0 && by < 9 ? 1.5 : 0);
  }, 0);
}

const BUSY = ['melody', 'fancy', 'tinkle'];

/**
 * Moves a part out of the voice's way. Notes a semitone from what's sung, in any octave, go to
 * another chord note; ones on top of the voice go an octave down; everything is softer under it;
 * and tunes and finger work wait for the gaps. A left hand below `lo` is a bass, and keeps its notes. notes: [{ t, d, p, v, chord, busy }].
 */
export function makeRoom(notes, vocal, { ppq, lo, solo }) {
  const out = [];
  const kept = new Map(); // what's been struck at each moment
  let k = 0;
  const longest = vocal.reduce((n, v) => Math.max(n, v.d), 0);
  for (const n of [...notes].sort((a, b) => a.t - b.t || a.p - b.p)) {
    while (k < vocal.length && vocal[k].t + longest <= n.t) k++;
    const with_ = [];
    for (let i = k; i < vocal.length && vocal[i].t < n.t + n.d; i++) {
      const s = vocal[i];
      const over = Math.min(s.t + s.d, n.t + n.d) - Math.max(s.t, n.t);
      if (over >= Math.min(ppq / 4, n.d / 2) && over > 0) with_.push(s);
    }
    const busy = BUSY.includes(n.style);
    if (!with_.length) {
      out.push(busy && solo ? { ...n, v: Math.min(127, n.v + 5) } : n); // its turn to be heard
      continue;
    }
    // Off the beat, a second tune only gets in the way
    if (busy && Math.abs(n.t / ppq - Math.round(n.t / ppq)) > 0.12) continue;
    const semitone = (p) => with_.some((s) => [1, 11].includes(mod12(p - s.p)));
    const onTop = (p) => with_.some((s) => Math.abs(p - s.p) <= 2);
    const here = kept.get(n.t) ?? kept.set(n.t, []).get(n.t);
    const free = (p) => !here.includes(p) && !semitone(p) && !onTop(p);
    let { p } = n;
    const left = n.p < lo;
    if (!left && semitone(p) && n.chord && !n.chord.rest) {
      const others = n.chord.iv.map((v) => near(mod12(n.chord.root + v), p)).filter((q) => q >= lo && free(q)).sort((a, b) => Math.abs(a - p) - Math.abs(b - p));
      if (others.length) [p] = others;
      else if (here.length) continue; // the rest of the chord says enough
    }
    if (onTop(p) && p - 12 >= lo && !here.includes(p - 12)) p -= 12;
    here.push(p);
    out.push({ ...n, p, v: Math.max(1, Math.round(n.v * (busy ? 0.78 : onTop(p) ? 0.8 : 0.9))) });
  }
  return out;
}
