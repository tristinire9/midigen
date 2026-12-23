// Listens to MIDI that's already there: its chords, key, tune, touch, pedal and timing, so a new
// part can be written to go with it. docs/accompany.md says where the method comes from.
import { parseChord, parseProgression, noteName, usesFlats, scaleOf, mod12, keyName } from './theory.js';
import { ringOn } from './engine.js';
import { INSTRUMENTS } from './presets.js';
import { findGrid, nearest, pedalMoves } from './fix.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

// Krumhansl and Kessler's probe-tone ratings: how well each note fits a key, from its keynote up
const FITS = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};
const KEYS = ['major', 'minor'].flatMap((mode) => Array.from({ length: 12 }, (_, tonic) => {
  const f = Array.from({ length: 12 }, (_, p) => FITS[mode][mod12(p - tonic)]);
  const m = mean(f);
  const size = Math.sqrt(f.reduce((s, x) => s + (x - m) ** 2, 0));
  return { tonic, mode, fit: f.map((x) => (x - m) / size) };
}));

// Chords it can name, and how much clearer each must be than a plain one
const KINDS = [['', 0], ['m', 0], ['7', 0.05], ['m7', 0.05], ['maj7', 0.05], ['dim', 0.1], ['m7b5', 0.08], ['dim7', 0.1], ['sus4', 0.18], ['sus2', 0.28], ['aug', 0.16], ['6', 0.34], ['m6', 0.34]]
  .map(([q, cost]) => ({ q, cost, iv: parseChord(`C${q}`).iv }));
const CHORDS = Array.from({ length: 12 }, (_, root) => KINDS.map((k) => ({ root, ...k, pcs: k.iv.map((v) => mod12(root + v)) }))).flat();

/** The best path through a row of choices. gain[i][s]: how well choice s suits place i. cost[i]: of changing there. */
export function bestPath(gain, cost) {
  const from = [];
  let now = [...gain[0]];
  for (let i = 1; i < gain.length; i++) {
    let top = 0;
    for (let s = 1; s < now.length; s++) if (now[s] > now[top]) top = s;
    const jump = now[top] - cost[i];
    const back = new Int16Array(now.length);
    now = now.map((v, s) => { const stay = v >= jump; back[s] = stay ? s : top; return (stay ? v : jump) + gain[i][s]; });
    from.push(back);
  }
  const path = [now.indexOf(Math.max(...now))];
  for (let i = from.length - 1; i >= 0; i--) path.unshift(from[i][path[0]]);
  return path;
}

/**
 * parts: [{ inst, notes: [{ t, d, p, v }], cc }]. opts: { ppq, bar and length in ticks, meter, pedalIn }.
 * Returns what the composer in accompany.js needs. Throws if there's no harmony to follow.
 */
export function listen(parts, { ppq, bar, length, meter, pedalIn = 64 }) {
  const tuned = parts.filter((p) => !INSTRUMENTS[p.inst]?.drums && p.notes.length);
  if (!tuned.length) throw new Error('There’s nothing to follow here. Pick a track with notes: drums have no chords.');
  const pulse = meter[1] === 8 && meter[0] % 3 === 0 ? ppq * 1.5 : (ppq * 4) / meter[1]; // the beat you'd tap
  const slot = pulse === ppq * 1.5 ? ppq / 2 : pulse / 2;

  // Every note, with how long the pedal lets it ring
  const feet = tuned.map((p) => pedalMoves(p.cc, pedalIn));
  const notes = tuned.flatMap((p, i) => {
    const rung = ringOn(p.notes, feet[i], length);
    return p.notes.map((n, k) => ({ t: n.t, p: n.p, v: n.v, end: n.t + n.d, rings: rung[k].t + rung[k].d }));
  }).sort((a, b) => a.t - b.t || a.p - b.p);
  const last = Math.max(...notes.map((n) => n.end));
  for (const n of notes) n.rings = Math.min(n.rings, Math.max(n.end, last + pulse * 2));

  const groups = [];
  for (const n of notes) {
    const g = groups.at(-1);
    if (g && n.t - g.t < ppq / 10) { g.notes.push(n); g.top = Math.max(g.top, n.p); g.low = Math.min(g.low, n.p); } else groups.push({ t: n.t, notes: [n], top: n.p, low: n.p });
  }
  const times = groups.map((g) => g.t);
  const grid = findGrid(times, ppq);
  // Not played to the click: then only what was struck says where anything is
  const free = groups.length > 7 && grid.fit > 0.8;
  for (const g of groups) g.on = free ? g.t : nearest(g.t, ppq, grid.points);

  const { chords, keys, first } = harmony(notes, { ppq, bar, slot, pulse, length, meter, strikes: free ? times : null });
  const heard = {
    ppq, bar, length, meter, pulse, notes, groups, grid, free, keys, first,
    chords: chords.map((c) => ({ ...c, t: Math.max(0, c.t), end: Math.min(length, c.end) })),
  };
  heard.key = homeKey(heard);
  for (const c of heard.chords) if (!c.rest) c.n = spell(c, heard);
  finishUp(heard, tuned, feet);
  return heard;
}

// strikes: when anything was struck, if there's no beat to go by. The chords can then only change there.
function harmony(notes, { ppq, bar, slot, pulse, length, meter, strikes }) {
  // Players land a little either side of the line: near it counts as on it
  const snap = (t) => { if (strikes) return t; const k = Math.round(t / slot); return Math.abs(t - k * slot) < slot * 0.22 ? k * slot : t; };
  const last = Math.min(length, Math.max(...notes.map((n) => snap(n.rings))));
  const edges = strikes ? [...new Set([0, ...strikes.filter((t) => t < last), last])] : Array.from({ length: Math.max(1, Math.ceil(last / slot)) + 1 }, (_, k) => k * slot);
  const count = edges.length - 1;
  const slotAt = (t) => { if (!strikes) return Math.max(0, Math.floor(t / slot)); let k = 0; while (k < count - 1 && edges[k + 1] <= t) k++; return k; };
  const pc = Array.from({ length: count }, () => new Float64Array(12));
  const low = new Array(count).fill(null);
  // A new bass note on a bar line starts afresh, even over a pedal that was never cleared
  const fresh = notes.filter((n) => n.p < 55 && snap(n.t) % bar === 0).map((n) => snap(n.t));
  for (const n of notes) {
    const a = snap(n.t);
    const held = Math.max(a + 1, snap(n.end));
    const rung = Math.max(held, Math.min(snap(n.rings), fresh.find((t) => t > a) ?? Infinity));
    // The left hand says more about the harmony than a passing note in the tune
    const w = Math.sqrt(n.v / 80) * (n.p < 60 ? 1.2 : n.p > 76 ? 0.7 : 1);
    for (let k = slotAt(a); k < count && edges[k] < rung; k++) {
      const wide = Math.max(1, edges[k + 1] - edges[k]);
      const over = (from, to) => Math.max(0, Math.min(to, edges[k + 1]) - Math.max(from, edges[k])) / wide;
      // What only the pedal holds is dying away, and may belong to the chord before
      const x = over(a, held) + over(held, rung) * 0.35 * 0.5 ** (Math.max(0, edges[k] + wide / 2 - held) / (ppq * 2));
      if (x < 0.02) continue;
      pc[k][n.p % 12] += x * w;
      if (x > 0.25 && (low[k] === null || n.p < low[k])) low[k] = n.p;
    }
  }

  const bars = Math.ceil(edges[count] / bar);
  const perBar = Array.from({ length: bars }, () => new Float64Array(12));
  pc.forEach((x, k) => { const b = Math.floor(edges[k] / bar); for (let i = 0; i < 12; i++) perBar[b][i] += x[i]; });
  const keyGain = perBar.map((_, b) => {
    const sum = new Array(12).fill(0);
    for (let j = Math.max(0, b - 3); j <= Math.min(bars - 1, b + 3); j++) for (let i = 0; i < 12; i++) sum[i] += perBar[j][i] / (1 + Math.abs(j - b) * 0.3);
    const m = mean(sum);
    const size = Math.sqrt(sum.reduce((s, x) => s + (x - m) ** 2, 0)) || 1;
    return KEYS.map((k) => k.fit.reduce((s, f, i) => s + (f * (sum[i] - m)) / size, 0));
  });
  const keys = bestPath(keyGain, keyGain.map(() => 1.2)).map((k) => KEYS[k]);
  const scales = keys.map((k) => new Set(scaleOf(k)));

  const rest = CHORDS.length;
  const gain = pc.map((x, k) => {
    const all = x.reduce((a, b) => a + b, 0);
    if (all < 0.08) return [...CHORDS.map(() => 0), 0.22];
    const scale = scales[Math.floor(edges[k] / bar)];
    const sure = Math.min(1, all / 1.5);
    const out = CHORDS.map((c) => {
      let s = -c.cost;
      let inside = 0;
      c.pcs.forEach((p, i) => {
        inside += x[p];
        if (x[p] / all < 0.04) s -= c.iv[i] === 7 ? 0.06 : i > 2 ? 0.3 : 0.17;
        if (!scale.has(p)) s -= 0.05;
      });
      s += (2 * inside) / all - 1;
      if (low[k] !== null) { const b = low[k] % 12; const w = low[k] < 57 ? 1 : 0.4; s += w * (b === c.root ? 0.28 : c.pcs.includes(b) ? 0.02 : -0.15); }
      return s * sure;
    });
    out.push(-0.3);
    return out;
  });
  // Chords change most on the bar line, then halfway, then on a beat, and seldom between
  const cost = gain.map((_, k) => {
    if (strikes) return 0.6;
    const t = edges[k];
    if (t % bar === 0) return 0.45;
    if (meter[0] % 2 === 0 && t % (bar / 2) === 0) return 0.75;
    return t % pulse === 0 ? 1.15 : 1.9;
  });
  const path = bestPath(gain, cost);

  const chords = [];
  path.forEach((s, k) => {
    const was = chords.at(-1);
    if (was?.s === s) { was.end = edges[k + 1]; return; }
    chords.push({ s, t: edges[k], end: edges[k + 1], ...(s === rest ? { rest: true, n: 'NC' } : { root: CHORDS[s].root, q: CHORDS[s].q, iv: CHORDS[s].iv }) });
  });
  // Nothing has been played before the first note, whatever comes after
  const start = snap(notes[0].t);
  if (!chords[0].rest && start - chords[0].t > slot * 0.9) { chords.unshift({ rest: true, n: 'NC', t: chords[0].t, end: start }); chords[1].t = start; }
  for (const c of chords) {
    if (c.rest) continue;
    // Whichever chord note stays at the bottom, if a left hand put it there
    const under = new Map();
    for (let k = slotAt(c.t); k < count && edges[k] < c.end; k++) if (low[k] !== null && low[k] < 55) under.set(low[k] % 12, (under.get(low[k] % 12) ?? 0) + edges[k + 1] - edges[k]);
    const [b, n] = [...under].sort((x, y) => y[1] - x[1])[0] ?? [];
    c.bass = b !== undefined && n > (c.end - c.t) * 0.6 && c.iv.some((v) => mod12(c.root + v) === b) ? b : c.root;
  }
  return { chords, keys, first: Math.floor((notes[0].t + slot / 4) / bar) };
}

// A scale is shared by a major key and a minor one. Which is home shows in where the chords rest,
// and most of all in where the fifth chord leads.
function homeKey({ chords, keys }) {
  const often = [...new Set(keys)].map((k) => [k, keys.filter((x) => x === k).length]).sort((a, b) => b[1] - a[1])[0][0];
  const major = often.mode === 'major' ? often.tonic : mod12(often.tonic + 3);
  const list = chords.filter((c) => !c.rest);
  const all = list.reduce((s, c) => s + c.end - c.t, 0) || 1;
  const score = ({ tonic, mode }) => list.reduce((s, c, i) => {
    if (c.root !== tonic || !c.iv.includes(mode === 'major' ? 4 : 3)) return s;
    const led = i && list[i - 1].root === mod12(tonic + 7) && list[i - 1].iv.includes(4);
    return s + (c.end - c.t) / all + (led ? 0.25 : 0) + (i === 0 ? 0.1 : 0) + (i === list.length - 1 ? 0.15 : 0);
  }, mode === often.mode ? 0.05 : 0);
  return [{ tonic: major, mode: 'major' }, { tonic: mod12(major + 9), mode: 'minor' }].sort((x, y) => score(y) - score(x))[0];
}

const spell = (c, { key }) => noteName(c.root, usesFlats(key)) + c.q + (c.bass !== c.root ? `/${noteName(c.bass, usesFlats(key))}` : '');

function finishUp(heard, tuned, feet) {
  const { groups, notes, ppq, bar, pulse, length } = heard;
  // The tune: whatever is highest, while no higher key is still held
  const tune = [];
  for (const g of groups) {
    const n = g.notes.find((x) => x.p === g.top);
    const over = tune.at(-1);
    if (over && over.end > g.t + ppq / 8 && over.p > n.p) continue;
    if (over) over.until = Math.min(over.end, g.t);
    tune.push(n);
  }
  for (const n of tune) n.until ??= n.end;
  heard.tune = tune;
  heard.low = groups.filter((g) => g.low < 60).map((g) => ({ on: g.on, t: g.t, p: g.low, v: g.notes.find((n) => n.p === g.low).v }));

  const bars = Math.ceil(length / bar);
  heard.loud = Array.from({ length: bars }, () => null);
  heard.busy = Array.from({ length: bars }, () => 0);
  for (let b = 0; b < bars; b++) {
    const here = groups.filter((g) => g.on >= b * bar && g.on < (b + 1) * bar);
    if (here.length) heard.loud[b] = mean(here.flatMap((g) => g.notes.map((n) => n.v)));
    heard.busy[b] = (here.length * pulse) / bar;
  }
  heard.usual = mean(notes.map((n) => n.v));
  // How long notes last, as a share of the time to the next: near 1 is joined, near 0.3 is clipped
  const joined = tune.slice(0, -1).map((n, i) => [n.end - n.t, Math.max(1, tune[i + 1].t - n.t)]).filter(([, step]) => step < pulse * 2.5).map(([d, step]) => Math.min(1.2, d / step));
  heard.joined = joined.length > 3 ? median(joined) : 0.9;

  const down = feet.flatMap((m) => m.flatMap((x, i) => (x.down ? [[x.t, m[i + 1]?.t ?? length]] : [])));
  heard.pedalled = clamp(down.reduce((s, [a, b]) => s + b - a, 0) / Math.max(1, notes.at(-1).end - notes[0].t), 0, 1);
  const lifts = feet.flat().filter((m) => !m.down).map((m) => m.t);
  const real = heard.chords.slice(1).filter((c) => !c.rest);
  heard.clears = lifts.length && real.length ? real.filter((c) => lifts.some((t) => Math.abs(t - c.t) < ppq * 0.45)).length / real.length : 0;
  heard.lifts = lifts.length;
  heard.inst = tuned[0].inst;
  // By bar, so what's sounding at a moment is quick to find
  heard.index = Array.from({ length: bars + 1 }, () => []);
  for (const n of notes) for (let b = Math.floor(n.t / bar); b <= bars && b * bar < n.end; b++) heard.index[b].push(n);
}

/** Chords as text, a bar at a time, from the bar the music starts in */
export function chordText({ chords, bar, ppq, pulse, first }) {
  const bars = [];
  const unit = pulse === ppq * 1.5 ? ppq / 2 : pulse;
  const end = chords.at(-1).end;
  for (let from = first * bar; from < end; from += bar) {
    const to = from + bar;
    const here = chords.filter((c) => c.t < to && c.end > from).map((c) => ({ n: c.n, len: Math.min(c.end, to) - Math.max(c.t, from) }));
    const total = here.reduce((s, c) => s + c.len, 0);
    if (total < bar) { if (here.at(-1)?.n === 'NC' || !here.length) here.push({ n: 'NC', len: bar - total }); else here.at(-1).len += bar - total; }
    const even = here.every((c) => Math.abs(c.len - bar / here.length) < 1);
    bars.push(here.map((c) => (even ? c.n : `${c.n}:${+(c.len / unit).toFixed(2)}`)).join(' '));
  }
  // An empty bar at the end is only the last chord dying away
  while (bars.length > 1 && bars.at(-1) === 'NC') bars.pop();
  return bars.join(' | ');
}

/** Puts chords the user has typed in place of the ones it heard */
export function useChords(heard, text) {
  const { bar, ppq, pulse, first, length } = heard;
  const { chords, bad } = parseProgression(text, bar / ppq, pulse === ppq * 1.5 ? 0.5 : pulse / ppq);
  if (bad.length) throw new Error(`Can’t read ${bad.join(', ')}. Try Am, Cmaj7 or G7/B.`);
  if (!chords.length) throw new Error('Write at least one chord.');
  let t = first * bar;
  const out = t ? [{ t: 0, end: t, rest: true, n: 'NC' }] : [];
  for (const { n, len } of chords) {
    const c = parseChord(n);
    const end = Math.min(length, t + Math.round(len * ppq));
    const was = out.at(-1);
    if (t < length) { if (was?.n === n) was.end = end; else out.push(c.rest ? { t, end, rest: true, n: 'NC' } : { t, end, root: c.root, bass: c.bass, iv: c.iv, n }); }
    t = end;
  }
  if (t < length && !out.at(-1).rest) out.at(-1).end = Math.min(length, Math.max(t, heard.chords.at(-1).end));
  return { ...heard, chords: out, key: homeKey({ chords: out, keys: heard.keys }) };
}

/**
 * Puts chords the user has laid out in place of the ones it heard: [{ n, from, to, style }], in ticks.
 * One that can't be read is silent, with ok false. Music past the last of them keeps the chords it was heard with.
 */
export function placeChords(heard, list) {
  const { length } = heard;
  const out = [];
  for (const { n, from, to, style } of list) {
    if (from >= length) break;
    const c = parseChord(n);
    const at = { t: from, end: Math.min(length, to), n, ...(style ? { style } : {}) };
    out.push(!c || c.rest ? { ...at, rest: true, ok: !!c } : { ...at, root: c.root, bass: c.bass, iv: c.iv });
  }
  const end = out.at(-1)?.end ?? 0;
  for (const c of heard.chords) if (c.end > end) out.push({ ...c, t: Math.max(c.t, end) });
  return { ...heard, chords: out, key: homeKey({ chords: out, keys: heard.keys }) };
}

/** What it noticed, in words */
export function describeListening(h) {
  const out = [];
  const list = h.chords.filter((c) => !c.rest);
  const keys = new Set(h.keys.map((k) => scaleOf(k).sort((a, b) => a - b).join()));
  out.push(`In ${keyName(h.key)}${keys.size > 1 ? ', moving to other keys on the way' : ''}. ${list.length} chord${list.length === 1 ? '' : 's'}.`);
  const touch = h.usual < 55 ? 'softly' : h.usual > 90 ? 'loudly' : 'at a medium level';
  const join = h.joined > 0.8 ? 'smoothly' : h.joined < 0.5 ? 'with short notes' : 'with some space between notes';
  const pedal = h.pedalled < 0.1 ? 'without pedal' : h.clears > 0.6 ? 'with the pedal changing with the chords' : h.lifts < 2 ? 'with the pedal left down' : 'with the pedal';
  out.push(`Played ${touch}, ${join} and ${pedal}.`);
  if (h.free) out.push('It wasn’t played to the song’s tempo, so new parts land where its notes do.');
  else if (h.grid.swing > 0.57) out.push('It swings, so new parts will too.');
  return out;
}
