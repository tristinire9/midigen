// Shapes a part the way its instrument is played: fades and swells, joins, breaths and strums.
import { FADES, SHORT, STRUM, gauss } from './feel.js';
import { INSTRUMENTS } from './presets.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const REST = 100; // the controller's value at ordinary loudness, leaving room above for swells

/** Controllers that sampled instruments listen to for loudness while a note is held. */
export const FADE_INPUTS = [
  { cc: 11, name: 'Expression' }, { cc: 1, name: 'Mod wheel' }, { cc: 2, name: 'Breath' }, { cc: 7, name: 'Volume' },
];
export const hasFades = (inst) => !!INSTRUMENTS[inst].fade;

const at = (points, x) => { const i = clamp(x, 0, 1) * (points.length - 1); const k = Math.min(points.length - 2, Math.floor(i)); return points[k] + (points[k + 1] - points[k]) * (i - k); };
// General MIDI's own curve: 40 log10(value / 127) decibels
const toValue = (db) => clamp(Math.round(REST * 10 ** (db / 40)), 1, 127);

/** The loudness, as a share, that a curve asks for at a moment. */
export function levelAt(curve, t) {
  let v = REST;
  for (const e of curve) if (e.t <= t) v = e.v; else break;
  return (v / REST) ** 2;
}

/**
 * notes: [{ t, d, p, v }] in ticks, sorted. opts: { inst, amount (1 is as measured), ppq, length, msPerTick(t) }.
 * ties: some notes are held on while others change, as Midigen writes them. The swells then follow how
 * much changes, and a note is slurred into whatever comes when it ends.
 * force(t): decibels to add at a moment, for playing asked to be softer, louder or to grow.
 * Returns { notes, curve: [{ t, v }], report: { joined, breaths, strums, short } }; curve is empty
 * for instruments whose loudness is settled as each note is struck.
 */
export function shapePart(notes, opts) {
  const I = INSTRUMENTS[opts.inst];
  const amount = opts.amount ?? 1;
  const report = { joined: 0, breaths: 0, strums: 0, short: 0 };
  if (!amount || !notes.length || I.drums) return { notes, curve: [], report };
  const list = notes.map((n) => ({ ...n })).sort((a, b) => a.t - b.t || a.p - b.p);
  const F = FADES[I.fade];
  if (opts.inst === 'guitar') strum(list, opts, report);
  if (I.bass || F) lengths(list, F, opts, report);
  return { notes: list, curve: F ? fades(list, F, amount, opts, report) : [], report };
}

const chordsOf = (list, near) => {
  const out = [];
  for (const n of list) { const g = out.at(-1); if (g && n.t - g[0].t <= near(n.t)) g.push(n); else out.push([n]); }
  return out;
};

// Short on purpose: cut off well before the next note. Decided on the lengths as written.
const detached = (d, step) => (d < SHORT.quick && step - d > SHORT.gap) || (d < SHORT.ms && d < step * SHORT.share);

// Blocked chords become strums. Hands swing down on the beat and up between, string by string.
function strum(list, { ppq, msPerTick, rand = Math.random }, report) {
  const chords = chordsOf(list, (t) => 60 / msPerTick(t));
  const slot = (g) => Math.round((g[0].t / ppq) * 4);
  const used = new Set(chords.map(slot));
  for (const g of chords) {
    const ms = msPerTick(g[0].t);
    if (g.length < 3 || (g.at(-1).t - g[0].t) * ms > 6) continue; // already played with spread
    const k = slot(g);
    // With sixteenths about, the hand moves twice as fast, so the offbeat eighth is a downstroke
    const busy = used.has(k - 1) || used.has(k + 1);
    const up = k % 2 === 1 || (k % 4 === 2 && !busy);
    const each = clamp(STRUM.perString * Math.exp(gauss(rand) * STRUM.spread), 3, 16) / ms;
    const strings = [...g].sort((a, b) => (up ? b.p - a.p : a.p - b.p));
    const from = Math.max(0, g[0].t - each * (strings.length - 1) * 0.35);
    strings.forEach((n, i) => {
      const end = n.t + n.d;
      n.t = Math.round(from + each * i);
      n.d = Math.max(1, end - n.t);
      n.v = clamp(n.v - Math.min(8, i * 2), 1, 127);
    });
    report.strums++;
  }
  list.sort((a, b) => a.t - b.t || a.p - b.p);
}

// Where one note meets the next
function lengths(list, F, { length, msPerTick, ties }, report) {
  const starts = chordsOf(list, (t) => 40 / msPerTick(t));
  const single = starts.every((g) => g.length === 1);
  const join = F?.join ?? (ties && F?.lap ? 120 : 0);
  const lap = (ties && F?.lap) || 30;
  // What follows a note: the next one struck, or for a held one, whatever is struck as it ends
  const after = (i, n) => {
    let j = i + 1;
    if (ties) while (starts[j + 1] && Math.abs(starts[j + 1][0].t - n.t - n.d) < Math.abs(starts[j][0].t - n.t - n.d)) j++;
    return starts[j];
  };
  let run = 0; // where this breath, or bow, began
  let longest = null;
  starts.forEach((g, i) => {
    const next = starts[i + 1];
    const ms = msPerTick(g[0].t);
    if (next) for (const n of g) {
      const next = after(i, n);
      const gapTo = (n) => (next[0].t - n.t - n.d) * ms;
      const again = next.some((m) => m.p === n.p);
      if (again) {
        // The same note again has to be let go first, or it won't speak
        if (n.d * ms > 90 && gapTo(n) < 25 && gapTo(n) > -40) n.d = Math.max(1, Math.round(next[0].t - n.t - 25 / ms));
      } else if (join && n.d * ms > 180 && !detached(n.d * ms, (next[0].t - n.t) * ms) && gapTo(n) < join && gapTo(n) > -30) {
        // Overlapping is what tells a sampled instrument to play a slur
        const d = Math.min(length - n.t, Math.round(next[0].t - n.t + lap / ms));
        if (d !== n.d) { n.d = d; report.joined++; }
      }
    }
    if (!F?.breath || !single) return;
    const [n] = g;
    if (!i || (n.t - starts[i - 1][0].t - starts[i - 1][0].d) * ms > 150) { run = n.t; longest = null; }
    if ((n.t - run) * ms > F.breath * 350 && (!longest || n.d > longest.d)) longest = n;
    if ((n.t + n.d - run) * ms > F.breath * 1000 && longest && next) {
      longest.d = Math.round(longest.d - Math.min(250 / ms, longest.d * 0.35));
      report.breaths++;
      run = longest.t + longest.d;
      longest = null;
    }
  });
}

function fades(list, F, amount, { length, msPerTick, ppq, ties, force }, report) {
  // A new shape begins when most of what's sounding is new, so a tune over a held chord doesn't pump it.
  // With ties, a chord that changes in part gets part of one
  const groups = chordsOf(list, (t) => Math.min(60 / msPerTick(t), ppq / 8));
  const segs = [];
  let held = [];
  for (const g of groups) {
    held = held.filter((n) => n.t + n.d > g[0].t + 80 / msPerTick(n.t));
    const fresh = g.length / (g.length + held.length);
    if (ties ? fresh >= 0.25 : g.length >= held.length) segs.push({ a: g[0].t, b: 0, turn: ties ? fresh : 1, count: g.length, v: Math.max(...g.map((n) => n.v)) });
    held.push(...g);
    segs.at(-1).b = Math.max(segs.at(-1).b, ...held.map((n) => n.t + n.d));
  }
  const usual = [...segs].sort((x, y) => x.v - y.v)[segs.length >> 1].v;
  let phrase = [];
  const close = () => {
    phrase.forEach((s, i) => {
      s.level = phrase.length > 4 ? at(F.phrase, i / (phrase.length - 1)) : 0;
      // Many of these instruments ignore how hard a held note was struck, so the curve carries some of it
      s.level += clamp(40 * Math.log10(s.v / usual) * 0.4, -3, 3);
    });
    phrase = [];
  };
  segs.forEach((s, i) => {
    const next = segs[i + 1]?.a ?? Infinity;
    const ms = msPerTick(s.a);
    const long = (s.b - s.a) * ms;
    s.rest = (next - s.b) * ms > 150;
    s.apart = detached(long, (next - s.a) * ms);
    if (s.apart || long < SHORT.quick) report.short += s.count;
    s.b = s.rest || s.apart ? s.b : next;
    phrase.push(s);
    if (s.rest) close();
  });
  const curve = [];
  const put = (t, v) => { if (v !== curve.at(-1)?.v) { if (curve.at(-1)?.t === t) curve.at(-1).v = v; else curve.push({ t, v }); } };
  let db = null;
  segs.forEach((s, i) => {
    const ms = msPerTick(s.a);
    // Short notes stay level: they're over before they can swell
    const deep = s.apart ? 0 : clamp(((s.b - s.a) * ms - SHORT.quick) / (SHORT.ms - SHORT.quick), 0, 1);
    const points = s.rest ? F.last : F.joined;
    // The held notes share the controller, so the less that changes, the shallower the dip
    const on = s.rest ? 1 : segs[i + 1]?.turn ?? 1;
    const want = (t) => { const x = (t - s.a) / (s.b - s.a); return (s.level + at(points, x) * deep * (s.turn + (on - s.turn) * x)) * amount + (force?.(t) ?? 0); };
    const ease = 0.35 * (0.3 + 0.7 * s.turn);
    const step = Math.max(1, Math.round(20 / ms));
    if (db === null) { db = want(s.a); put(curve.length ? Math.max(curve.at(-1).t + 1, s.a - Math.round(30 / ms)) : 0, toValue(db)); }
    // Eased, so the join between two notes is a lean and not a step
    for (let t = s.a; t < s.b; t += step) { db += (want(t) - db) * ease; put(t, toValue(db)); }
    if (s.rest || s.apart) db = null; // the hall carries the end of the note; the next starts fresh
  });
  put(Math.max(length, curve.at(-1).t + 1), REST);
  return curve;
}
