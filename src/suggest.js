// Chords to add to a progression. They follow from the chords that are picked, lead into the one
// that comes next, and keep to the key, the mood and how rich the chords around them are.
import { parseChord, scaleOf, diatonic, usesFlats, noteName, mod12 } from './theory.js';
import { MOODS } from './presets.js';
import { songKey, barOf, rng } from './engine.js';

const EPS = 1e-6;
const suffixOf = (n) => n.trim().replace(/^[A-Ga-g](?:##?|bb?|♯|♭)?/, '').replace(/\/[A-Ga-g][#b♯♭]?$/, '');

// Major, minor, dominant or diminished; nothing for the rest, such as sus chords
function kindOf({ iv }) {
  const has = (v) => iv.includes(v);
  if (has(3)) return has(6) && !has(7) ? 'dim' : 'min';
  return has(4) ? (has(10) ? 'dom' : 'maj') : '';
}

// How well one root follows another, by semitones up. Falling fifths pull hardest.
const MOVES = [-4, 0.6, 1.4, 0.6, 0.4, 3, -1.5, 1.6, 1.8, 2, 1.2, 0.8];
// How welcome each degree is
const DEGREES = { major: { 0: 0.6, 2: 0.8, 4: -0.2, 5: 0.8, 7: 0.8, 9: 0.6, 11: -1 }, minor: { 0: 0.6, 2: -0.4, 3: 0.6, 5: 0.8, 7: 0, 8: 0.8, 10: 0.6 } };

/** Every chord worth considering, as { n, chord, w, to }. One with a `to` has to lead to that root. */
function vocabulary(song, key, near) {
  const scale = scaleOf(key);
  const flats = usesFlats(key);
  const sevenths = song.chords.some((c) => /7|9|11|13/.test(c.n));
  const inKey = (chord) => chord.iv.every((v) => scale.includes(mod12(chord.root + v)));

  // The endings already in use for each kind of chord, the ones near by first
  const seen = {};
  for (const c of song.chords) {
    const chord = parseChord(c.n);
    if (!chord || chord.rest) continue;
    const ends = seen[kindOf(chord)] ??= {};
    ends[suffixOf(c.n)] = (ends[suffixOf(c.n)] ?? 0) + (near.includes(c) ? 3 : 1);
  }
  const out = [];
  const add = (n, w, to) => {
    const chord = parseChord(n);
    if (!out.some((x) => x.n === n || (x.chord.root === chord.root && kindOf(x.chord) === kindOf(chord)))) out.push({ n, chord, w, to });
  };
  for (const plain of diatonic(key, sevenths)) {
    const chord = parseChord(plain);
    const name = plain.slice(0, plain.length - suffixOf(plain).length);
    const ends = Object.entries(seen[kindOf(chord)] ?? {}).sort((a, b) => b[1] - a[1]).map((x) => name + x[0]);
    add(ends.find((n) => inKey(parseChord(n))) ?? plain, DEGREES[key.mode][mod12(chord.root - key.tonic)] ?? 0);
  }
  // Chords from outside the key: ones that pull towards the next, and the soft fourth of a major key
  const on = (step) => noteName(key.tonic + step, flats);
  const seven = sevenths ? '7' : '';
  if (key.mode === 'minor') add(on(7) + seven, 1, key.tonic);
  for (const { chord } of [...out]) {
    if (chord.root !== key.tonic && kindOf(chord) !== 'dim') add(`${noteName(chord.root + 7, flats)}7`, sevenths ? -0.6 : -1.6, chord.root);
  }
  if (key.mode === 'major') add(`${on(5)}m${sevenths ? '6' : ''}`, -0.6, key.tonic);
  return out;
}

// Steps between roots in the mood's own progressions, as "from,to" above the key note
function moodSteps(mood, mode) {
  const M = MOODS[mood];
  if (M?.mode !== mode) return new Set();
  return new Set(M.prog.flatMap((p) => {
    const at = p.split(' ').map((x) => parseInt(x, 10));
    return at.map((n, i) => `${n},${at[(i + 1) % at.length]}`);
  }));
}

/**
 * Adds chords after the last of the picked ones, or after its bar if it's in the middle of one.
 * Enough are added to round the song up to four bars, or four more. Each take is another idea.
 * Returns { chords, from, count }: all the chords, and which are new.
 */
export function suggest(song, picked, take = 0) {
  const { chords } = song;
  const bar = barOf(song.beat);
  const key = songKey(song);
  const chosen = [...new Set(picked)].filter((i) => chords[i]).sort((a, b) => a - b);
  const last = chosen.at(-1) ?? chords.length - 1;

  let from = last + 1;
  let end = 0;
  for (let i = 0, t = 0; i < chords.length; i++) {
    t += chords[i].len;
    if (i >= last && Math.abs(t / bar - Math.round(t / bar)) < EPS) { from = i + 1; break; }
  }
  for (const c of chords) end += c.len;

  // As long as most chords here, within reason
  const often = {};
  for (const c of chords) often[c.len] = (often[c.len] ?? 0) + 1;
  const usual = +Object.entries(often).sort((a, b) => b[1] - a[1])[0]?.[0] || bar;
  const len = [bar / 2, bar, bar * 2].includes(usual) ? usual : bar;
  let count = 4 - (Math.floor(end / len + EPS) % 4);
  if (count < 2) count += 4;

  const real = (c) => { const p = c && parseChord(c.n); return p && !p.rest ? p : null; };
  const before = chords.slice(0, from).map(real).filter(Boolean).at(-1);
  // What comes next, or the start again if that's the end
  const after = [...chords.slice(from), ...chords].map(real).find(Boolean);
  const words = vocabulary(song, key, chosen.map((i) => chords[i]));
  const liked = moodSteps(song.mood, key.mode);
  const step = (a, b) => {
    if (!a || !b) return 0;
    const by = mod12(b.root - a.root);
    const same = by === 0 && kindOf(a) !== kindOf(b) ? 2 : 0; // the same root changing colour isn't so dull
    const resolves = by === 5 && kindOf(a) === 'dom' ? 1.2 : 0;
    return MOVES[by] + same + resolves + (liked.has(`${mod12(a.root - key.tonic)},${mod12(b.root - key.tonic)}`) ? 0.9 : 0);
  };

  const lineFor = (seed) => {
    const rand = rng(seed * 7919 + from * 31 + chords.length * 977 + 11);
    const taste = Array.from({ length: count }, () => words.map(() => rand() * 2.4));
    // Keeps the best few lines so far, a chord at a time
    let lines = [{ line: [], score: 0 }];
    for (let i = 0; i < count; i++) lines = lines.flatMap(({ line, score }) => words.map((w, k) => {
      const prev = line.at(-1);
      const next = i === count - 1 ? after : null;
      const led = (!prev?.to && prev?.to !== 0) || prev.to === w.chord.root;
      const leads = w.to === undefined || !next || w.to === next.root;
      if (!led || !leads) return null;
      return { line: [...line, w], score: score + w.w + taste[i][k] + step(prev?.chord ?? before, w.chord) + step(w.chord, next) - (line.includes(w) ? 3 : 0) };
    })).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 60);
    return lines[0].line;
  };
  // Eight ideas, all different, before they come round again
  const ideas = new Map();
  for (let seed = 0; seed < 40 && ideas.size <= take % 8; seed++) {
    const line = lineFor(seed);
    const text = line.map((w) => w.n).join();
    if (!ideas.has(text)) ideas.set(text, line);
  }
  const { style } = chords[last] ?? {};
  const fresh = [...ideas.values()].at(-1).map((w) => ({ n: w.n, len, nudge: 0, ...(style ? { style } : {}) }));
  return { chords: [...chords.slice(0, from), ...fresh, ...chords.slice(from)], from, count };
}
