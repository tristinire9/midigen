// Hears how fast a part was really played, when it wasn't played to the song's tempo.
// Works in ms: the ticks it came in say nothing about its own beat.
import { findGrid } from './fix.js';
import { noteName } from './theory.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const TURN = Math.PI * 2;
const SLOWEST = 50;
const FASTEST = 190;
const WINDOW = 8000; // ms a player can be trusted to hold a tempo for
const LUCK = 14; // how far past chance a steady tempo has to be
const SURE = 0.6; // and a wandering one: random notes reach 0.54
const ENOUGH = 90000; // ms of music to go by, so a long song doesn't keep anyone waiting
const STEP = 0.02; // Hz between speeds tried: an eighth of a turn at either end of a window

/** How to get from ticks to ms, through every tempo change. */
export function clockOf(tempos, ppq) {
  const marks = [{ t: 0, ms: 0, k: (tempos[0]?.us ?? 500000) / ppq / 1000 }];
  for (const m of tempos) {
    const last = marks.at(-1);
    marks.push({ t: m.t, ms: last.ms + (m.t - last.t) * last.k, k: m.us / ppq / 1000 });
  }
  return (t) => { const m = marks.findLast((x) => x.t <= t) ?? marks[0]; return m.ms + (t - m.t) * m.k; };
}

// How well the hits agree on a pulse, `hz` times a second. 0 is chance and 1 is perfect.
function pulse(hits, hz) {
  let x = 0; let y = 0; let sum = 0; let own = 0;
  for (const h of hits) {
    const a = (TURN * hz * h.ms) / 1000;
    x += h.w * Math.cos(a); y += h.w * Math.sin(a); sum += h.w; own += h.w * h.w;
  }
  const most = sum * sum - own;
  return { fit: most > 0 ? (x * x + y * y - own) / most : 0, at: (Math.atan2(y, x) / TURN / hz) * 1000 };
}

/**
 * parts: [{ notes: [{ t, d, p, v }], drums }]. opts: { ppq, tempos, meter } as the song has them.
 * Returns { kind, bpm, low, high, other, meter, first }.
 * kind: 'steady' (one tempo fits it all), 'loose' (there's a beat, but it speeds up and slows
 * down: bpm is typical, low and high the range) or 'none' (no beat to be sure of).
 * other: another steady tempo it could be, or null. meter: beats in a bar, or null if unsure. first: the first note on a strong beat, { t, p }.
 */
export function hearTempo(parts, { ppq, tempos }) {
  const clock = clockOf(tempos, ppq);
  const all = parts.flatMap((p) => p.notes.map((n) => ({ ...n, ms: clock(n.t), end: clock(n.t + n.d), drums: !!p.drums }))).sort((a, b) => a.ms - b.ms);
  // Notes struck together are one hit
  const hits = [];
  for (const n of all) {
    if (n.ms > all[0].ms + ENOUGH || hits.length > 700) break;
    const h = hits.at(-1);
    if (h && n.ms - h.notes[0].ms < 50) h.notes.push(n); else hits.push({ notes: [n] });
  }
  for (const h of hits) { h.ms = mean(h.notes.map((n) => n.ms)); h.w = Math.sqrt(h.notes.reduce((s, n) => s + n.v, 0) / 80); h.w = weight(h); }
  const none = { kind: 'none', bpm: null, low: null, high: null, other: null, meter: null, first: null };
  if (hits.length < 10) return none;

  // Agreement on every speed, a few seconds at a time, so a tempo that wanders still shows
  const windows = [];
  for (let from = hits[0].ms; from < hits.at(-1).ms; from += WINDOW / 2) {
    const inside = hits.filter((h) => h.ms >= from && h.ms < from + WINDOW);
    if (inside.length >= 5) windows.push(inside);
  }
  if (!windows.length) return none;
  const count = Math.ceil(((FASTEST / 60) * 4) / STEP) + 2;
  const maps = windows.map((w) => Float64Array.from({ length: count }, (_, i) => (i * STEP < 0.25 ? 0 : pulse(w, i * STEP).fit)));
  const sizes = windows.map((w) => w.length);
  const total = sizes.reduce((a, b) => a + b, 0);
  const map = Array.from({ length: count }, (_, i) => maps.reduce((s, m, k) => s + m[i] * sizes[k], 0) / total);
  const read = (m, hz) => { const i = Math.min(count - 2, Math.floor(hz / STEP)); const f = hz / STEP - i; return m[i] * (1 - f) + m[i + 1] * f; };
  // A beat shows in what divides it, halves and quarters or thirds, and in how beats pair up into bars
  const suits = (m, bpm) => {
    const b = bpm / 60;
    const [one, two, three, four, pair, bar] = [1, 2, 3, 4, 1 / 2, 1 / 4].map((k) => Math.max(0, read(m, b * k)));
    return one + Math.max(two + four * 0.8, three * 0.5) + (pair + bar) * 0.8;
  };
  const usual = (bpm) => Math.exp(-((Math.log2(bpm / 105) / 0.9) ** 2) / 2); // people tap near this
  const tries = [];
  for (let bpm = SLOWEST; bpm <= FASTEST; bpm *= 1.004) tries.push({ bpm, s: suits(map, bpm) * usual(bpm) });
  const peaks = tries.filter((x, i) => x.s > 0 && x.s >= (tries[i - 1]?.s ?? 0) && x.s >= (tries[i + 1]?.s ?? 0)).sort((a, b) => b.s - a.s).slice(0, 6);
  if (!peaks.length) return none;

  const span = hits.at(-1).ms - hits[0].ms;
  const sharpen = ({ bpm: rough, s }) => {
    let best = null;
    // One speed for the whole take, found on the division that shows it best
    for (const k of [1, 2, 3, 4]) {
      const mid = (rough / 60) * k;
      const step = Math.min(STEP, 250 / span);
      const reach = Math.min(0.06, mid * 0.02);
      for (let hz = mid - reach; hz <= mid + reach; hz += step) {
        const p = pulse(hits, hz);
        if (!best || p.fit > best.fit) best = { fit: p.fit, hz, k };
      }
    }
    const step = Math.min(STEP, 250 / span) / 10;
    const mid = best.hz;
    for (let i = -10; i <= 10; i++) { const p = pulse(hits, mid + i * step); if (p.fit >= best.fit) best = { ...best, fit: p.fit, hz: mid + i * step, at: p.at }; }
    const beat = (best.k * 1000) / best.hz;
    // Which of the divisions is the beat: the one with the most weight on it
    const starts = Array.from({ length: best.k }, (_, i) => best.at + (i * beat) / best.k);
    const heavy = (at) => hits.reduce((x, h) => { const off = Math.abs((h.ms - at) / beat - Math.round((h.ms - at) / beat)); return x + (off < 0.1 ? weight(h) : 0); }, 0);
    const at = starts.reduce((a, b) => (heavy(b) > heavy(a) ? b : a));
    const grid = findGrid(hits.map((h) => ((h.ms - at) / beat + 1000) * 960), 960);
    return { bpm: 60000 / beat, beat, at, fit: best.fit, grid, s };
  };
  const list = peaks.map(sharpen);
  // By luck alone, one of the many speeds tried would seem to fit a short part
  const steady = list.filter((c) => c.fit * hits.length > LUCK && c.grid.fit < 0.72);
  if (steady.length) {
    const c = steady[0];
    // The likeliest other reading, past half and double, which come to the same thing
    const other = steady.find((x) => { const o = Math.log2(x.bpm / c.bpm); return Math.abs(o - Math.round(o)) > 0.05; });
    return { kind: 'steady', bpm: tidyBpm(c.bpm, span), low: null, high: null, other: other ? tidyBpm(other.bpm, span) : null, ...bars(hits, c) };
  }

  // The speed in each stretch, near the one that suits them all
  const scores = maps.map((m) => tries.map((x) => suits(m, x.bpm)));
  const reach = Math.round(Math.log(1.15) / Math.log(1.004));
  let near = { s: -1 };
  tries.forEach((x, i) => {
    const local = scores.map((l, k) => {
      let j = i;
      for (let n = Math.max(0, i - reach); n <= Math.min(tries.length - 1, i + reach); n++) if (l[n] > l[j]) j = n;
      return { bpm: tries[j].bpm, s: l[j], size: sizes[k] };
    });
    const sure = local.reduce((t, l) => t + l.s * l.size, 0) / total;
    if (sure * usual(x.bpm) > near.s) near = { s: sure * usual(x.bpm), sure, local };
  });
  const { local, sure } = near;
  if (hits.length < 24 || sure < SURE) return none;
  const speeds = local.map((l) => l.bpm).sort((a, b) => a - b);
  const q = (f) => speeds[Math.round(f * (speeds.length - 1))];
  return { ...none, kind: 'loose', bpm: Math.round(q(0.5)), low: Math.round(q(0.1)), high: Math.round(q(0.9)) };
}

// How much a hit sounds like the start of something: loud, low, or many notes at once
const weight = (h) => h.w * (Math.min(...h.notes.map((n) => n.p)) < 52 ? 1.6 : 1);

// The whole or half number, if the take couldn't tell it apart by its end
function tidyBpm(bpm, span) {
  for (const unit of [1, 0.5, 0.1]) {
    const near = Math.round(bpm / unit) * unit;
    if ((Math.abs(near - bpm) / bpm) * span < 20) return +near.toFixed(1);
  }
  return +bpm.toFixed(2);
}

// Counts the beats in a bar, and finds the first strong one
function bars(hits, { beat, at }) {
  const from = Math.round((hits[0].ms - at) / beat);
  const n = Math.round((hits.at(-1).ms - at) / beat) - from + 1;
  const acc = new Float64Array(n);
  const on = new Array(n).fill(null);
  let was = new Set();
  for (const h of hits) {
    const b = (h.ms - at) / beat;
    const i = Math.round(b) - from;
    if (Math.abs(b - Math.round(b)) > 0.17) continue;
    on[i] ??= h;
    const tuned = h.notes.filter((x) => !x.drums);
    const fresh = new Set(tuned.map((x) => x.p % 12));
    const news = fresh.size ? [...fresh].filter((p) => !was.has(p)).length / fresh.size : 0;
    const low = Math.min(...h.notes.map((x) => x.p)) < 52;
    const long = Math.min(4, Math.max(...h.notes.map((x) => x.end - x.ms)) / beat);
    acc[i] += h.w + (low ? 1 : 0) + news * (low ? 1 : 0.4) + (tuned.length ? long * 0.4 : 0);
    if (fresh.size) was = fresh;
  }
  const m = mean([...acc]);
  const sd = Math.sqrt(mean([...acc].map((x) => (x - m) ** 2))) || 1;
  // How far the strongest place in the bar stands out, in standard errors
  const fold = (size) => {
    const got = Array.from({ length: size }, (_, k) => { const l = [...acc].filter((_, i) => i % size === k); return { k, z: ((mean(l) - m) / sd) * Math.sqrt(l.length) * Math.sqrt(size / (size - 1)) }; });
    return got.reduce((a, b) => (b.z > a.z ? b : a));
  };
  const [three, four] = [fold(3), fold(4)];
  const best = three.z > four.z ? { ...three, size: 3 } : { ...four, size: 4 };
  const other = Math.min(three.z, four.z);
  const sure = n >= 16 && best.z > 3 && best.z > other + 1.2;
  let first = null;
  for (let i = best.k; i < n && !first; i += best.size) first = on[i];
  first ??= hits[0];
  const note = first.notes.reduce((a, b) => (b.p < a.p ? b : a));
  return { meter: sure ? best.size : null, first: { t: note.t, p: note.p } };
}

/**
 * Puts what hearTempo found into words: { line, steps }, with the steps for Studio One, and change if the tempo should be.
 * where: what to call the song or file it came in.
 */
export function tellTempo(heard, { ppq, tempos, meter, where = 'Your song' }) {
  const now = +(6e7 / (tempos[0]?.us ?? 500000)).toFixed(2);
  const again = 'Click Clear below, then play the song through again so Midigen hears it in its new place.';
  if (heard.kind === 'none') return { line: 'No steady beat could be heard in it, so there’s no tempo to suggest.', steps: [] };
  if (heard.kind === 'loose') {
    return {
      line: `It speeds up and slows down, between about ${heard.low} and ${heard.high} BPM. ${where} is at ${now}.`,
      steps: [
        `No single tempo will line it up. ${heard.bpm} BPM is the closest.`,
        `To have its timing fixed, play it again to Studio One’s click at about ${heard.bpm} BPM.`,
      ],
    };
  }
  // Half or double the song's tempo is the same beat, counted differently
  const same = tempos.length < 2 && [1, 2, 0.5].some((k) => Math.abs((heard.bpm * k) / now - 1) < 0.002);
  const bpm = same ? now : heard.bpm;
  const turn = heard.meter && meter[1] === 4 && [3, 4].includes(meter[0]) && heard.meter !== meter[0] ? heard.meter : null;
  const [top, bottom] = turn ? [turn, 4] : meter;
  // Where its first strong beat will be, once the tempo is right
  const beats = (clockOf(tempos, ppq)(heard.first.t) / 60000) * bpm * (bottom / 4);
  const bar = Math.floor(beats / top + 0.02 / top);
  const beat = Math.max(0, beats - bar * top) + 1;
  const off = Math.abs(beats / top - Math.round(beats / top)) * top;
  const steps = [];
  if (!same) steps.push('Select each MIDI track in Studio One and, in the Inspector, set Timebase to Seconds. Set Tempo to Don’t Follow on audio tracks. That keeps what you’ve recorded at its own speed.');
  const set = [!same && `the song’s tempo to ${bpm} BPM`, turn && `the time signature to ${turn}/4`].filter(Boolean);
  if (set.length) steps.push(`Set ${set.join(' and ')}.`);
  if (off > 0.06) steps.push(`Its first strong beat, a ${noteName(heard.first.p % 12)}, will be near bar ${bar + 1}, beat ${+beat.toFixed(1)}. Turn snap off and move the part so that note starts a bar. Move the other tracks by the same amount.`);
  if (!same) steps.push(`Check it with the click on. If the click is twice as fast or slow as you’d count, halve or double the tempo.${heard.other ? ` If it doesn’t fit at all, try ${heard.other} BPM.` : ''}`);
  steps.push(steps.length ? again : 'Its rhythm isn’t one Midigen knows. Try choosing one in Fine-tune, under Notes line up to.');
  const says = same ? `${where} is at ${now} BPM and so is this, but it sits off the beat.` : `It sounds like ${bpm} BPM${heard.meter ? ` in ${heard.meter}/4` : ''}. ${where} is at ${now}${turn ? ` in ${meter.join('/')}` : ''}.`;
  return { line: says, steps, change: !same };
}
