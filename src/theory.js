// Chord symbols, keys and voicings. No dependencies on the rest of the app.

const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const mod12 = (n) => ((n % 12) + 12) % 12;
export const noteName = (pc, flats) => (flats ? FLAT : SHARP)[mod12(pc)];

const pcOf = (s) => mod12([...s.slice(1)].reduce((n, c) => n + (c === '#' ? 1 : -1), LETTER[s[0]]));

/**
 * Reads a chord symbol such as "Cmaj7", "F#m7b5", "Bb13", "G7sus4" or "D/F#".
 * Returns { root, bass, iv } with iv as semitones above the root, { rest: true }
 * for "NC", or null when the symbol can't be read.
 */
export function parseChord(symbol) {
  let s = String(symbol).trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (/^(n\.?c\.?|rest)$/i.test(s)) return { rest: true, iv: [] };
  s = s.replace(/^[a-g]/, (c) => c.toUpperCase());
  const head = /^([A-G](?:##?|bb?)?)(.*)$/.exec(s);
  if (!head) return null;
  const root = pcOf(head[1]);
  let rest = head[2].replace(/[(),\s]/g, '');
  let bass = root;
  const slash = /\/([A-Ga-g][#b]?)$/.exec(rest);
  if (slash) {
    bass = pcOf(slash[1][0].toUpperCase() + slash[1].slice(1));
    rest = rest.slice(0, slash.index);
  } else rest = rest.replace(/\/$/, ''); // half typed: G/ is G until its bass note comes
  const take = (re) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(m[0].length);
    return m;
  };

  let third = 4;
  let fifth = 7;
  let seventh = null;
  let major7 = false;
  let dim = false;
  const ext = new Map(); // degree -> semitones

  const takeMajor = () => take(/^(maj|Maj|MAJ|ma(?!d)|MA|M(?!i)|Δ|\^)/);
  if (takeMajor()) major7 = true;
  else if (take(/^(min|Min|MIN|mi|m|-)/)) third = 3;
  else if (take(/^(dim|°|o)/)) { third = 3; fifth = 6; dim = true; }
  else if (take(/^(ø|hdim)7?/)) { third = 3; fifth = 6; seventh = 10; }
  else if (take(/^(aug|\+)/)) fifth = 8;
  if (third === 3 && takeMajor()) major7 = true;

  const num = take(/^(6\/9|69|13|11|9|7|6|5|4|2)/)?.[1];
  const sev = major7 ? 11 : dim ? 9 : 10;
  if (num === '5') third = null;
  else if (num === '6') ext.set(6, 9);
  else if (num === '69' || num === '6/9') { ext.set(6, 9); ext.set(9, 14); }
  else if (num === '2') ext.set(9, 14);
  else if (num === '4') third = 5;
  else if (num) {
    seventh = sev;
    if (+num >= 9) ext.set(9, 14);
    // A plain 11 over a major third clashes, so an 11 chord drops the third
    if (num === '11') { ext.set(11, 17); if (third === 4) third = null; }
    if (num === '13') ext.set(13, 21);
  }

  const DEGREE = { 2: 14, 4: 17, 5: 7, 6: 9, 9: 14, 11: 17, 13: 21 };
  while (rest) {
    let m;
    if ((m = take(/^sus([24])?/))) third = m[1] === '2' ? 2 : 5;
    else if ((m = take(/^add([#b]?)(2|4|6|9|11|13)/))) ext.set(+m[2], DEGREE[m[2]] + (m[1] === '#' ? 1 : m[1] ? -1 : 0));
    else if ((m = take(/^(?:no|omit)([35])/))) { if (m[1] === '3') third = null; else fifth = null; }
    else if (take(/^alt/)) { seventh ??= 10; fifth = null; ext.set(9, 15); ext.set(13, 20); }
    else if (take(/^(maj7|M7)/)) seventh = 11;
    else if ((m = take(/^([#b+-])(5|9|11|13)/))) {
      const v = DEGREE[m[2]] + (m[1] === '#' || m[1] === '+' ? 1 : -1);
      if (m[2] === '5') fifth = v;
      else if (m[2] === '9' && ext.has(9) && ext.get(9) !== 14) ext.set('9x', v);
      else ext.set(+m[2], v);
    } else if (take(/^\+$/)) fifth = 8;
    else return null;
  }
  const iv = [0, third, fifth, seventh, ...ext.values()].filter((v) => v !== null);
  return { root, bass, iv: [...new Set(iv)].sort((a, b) => a - b) };
}

/** A chord symbol over another bass note: G over F# is G/F#. An empty note takes the bass off again. */
export function overBass(symbol, note) {
  const plain = String(symbol).trim().replace(/\s*\/\s*([A-Ga-g][#b♯♭]?)?$/, '');
  return note ? `${plain}/${note}` : plain;
}

/** The twelve notes to choose a bass from, spelled to suit the key */
export function bassNames(key) {
  if (usesFlats(key)) return FLAT;
  // With few sharps, Eb and Bb are far more usual than D# and A#
  const few = [0, 7, 2].includes(mod12(key.tonic + (key.mode === 'minor' ? 3 : 0)));
  return few ? SHARP.map((n, i) => (i === 3 || i === 10 ? FLAT[i] : n)) : SHARP;
}

/**
 * Lengths for n chords sharing a bar, each starting on a beat: two in 3/4 are 2 + 1, three
 * in 4/4 are 2 + 1 + 1. Beats are only divided when there are more chords than beats.
 */
export function shareBar(barLen, n, unit = 1) {
  let slot = unit;
  while (barLen / slot < n - 1e-6 && slot > 0.125) slot /= 2;
  const slots = Math.round(barLen / slot);
  if (slots < n) return Array(n).fill(barLen / n);
  const at = (i) => Math.ceil((i * slots) / n - 1e-6) * slot;
  return Array.from({ length: n }, (_, i) => at(i + 1) - at(i));
}

// How many chords from here fill one bar the way shareBar would split it, or 0
function barful(chords, i, barLen, unit) {
  let sum = 0;
  for (let n = 1; i + n <= chords.length; n++) {
    sum += chords[i + n - 1].len;
    if (sum > barLen + 1e-6) return 0;
    if (Math.abs(sum - barLen) < 1e-6) return shareBar(barLen, n, unit).every((l, k) => Math.abs(l - chords[i + k].len) < 1e-6) ? n : 0;
  }
  return 0;
}

/** Fits chords to a new time signature: the same number of bars, still changing on beats. */
export function rebar(chords, from, to) {
  const out = [];
  const k = to.bar / from.bar;
  let was = 0;
  let now = 0;
  for (let i = 0; i < chords.length;) {
    const n = Math.abs(was / from.bar - Math.round(was / from.bar)) < 1e-6 ? barful(chords, i, from.bar, from.unit) : 0;
    const lens = n ? shareBar(to.bar, n, to.unit) : null;
    for (let j = 0; j < (n || 1); j++) {
      const c = chords[i + j];
      was += c.len;
      const len = lens ? lens[j] : Math.max(to.unit / 2, Math.round((was * k) / to.unit) * to.unit - now);
      now += len;
      out.push({ ...c, len });
    }
    i += n || 1;
  }
  return out;
}

/**
 * Reads a written progression. Bars are split by "|" or a new line, chords in a
 * bar share its beats, "%" repeats the last chord and "Am:3" lasts 3 beats.
 * "G / F#" is one chord, as "G/F#" is. barLen is in quarter notes; unit is the length of one beat in quarter notes.
 */
export function parseProgression(text, barLen, unit = 1) {
  const chords = [];
  const bad = [];
  const tokens = (bar) => bar.trim().split(/\s+/).filter(Boolean);
  text = text.replace(/([^\s|/])[ \t]*\/[ \t]*(?=[A-Ga-g][#b♯♭]?(?:[\s|:]|$)|$)/g, '$1/');
  let bars = text.split(/[|\n]+/).map(tokens).filter((b) => b.length);
  if (!/[|\n]/.test(text.trim())) bars = tokens(text).map((t) => [t]);
  for (const bar of bars) {
    const share = shareBar(barLen, bar.length, unit);
    for (const [i, token] of bar.entries()) {
      const [, sym, beats] = /^(.*?)(?::(\d+(?:\.\d+)?))?$/.exec(token);
      const n = sym === '%' ? chords.at(-1)?.n : sym;
      if (!n || !parseChord(n)) { bad.push(token); continue; }
      // A slash still waiting for its bass note isn't kept
      const name = n.replace(/\/$/, '');
      const len = beats ? +beats * unit : share[i];
      chords.push({ n: name, len: Math.min(64, Math.max(0.25, len)), nudge: 0 });
    }
  }
  return { chords, bad };
}

/** What a chord asks the players for, if anything: what to play, how, and the same for single parts. */
export const asksOf = ({ style, how, parts }) => ({ ...(style ? { style } : {}), ...(how ? { how } : {}), ...(parts && Object.keys(parts).length ? { parts } : {}) });

/** What every one of these chords asks for alike, which a chord added among them should ask for too. */
export function commonAsks(chords) {
  if (!chords.length) return {};
  const same = (of) => (chords.every((c) => of(c) === of(chords[0])) ? of(chords[0]) : undefined);
  const parts = {};
  for (const id in chords[0].parts) {
    const own = {};
    for (const k of ['plays', 'how']) { const v = same((c) => c.parts?.[id]?.[k]); if (v) own[k] = v; }
    if (Object.keys(own).length) parts[id] = own;
  }
  return asksOf({ style: same((c) => c.style), how: same((c) => c.how), parts });
}

/** Carries over what typing can't say, its timing and what it's asked to play, from the chords as they were before. */
export function carryOver(chords, was) {
  const same = (a, b) => a && b && a.n === b.n;
  let head = 0;
  while (same(chords[head], was[head])) head++;
  let tail = 0;
  while (tail < Math.min(chords.length, was.length) - head && same(chords.at(-1 - tail), was.at(-1 - tail))) tail++;
  // Between those, a chord that was only retyped is still the same one
  const level = chords.length === was.length;
  const usual = commonAsks(was);
  return chords.map((c, i) => {
    const old = i < head || level ? was[i] : i >= chords.length - tail ? was[i - chords.length + was.length] : null;
    return old ? { ...c, nudge: old.nudge, ...asksOf(old) } : { ...c, ...usual };
  });
}

/** How many of the chords written in a text start before the cursor. One it's inside counts. */
export function chordsBefore(text, caret) {
  let end = caret;
  if (/[^\s|]/.test(text[caret - 1] ?? ' ')) while (/[^\s|]/.test(text[end] ?? ' ')) end++;
  return parseProgression(text.slice(0, end), 4).chords.length;
}

export function progressionText(chords, barLen, unit = 1) {
  const bars = [];
  for (let i = 0; i < chords.length;) {
    // Chords that share a bar in the usual way are written together, without lengths
    const n = barful(chords, i, barLen, unit);
    const { len } = chords[i];
    if (n) bars.push(chords.slice(i, i + n).map((c) => c.n).join(' '));
    else bars.push(`${chords[i].n}:${+(len / unit).toFixed(3)}`);
    i += n || 1;
  }
  return bars.join(' | ');
}

const SCALE = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
export const scaleOf = (key) => SCALE[key.mode].map((s) => mod12(s + key.tonic));
export const usesFlats = (key) => [5, 10, 3, 8, 1].includes(mod12(key.tonic + (key.mode === 'minor' ? 3 : 0)));
export const keyName = (key) => `${noteName(key.tonic, usesFlats(key))} ${key.mode}`;

/** The key that best fits a list of { chord, len }. */
export function detectKey(items) {
  let best = { tonic: 0, mode: 'major' };
  let top = -Infinity;
  const real = items.filter((x) => x.chord && !x.chord.rest);
  for (const mode of ['major', 'minor']) {
    for (let tonic = 0; tonic < 12; tonic++) {
      const scale = new Set(scaleOf({ tonic, mode }));
      let score = 0;
      real.forEach(({ chord, len }, i) => {
        for (const v of chord.iv) score += (scale.has(mod12(chord.root + v)) ? 1 : -1.5) * len;
        const home = chord.root === tonic && chord.iv.includes(mode === 'major' ? 4 : 3);
        if (home) score += (i === 0 ? 3 : 0) + (i === real.length - 1 ? 2 : 0) + len * 0.5;
      });
      if (score > top + 1e-9) { top = score; best = { tonic, mode }; }
    }
  }
  return best;
}

/** The seven chords built on the notes of a key, as symbols. */
export function diatonic(key, sevenths) {
  const flats = usesFlats(key);
  const scale = SCALE[key.mode];
  const at = (i) => scale[i % 7] + 12 * Math.floor(i / 7);
  return scale.map((s, i) => {
    const t = at(i + 2) - s;
    const f = at(i + 4) - s;
    const v = at(i + 6) - s;
    const q = f === 6 ? (sevenths ? 'm7b5' : 'dim') : (t === 3 ? 'm' : '') + (sevenths ? (v === 11 ? 'maj7' : '7') : '');
    return noteName(key.tonic + s, flats) + q;
  });
}

// Which chord tones to keep when there are more than the hand can hold
const KEEP = [3, 4, 10, 11, 14, 13, 15, 2, 5, 9, 21, 20, 18, 17, 6, 8, 0, 7, 12];

/**
 * Picks the inversion that moves least from the last one, so chords connect.
 * opts: { size, center, lo, hi, open, rootless }
 */
export function voice(chord, prev, { size, center, lo, hi, open, rootless }) {
  let iv = [...chord.iv];
  if (rootless && iv.length > 3) iv = iv.filter((v) => v !== 0);
  if (iv.length > size) {
    iv = iv.sort((a, b) => KEEP.indexOf(a) - KEEP.indexOf(b)).slice(0, size);
  }
  const pcs = [...new Set(iv.map((v) => mod12(chord.root + v)))];
  let best = null;
  let top = Infinity;
  for (let start = lo; start <= hi; start++) {
    if (!pcs.includes(mod12(start))) continue;
    let notes = [start];
    while (notes.length < Math.max(pcs.length, Math.min(size, 3))) {
      let n = notes.at(-1) + 1;
      while (!pcs.includes(mod12(n))) n++;
      notes.push(n);
    }
    if (open && notes.length > 2) {
      notes[notes.length - 2] -= 12; // drop 2
      notes.sort((a, b) => a - b);
    }
    if (notes[0] < lo || notes.at(-1) > hi) continue;
    const mid = notes.reduce((a, b) => a + b, 0) / notes.length;
    let cost = Math.abs(mid - center) * (prev ? 0.5 : 2);
    if (prev) for (const n of notes) cost += Math.min(...prev.map((p) => Math.abs(p - n)));
    for (let i = 1; i < notes.length; i++) if (notes[i] - notes[i - 1] === 1) cost += i === notes.length - 1 ? 4 : 1.5;
    if (cost < top) { top = cost; best = notes; }
  }
  return best ?? pcs.map((p) => p + 60).sort((a, b) => a - b);
}

/** The pitch of this class nearest to a target, kept inside lo..hi. */
export function near(pc, target, lo = 0, hi = 127) {
  let n = target + mod12(pc - target);
  if (n - target > 6) n -= 12;
  while (n < lo) n += 12;
  while (n > hi) n -= 12;
  return n;
}
