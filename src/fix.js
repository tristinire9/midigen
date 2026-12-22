// Repairs a played part: pulls mistakes back in, leaves the feel alone.
import { PIANO, gauss, wander } from './feel.js';
import { rng, tidy, ringOn, footwork } from './engine.js';
import { INSTRUMENTS } from './presets.js';
import { shapePart } from './shape.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;

// loose: ms of natural variation to leave in. chord: ms a chord may be spread over. one: plays one note at a time.
// lead: how much the band listens to this player for time.
const PLAYER = {
  piano: { loose: 9, chord: 34, lead: 1 }, epiano: { loose: 9, chord: 34, lead: 1 }, organ: { loose: 9, chord: 30, lead: 1 },
  guitar: { loose: 10, chord: 65, lead: 1 }, strings: { loose: 14, chord: 40, lead: 1 }, brass: { loose: 10, chord: 30, lead: 1 }, wind: { loose: 10, chord: 25, lead: 1 }, pad: { loose: 14, chord: 40, lead: 1 },
  pluck: { loose: 7, chord: 25, lead: 1 }, lead: { loose: 9, chord: 20, one: true, lead: 1 },
  bass: { loose: 8, chord: 15, one: true, lead: 1.6 }, synthbass: { loose: 7, chord: 15, one: true, lead: 1.6 }, drums: { loose: 9, chord: 22, lead: 2 },
};

/** Where notes may belong within a beat, as shares of a quarter note. */
export const GRIDS = { 8: [0, 0.5], 16: [0, 0.25, 0.5, 0.75], 3: [0, 1 / 3, 2 / 3], 6: [0, 1 / 6, 1 / 3, 0.5, 2 / 3, 5 / 6], 32: [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] };

export function nearest(t, ppq, points) {
  const beat = Math.floor(t / ppq);
  const f = t / ppq - beat;
  let best = 1;
  for (const p of points) if (Math.abs(f - p) < Math.abs(f - best)) best = p;
  return (beat + best) * ppq;
}

// Compares each grid with chance: 0 is a perfect fit, 1 is no better than random
export function findGrid(times, ppq) {
  const score = (points) => {
    const size = ppq / points.length;
    return Math.sqrt(mean(times.map((t) => (t - nearest(t, ppq, points)) ** 2))) / (size / Math.sqrt(12));
  };
  const list = Object.entries(GRIDS).map(([id, points]) => ({ id, points, fit: score(points) * (id === '6' || id === '32' ? 1.25 : 1) }));
  // Swung eighths have a grid of their own, wherever this player puts the off-beat
  const off = times.map((t) => (t / ppq) % 1).filter((f) => f > 0.4 && f < 0.76);
  const at = mean(off);
  if (off.length >= 6 && at > 0.535 && sd(off) < 0.07) list.push({ id: 'swing', points: [0, at], swing: at, fit: score([0, at]) * 1.1 });
  return list.sort((a, b) => a.fit - b.fit)[0];
}

/**
 * Repairs parts that play together, each in the light of the others.
 *
 * players: [{ notes, cc, inst, pedal, fades, fadeCc, early }], as readMidi gives notes and cc.
 * fades: how strongly to shape it like its instrument, 0 to 1.5 (default 0). fadeCc: the
 * controller to write swells on (11). early: ms its sound takes to speak, played ahead by.
 * opts: { amount 0-100, pedal: bool, grid: 'auto' or a key of GRIDS, pedalIn,
 * pedalOut: { cc, on, off, smooth }, ppq, length, msPerTick(t), bar (in ticks) }.
 * Returns one { notes, cc (null when the pedal was left alone), curve (null when loudness was
 * left alone), fadeCc, moves, report, heard } per player.
 *
 * What the parts share: the rhythm they line up to, how far the whole band sits from the
 * beat, its slow drift, and the harmony the pedal follows. What stays each player's own:
 * their lean against the band, and the small differences from note to note.
 */
export function fixBand(players, opts) {
  const { ppq, length, msPerTick } = opts;
  const share = opts.amount / 100;
  const band = players.map((p, i) => gather(p, i, opts));
  const auto = !opts.grid || opts.grid === 'auto';
  const times = band.flatMap((b) => b.groups.map((g) => g.at));
  const together = auto ? findGrid(times, ppq) : { id: opts.grid, points: GRIDS[opts.grid], fit: 0 };
  for (const b of band) {
    const own = auto ? findGrid(b.groups.map((g) => g.at), ppq) : together;
    // Too few notes, or too rough, to show its own rhythm: take the band's
    b.grid = b.groups.length > 7 && own.fit <= 0.8 ? own : together;
    b.lost = auto && b.groups.length > 7 && own.fit > 0.8;
  }
  // Nobody is following the file's tempo
  const free = auto && times.length > 7 && together.fit > 0.8 && band.every((b) => b.lost || b.groups.length < 8);

  for (const b of band) line(b, auto, opts);
  const mains = band.flatMap((b) => b.main).sort((x, y) => x.at - y.at);
  const bandLag = median(mains.map((g) => g.off));
  for (const b of band) {
    b.lag = b.main.length > 3 ? median(b.main.map((g) => g.off)) : bandLag;
    b.report.before = sd(b.main.map((g) => g.off));
    b.report.grid = b.grid;
    b.report.free = free;
    b.report.stiff = b.main.length >= 8 && b.report.before < 1.5 && Math.abs(b.lag) < 2;
    b.flat = b.report.flat = b.report.stiff && sd(b.list.map((n) => n.v)) < 4;
  }

  if (free) follow(band, share);
  else {
    drifts(mains, band, ppq * 2);
    for (const b of band) aim(b, bandLag);
    agree(mains, band);
    for (const b of band) for (const g of b.main) g.shift = ((g.want - g.off) * share) / g.ms;
  }
  for (const b of band) place(b, opts, share);

  // The bass says where the harmony moves, so the pedal listens to it as well as its own part
  const roots = band.filter((b) => INSTRUMENTS[b.inst].bass).flatMap((b) => b.list);
  return band.map((b) => finish(b, roots, opts));
}

/** Repairs one part on its own: fixBand with a band of one. opts also has what a player has. */
export const fixPart = (notes, cc, opts) => fixBand([{ notes, cc, ...opts }], opts)[0];

function gather({ notes, cc, inst, pedal = true, fades = 0, fadeCc = 11, early = 0 }, index, { ppq, msPerTick, amount }) {
  const P = PLAYER[inst];
  const report = { moved: 0, worst: 0, doubles: 0, before: 0, after: 0, grid: null, free: false, stiff: false, pedal: null, shape: null };
  // A key that bounced: the same note again within 30 ms, and quieter
  const lastOf = new Map();
  let list = [...notes].sort((a, b) => a.t - b.t || a.p - b.p).map((n) => ({ ...n, was: n.t }));
  list = list.filter((n) => {
    const m = lastOf.get(n.p);
    if (inst !== 'drums' && amount && m && (n.t - m.t) * msPerTick(n.t) < 30 && n.v <= m.v) { m.d = Math.max(m.d, n.t + n.d - m.t); report.doubles++; return false; }
    lastOf.set(n.p, n);
    return true;
  });
  // Notes struck together are one event, and move as one
  const groups = [];
  for (const n of list) {
    const g = groups.at(-1);
    const reach = Math.min(ppq / 8, (inst === 'guitar' ? 90 : 55) / msPerTick(n.t));
    if (g && n.t - g.notes[0].t <= reach) g.notes.push(n); else groups.push({ notes: [n], index });
  }
  for (const g of groups) { g.at = mean(g.notes.map((n) => n.t)); g.ms = msPerTick(g.at); }
  return { inst, cc, pedal, fades, fadeCc, early, P, report, list, groups, main: [], rand: rng(97 + index * 13) };
}

// Finds each event's place in the rhythm, and how far from it the player landed
function line(b, auto, { ppq }) {
  const { grid, groups } = b;
  for (const g of groups) {
    g.grid = nearest(g.at, ppq, grid.points);
    // A lone sixteenth in a part of eighths is a pickup, not a very late eighth
    const finer = nearest(g.at, ppq, GRIDS[16]);
    if (auto && ['8', '3', 'swing'].includes(grid.id) && Math.abs(g.at - g.grid) * g.ms > 45 && Math.abs(g.at - finer) < Math.abs(g.at - g.grid) * 0.6) g.grid = finer;
  }
  if (auto && ['8', '16'].includes(grid.id)) {
    // The odd beat of triplets in an otherwise straight part
    const beats = new Map();
    for (const g of groups) { const k = Math.floor((g.at + ppq / 16) / ppq); beats.set(k, [...(beats.get(k) ?? []), g]); }
    for (const beat of beats.values()) {
      const miss = (points) => Math.sqrt(mean(beat.map((g) => (g.at - nearest(g.at, ppq, points)) ** 2)));
      if (beat.length === 3 && miss(GRIDS[3]) < miss(GRIDS[16]) * 0.45) for (const g of beat) g.grid = nearest(g.at, ppq, GRIDS[3]);
    }
  }
  for (const g of groups) g.off = (g.at - g.grid) * g.ms;
  // Two events at one place: the nearer is the note, the other a grace note or flam that follows it
  b.places = new Map();
  for (const g of groups) { const m = b.places.get(g.grid); if (!m || Math.abs(g.off) < Math.abs(m.off)) b.places.set(g.grid, g); }
  b.main = groups.filter((g) => b.places.get(g.grid) === g);
}

// Slow drift around each event, heard across the whole band: when everyone moves
// together it's feel, when one player does it alone it's more likely a slip
function drifts(mains, band, width) {
  mains.forEach((g, i) => {
    let top = 0;
    let sum = 2.5; // it takes several notes agreeing to call it drift and not a slip
    for (const dir of [-1, 1]) {
      for (let j = i + dir; mains[j] && Math.abs(mains[j].at - g.at) < width * 2.5; j += dir) {
        const m = mains[j];
        // Someone else landing at the same moment says more than a neighbour does
        const w = Math.exp(-(((m.at - g.at) / width) ** 2) / 2) * band[m.index].P.lead;
        top += w * clamp(m.off - band[m.index].lag, -40, 40);
        sum += w;
      }
    }
    g.drift = top / sum;
  });
}

// Where each event should land, in ms from its place
function aim(b, bandLag) {
  const { P, report, rand } = b;
  const early = wander(rand, PIANO.noteLag);
  const touch = wander(rand, PIANO.touchLag);
  b.lean = clamp(b.lag - bandLag, -12, 12);
  // Small differences pass almost untouched; the further out a note is, the more it's pulled in
  const keep = P.loose * 1.4;
  for (const g of b.main) {
    const rest = g.off - b.lag - g.drift;
    g.shared = clamp(bandLag, -10, 22) + clamp(g.drift, -12, 12);
    g.own = report.stiff ? clamp(early(), -2, 2) * P.loose : keep * Math.tanh(rest / keep);
    if (b.flat) g.touch = touch() * PIANO.touch;
    g.want = (report.stiff && b.lag === bandLag ? 0 : g.shared) + b.lean + g.own;
  }
}

// Players who land together listen to each other: their differences shrink by half
function agree(mains, band) {
  const at = new Map();
  for (const g of mains) at.set(g.grid, [...(at.get(g.grid) ?? []), g]);
  for (const gs of at.values()) {
    if (gs.length < 2) continue;
    const total = gs.reduce((s, g) => s + band[g.index].P.lead, 0);
    const common = gs.reduce((s, g) => s + band[g.index].P.lead * (g.want - band[g.index].lean), 0) / total;
    for (const g of gs) g.want = band[g.index].lean + common + (g.want - band[g.index].lean - common) * 0.5;
  }
}

// No click to go by: whoever keeps time leads, and the others close up to them
function follow(band, share) {
  const leader = band.find((b) => b.inst === 'drums') ?? [...band].sort((x, y) => y.groups.length - x.groups.length)[0];
  for (const b of band) {
    if (b === leader) continue;
    let j = 0;
    const L = leader.groups;
    for (const g of b.groups) {
      while (L[j + 1] && Math.abs(L[j + 1].at - g.at) <= Math.abs(L[j].at - g.at)) j++;
      const gap = L[j] ? (g.at - L[j].at) * g.ms : Infinity;
      const keep = b.P.loose * 1.4;
      if (Math.abs(gap) < 70) g.shift = ((keep * Math.tanh(gap / keep) - gap) * share) / g.ms;
    }
  }
}

// Moves the notes, and tidies chords and lengths
function place(b, { length, msPerTick, amount }, share) {
  const { P, report, groups, list, rand } = b;
  let from = -Infinity;
  let was = -Infinity;
  for (const g of groups) {
    g.shift ??= b.places.get(g.grid).shift ?? 0;
    g.to = Math.max(g.at + g.shift, from + Math.min(8, g.at - was)); // never overtake the event before
    from = g.to;
    was = g.at;
    const first = Math.min(...g.notes.map((n) => n.t));
    const wide = (Math.max(...g.notes.map((n) => n.t)) - first) * g.ms;
    const squeeze = wide > P.chord ? 1 - share * (1 - P.chord / wide) : 1;
    const topNote = Math.max(...g.notes.map((n) => n.p));
    for (const n of g.notes) {
      const finger = report.stiff && g.notes.length > 2 && !(b.inst === 'guitar' && b.fades) ? ((gauss(rand) * PIANO.chordMs - (n.p === topNote ? PIANO.topEarly : 0)) * share) / g.ms : 0;
      const t = clamp(Math.round(g.to + (n.t - g.at) * squeeze + clamp(finger, -30 / g.ms, 30 / g.ms)), 0, Math.max(0, length - 1));
      const moved = Math.abs(t - n.was) * g.ms;
      if (moved > 3) report.moved++;
      report.worst = Math.max(report.worst, moved);
      n.t = t;
      if (b.flat) n.v = clamp(Math.round(n.v + ((g.touch ?? 0) + (n.p === topNote && g.notes.length > 2 ? PIANO.topLoud : 0)) * share), 1, 127);
    }
  }
  report.after = report.free ? report.before : sd(b.main.map((g) => (g.to - g.grid) * g.ms));
  if (P.one && amount) {
    // One string, one voice: a note stops as the next begins, give or take a finger
    for (let i = 0; i + 1 < list.length; i++) {
      const over = list[i].t + list[i].d - list[i + 1].t;
      const slack = 12 / msPerTick(list[i].t);
      if (over > slack && list[i + 1].t - list[i].t > slack) list[i].d = Math.round(list[i + 1].t - list[i].t + slack);
    }
  }
}

function finish(b, roots, opts) {
  const { length, msPerTick } = opts;
  const { list, groups, report } = b;
  const pressed = opts.pedalIn ?? 64;
  let moves = toMoves(b.cc.filter((e) => e.cc === pressed));
  let sent = null;
  if (opts.pedal && b.pedal && INSTRUMENTS[b.inst].pedal && list.length) {
    let j = 0;
    const shiftAt = (t) => { while (groups[j + 1] && Math.abs(groups[j + 1].at - t) <= Math.abs(groups[j].at - t)) j++; return groups[j].shift; };
    const heard = roots.length ? [...list, ...roots].sort((x, y) => x.t - y.t) : list;
    const fixed = fixPedal(moves.map((m) => ({ ...m, t: Math.max(0, Math.round(m.t + shiftAt(m.t))) })), list, heard, opts);
    report.pedal = fixed.report;
    moves = fixed.moves;
    // Hands hold each new chord until the foot is back
    moves.forEach((m, i) => {
      if (!m.down || !i) return;
      const tail = Math.round(25 / msPerTick(m.t));
      for (const n of list) if (n.t < m.t && n.t >= moves[i - 1].t - 80 / msPerTick(m.t) && n.t + n.d < m.t + tail) n.d = m.t + tail - n.t;
    });
    const out = { smooth: true, on: 127, off: 0, cc: pressed, ...opts.pedalOut };
    sent = footwork(moves, { song: { pedal: out }, ms: (n) => n / msPerTick(0), length: length + 1 });
  }
  let done = tidy(list.map(({ t, d, p, v }) => ({ t, d, p, v })), length);
  let curve = null;
  if (b.fades) {
    const made = shapePart(done, { inst: b.inst, amount: b.fades, ppq: opts.ppq, length, msPerTick, rand: b.rand });
    // A player who rode the wheel or the pedal has already done this better
    const ridden = [1, 2, 7, 11].some((n) => new Set(b.cc.filter((e) => e.cc === n).map((e) => e.v)).size > 3);
    report.shape = { ...made.report, swells: made.curve.length > 0 && !ridden, kept: ridden && made.curve.length > 0 };
    if (made.curve.length && !ridden) curve = made.curve;
    done = tidy(made.notes, length);
  }
  if (b.early) {
    const sooner = (e) => ({ ...e, t: Math.max(0, e.t - Math.round(b.early / msPerTick(e.t))) });
    done = tidy(done.map(sooner), length);
    curve &&= curve.map(sooner);
    sent &&= sent.map(sooner);
    moves = moves.map(sooner);
  }
  return { notes: done, cc: sent, curve, fadeCc: b.fadeCc, moves, report, heard: ringOn(done, moves, length) };
}

function toMoves(foot) {
  const out = [];
  let down = false;
  for (const e of foot) if (e.v >= 64 !== down) { down = !down; out.push({ t: e.t, down }); }
  return out;
}
export const pedalMoves = (cc, number = 64) => toMoves(cc.filter((e) => e.cc === number));

/** Moments where the harmony moves on: a new bass note, with mostly new notes above it. */
export function harmonyChanges(notes, ppq, bar = ppq * 4) {
  const sorted = [...notes].sort((a, b) => a.t - b.t);
  const out = [];
  let now = null;
  let last = -Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const t = sorted[i].t;
    if (i && t - sorted[i - 1].t < ppq / 8) continue;
    const ahead = [];
    for (let j = i; j < sorted.length && sorted[j].t < t + ppq * 0.9; j++) ahead.push(sorted[j]);
    const struck = ahead.filter((n) => n.t < t + ppq / 8);
    const low = Math.min(...struck.map((n) => n.p));
    const pcs = new Set(ahead.map((n) => n.p % 12));
    if (now) {
      if (t - last < ppq * 0.9) { for (const p of pcs) now.pcs.add(p); continue; }
      const fresh = [...pcs].filter((p) => !now.pcs.has(p)).length / pcs.size;
      const isNew = struck.some((n) => !now.pcs.has(n.p % 12)); // not just a taste of what's coming
      const bass = low % 12 !== now.bass && low <= now.low + 7 && low < 55;
      // Chords mostly change on the bar line, sometimes halfway, seldom between
      const off = Math.abs(t / (bar / 2) - Math.round(t / (bar / 2))) * (bar / 2) < ppq / 5 ? Math.round(t / (bar / 2)) % 2 : 2;
      const need = [0.2, 0.45, 0.6][off];
      const clash = bass && off === 0 && !pcs.has(now.bass); // the old bass note would ring under the new one
      if (!clash && ((!isNew && !(off === 0 && bass)) || fresh < (bass ? need : [0.3, 0.6, 0.75][off]))) { for (const p of pcs) if (fresh < 0.25) now.pcs.add(p); continue; }
    }
    now = { pcs, bass: low % 12, low };
    last = t;
    out.push(t);
  }
  return out;
}

function fixPedal(moves, notes, heard, { ppq, length, msPerTick, bar }) {
  const report = { added: 0, muddy: 0, retimed: 0, jitter: 0, stuck: false };
  const ticks = (ms, t) => Math.round(ms / msPerTick(t));
  const changes = harmonyChanges(heard, ppq, bar);
  const end = Math.min(length, Math.max(...notes.map((n) => n.t + n.d)));
  const rand = rng(31);
  const change = (t) => {
    const lift = t + ticks(clamp(PIANO.pedalLift + gauss(rand) * 12, 0, 50), t);
    return [{ t: lift, down: false }, { t: Math.max(lift + 1, t + ticks(140 + clamp(gauss(rand), -1.5, 1.5) * 25, t)), down: true }];
  };
  // Down stretches, without flutters too short for a foot
  let held = [];
  for (let i = 0; i < moves.length; i += 2) held.push([moves[i].t, moves[i + 1]?.t ?? length]);
  if (moves.length % 2) report.stuck = true;
  held = held.filter(([a, b]) => { const real = b - a > ticks(45, a); if (!real) report.jitter++; return real; });
  held = held.reduce((o, h) => { if (o.length && h[0] - o.at(-1)[1] < ticks(30, h[0])) { o.at(-1)[1] = h[1]; report.jitter++; } else o.push(h); return o; }, []);

  if (!held.length) {
    // No pedalling at all: play it in, changing with the harmony
    report.added = changes.length;
    held = [[changes[0], end]];
  }
  const out = [];
  held.forEach(([a, b], i) => {
    const next = held[i + 1]?.[0] ?? Infinity;
    // A quick lift and press belongs to the chord it's near
    const near = changes.find((c) => Math.abs(b - c) * msPerTick(c) < 260 && Math.abs(next - c) * msPerTick(c) < 420);
    if (!out.length || out.at(-1).t < a) { if (!out.at(-1)?.down) out.push({ t: a, down: true }); }
    for (const c of changes) {
      if (c > a + ppq * 0.4 && c < b - ticks(260, c)) { out.push(...change(c)); if (!report.added) report.muddy++; }
    }
    if (near !== undefined && next !== Infinity) {
      const good = (b - near) * msPerTick(near) > -25 && (b - near) * msPerTick(near) < 75 && (next - near) * msPerTick(near) > 60 && (next - near) * msPerTick(near) < 250;
      if (!good) { report.retimed++; const [up, down] = change(near); if (up.t > out.at(-1).t) out.push(up, down); return; }
    }
    if (b > out.at(-1).t) out.push({ t: Math.min(b, length), down: false });
  });
  if (out.at(-1)?.down) out.push({ t: Math.max(out.at(-1).t + 1, end), down: false });
  return { moves: out, report };
}
