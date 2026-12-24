// How several voices share a chord, move to the next one, and hold on to what both have in common.
import { mod12 } from './theory.js';

const EPS = 1e-6;

// The lowest a pair of notes can sit and still be told apart, by the interval between them
const LOWEST = [0, 52, 51, 48, 47, 45, 35, 37, 41, 41, 41, 41];
export const muddy = (low, high) => high - low < 12 && low < LOWEST[high - low];

/** The cheapest way through a row of choices, looking at each and at every step between two */
export function cheapest(rows, step) {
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

/**
 * Which notes to hold on through a run of chords, looking ahead to where each one stops. A note is
 * only taken again when it leaves, or when it has sounded for as long as its player can keep it up.
 * Then the place is chosen from all that's still to come: on a chord change if it can be, not just
 * before the note ends anyway, and not where the others start again too.
 * spans: [{ from, to, notes }] in order. opts: { most: in seconds, secs(from, to), bar: its length, or 0,
 * apart(i): whether span i is struck afresh }. Returns [{ p, from, to, i }], i being the span it starts in.
 */
export function holdOver(spans, { most, secs, bar, apart = () => false }) {
  const chains = [];
  let open = new Map();
  spans.forEach((s, i) => {
    const joined = i > 0 && Math.abs(spans[i - 1].to - s.from) < EPS && !apart(i);
    const now = new Map();
    for (const p of new Set(s.notes)) {
      const chain = (joined && open.get(p)) || { p, first: i };
      if (chain.first === i) chains.push(chain);
      chain.last = i;
      now.set(p, chain);
    }
    open = now;
  });
  const again = new Map(); // how many voices start again at a moment
  const out = [];
  for (const { p, first, last } of chains) {
    const [from, to] = [spans[first].from, spans[last].to];
    const cuts = secs(from, to) > most * 1.001 ? restarts(spans.slice(first + 1, last + 1).map((s) => s.from), from, to) : [];
    for (const t of cuts) again.set(t, (again.get(t) ?? 0) + 1);
    [from, ...cuts].forEach((t, k) => {
      let i = first;
      while (i < last && spans[i + 1].from <= t + EPS) i++;
      out.push({ p, from: t, to: cuts[k] ?? to, i });
    });
  }
  return out.sort((a, b) => a.from - b.from || a.p - b.p);

  function restarts(changes, from, to) {
    const at = [{ t: from, cost: 0 }, ...changes.map((t) => ({ t, cost: 1 }))];
    if (bar) for (let k = Math.floor(from / bar + EPS) + 1; k * bar < to - EPS; k++) if (!changes.some((t) => Math.abs(t - k * bar) < bar / 4)) at.push({ t: k * bar, cost: 1.4 });
    at.push({ t: to, cost: 0 });
    at.sort((a, b) => a.t - b.t);
    at[0].best = 0;
    for (let j = 1; j < at.length; j++) {
      at[j].best = Infinity;
      for (let i = j - 1; i >= 0; i--) {
        const share = secs(at[i].t, at[j].t) / most;
        // Too long to hold, unless there's nowhere to start again
        if (share > 1.001 && i < j - 1) break;
        const cost = at[i].best + (1 - Math.min(1, share)) ** 2 * 2 + (share > 1.001 ? 4 : 0) + at[j].cost + (again.get(at[j].t) ?? 0) * 0.6;
        if (cost < at[j].best) { at[j].best = cost; at[j].back = i; }
      }
    }
    const cuts = [];
    for (let j = at.at(-1).back; j > 0; j = at[j].back) cuts.unshift(at[j].t);
    return cuts;
  }
}

/**
 * Shares one chord out between players who each have a single note. players: [{ center, lo, hi }], lowest
 * first. bassed: something else has the bass note. Returns the best few as [{ v, cost }], a pitch each.
 */
export function shareOut(chord, players, bassed) {
  const tones = chord.iv.map((v) => mod12(chord.root + v));
  if (!tones.includes(chord.bass) && !bassed) tones.push(chord.bass);
  const kind = tones.map((_, i) => { const v = chord.iv[i]; return v === undefined ? 'bass' : v === 0 ? 'root' : v === 3 || v === 4 ? 'third' : v === 10 || v === 11 ? 'seventh' : v === 7 ? 'fifth' : 'colour'; });
  let beam = [{ v: [], cost: 0 }];
  players.forEach(({ center, lo, hi }, k) => {
    const next = [];
    for (const b of beam) for (let p = Math.max(lo, Math.round(center) - 11); p <= Math.min(hi, center + 11); p++) {
      if (!tones.includes(mod12(p))) continue;
      const was = b.v.at(-1);
      let cost = b.cost + Math.abs(p - center) * 0.12;
      if (!k && !bassed && mod12(p) !== chord.bass) cost += 2;
      if (was !== undefined) {
        const gap = p - was;
        cost += gap < 0 ? 3 - gap * 0.1 : gap === 0 ? 1.2 : gap === 1 ? 1.2 : muddy(was, p) ? 1.5 : gap > 12 && k > 1 ? (gap - 12) * 0.15 : 0;
      }
      next.push({ v: [...b.v, p], cost });
    }
    beam = next.sort((a, b) => a.cost - b.cost).slice(0, 90);
  });
  for (const b of beam) {
    const has = b.v.map(mod12);
    tones.forEach((t, i) => {
      const n = has.filter((x) => x === t).length;
      if (!n) b.cost += { third: 3, seventh: 1.6, root: bassed ? 0.25 : 1.4, fifth: 0.15, colour: chord.iv.length < 4 ? 2 : 0.6, bass: 1 }[kind[i]];
      else b.cost += (n - 1) * { third: 0.9, seventh: 1.5, root: 0.25, fifth: 0.3, colour: 1.2, bass: 0.8 }[kind[i]];
    });
  }
  return beam.sort((a, b) => a.cost - b.cost).slice(0, 14);
}

/** Leads every player from chord to chord. rows: shareOut()'s answers, which may be the same one more than once. */
export function leadAll(rows, bassOf) {
  const known = new Map();
  return cheapest(rows, (a, b, i) => {
    if (a.v.length !== b.v.length) return 0;
    let from = known.get(a);
    if (!from) known.set(a, (from = new Map()));
    if (!from.has(b)) from.set(b, leading(a.v, b.v, 1, bassOf(i - 1), bassOf(i)));
    return from.get(b);
  }).map((x) => x.v);
}
