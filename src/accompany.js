// Writes a new part to go with one that's already there. listen.js hears it; this chooses the
// notes. The rules, and where they come from, are in docs/accompany.md.
import { mod12, scaleOf, noteName, usesFlats } from './theory.js';
import { INSTRUMENTS, MOODS, BEATS } from './presets.js';
import { PIANO, gauss, wander } from './feel.js';
import { rng, tidy, footwork } from './engine.js';
import { shapePart } from './shape.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const EPS = 1e-6;

export const LINES = {
  auto: 'Suits the style',
  roots: 'Long root notes', lock: 'Follow the left hand', groove: 'The style’s own rhythm', rootFifth: 'Root and fifth',
  octaves: 'Octave bounce', melodic: 'Melodic, with passing notes', walking: 'Walking line',
  held: 'Held chords', counter: 'Countermelody', rhythm: 'Rhythmic chords', short: 'Short, repeated notes', arp: 'Arpeggio',
};
const BASS = ['auto', 'roots', 'lock', 'groove', 'rootFifth', 'octaves', 'melodic', 'walking'];
const UPPER = ['auto', 'held', 'counter', 'rhythm', 'short', 'arp'];
export const linesFor = (inst) => (INSTRUMENTS[inst].bass ? BASS : UPPER);
export const ACCOMPANISTS = Object.keys(INSTRUMENTS).filter((i) => !INSTRUMENTS[i].drums);

// beat: whose rhythm it borrows. bass, upper: the usual lines. strict: how much parallel fifths and
// octaves matter. rich: whether held chords may take a seventh or ninth.
export const MANNERS = {
  match: { name: 'Same as the track', bass: 'lock', upper: 'held', strict: 1 },
  ballad: { name: 'Ballad', beat: 'ballad', bass: 'roots', upper: 'held', strict: 1 },
  pop: { name: 'Pop', beat: 'pop', bass: 'groove', upper: 'held', strict: 0.5 },
  rock: { name: 'Rock', beat: 'rock', bass: 'groove', upper: 'rhythm', strict: 0 },
  cinematic: { name: 'Cinematic', beat: 'ballad', bass: 'roots', upper: 'held', strict: 1 },
  classical: { name: 'Classical', beat: 'ballad', bass: 'melodic', upper: 'held', strict: 2.5 },
  jazz: { name: 'Jazz', beat: 'jazz', bass: 'walking', upper: 'rhythm', strict: 0.3, rich: true, swing: 0.64 },
  bossa: { name: 'Bossa nova', beat: 'bossa', bass: 'rootFifth', upper: 'rhythm', strict: 0.3, rich: true },
  funk: { name: 'Funk', beat: 'funk', bass: 'groove', upper: 'rhythm', strict: 0 },
  hiphop: { name: 'Hip-hop', beat: 'hiphop', bass: 'groove', upper: 'held', strict: 0.3, rich: true },
  house: { name: 'House', beat: 'house', bass: 'groove', upper: 'rhythm', strict: 0 },
  reggae: { name: 'Reggae', beat: 'reggae', bass: 'groove', upper: 'rhythm', strict: 0 },
};
const PLAIN = { name: 'As the track is', vel: 0, range: 1, shift: 0, legato: 0.92, colour: [] };
export const FEELINGS = { match: PLAIN, ...MOODS };

/** Which line `auto` comes to */
export function lineFor({ inst, line, style, mood }) {
  if (line !== 'auto' && linesFor(inst).includes(line)) return line;
  const I = INSTRUMENTS[inst];
  const M = MANNERS[style];
  if (I.bass) return M.bass;
  if (['wind', 'lead'].includes(inst)) return 'counter';
  if (inst === 'pluck') return 'arp';
  if (['piano', 'epiano', 'guitar'].includes(inst)) return M.upper === 'held' ? 'arp' : 'rhythm';
  if (inst === 'strings' && ['tense', 'energetic', 'epic'].includes(mood) && ['cinematic', 'rock', 'house'].includes(style)) return 'short';
  return M.upper;
}

// The lowest a pair of notes can sit and still be told apart, by the interval between them
const LOWEST = [0, 52, 51, 48, 47, 45, 35, 37, 41, 41, 41, 41];
export const muddy = (low, high) => high - low < 12 && low < LOWEST[high - low];

const rubs = (a, b) => { const d = Math.abs(a - b); return d % 12 === 1 || d % 12 === 11 ? (d < 14 ? 1 : 0.4) : 0; };

/** Beats for which a pitch would sit a semitone from something else that's sounding */
function rub(heard, others, p, from, to) {
  const { index, bar, ppq } = heard;
  let x = 0;
  for (let b = Math.floor(from / bar); b * bar < to && b < index.length; b++) {
    const a = Math.max(from, b * bar);
    const z = Math.min(to, (b + 1) * bar);
    for (const n of index[b]) { const over = Math.min(n.end, z) - Math.max(n.t, a); if (over > 0) x += rubs(p, n.p) * over; }
  }
  for (const n of others) { if (n.t >= to) break; const over = Math.min(n.t + n.d, to) - Math.max(n.t, from); if (over > 0) x += rubs(p, n.p) * over; }
  return x / ppq;
}

/** The cheapest way through a row of choices, looking at each and at every step between two */
function cheapest(rows, step) {
  let now = rows[0].map((c) => c.cost);
  const from = [];
  for (let i = 1; i < rows.length; i++) {
    const back = [];
    now = rows[i].map((c, j) => {
      let top = Infinity;
      rows[i - 1].forEach((b, k) => { const x = now[k] + (now[k] >= top ? 0 : step(b, c, i)); if (x < top) { top = x; back[j] = k; } });
      return top + c.cost;
    });
    from.push(back);
  }
  let j = now.indexOf(Math.min(...now));
  const out = [rows.at(-1)[j]];
  for (let i = from.length - 1; i >= 0; i--) { j = from[i][j]; out.unshift(rows[i][j]); }
  return out;
}

const tonesOf = (c) => c.iv.map((v) => mod12(c.root + v));
// Notes that go with a chord: the key's, bent to the chord's own
function scaleAt(heard, c, t) {
  const tones = tonesOf(c);
  const key = heard.keys[Math.min(heard.keys.length - 1, Math.floor(t / heard.bar))] ?? heard.key;
  const s = scaleOf(key).filter((p) => tones.includes(p) || !tones.some((x) => !scaleOf(key).includes(x) && [1, 11].includes(mod12(x - p))));
  return new Set([...s, ...tones]);
}

/**
 * heard: from listen(). want: { inst, mood, style, line, density 0-2, octave, seed }.
 * opts: { msPerTick(t), fadeCc, fades, pedalOut, others: notes of other new parts, bass: whether one of them is a bass }.
 * Returns { line, notes, cc, says }.
 */
export function accompany(heard, want, opts) {
  const I = INSTRUMENTS[want.inst];
  const mood = FEELINGS[want.mood] ?? PLAIN;
  const manner = MANNERS[want.style] ?? MANNERS.match;
  const line = lineFor(want);
  const chords = heard.chords.filter((c) => !c.rest && c.end > c.t);
  if (!chords.length) throw new Error('There are no chords to follow yet.');
  const others = [...(opts.others ?? [])].sort((a, b) => a.t - b.t);
  const ctx = {
    heard, want, I, mood, manner, line, chords, others, density: want.density ?? 1, shift: (want.octave ?? 0) * 12,
    hasBass: opts.bass || heard.low.length > chords.length * 0.6, rand: rng((want.seed ?? 1) * 7919 + want.inst.length * 131), msPerTick: opts.msPerTick, tally: {},
  };
  ctx.runs = runsOf(ctx);
  return perform(ctx.runs.flatMap((run) => (I.bass ? bassPart(run) : run.line === 'counter' ? counter(run) : chordal(run))), ctx, opts);
}

// Neighbouring chords played the same way. One with a style of its own gets that style's usual line.
function runsOf(ctx) {
  const runs = [];
  for (const c of ctx.chords) {
    const style = MANNERS[c.style] ? c.style : '';
    if (runs.at(-1)?.style === style) { runs.at(-1).chords.push(c); continue; }
    const want = style ? { ...ctx.want, style, line: 'auto' } : ctx.want;
    if (runs.length) runs.at(-1).after = c;
    runs.push({ ...ctx, style, want, manner: style ? MANNERS[style] : ctx.manner, line: lineFor(want), chords: [c], after: null });
  }
  return runs;
}

// ---- When

/** The beat's pattern in this meter, as sixteenths, or null where the style has none that fits, or there's no beat */
function patternFor({ heard, manner }, which) {
  if (heard.free) return null;
  const six = (heard.bar / heard.ppq) * 4;
  const fits = (id) => { const p = id && BEATS[id][which]; return p && BEATS[id].meter[0] * (16 / BEATS[id].meter[1]) === six && (heard.pulse === heard.ppq * 1.5) === (BEATS[id].meter[1] === 8) ? p : null; };
  return fits(manner.beat) ?? fits('waltz') ?? fits('sixeight') ?? (six === 16 ? BEATS.ballad[which] : null);
}

// Hits of a pattern inside a chord. The first note of a chord always sounds, even one that came early.
function patternHits(c, pattern, { heard }) {
  const step = heard.ppq / 4;
  const out = [];
  for (let k = Math.ceil(c.t / step - EPS); k * step < c.end - EPS; k++) {
    const x = pattern[k % pattern.length];
    if (x !== 'x' && x !== 'X') continue;
    let d = 1;
    while (d < pattern.length && pattern[(k + d) % pattern.length] === '-') d++;
    out.push({ t: k * step, d: d * step, acc: x === 'X' ? 1.06 : 0.94 });
  }
  return arrive(c, out, step * 2);
}

function gridHits(c, step, ctx) {
  const { free, groups } = ctx.heard;
  const out = [];
  if (free) {
    // No beat to go by, so it lands where the player does, about as often as the step asks
    const at = [c.t];
    for (const g of groups) if (g.on - at.at(-1) >= step * 0.75 && c.end - g.on >= step * 0.4) at.push(g.on);
    return at.map((t, i) => ({ t, d: (at[i + 1] ?? c.end) - t, acc: i ? 1 : 1.04 }));
  }
  for (let k = Math.ceil(c.t / step - EPS); k * step < c.end - EPS; k++) out.push({ t: k * step, d: step, acc: 1 });
  return arrive(c, out, ctx.heard.ppq / 2);
}

function arrive(c, hits, near) {
  if (hits[0]?.t === c.t) return hits;
  const rest = hits.filter((h) => h.t >= c.t + near);
  return [{ t: c.t, d: (rest[0]?.t ?? c.end) - c.t, acc: 1.04 }, ...rest];
}

// ---- Bass

function bassPart(ctx) {
  const { heard, chords, line, density, I, shift, mood, manner, rand, others, after } = ctx;
  const { ppq, bar, pulse } = heard;
  const lo = I.lo + shift;
  const hi = I.hi + shift - 2;
  const center = I.center + shift + clamp(mood.shift, -3, 3) * 0.5;
  const pattern = line === 'groove' ? patternFor(ctx, 'bass') : null;
  const hits = [];
  chords.forEach((c, i) => {
    const follows = chords[i + 1] ?? after;
    const next = follows?.t === c.end ? follows : null;
    let mine;
    if (line === 'roots') mine = gridHits(c, [bar * 2, bar, bar / 2][density], ctx);
    else if (line === 'walking') mine = gridHits(c, density ? pulse : pulse * 2, ctx);
    else if (line === 'octaves') mine = gridHits(c, [pulse, ppq / 2, ppq / 4][density], ctx);
    else if (line === 'rootFifth') mine = gridHits(c, density === 2 ? pulse : bar % (pulse * 2) ? bar : bar / 2, ctx).flatMap((h) => (density === 1 && !heard.free && pulse === ppq && h.d >= ppq * 2 && c.end - h.t >= ppq * 2 ? [{ ...h, d: h.d - ppq / 2 }, { t: h.t + h.d - ppq / 2, d: ppq / 2, acc: 0.88, pickup: true }] : [h])).filter((h) => h.t < c.end);
    else if (line === 'melodic') mine = gridHits(c, [bar / 2, pulse, pulse][density], ctx).filter((h, k, all) => density === 2 || !density || k % 2 === 0 || k === all.length - 1);
    else if (pattern) mine = patternHits(c, density ? pattern : pattern.replace(/x/g, '-'), ctx);
    else mine = follow(c, ctx);
    mine = mine.filter((h) => h.t < c.end - ppq / 8);
    // Where there's time, the last note leads into the next chord
    const leads = next && next.bass !== c.bass && mine.length > 1 && ['walking', 'melodic'].includes(line);
    mine.forEach((h, k) => {
      const role = k === 0 ? 'arrive' : leads && k === mine.length - 1 ? 'lead'
        : line === 'roots' ? 'root' : line === 'octaves' ? (k % 2 ? 'octave' : 'root') : line === 'rootFifth' ? (h.pickup || k % 2 === 0 ? 'root' : 'fifth')
          : line === 'walking' || line === 'melodic' ? 'walk' : h.p !== undefined ? 'like' : k === mine.length - 1 && k > 1 && rand() < 0.35 ? 'fifth' : 'root';
      hits.push({ ...h, c, next, role, strong: heard.free ? k === 0 : h.t % (pulse * 2) < EPS });
    });
  });
  if (!hits.length) return [];
  hits.forEach((h, i) => { h.until = Math.min(h.c.end, hits[i + 1]?.t ?? h.c.end); });

  // Each hit's possible notes, then the smoothest line through them all
  const under = (h) => {
    let low = 127;
    for (let b = Math.floor(h.t / bar); b * bar < h.until && b < heard.index.length; b++) for (const n of heard.index[b]) if (n.t < h.until && n.end > h.t + 10) low = Math.min(low, n.p);
    return low;
  };
  const rows = hits.map((h) => {
    const { c, role } = h;
    const tones = tonesOf(c);
    const fifth = tones.find((_, i) => c.iv[i] >= 6 && c.iv[i] <= 8) ?? c.root;
    const scale = scaleAt(heard, c, h.t);
    const floor = under(h);
    const row = [];
    for (let p = lo; p <= hi; p++) {
      const pc = mod12(p);
      const known = tones.includes(pc);
      let cost = Math.abs(p - center) * 0.06 + (h.strong ? 0 : rand() * 0.15);
      if (role === 'arrive' || role === 'root') { if (pc !== c.bass) continue; }
      else if (role === 'octave') { if (pc !== c.bass) continue; }
      else if (role === 'fifth') { if (pc !== fifth) continue; }
      else if (role === 'like') cost += pc === c.bass ? 0.3 : pc === h.p % 12 && known ? 0 : pc === fifth ? 0.7 : Infinity;
      else if (role === 'walk') cost += pc === c.bass ? 0.5 : pc === fifth ? 0.35 : known ? 0.4 : scale.has(pc) ? (h.strong ? 2.2 : 0.7) : Infinity;
      else {
        // A step into the next chord: from its own scale, or a semitone away
        const gap = Math.min(mod12(pc - h.next.bass), mod12(h.next.bass - pc));
        cost += gap === 1 ? (scale.has(pc) ? 0 : manner.strict > 2 ? 1.5 : 0.4) : gap === 2 && scale.has(pc) ? 0.25 : gap === 5 && known ? 0.8 : known ? 1.6 : Infinity;
      }
      if (cost === Infinity) continue;
      if (h === hits.at(-1) && !known) cost += 3; // nothing left hanging at the end
      // It holds up the track, so it stays below it, and out of its way
      if (p > floor) cost += 2 + (p - floor) * 0.15;
      cost += Math.min(3, rub(heard, others, p, h.t, h.until) * (known ? 0.35 : 1.4));
      row.push({ p, h, cost });
    }
    return row.length ? row : [{ p: near(c.bass, center, lo, hi), h, cost: 5 }];
  });
  const path = cheapest(rows, (a, b) => {
    const jump = Math.abs(b.p - a.p);
    let cost = jump * 0.06;
    if (b.h.role === 'octave') return a.p + 12 === b.p ? 0 : 3;
    if (a.h.role === 'octave') return a.p - 12 === b.p ? 0 : cost + 0.4;
    if (jump === 0) cost += ['walking', 'melodic'].includes(line) ? 1.6 : 0;
    if (jump > 7 && jump !== 12) cost += 1.2;
    if (jump === 12) cost += 0.5;
    if (jump > 12) cost += 6;
    if (jump === 6) cost += 0.7;
    if (a.h.role === 'lead') cost += jump <= 2 ? 0 : jump === 5 || jump === 7 ? 0.5 : 3;
    // A passing note is passed through by step
    if (a.h.role === 'walk' && !tonesOf(a.h.c).includes(mod12(a.p)) && jump > 2) cost += 3;
    if (b.h.role === 'walk' && !tonesOf(b.h.c).includes(mod12(b.p)) && jump > 2) cost += 3;
    return cost;
  });
  const keep = { roots: 0.98, lock: 0.9, groove: 0.85, rootFifth: 0.88, octaves: 0.7, melodic: 0.95, walking: 0.93 }[line];
  return path.map(({ p, h }) => ({ t: h.t, end: h.t + Math.min(h.until - h.t, Math.max(h.d, line === 'groove' ? 0 : h.until - h.t)) * clamp(keep + (mood.legato - 0.92) * 0.6, 0.45, 1), p, acc: (h.acc ?? 1) * (h.role === 'arrive' ? 1.03 : h.role === 'lead' ? 0.93 : 1), c: h.c }));
}

const near = (pc, target, lo, hi) => { let n = target + mod12(pc - Math.round(target)); n = Math.round(n); if (n - target > 6) n -= 12; while (n < lo) n += 12; while (n > hi) n -= 12; return n; };

// The left hand's own rhythm, thinned to what a bass would play
function follow(c, ctx) {
  const { heard, density } = ctx;
  const { ppq, pulse, bar } = heard;
  const step = [pulse, ppq / 2, ppq / 4][density];
  const here = heard.low.filter((h) => h.on >= c.t - EPS && h.on < c.end - EPS);
  // Down in the left hand's own register, not the thumb filling in above it
  const base = here.length ? Math.min(...here.map((h) => h.p)) : 0;
  let hits = here.filter((h) => h.p <= base + (density === 2 ? 12 : 7) && (heard.free || Math.abs(h.on / step - Math.round(h.on / step)) < 0.02)).map((h) => ({ t: h.on, d: pulse, acc: 1, p: h.p }));
  if (!hits.length) hits = gridHits(c, density === 2 ? pulse : bar / 2, ctx);
  // Notes that come too fast to support anything are left to the track
  const gap = [pulse * 1.5, pulse * 0.9, pulse * 0.45][density];
  const out = [];
  for (const h of arrive(c, hits, ppq / 4)) if (!out.length || h.t - out.at(-1).t >= gap - EPS) out.push(h);
  return out;
}

// ---- Chords

function chordal(ctx) {
  const { heard, chords, line, density, I, mood, want, rand, tally } = ctx;
  const { ppq, bar, pulse } = heard;
  const sustained = !!I.fade;
  // Long chords are taken again at a bar line: a bow, a breath or a listener's ear runs out
  const most = heard.free ? Infinity : line === 'held' ? (density === 2 ? bar : bar * 2) : bar * 4;
  const spans = chords.flatMap((c) => {
    const cuts = [];
    let from = c.t;
    while (c.end - from > most * 1.01) { const to = Math.floor(from / bar) * bar + most; cuts.push({ c, t: from, end: to }); from = to; }
    if (c.end - from > ppq / 8) cuts.push({ c, t: from, end: c.end });
    return cuts;
  });
  const voiced = voicings(spans, ctx);
  if (line === 'held') {
    const out = [];
    let before = new Map();
    spans.forEach((s, i) => {
      const now = new Map();
      for (const p of voiced[i]) {
        const tied = before.get(p);
        // A note the next chord shares is held on, not struck again
        if (sustained && tied && s.end - tied.t <= bar * 2 + EPS && !(density === 2 && s.c === spans[i - 1].c)) { tied.end = s.end; tally.tied = (tally.tied ?? 0) + 1; now.set(p, tied); continue; }
        const n = { t: s.t, end: s.end, p, acc: 1, c: s.c, k: voiced[i].indexOf(p), of: voiced[i].length };
        out.push(n);
        now.set(p, n);
      }
      before = spans[i + 1]?.t === s.end ? now : new Map();
    });
    return out;
  }
  const out = [];
  const beatMs = ctx.msPerTick(0) * ppq;
  spans.forEach((s, i) => {
    const notes = voiced[i];
    const strike = (h, ps, share) => ps.forEach((p, k) => out.push({ t: h.t, end: h.t + Math.min(h.d, s.end - h.t) * share, p, acc: h.acc, c: s.c, k, of: ps.length }));
    if (line === 'rhythm') {
      const pattern = patternFor(ctx, 'comp');
      let hits = pattern ? patternHits(s, pattern, ctx) : gridHits(s, pulse, ctx);
      if (!density) hits = hits.filter((h, k) => k === 0 || h.acc > 1);
      if (density === 2) hits = hits.flatMap((h) => (h.d >= ppq * 0.99 ? [{ ...h, d: h.d / 2 }, { t: h.t + h.d / 2, d: h.d / 2, acc: 0.86 }] : [h])).filter((h) => h.t < s.end);
      // Where the track is already busy, the odd weak hit is left out
      hits = hits.filter((h, k) => k === 0 || h.acc > 1 || rand() > 0.12 + clamp((heard.busy[Math.floor(h.t / bar)] ?? 0) - 2, 0, 2) * 0.15);
      for (const h of hits) strike(h, notes, clamp(mood.legato * 0.95, 0.4, 1));
    } else if (line === 'short') {
      let step = [pulse, ppq / 2, ppq / 4][density];
      while ((step / ppq) * beatMs < 105) step *= 2; // faster than this and a section can't speak
      const eighths = step === ppq / 2 && bar === ppq * 4;
      gridHits(s, step, ctx).forEach((h) => {
        const k = Math.round((h.t % bar) / step);
        // Threes across the bar drive it on; otherwise the beats lead
        const push = eighths && !heard.free && ['epic', 'energetic', 'tense'].includes(want.mood) ? [0, 3, 6].includes(k) : h.t % pulse === 0;
        strike({ ...h, d: Math.min(h.d, step), acc: push ? 1.1 : 0.84 }, notes.slice(-3), Math.min(0.5, (260 / beatMs) * (ppq / step)));
      });
    } else {
      let step = [pulse, ppq / 2, ppq / 4][density];
      // Two busy hands at once is a blur, so it takes the pace the track leaves free
      if ((heard.busy[Math.floor(s.t / bar)] ?? 0) > 3 && step < ppq / 2) step = ppq / 2;
      while ((step / ppq) * beatMs < 85) step *= 2;
      const tones = [...notes, notes[0] + 12].filter((p) => p <= I.hi + 5);
      const run = ['sad', 'dreamy', 'romantic', 'chill'].includes(want.mood) || tones.length < 4 ? [...tones, ...tones.slice(1, -1).reverse()] : tones;
      gridHits(s, step, ctx).forEach((h, k) => out.push({ t: h.t, end: Math.min(s.end, h.t + step * clamp(mood.legato * 1.05, 0.5, 1)), p: run[k % run.length], acc: h.t % pulse === 0 ? 1.03 : 0.93, c: s.c, k: 0, of: 1 }));
    }
  });
  return out;
}

// Which notes of each chord, and in what order from the bottom, so that every voice moves little
function voicings(spans, ctx) {
  const { heard, I, density, mood, manner, line, shift, hasBass, others, want, tally } = ctx;
  const lo = I.lo + shift;
  const hi = I.hi + shift;
  const size = line === 'held' || line === 'arp' ? clamp([2, I.size > 3 ? 4 : 3, 4][density] - (I.size < 4 && density === 2 ? 1 : 0), 2, 4) : clamp(I.size, 2, density ? 4 : 3);
  const center = I.center + shift + mood.shift;
  const open = line === 'held' && size > 2 && (mood.open ?? ['cinematic', 'classical', 'ballad'].includes(want.style));
  const rich = density > 0 && line !== 'short' && (manner.rich || (mood.colour ?? []).length > 0);
  const rows = spans.map((s) => {
    const { c } = s;
    const beats = Math.max(0.5, (s.end - s.t) / heard.ppq);
    const tones = tonesOf(c);
    const at = (test) => tones.find((_, i) => test(c.iv[i] % 12, c.iv[i]));
    const third = at((v) => v === 3 || v === 4);
    const seventh = at((v) => v === 10 || v === 11);
    const weight = new Map(tones.map((p) => [p, rubPc(heard, p, s) / beats]));
    const pcs = [...tones];
    if (rich) {
      // A seventh or ninth, only if it's in the key and nothing in the track is a semitone from it
      const scale = scaleAt(heard, c, s.t);
      const wants = manner.rich ? [10, 11, 14] : (mood.colour ?? []).flatMap((x) => (x === 7 ? [10, 11] : [14]));
      for (const v of wants) {
        const p = mod12(c.root + v);
        if (pcs.length > 4 || pcs.includes(p) || !scale.has(p) || (v < 12 && seventh !== undefined) || tones.some((x) => mod12(p - x) === 1) || rubPc(heard, p, s) > 0.12) continue;
        if (v === 11 && c.root !== heard.key.tonic && mod12(c.root - heard.key.tonic) !== 5) continue;
        pcs.push(p);
        weight.set(p, 0);
        tally.added = (tally.added ?? 0) + 1;
      }
    }
    const tune = heard.tune.filter((n) => n.t < s.end && n.until > s.t);
    const top = tune.length ? tune.reduce((a, n) => a + n.p, 0) / tune.length : null;
    const pool = [];
    for (let p = Math.max(lo, center - 24); p <= Math.min(hi, center + 21); p++) if (pcs.includes(mod12(p))) pool.push(p);
    const all = [];
    const take = (from, got) => {
      if (got.length === size) { all.push(got); return; }
      for (let i = from; i < pool.length; i++) {
        const p = pool[i];
        const was = got.at(-1);
        if (was !== undefined) {
          const gap = p - was;
          if (gap > (got.length === 1 ? 16 : 12)) break; // only the lowest voice may stand apart
          if (gap < (p > 59 ? 2 : 3) || muddy(was, p)) continue;
        } else if (hasBass && muddyOver(c.bass, p)) continue;
        take(i + 1, [...got, p]);
      }
    };
    take(0, []);
    const judged = all.map((v) => {
      const has = v.map(mod12);
      const n = (p) => has.filter((x) => x === p).length;
      let cost = Math.abs(v.reduce((a, b) => a + b, 0) / size - center) * 0.16;
      if (third !== undefined && !n(third)) cost += 3;
      if (seventh !== undefined && !n(seventh)) cost += 1.6;
      if (third === undefined && c.iv.length > 2 && !n(tones[1])) cost += 2; // what makes it a sus
      if (!n(c.root)) cost += hasBass ? 0.25 : 1.4;
      if (third !== undefined && n(third) > 1) cost += 0.9;
      if (seventh !== undefined && n(seventh) > 1) cost += 1.5;
      for (const p of has) cost += (weight.get(p) ?? 0) * 1.6 + (tones.includes(p) ? 0 : 0.1);
      const span = v.at(-1) - v[0];
      cost += open ? Math.max(0, 14 - span) * 0.12 : Math.max(0, span - 14) * 0.1;
      // Below the tune, or clear above it, but not on top of it
      if (top !== null && line !== 'arp') { const d = v.at(-1) - top; cost += d > -3 && d < 5 ? (1 - Math.abs(d - 1) / 4) * 1.3 : d >= 5 ? 0.5 : 0; }
      return { v, cost };
    }).sort((a, b) => a.cost - b.cost).slice(0, 40);
    for (const x of judged) for (const p of x.v) x.cost += Math.min(2, (rub(heard, others, p, s.t, s.end) / beats) * 0.8);
    judged.sort((a, b) => a.cost - b.cost).splice(20);
    // Nothing fits, so whatever of the chord there is
    return judged.length ? judged.map((x) => ({ ...x, s })) : [{ v: pool.slice(0, size).length ? pool.slice(-size) : [near(c.root, center, lo, hi)], cost: 9, s }];
  });
  const path = cheapest(rows, (a, b) => leading(a.v, b.v, manner.strict, a.s.c.bass, b.s.c.bass) * (a.s.end === b.s.t ? 1 : 0.3));
  return path.map((x) => x.v);
}

// A chord's low third over its own bass note can be as muddy as one written out
const muddyOver = (bass, p) => { const low = p - (mod12(p - bass) || 12); return low >= 40 && muddy(low, p) && p < 48; };
// How long the track has notes a semitone from this one, in any octave
function rubPc(heard, pc, s) {
  let x = 0;
  for (let b = Math.floor(s.t / heard.bar); b * heard.bar < s.end && b < heard.index.length; b++) for (const n of heard.index[b]) {
    if ([1, 11].includes(mod12(n.p - pc))) x += Math.max(0, Math.min(n.end, s.end, (b + 1) * heard.bar) - Math.max(n.t, s.t, b * heard.bar));
  }
  return x / heard.ppq;
}

/** What it costs to go from one voicing to the next */
export function leading(a, b, strict, bassA, bassB) {
  let cost = 0;
  const n = Math.min(a.length, b.length);
  let up = 0;
  let down = 0;
  for (let i = 0; i < n; i++) {
    const d = b[i] - a[i];
    cost += Math.abs(d) * 0.22 + (Math.abs(d) > 5 ? 0.8 : 0) - (d === 0 ? 0.5 : 0);
    if (d > 0) up++;
    if (d < 0) down++;
    if (b[i] > (a[i + 1] ?? 128) || b[i] < (a[i - 1] ?? -1)) cost += 0.8; // voices crossing over
  }
  if (Math.max(up, down) === n && a.join() !== b.join()) cost += 0.6;
  for (let i = 0; i < n; i++) {
    if (b[i] === a[i]) continue;
    for (let j = i + 1; j < n; j++) if ((b[j] - a[j]) * (b[i] - a[i]) > 0 && (a[j] - a[i]) % 12 === (b[j] - b[i]) % 12 && [0, 7].includes((b[j] - b[i]) % 12)) cost += 2 * strict;
  }
  // The outside voices are the ones that are heard
  const [x, y] = [mod12(a.at(-1) - bassA), mod12(b.at(-1) - bassB)];
  if (x === y && [0, 7].includes(x) && a.at(-1) !== b.at(-1)) cost += 0.8 * strict;
  return cost;
}

// ---- Countermelody

function counter(ctx) {
  const { heard, chords, density, I, mood, shift, others, rand, manner } = ctx;
  const { ppq, bar, pulse, tune } = heard;
  const lo = I.lo + shift + 2;
  const hi = I.hi + shift - 5;
  const mid = tune.length ? tune.reduce((s, n) => s + n.p, 0) / tune.length : 72;
  // It takes the register the tune leaves: under it where there's room, otherwise over it
  const home = I.center + shift + mood.shift;
  const center = Math.abs(home - mid) > 6 ? home : clamp(mid - 9 >= lo + 5 ? mid - 9 : mid + 10, lo + 5, hi - 5);
  const on = tune.map((n) => n.t);
  const quiet = (t, d) => !on.some((x) => x > t - ppq / 6 && x < t + d - ppq / 6);
  const hits = [];
  chords.forEach((c) => {
    const step = density === 2 ? ppq / 2 : pulse;
    const gap = [bar / 2, pulse, ppq / 2][density];
    const arrives = { t: c.t, c, main: true };
    if (!hits.length || c.t - hits.at(-1).t >= gap * 0.75 || density === 2) hits.push(arrives);
    if (heard.free) return;
    for (let k = Math.floor(c.t / step + EPS) + 1; k * step < c.end - ppq / 4; k++) {
      const t = k * step;
      if (t - hits.at(-1).t < gap - EPS) continue;
      // It moves while the tune holds or rests, and holds while the tune moves
      const open = quiet(t, step);
      const strong = t % bar === 0 || (heard.meter[0] % 2 === 0 && t % (bar / 2) === 0);
      if (density === 0 ? strong && t % bar === 0 : open || (strong && t - hits.at(-1).t >= bar / 2)) hits.push({ t, c, main: strong });
    }
  });
  hits.forEach((h, i) => { h.end = Math.min(chords.at(-1).end, hits[i + 1]?.t ?? h.c.end, h.t + bar * 2); if (hits[i + 1] && hits[i + 1].t > h.end) h.end = Math.min(h.end, h.c.end); });
  let k = 0;
  for (const h of hits) { while (tune[k + 1] && tune[k + 1].t <= h.t + ppq / 8) k++; h.over = tune[k] && tune[k].t <= h.t + ppq / 8 && tune[k].until > h.t ? tune[k].p : null; }
  const rows = hits.map((h) => {
    const tones = tonesOf(h.c);
    const scale = scaleAt(heard, h.c, h.t);
    const long = h.end - h.t >= pulse * 1.5;
    const beats = (h.end - h.t) / ppq;
    const row = [];
    for (let p = lo; p <= hi; p++) {
      const pc = mod12(p);
      const known = tones.indexOf(pc);
      if (known < 0 && (!scale.has(pc) || h.main || long)) continue;
      // Thirds and sevenths say most about a chord
      let cost = Math.abs(p - center) * 0.08 + rand() * 0.35 + (known < 0 ? 0.35 : [3, 4, 10, 11].includes(h.c.iv[known] % 12) ? 0 : h.c.iv[known] === 0 ? 0.45 : 0.3);
      if (h.over !== null) { const d = Math.abs(p - h.over); cost += d === 0 ? 2.5 : d % 12 === 0 ? 1 : d < 3 ? 1.5 : [3, 4, 8, 9].includes(d % 12) ? -0.25 : 0; }
      cost += Math.min(4, (rub(heard, others, p, h.t, h.end) / Math.max(0.5, beats)) * 2.2);
      row.push({ p, h, cost, known: known >= 0 });
    }
    return row.length ? row : [{ p: near(h.c.root, center, lo, hi), h, cost: 5, known: true }];
  });
  const path = cheapest(rows, (a, b) => {
    const d = b.p - a.p;
    const jump = Math.abs(d);
    let cost = jump === 0 ? 1.3 : jump <= 2 ? 0 : jump <= 4 ? 0.35 : jump <= 7 ? 0.9 : jump === 12 ? 2 : 1.5 + jump * 0.25;
    if (jump === 6) cost += 1;
    if ((!a.known || !b.known) && jump > 2) cost += 4;
    if (a.h.over !== null && b.h.over !== null) {
      const t = b.h.over - a.h.over;
      if (t * d < 0) cost -= 0.3;
      // Moving in step with the tune at a fifth or octave makes one line of two
      if (t * d > 0 && [0, 7].includes(mod12(a.h.over - a.p)) && mod12(a.h.over - a.p) === mod12(b.h.over - b.p)) cost += 1.5 * Math.max(0.5, manner.strict);
    }
    return cost;
  });
  return path.map(({ p, h, known }) => ({ t: h.t, end: h.t + (h.end - h.t) * clamp(0.6 + mood.legato * 0.4, 0.5, 1), p, acc: h.main ? 1.02 : known ? 0.95 : 0.9, c: h.c }));
}

// ---- Playing it

function perform(raw, ctx, opts) {
  const { heard, I, want, mood, line, rand, runs, tally } = ctx;
  const { ppq, length, groups, grid, free, bar, pulse } = heard;
  const runAt = (t) => { let k = runs.length - 1; while (k && runs[k].chords[0].t > t + EPS) k--; return runs[k]; };
  const ms = opts.msPerTick;
  // The off-beat goes where the track puts it. With none to hear, where the style does.
  const offs = groups.filter((g) => Math.abs((g.on / ppq) % 1 - 0.5) < 0.2).length;
  const swingOf = ({ manner }) => (pulse === ppq * 1.5 || free ? 0.5 : grid.swing ?? (['3', '6'].includes(grid.id) && manner.swing ? 2 / 3 : offs < 4 ? manner.swing ?? 0.5 : 0.5));
  const bend = (t) => { const swing = swingOf(runAt(t)); if (swing === 0.5) return t; const n = Math.floor(t / ppq + EPS); const x = Math.max(0, t / ppq - n); return (n + (x < 0.5 ? x * 2 * swing : swing + (x - 0.5) * 2 * (1 - swing))) * ppq; };

  // How far from the line the player is, there and then
  let j = 0;
  const reach = free ? ppq * 0.6 : ppq * 0.13;
  const lag = (t) => {
    while (j && groups[j].t > t) j--;
    while (groups[j + 1] && Math.abs(groups[j + 1].t - t) <= Math.abs(groups[j].t - t)) j++;
    const g = groups[j];
    if (Math.abs(g.t - t) < reach) return g.t - t; // land with it
    if (free) return 0;
    let sum = 0;
    let all = 0.6;
    for (let k = Math.max(0, j - 3); k <= Math.min(groups.length - 1, j + 3); k++) { const w = Math.exp(-(((groups[k].t - t) / ppq) ** 2) / 2); sum += w * clamp(groups[k].t - groups[k].on, -reach, reach); all += w; }
    return sum / all;
  };
  const starts = [...new Set(raw.map((n) => n.t))].sort((a, b) => a - b);
  const early = wander(rand, PIANO.noteLag);
  const touch = wander(rand, PIANO.touchLag);
  const loose = I.bass ? 4 : I.fade ? 8 : 6;
  const place = new Map(starts.map((t) => { const at = bend(t); return [t, { t: at + lag(at) + (clamp(early(), -2, 2) * loose) / ms(at), v: touch() * 4 }]; }));
  const moved = (t) => { const at = bend(t); return at + (free ? 0 : lag(at)); };

  // The band breathes with the track: where it's soft, so is this
  const level = (t) => {
    const x = t / bar - 0.5;
    const b = Math.floor(x);
    const of = (k) => heard.loud[clamp(k, 0, heard.loud.length - 1)] ?? heard.usual;
    return of(b) + (of(b + 1) - of(b)) * (x - b);
  };
  const mids = raw.reduce((s, n) => s + n.p, 0) / (raw.length || 1);
  let notes = raw.map((n) => {
    const at = place.get(n.t);
    const ends = moved(n.end);
    const spread = n.of > 1 ? clamp(gauss(rand) * (I.fade ? 7 : 5), -14, 14) / ms(n.t) : 0;
    const strum = want.inst === 'guitar' || !n.of || n.of < 2 ? 0 : n.k === n.of - 1 ? Math.min(0, spread) : spread; // the top one is never last
    const t = clamp(Math.round(at.t + strum), 0, length - 2);
    const beat = n.t % bar < EPS ? 1.04 : n.t % pulse < EPS ? 1 : 0.94;
    // A little under the track it's there for
    const base = I.vel - 4 + mood.vel * 0.8 + clamp((level(n.t) - 72) * 0.5, -20, 16);
    const v = base * (1 + (n.acc * beat - 1) * mood.range) + at.v + clamp((n.p - mids) * 0.2, -4, 4) + (n.of > 2 && n.k === n.of - 1 ? 4 : 0);
    return { t, d: Math.max(20, Math.round(ends - t)), p: n.p, v: clamp(Math.round(v), 1, 127) };
  });
  notes = tidy(notes.filter((n) => n.t < length), length);
  // One note at a time, where the line is a single voice
  for (let i = 0; i + 1 < notes.length; i++) if (I.bass || runAt(notes[i].t).line === 'counter') notes[i].d = Math.max(10, Math.min(notes[i].d, notes[i + 1].t - notes[i].t));

  let curve = [];
  if (opts.fades !== 0) {
    const made = shapePart(notes, { inst: want.inst, amount: opts.fades ?? 1, ppq, length, msPerTick: ms, rand });
    notes = tidy(made.notes, length);
    curve = made.curve;
  }
  const cc = curve.map((e) => ({ t: e.t, cc: opts.fadeCc ?? 11, v: e.v }));
  const footed = runs.filter((r) => r.line !== 'short').flatMap((r) => r.chords);
  if (I.pedal && footed.length) cc.push(...foot({ ...ctx, chords: footed }, moved, opts));
  cc.sort((a, b) => a.t - b.t);
  return { line, notes, cc, curve, says: describe(notes, ctx, tally) };
}

// The pedal, taken up just after each chord lands and down again once it's clear
function foot({ heard, chords, rand }, moved, { msPerTick: ms, pedalOut = 64 }) {
  const moves = [];
  chords.forEach((c) => {
    const t = moved(c.t);
    const lift = t + clamp(PIANO.pedalLift + gauss(rand) * 12, 0, 50) / ms(t);
    const press = t + (140 + clamp(gauss(rand), -1.5, 1.5) * 25) / ms(t);
    if (moves.at(-1)?.down) moves.push({ t: Math.max(moves.at(-1).t + 1, Math.round(lift)), down: false });
    if (press < moved(c.end) - 1) moves.push({ t: Math.max((moves.at(-1)?.t ?? 0) + 1, Math.round(press)), down: true });
    if (!chords.some((x) => x.t === c.end) && moves.at(-1)?.down) moves.push({ t: Math.max(moves.at(-1).t + 1, Math.round(moved(c.end))), down: false });
  });
  return footwork(moves.filter((m) => m.t <= heard.length), { song: { pedal: { cc: pedalOut, on: 127, off: 0, smooth: true } }, ms: (n) => n / ms(0), length: heard.length + 1 });
}

function describe(notes, { heard, line, chords, runs, manner }, tally) {
  if (!notes.length) return ['Nothing to play here.'];
  const flats = usesFlats(heard.key);
  const name = (p) => `${noteName(p, flats)}${Math.floor(p / 12) - 1}`;
  const ps = notes.map((n) => n.p);
  const out = [`${LINES[line]}, ${notes.length} note${notes.length === 1 ? '' : 's'}, ${name(Math.min(...ps))} to ${name(Math.max(...ps))}.`];
  if (tally.tied) out.push(`${tally.tied} note${tally.tied === 1 ? '' : 's'} held on into the next chord.`);
  if (tally.added) out.push('Sevenths and ninths added where the track leaves room.');
  const own = runs.filter((r) => r.style).reduce((n, r) => n + r.chords.length, 0);
  if (own) out.push(own === chords.length ? 'Every chord has a style of its own.' : `${own} chord${own === 1 ? ' has a style of its' : 's have styles of their'} own.`);
  if (manner.beat && BEATS[manner.beat].meter[1] === 4 && heard.meter.join() !== '4,4' && ['groove', 'rhythm'].includes(line)) out.push(`The style’s rhythm is in 4/4, so this uses one that suits ${heard.meter.join('/')}.`);
  return out;
}
