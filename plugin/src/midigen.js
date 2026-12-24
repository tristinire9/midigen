// Made from src/ by npm run build. Don't edit.
const theoryModule = (() => {
// Chord symbols, keys and voicings. No dependencies on the rest of the app.

const LETTER = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const mod12 = (n) => ((n % 12) + 12) % 12;
const noteName = (pc, flats) => (flats ? FLAT : SHARP)[mod12(pc)];

const pcOf = (s) => mod12([...s.slice(1)].reduce((n, c) => n + (c === '#' ? 1 : -1), LETTER[s[0]]));

/**
 * Reads a chord symbol such as "Cmaj7", "F#m7b5", "Bb13", "G7sus4" or "D/F#".
 * Returns { root, bass, iv } with iv as semitones above the root, { rest: true }
 * for "NC", or null when the symbol can't be read.
 */
function parseChord(symbol) {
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
function overBass(symbol, note) {
  const plain = String(symbol).trim().replace(/\s*\/\s*([A-Ga-g][#b♯♭]?)?$/, '');
  return note ? `${plain}/${note}` : plain;
}

/** The twelve notes to choose a bass from, spelled to suit the key */
function bassNames(key) {
  if (usesFlats(key)) return FLAT;
  // With few sharps, Eb and Bb are far more usual than D# and A#
  const few = [0, 7, 2].includes(mod12(key.tonic + (key.mode === 'minor' ? 3 : 0)));
  return few ? SHARP.map((n, i) => (i === 3 || i === 10 ? FLAT[i] : n)) : SHARP;
}

/**
 * Lengths for n chords sharing a bar, each starting on a beat: two in 3/4 are 2 + 1, three
 * in 4/4 are 2 + 1 + 1. Beats are only divided when there are more chords than beats.
 */
function shareBar(barLen, n, unit = 1) {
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
function rebar(chords, from, to) {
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
function parseProgression(text, barLen, unit = 1) {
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
const asksOf = ({ style, how, parts }) => ({ ...(style ? { style } : {}), ...(how ? { how } : {}), ...(parts && Object.keys(parts).length ? { parts } : {}) });

/** What every one of these chords asks for alike, which a chord added among them should ask for too. */
function commonAsks(chords) {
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
function carryOver(chords, was) {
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
function chordsBefore(text, caret) {
  let end = caret;
  if (/[^\s|]/.test(text[caret - 1] ?? ' ')) while (/[^\s|]/.test(text[end] ?? ' ')) end++;
  return parseProgression(text.slice(0, end), 4).chords.length;
}

function progressionText(chords, barLen, unit = 1) {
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
const scaleOf = (key) => SCALE[key.mode].map((s) => mod12(s + key.tonic));
const usesFlats = (key) => [5, 10, 3, 8, 1].includes(mod12(key.tonic + (key.mode === 'minor' ? 3 : 0)));
const keyName = (key) => `${noteName(key.tonic, usesFlats(key))} ${key.mode}`;

/** The key that best fits a list of { chord, len }. */
function detectKey(items) {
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
function diatonic(key, sevenths) {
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
function voice(chord, prev, { size, center, lo, hi, open, rootless }) {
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
function near(pc, target, lo = 0, hi = 127) {
  let n = target + mod12(pc - target);
  if (n - target > 6) n -= 12;
  while (n < lo) n += 12;
  while (n > hi) n -= 12;
  return n;
}

return { mod12, noteName, parseChord, overBass, bassNames, shareBar, rebar, parseProgression, asksOf, commonAsks, carryOver, chordsBefore, progressionText, scaleOf, usesFlats, keyName, detectKey, diatonic, voice, near };
})();
const presetsModule = (() => {
// What each instrument, mood, groove and beat means to the engine.
// Times inside patterns are sixteenths: "X" accent, "x" hit, "-" hold, "." rest.

// fade: which of feel.js's FADES it follows, for sounds that can swell while held.
// solo: usually one note at a time. slow: too soft an attack for quick notes.
// one: a single line, so players share a chord between them. tune: at home with a melody.
// long: seconds a note can be held before it has to be taken again, for sounds that don't die away.
// family: where it's listed.
// gm: General MIDI program, 0-based. size: most notes in a chord. vel: usual velocity.
const INSTRUMENTS = {
  piano: { name: 'Piano', gm: 0, sound: 'keys', center: 64, lo: 48, hi: 84, size: 4, vel: 74, left: 43, pedal: true, style: 'ballad' },
  epiano: { name: 'Electric piano', gm: 4, sound: 'ep', center: 62, lo: 48, hi: 82, size: 4, vel: 70, left: 43, pedal: true, style: 'comp' },
  organ: { name: 'Organ', gm: 16, sound: 'organ', center: 62, lo: 48, hi: 80, size: 4, vel: 78, pedal: false, fade: 'organ', long: 30, style: 'hold' },
  guitar: { name: 'Guitar', gm: 25, sound: 'pluck', center: 57, lo: 40, hi: 79, size: 5, vel: 76, pedal: false, style: 'strum' },
  strings: { name: 'Strings', gm: 48, sound: 'strings', center: 62, lo: 45, hi: 86, size: 4, vel: 66, pedal: false, fade: 'strings', long: 14, style: 'hold' },
  brass: { name: 'Brass', gm: 61, sound: 'brass', center: 60, lo: 46, hi: 79, size: 3, vel: 80, pedal: false, fade: 'brass', solo: true, long: 8, style: 'hold' },
  wind: { name: 'Flute, sax and other winds', gm: 73, sound: 'wind', center: 72, lo: 58, hi: 91, size: 3, vel: 72, pedal: false, fade: 'wind', solo: true, tune: true, long: 12, style: 'melody' },
  pad: { name: 'Synth pad', gm: 89, sound: 'pad', center: 62, lo: 45, hi: 84, size: 4, vel: 62, pedal: false, fade: 'pad', slow: true, long: 24, style: 'hold' },
  pluck: { name: 'Synth pluck', gm: 84, sound: 'synth', center: 69, lo: 52, hi: 91, size: 4, vel: 74, pedal: false, style: 'arpUp' },
  lead: { name: 'Synth lead', gm: 81, sound: 'lead', center: 74, lo: 60, hi: 91, size: 3, vel: 82, pedal: false, solo: true, tune: true, long: 24, style: 'melody' },
  bass: { name: 'Bass', gm: 33, sound: 'bass', center: 38, lo: 28, hi: 52, size: 1, vel: 86, pedal: false, bass: true, style: 'follow' },
  synthbass: { name: 'Synth bass', gm: 38, sound: 'sbass', center: 36, lo: 28, hi: 50, size: 1, vel: 90, pedal: false, bass: true, long: 24, style: 'octaves' },
  drums: { name: 'Drums', gm: 0, sound: 'drums', center: 0, lo: 0, hi: 127, size: 1, vel: 88, pedal: false, drums: true, style: 'kit' },
  violin: { name: 'Solo violin', gm: 40, sound: 'strings', center: 77, lo: 55, hi: 98, size: 1, vel: 76, pedal: false, fade: 'strings', solo: true, tune: true, one: true, long: 8, family: 'Orchestra', style: 'melody' },
  violins: { name: '1st violins', gm: 48, sound: 'strings', center: 74, lo: 55, hi: 93, size: 1, vel: 68, pedal: false, fade: 'strings', solo: true, one: true, long: 14, family: 'Orchestra', style: 'hold' },
  violins2: { name: '2nd violins', gm: 48, sound: 'strings', center: 67, lo: 55, hi: 86, size: 1, vel: 64, pedal: false, fade: 'strings', solo: true, one: true, long: 14, family: 'Orchestra', style: 'hold' },
  viola: { name: 'Solo viola', gm: 41, sound: 'strings', center: 62, lo: 48, hi: 83, size: 1, vel: 74, pedal: false, fade: 'strings', solo: true, tune: true, one: true, long: 8, family: 'Orchestra', style: 'hold' },
  violas: { name: 'Violas', gm: 48, sound: 'strings', center: 60, lo: 48, hi: 79, size: 1, vel: 64, pedal: false, fade: 'strings', solo: true, one: true, long: 14, family: 'Orchestra', style: 'hold' },
  cello: { name: 'Solo cello', gm: 42, sound: 'strings', center: 54, lo: 36, hi: 76, size: 1, vel: 76, pedal: false, fade: 'strings', solo: true, tune: true, one: true, long: 8, family: 'Orchestra', style: 'hold' },
  cellos: { name: 'Cellos', gm: 48, sound: 'strings', center: 50, lo: 36, hi: 69, size: 1, vel: 68, pedal: false, fade: 'strings', solo: true, one: true, long: 14, family: 'Orchestra', style: 'hold' },
  basses: { name: 'Double basses', gm: 43, sound: 'strings', center: 36, lo: 28, hi: 52, size: 1, vel: 72, pedal: false, fade: 'strings', bass: true, one: true, long: 14, family: 'Orchestra', style: 'roots' },
  flute: { name: 'Flute', gm: 73, sound: 'wind', center: 79, lo: 60, hi: 93, size: 1, vel: 72, pedal: false, fade: 'wind', solo: true, tune: true, one: true, long: 12, family: 'Orchestra', style: 'melody' },
  oboe: { name: 'Oboe', gm: 68, sound: 'wind', center: 72, lo: 58, hi: 88, size: 1, vel: 72, pedal: false, fade: 'wind', solo: true, tune: true, one: true, long: 12, family: 'Orchestra', style: 'hold' },
  clarinet: { name: 'Clarinet', gm: 71, sound: 'wind', center: 67, lo: 50, hi: 86, size: 1, vel: 70, pedal: false, fade: 'wind', solo: true, tune: true, one: true, long: 12, family: 'Orchestra', style: 'hold' },
  bassoon: { name: 'Bassoon', gm: 70, sound: 'wind', center: 50, lo: 34, hi: 69, size: 1, vel: 72, pedal: false, fade: 'wind', solo: true, one: true, long: 12, family: 'Orchestra', style: 'hold' },
  horns: { name: 'French horns', gm: 60, sound: 'brass', center: 57, lo: 41, hi: 74, size: 1, vel: 72, pedal: false, fade: 'brass', solo: true, one: true, long: 8, family: 'Orchestra', style: 'hold' },
  trumpet: { name: 'Trumpet', gm: 56, sound: 'brass', center: 69, lo: 54, hi: 82, size: 1, vel: 78, pedal: false, fade: 'brass', solo: true, one: true, long: 8, family: 'Orchestra', style: 'hold' },
  trombones: { name: 'Trombones', gm: 57, sound: 'brass', center: 52, lo: 40, hi: 69, size: 1, vel: 76, pedal: false, fade: 'brass', solo: true, one: true, long: 8, family: 'Orchestra', style: 'hold' },
  tuba: { name: 'Tuba', gm: 58, sound: 'brass', center: 36, lo: 28, hi: 53, size: 1, vel: 76, pedal: false, fade: 'brass', bass: true, one: true, long: 8, family: 'Orchestra', style: 'roots' },
  harp: { name: 'Harp', gm: 46, sound: 'pluck', center: 62, lo: 36, hi: 96, size: 4, vel: 70, pedal: false, family: 'Orchestra', style: 'arpUpDown' },
  choir: { name: 'Choir', gm: 52, sound: 'pad', center: 62, lo: 43, hi: 81, size: 4, vel: 64, pedal: false, fade: 'pad', long: 12, family: 'Orchestra', style: 'hold' },
};

const STYLES = {
  hold: 'Sustained chords',
  pulse: 'Block chords on the beat',
  short: 'Short, detached notes',
  comp: 'Rhythmic comping',
  ballad: 'Ballad, left and right hand',
  stride: 'Stride, bass then chord',
  strum: 'Strummed',
  arpUp: 'Arpeggio up',
  arpUpDown: 'Arpeggio up and down',
  arpRandom: 'Arpeggio, shuffled',
  alberti: 'Alberti, low high mid high',
  light: 'Light finger work',
  fancy: 'Fancy finger work',
  tinkle: 'Tinkles, high and soft',
  build: 'Building tension',
  cinematic: 'Cinematic',
  melody: 'Melody line',
  follow: 'Follow the beat',
  roots: 'Long root notes',
  rootFifth: 'Root and fifth',
  octaves: 'Octave bounce',
  walking: 'Walking line',
  kit: 'Follow the beat',
};
const CHORDAL = ['hold', 'pulse', 'short', 'comp', 'ballad', 'stride', 'strum', 'arpUp', 'arpUpDown', 'arpRandom', 'alberti', 'light', 'fancy', 'tinkle', 'build', 'cinematic', 'melody'];
const BASS = ['follow', 'roots', 'rootFifth', 'octaves', 'walking', 'arpUp', 'light', 'fancy', 'build', 'cinematic'];
// What makes sense with one note at a time, and what to call it
const LINE = ['hold', 'pulse', 'short', 'comp', 'arpUp', 'arpUpDown', 'light', 'fancy', 'tinkle', 'build', 'cinematic', 'melody'];
const LINE_NAMES = { hold: 'Long notes', pulse: 'Repeated notes on the beat', comp: 'Rhythm of the beat' };
/** Ways of playing where players with one note each share the chord out */
const SHARED = ['hold', 'pulse', 'short', 'comp', 'drive'];
const DRUMMING = ['kit', 'light', 'fancy', 'build'];
const stylesFor = (inst) => (INSTRUMENTS[inst].drums ? DRUMMING : INSTRUMENTS[inst].bass ? BASS : INSTRUMENTS[inst].one ? LINE : CHORDAL);
const styleName = (inst, style) => (INSTRUMENTS[inst].one && LINE_NAMES[style]) || STYLES[style];

// One way of playing for the whole band, and what it means for each kind of player
const PLAYING = {
  own: { name: 'What suits each instrument' },
  simple: { name: 'Simple chords', chords: 'hold', bass: 'roots', drums: 'kit' },
  arps: { name: 'Arpeggios', chords: 'arpUpDown', bass: 'arpUp', drums: 'kit' },
  light: { name: 'Light finger work', chords: 'light', bass: 'light', drums: 'light' },
  fancy: { name: 'Fancy finger work', chords: 'fancy', bass: 'fancy', drums: 'fancy' },
  tinkle: { name: 'Tinkles', chords: 'tinkle', bass: 'roots', drums: 'light' },
  build: { name: 'Building tension', chords: 'build', bass: 'build', drums: 'build' },
  cinema: { name: 'Cinematic', chords: 'cinematic', bass: 'cinematic', drums: 'kit' },
};
const styleIn = (playing, inst) => {
  const I = INSTRUMENTS[inst];
  return PLAYING[playing]?.[I.drums ? 'drums' : I.bass ? 'bass' : 'chords'] ?? I.style;
};

// vel: louder or softer. range: how far accents swing. shift: register in semitones.
// legato: note length. skip: chance of leaving out a weak note. roll: ms between
// the notes of a chord. colour: notes added to plain triads. open: spread voicings.
// prog: progressions, as semitones above the key note plus chord quality.
const MOODS = {
  happy: { name: 'Happy', vel: 6, range: 1, shift: 3, legato: 0.85, skip: 0.05, roll: 0, colour: [9], open: false, mode: 'major',
    prog: ['0 7 9m 5', '0 5 7 5', '0 9m 5 7', '0 4m 5 7'] },
  sad: { name: 'Sad', vel: -12, range: 0.8, shift: -3, legato: 1, skip: 0.2, roll: 14, colour: [7], open: true, mode: 'minor',
    prog: ['0m 8 3 10', '0m 5m 8 7', '0m 10 8 7', '0m 7m 8 5m'] },
  dreamy: { name: 'Dreamy', vel: -10, range: 0.6, shift: 5, legato: 1, skip: 0.15, roll: 24, colour: [7, 9], open: true, mode: 'major',
    prog: ['0maj7 4m7 5maj7 5m6', '5maj7 0maj7 2m9 9m7', '0maj9 10maj7 5maj7 0maj9'] },
  romantic: { name: 'Romantic', vel: -4, range: 1.2, shift: 0, legato: 1, skip: 0.08, roll: 18, colour: [7], open: true, mode: 'major',
    prog: ['0maj7 9m7 2m7 7', '0 4 9m 5', '0maj7 0maj7 5maj7 5m6'] },
  chill: { name: 'Chill', vel: -8, range: 0.7, shift: 0, legato: 0.95, skip: 0.18, roll: 12, colour: [7, 9], open: false, mode: 'minor',
    prog: ['0m9 5m9 10 3maj7', '8maj7 7m7 0m9 0m9', '0m7 8maj7 3maj7 10'] },
  dark: { name: 'Dark', vel: 0, range: 1.1, shift: -7, legato: 0.95, skip: 0.1, roll: 0, colour: [], open: false, mode: 'minor',
    prog: ['0m 1 0m 7', '0m 8 5m 7', '0m 0m 8 1'] },
  epic: { name: 'Epic', vel: 14, range: 1.2, shift: -2, legato: 1, skip: 0, roll: 0, colour: [], open: true, mode: 'minor',
    prog: ['0m 8 3 10', '8 10 0m 0m', '0m 3 10 5'] },
  tense: { name: 'Tense', vel: 4, range: 1.4, shift: -4, legato: 0.55, skip: 0.05, roll: 0, colour: [7], open: false, mode: 'minor',
    prog: ['0m 1maj7 0m 7b9', '0m 6dim 5m 7', '0m 2m7b5 7 0m'] },
  energetic: { name: 'Energetic', vel: 14, range: 1.1, shift: 2, legato: 0.65, skip: 0, roll: 0, colour: [], open: false, mode: 'major',
    prog: ['9m 5 0 7', '0 10 5 0', '0 7 5 5'] },
};

// swing8 / swing16: where the off-beat falls, 0.5 is straight, 0.667 is triplets.
// late: ms behind the beat. off: extra ms on off-beats. ghost: how soft weak notes are.
const GROOVES = {
  straight: { name: 'Straight', swing8: 0.5, swing16: 0.5, late: 0, off: 0, ghost: 0.86 },
  lightSwing: { name: 'Light swing', swing8: 0.57, swing16: 0.5, late: 4, off: 0, ghost: 0.82 },
  swing: { name: 'Swing', swing8: 0.645, swing16: 0.5, late: 6, off: 0, ghost: 0.8 },
  shuffle: { name: 'Shuffle', swing8: 0.667, swing16: 0.5, late: 0, off: 0, ghost: 0.7 },
  swing16: { name: 'Sixteenth swing', swing8: 0.5, swing16: 0.6, late: 4, off: 0, ghost: 0.76 },
  laidBack: { name: 'Laid back', swing8: 0.52, swing16: 0.54, late: 20, off: 6, ghost: 0.82 },
  drunk: { name: 'Loose lo-fi', swing8: 0.54, swing16: 0.58, late: 14, off: 14, ghost: 0.74 },
  pushed: { name: 'Pushed', swing8: 0.5, swing16: 0.5, late: -10, off: -4, ghost: 0.9 },
};

const BEATS = {
  ballad: { name: 'Ballad', meter: [4, 4], comp: 'X-------x---x---', bass: 'X---------x-x---',
    kit: { kick: 'X.........x.....', rim: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.' } },
  pop: { name: 'Pop', meter: [4, 4], comp: 'X--x--x---x-x---', bass: 'X-----x-X---x-x-',
    kit: { kick: 'X.....x.X.......', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.x.' } },
  rock: { name: 'Rock', meter: [4, 4], comp: 'X-x-x-x-X-x-x-x-', bass: 'X-x-x-x-X-x-x-x-',
    kit: { kick: 'X.......X.x.....', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.x.' } },
  house: { name: 'Four on the floor', meter: [4, 4], comp: '..x-..x-..x-..x-', bass: '..x-..x-..x-..xx',
    kit: { kick: 'X...X...X...X...', clap: '....X.......X...', openhat: '..X...X...X...X.', hat: 'x.x.x.x.x.x.x.x.' } },
  hiphop: { name: 'Hip-hop', meter: [4, 4], comp: 'X-----x---------X---------x-x---', bass: 'X--x------x-----X--x--x---x-----',
    kit: { kick: 'X..x......x.....X......x..x.....', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.xx' } },
  funk: { name: 'Funk', meter: [4, 4], comp: 'X..x..x...x..x..', bass: 'X..x..x.X..x.xx.',
    kit: { kick: 'X..x..x...x..x..', snare: '....X..x.x..X..x', hat: 'XxxxXxxxXxxxXxxx' } },
  bossa: { name: 'Bossa nova', meter: [4, 4], comp: 'X--x--x---x--x----x---x--x--x---', bass: 'X-----x-X-----x-',
    kit: { kick: 'X.....x.X.....x.', rim: 'X..x..x...x..x....x...x..x..x...', hat: 'x.x.x.x.x.x.x.x.' } },
  reggae: { name: 'Reggae', meter: [4, 4], comp: '....X-......X-..', bass: '..x-X-..x---x-..',
    kit: { kick: '........X.......', rim: '........X.......', hat: 'x.x.X.x.x.x.X.x.' } },
  jazz: { name: 'Jazz ride', meter: [4, 4], comp: 'X-----x---------..x---------x---', bass: 'X---x---X---x---',
    kit: { ride: 'X...X.x.X...X.x.', pedalhat: '....x.......x...', kick: 'x...............' } },
  waltz: { name: 'Waltz', meter: [3, 4], comp: 'X---x---x---', bass: 'X-----------',
    kit: { kick: 'X...........', rim: '....x...x...', hat: 'x...x...x...' } },
  sixeight: { name: 'Rolling six', meter: [6, 8], comp: 'X---x-X---x-', bass: 'X-----X---x-',
    kit: { kick: 'X.........x.', snare: '......X.....', hat: 'X.x.x.X.x.x.' } },
};

const DRUM_NOTES = { kick: 36, rim: 37, snare: 38, clap: 39, hat: 42, pedalhat: 44, openhat: 46, ride: 51, crash: 49 };

const PEDAL_INPUTS = [
  { cc: 64, name: 'Sustain, the usual one' },
  { cc: 66, name: 'Sostenuto' },
  { cc: 67, name: 'Soft pedal' },
  { cc: 69, name: 'Hold 2' },
  { cc: 1, name: 'Mod wheel' },
  { cc: 4, name: 'Foot controller' },
  { cc: 11, name: 'Expression' },
];

const part = (inst, style, density = 1, level = 100, extra = {}) => ({ inst, style, density, level, ...extra });
// Also among the things chords can be given to play: see WHOLE and playedIn
const STARTERS = {
  lateNight: { name: 'Late-night piano', bpm: 72, mood: 'romantic', groove: 'laidBack', beat: 'ballad', text: 'Dm9 | G13 | Cmaj9 | Am7 | Dm9 | G7b9 | Cmaj7 | C6',
    parts: [part('piano', 'ballad'), part('bass', 'roots'), part('pad', 'hold', 1, 75)] },
  lofi: { name: 'Lo-fi loop', bpm: 80, mood: 'chill', groove: 'drunk', beat: 'hiphop', text: 'Fmaj9 | Em7 | Dm9 | Cmaj7',
    parts: [part('epiano', 'comp'), part('bass', 'follow'), part('drums', 'kit', 1, 90)] },
  house: { name: 'House stabs', bpm: 124, mood: 'energetic', groove: 'straight', beat: 'house', text: 'Am7 | Fmaj7 | Cmaj7 | G',
    parts: [part('piano', 'comp', 2), part('synthbass', 'follow'), part('pluck', 'arpUp', 2, 80), part('drums', 'kit')] },
  cinema: { name: 'Film score', bpm: 90, mood: 'epic', groove: 'straight', beat: 'ballad', text: 'Dm | Bb | F | C | Dm | Bb | Gm | A',
    parts: [part('strings', 'hold'), part('piano', 'arpUpDown', 2, 85), part('synthbass', 'roots', 1, 90)] },
  orchestra: { name: 'Orchestra', bpm: 76, mood: 'romantic', groove: 'straight', beat: 'ballad', text: 'Dm | Bb | F | C/E | Dm | Gm | A7 | Dm',
    parts: [part('violins', 'hold'), part('violins2', 'hold'), part('violas', 'hold'), part('cellos', 'hold'), part('basses', 'roots'), part('horns', 'hold', 1, 80), part('violin', 'melody'), part('harp', 'arpUpDown', 1, 75)] },
  bossa: { name: 'Bossa trio', bpm: 132, mood: 'chill', groove: 'straight', beat: 'bossa', text: 'Dm7 | G7 | Cmaj7 | A7b13 | Dm7 | G7 | Cmaj7 | Cmaj7',
    parts: [part('guitar', 'comp'), part('bass', 'rootFifth'), part('drums', 'kit', 1, 70)] },
  waltz: { name: 'Slow waltz', bpm: 96, mood: 'dreamy', groove: 'straight', beat: 'waltz', text: 'Gmaj7 | Dmaj7 | Gmaj7 | Dmaj7',
    parts: [part('piano', 'stride'), part('lead', 'melody', 0, 80)] },
};

/** What everyone can be told to play for a few chords: one way of playing, or what a sketch's band plays */
const WHOLE = { ...PLAYING, ...Object.fromEntries(Object.entries(STARTERS).filter(([id]) => !PLAYING[id]).map(([id, s]) => [id, { name: `Like ${s.name}` }])) };

// How it's played, whatever it is. db: louder or softer. short: share of its length a note keeps, and `most`
// ms at that. smooth: every note lasts until the next. range: how far accents stand out. arc: decibels at
// the start, middle and end of the chords it's given to, taken together.
const HOWS = {
  softShort: { name: 'Soft and short', db: -5, short: 0.45, most: 260 },
  softLong: { name: 'Soft and smooth', db: -5, smooth: true, range: 0.7 },
  gentle: { name: 'Light and bouncy', db: -2, short: 0.6, most: 320, range: 1.35 },
  warm: { name: 'Warm and full', db: 1, smooth: true },
  intenseShort: { name: 'Intense and short', db: 4, short: 0.45, most: 220, range: 1.5 },
  intenseLong: { name: 'Intense and sustained', db: 4, smooth: true, range: 1.2 },
  sweeping: { name: 'Long and sweeping', smooth: true, arc: [-4, 4, -3] },
  growing: { name: 'Growing louder', arc: [-6, -1, 4] },
  fading: { name: 'Dying away', arc: [0, -4, -9] },
};

/**
 * How a part plays a chord that has one of the STARTERS as its style: as the same instrument
 * does there, or else one that plays alike. With neither, it goes on as it was.
 */
function playedIn(id, part) {
  const kind = ({ drums, bass, solo, fade }) => [!!drums, !!bass, !!solo, !!fade].join();
  const like = STARTERS[id].parts;
  const p = like.find((x) => x.inst === part.inst) ?? like.find((x) => kind(INSTRUMENTS[x.inst]) === kind(INSTRUMENTS[part.inst]));
  return p ? { ...part, style: p.style, density: p.density } : part;
}

return { INSTRUMENTS, STYLES, SHARED, stylesFor, styleName, PLAYING, styleIn, MOODS, GROOVES, BEATS, DRUM_NOTES, PEDAL_INPUTS, STARTERS, WHOLE, HOWS, playedIn };
})();
const feelModule = (() => {
// How people actually play, measured from recordings by scripts/study.
//
// PIANO: 1,276 performances in MAESTRO v3 (concert pianists on Disklaviers).
// DRUMS: the 4/4 beats in the Groove MIDI Dataset v1 (drummers playing to a click).
// FADES: solo string, wind and brass players in URMP. STRUM: guitarists in GuitarSet.
// These are averages and spreads taken from the recordings; no recorded notes are
// copied. docs/feel.md lists what was measured and how.

const PIANO = {
  noteMs: 9, // how far single notes in an even run stray from it
  noteLag: 0.2, // and how much one note's error carries to the next
  touch: 6.6, // spread of loudness within a run
  touchLag: 0.28,
  perSemitone: 0.33, // higher notes in a line are played louder
  chordMs: 10.7, // per finger; gives the measured 22 ms from first to last note of a chord
  topEarly: 7, // the top note leads the middle of the chord
  topLoud: 10,
  bassLoud: -3,
  hold: 0.9, // key held, as a share of the time to the next note
  holdSpread: 0.25,
  pedalLift: 21, // ms after the new chord's bass
  pedalSpread: 30,
  swellLag: 0.67, // two-second stretches of loud and soft
};

// The band leaning ahead of the click and behind it together, then each player's own share
const BAND = { driftMs: 10, driftLag: 0.6, drumMs: 9, drumLag: 0.2 };

// Median loudness and ms from the click for each sixteenth of the bar. Drummers' own
// overall lead or lag is taken out. Cells with too few hits are filled from their neighbours.
const DRUMS = {
  pop: {
    kick: [[72, 50, 60, 52, 66, 50, 56, 50, 70, 50, 58, 52, 66, 52, 56, 58], [0, 6, 1, 8, 0, 12, 4, 12, -1, 4, -4, 8, 0, 14, -3, 14]],
    snare: [[36, 27, 60, 40, 118, 43, 60, 34, 80, 30, 60, 43, 122, 50, 70, 34], [4, 14, -2, 11, 1, 14, 1, 15, -3, 9, -5, 7, 1, 7, 3, 16]],
    hat: [[113, 40, 49, 47, 120, 45, 43, 45, 113, 45, 44, 45, 122, 50, 47, 52], [3, 4, -4, 2, 8, 5, 1, 2, 6, 5, 0, 6, 5, 9, 0, 2]],
  },
  rock: {
    kick: [[84, 40, 67, 52, 76, 45, 62, 55, 80, 46, 66, 58, 76, 53, 62, 56], [-1, -3, -1, -4, 2, 9, 0, 2, 0, 11, 1, -8, 1, 13, -1, 3]],
    snare: [[45, 38, 54, 46, 125, 45, 70, 38, 90, 46, 66, 60, 125, 50, 84, 43], [-2, 10, 1, 2, 3, 1, 4, 9, 1, 10, 2, 1, 3, 4, 1, 5]],
    hat: [[92, 43, 69, 55, 108, 49, 69, 55, 90, 52, 74, 55, 109, 49, 68, 54], [2, 11, 1, -5, 4, 10, 5, -6, 3, 14, 2, -3, 4, 12, 5, -5]],
  },
  funk: {
    kick: [[74, 40, 60, 54, 60, 56, 52, 52, 68, 48, 60, 54, 60, 54, 54, 48], [0, -9, -4, 18, 2, 18, 0, 20, -1, 8, -4, 20, -4, 9, -6, 12]],
    snare: [[32, 36, 40, 60, 121, 47, 52, 43, 38, 42, 45, 50, 123, 48, 70, 38], [-12, 22, -7, 23, 5, 26, -4, 20, -10, 17, -9, 15, 2, 17, -2, 21]],
    hat: [[84, 34, 55, 35, 100, 34, 55, 41, 80, 37, 62, 35, 92, 36, 58, 40], [6, 7, 1, 4, 7, 12, 6, 14, 3, 5, 0, 4, 6, 6, 5, 7]],
  },
  hiphop: {
    kick: [[82, 50, 70, 60, 64, 54, 66, 48, 76, 50, 70, 58, 68, 56, 66, 46], [-3, 16, -2, 3, -6, 5, 2, 24, -3, -4, -5, 11, -8, 6, -4, 20]],
    snare: [[50, 36, 56, 32, 124, 35, 30, 39, 60, 37, 80, 38, 125, 50, 90, 39], [-10, 24, 5, 11, 3, 22, -8, 26, -7, 20, -3, 14, 1, 18, -5, 22]],
    hat: [[100, 40, 53, 37, 110, 43, 61, 37, 95, 47, 66, 37, 112, 43, 69, 45], [2, 2, 1, 3, 9, 6, 3, -1, 3, 1, 0, -4, 2, 6, 2, 2]],
  },
  jazz: {
    kick: [[52, 40, 50, 42, 44, 42, 46, 44, 52, 42, 46, 42, 46, 42, 44, 44], [-1, 8, 6, 0, 0, 7, 10, 1, 1, -3, 8, -3, -2, 8, 12, 10]],
    snare: [[60, 38, 40, 43, 75, 37, 47, 45, 58, 42, 48, 45, 78, 42, 51, 48], [1, 12, 8, 2, 1, 10, 7, 5, -1, 10, 8, 3, 2, 10, 9, 0]],
    // Ride: the lean on two and four, and the skip note just under them
    hat: [[68, 56, 64, 57, 82, 60, 66, 62, 68, 60, 66, 56, 84, 58, 67, 60], [2, 7, 4, 2, 5, 10, 8, -5, 2, 8, 1, 1, 1, 9, 8, -4]],
  },
  latin: {
    kick: [[62, 30, 38, 46, 56, 32, 42, 40, 60, 40, 42, 46, 58, 40, 42, 40], [5, -12, 7, -6, 3, -10, 9, -12, 7, -8, 6, -8, 3, -10, 8, -12]],
    snare: [[61, 50, 45, 71, 57, 42, 67, 62, 51, 76, 45, 64, 58, 46, 50, 68], [1, 2, -4, -8, 1, 0, -9, -12, -3, 3, -4, -14, -2, -2, -5, -14]],
    hat: [[72, 38, 54, 72, 66, 40, 57, 55, 66, 50, 54, 66, 68, 45, 60, 52], [6, 12, 1, 4, 1, 7, -4, -3, -3, 9, -4, -12, -2, 8, -4, -12]],
  },
};
const DRUM_FAMILY = { ballad: 'pop', pop: 'pop', rock: 'rock', house: 'pop', hiphop: 'hiphop', funk: 'funk', bossa: 'latin', reggae: 'funk', jazz: 'jazz' };

// Loudness in decibels across a held note, against its loudest stretch, in ten steps.
// joined: into another note. last: before a rest. phrase: note by note between rests.
// Brass players showed no common shape on joined notes, so those stay level.
// join: ms of gap still meant as a slur. breath: seconds before one is needed.
const FADES = {
  strings: { joined: [-2, -1.8, -0.8, -0.6, -0.8, -1.4, -2.2, -2.5, -2.1, -1.5], last: [-1.4, -0.8, -0.5, -0.2, -0.1, -0.7, -2, -2.8, -4.4, -6.7], phrase: [-1.6, 0, 0.5, 0.5, 0.2, 1.1, -4.1], join: 100 },
  wind: { joined: [-1.7, -0.9, -0.5, -0.7, -0.9, -1, -1.1, -1.2, -0.8, -0.5], last: [-0.5, -0.1, -0.1, -0.4, -0.5, -1.2, -1.8, -3.2, -4.2, -5], phrase: [-0.1, 0.5, 0.4, 0.8, 0.3, 0, -2.6], join: 80, breath: 13 },
  brass: { joined: [-0.2, 0, 0, 0, 0, 0, 0, 0, -0.2, -0.4], last: [0.4, -0.2, -0.3, -0.3, -0.6, -1, -1.3, -1.9, -3.1, -6], phrase: [0, 0.3, 0, 0.4, 0.5, 0, -1.5], join: 40, breath: 8.5 },
  // Not measured: a slow bloom for pads, and for organ only the foot leaning on the swell pedal.
  // lap: ms a note that changes lasts into the next one, while others are held on
  pad: { joined: [-3, -1.6, -0.6, 0, 0, 0, -0.4, -0.9, -1.4, -2], last: [-3, -1.6, -0.6, 0, 0, -0.4, -1.2, -2.4, -4, -6], phrase: [-1, 0, 0.5, 0.5, 0.5, 0, -1.5], lap: 140 },
  organ: { joined: [0, 0], last: [0, 0], phrase: [-1, 0, 0.5, 0.5, 0.5, 0, -1], lap: 20 },
};
// Bowed and blown notes held for less than `share` of the time to the next, and under `ms`, are played
// detached. Under `quick` ms every note is short, and a gap over `gap` ms is enough. All of these stay level instead of swelling.
const SHORT = { quick: 250, gap: 30, ms: 600, share: 0.75 };
// ms from string to string, and how much that varies from one strum to the next (as a log)
const STRUM = { perString: 7.6, spread: 0.45 };

/** A bell-curve random number: usually near 0, rarely past 2. */
const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

/** Looseness that wanders: each value leans on the one before, as players do. */
function wander(rand, lag) {
  let x = gauss(rand);
  return () => (x = x * lag + gauss(rand) * Math.sqrt(1 - lag * lag));
}

/** A slow wander over time, smooth between points `every` apart. */
function swell(rand, lag, every, until) {
  const next = wander(rand, lag);
  const at = Array.from({ length: Math.ceil(until / every) + 2 }, next);
  return (t) => {
    const i = Math.floor(t / every);
    const f = (1 - Math.cos((t / every - i) * Math.PI)) / 2;
    return at[i] * (1 - f) + at[i + 1] * f;
  };
}

return { PIANO, BAND, DRUMS, DRUM_FAMILY, FADES, SHORT, STRUM, gauss, wander, swell };
})();
const shapeModule = (() => {
// Shapes a part the way its instrument is played: fades and swells, joins, breaths and strums.
const { FADES, SHORT, STRUM, gauss } = feelModule;
const { INSTRUMENTS } = presetsModule;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const REST = 100; // the controller's value at ordinary loudness, leaving room above for swells

/** Controllers that sampled instruments listen to for loudness while a note is held. */
const FADE_INPUTS = [
  { cc: 11, name: 'Expression' }, { cc: 1, name: 'Mod wheel' }, { cc: 2, name: 'Breath' }, { cc: 7, name: 'Volume' },
];
const hasFades = (inst) => !!INSTRUMENTS[inst].fade;

const at = (points, x) => { const i = clamp(x, 0, 1) * (points.length - 1); const k = Math.min(points.length - 2, Math.floor(i)); return points[k] + (points[k + 1] - points[k]) * (i - k); };
// General MIDI's own curve: 40 log10(value / 127) decibels
const toValue = (db) => clamp(Math.round(REST * 10 ** (db / 40)), 1, 127);

/** The loudness, as a share, that a curve asks for at a moment. */
function levelAt(curve, t) {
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
function shapePart(notes, opts) {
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

return { FADE_INPUTS, hasFades, levelAt, shapePart };
})();
const voicingModule = (() => {
// How several voices share a chord, move to the next one, and hold on to what both have in common.
const { mod12 } = theoryModule;

const EPS = 1e-6;

// The lowest a pair of notes can sit and still be told apart, by the interval between them
const LOWEST = [0, 52, 51, 48, 47, 45, 35, 37, 41, 41, 41, 41];
const muddy = (low, high) => high - low < 12 && low < LOWEST[high - low];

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

/** What it costs to go from one voicing to the next */
function leading(a, b, strict, bassA, bassB) {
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
function holdOver(spans, { most, secs, bar, apart = () => false }) {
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
function shareOut(chord, players, bassed) {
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
function leadAll(rows, bassOf) {
  const known = new Map();
  return cheapest(rows, (a, b, i) => {
    if (a.v.length !== b.v.length) return 0;
    let from = known.get(a);
    if (!from) known.set(a, (from = new Map()));
    if (!from.has(b)) from.set(b, leading(a.v, b.v, 1, bassOf(i - 1), bassOf(i)));
    return from.get(b);
  }).map((x) => x.v);
}

return { muddy, cheapest, leading, holdOver, shareOut, leadAll };
})();
const engineModule = (() => {
// Turns a song (chords, mood, groove, beat, parts, pedal) into notes and
// controller moves. Pure: the same song always gives the same music.
const { parseChord, detectKey, scaleOf, voice, near, mod12, parseProgression } = theoryModule;
const { PIANO, BAND, DRUMS, DRUM_FAMILY, gauss, wander, swell } = feelModule;
const { shapePart } = shapeModule;
const { INSTRUMENTS, MOODS, GROOVES, BEATS, DRUM_NOTES, STARTERS, SHARED, PLAYING, HOWS, styleIn, stylesFor, playedIn } = presetsModule;
const { holdOver, shareOut, leadAll } = voicingModule;

const PPQ = 480;

const barOf = (beat) => BEATS[beat].meter[0] * unitOf(beat);
/** One beat of the time signature, in quarter notes. */
const unitOf = (beat) => 4 / BEATS[beat].meter[1];

function rng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const EPS = 1e-6;

/** A part with its instrument's usual settings. */
function newPart(inst, id, over = {}) {
  const I = INSTRUMENTS[inst];
  const style = over.style ?? I.style;
  return { id, inst, style, density: 1, octave: 0, level: 100, pedal: I.pedal && !DRY.includes(style), mute: false, ...over };
}

// A held pedal would undo short notes and smear quick runs, so the foot comes off for these
const DRY = ['short', 'fancy'];

function starterSong(id) {
  const s = STARTERS[id];
  return {
    title: s.name, bpm: s.bpm, mood: s.mood, groove: s.groove, beat: s.beat,
    swing: Math.round(GROOVES[s.groove].swing8 * 100), human: 50, colour: false, key: 'auto', seed: 1, programs: true,
    chords: parseProgression(s.text, barOf(s.beat), unitOf(s.beat)).chords,
    pedal: { cc: 64, on: 127, off: 0, gap: 140, change: 'chord', out: 'cc', smooth: true },
    parts: s.parts.map((p, i) => newPart(p.inst, i + 1, p)),
  };
}

function songKey(song) {
  if (song.key && song.key !== 'auto') {
    const [tonic, mode] = song.key.split(':');
    return { tonic: +tonic, mode };
  }
  return detectKey(song.chords.map((c) => ({ chord: parseChord(c.n), len: c.len })));
}

// Adds the mood's extra notes to a plain major or minor triad, staying in key
function colourChord(chord, wants, scale) {
  if (chord.rest || !['0,4,7', '0,3,7'].includes(chord.iv.join())) return chord;
  const add = [];
  for (const w of wants) {
    const hit = (w === 7 ? [10, 11] : [14]).find((v) => scale.includes(mod12(chord.root + v)));
    if (hit) add.push(hit);
  }
  return { ...chord, iv: [...chord.iv, ...add] };
}

/** Pattern hits inside [from, to), in quarter notes from the start of the song. */
function patternHits(pattern, from, to) {
  const out = [];
  for (let s = Math.ceil(from * 4 - EPS); s < to * 4 - EPS; s++) {
    const c = pattern[s % pattern.length];
    if (c !== 'x' && c !== 'X') continue;
    let d = 1;
    while (d < pattern.length && pattern[(s + d) % pattern.length] === '-') d++;
    out.push({ t: s / 4, d: d / 4, acc: c === 'X' ? 1.1 : 0.95 });
  }
  return out;
}

/** Even steps inside [from, to), counted afresh from every bar line so they never drift across the bar. */
function gridHits(step, from, to, bar) {
  const out = [];
  for (let b = Math.floor(from / bar + EPS); b * bar < to - EPS; b++) {
    for (let i = 0; i * step < bar - EPS; i++) {
      const t = b * bar + i * step;
      if (t > from - EPS && t < to - EPS) out.push({ t, d: Math.min(step, bar - i * step), acc: 1 });
    }
  }
  return out;
}

const isOn = (t, pulse) => Math.abs(t / pulse - Math.round(t / pulse)) < 0.01;

// A chord's beats, starting with the moment it arrives wherever that is
function beatsOf(c, pulse) {
  const at = [c.s];
  for (let k = Math.floor(c.s / pulse + EPS) + 1; k * pulse < c.e - EPS; k++) at.push(k * pulse);
  return at.map((t, i) => ({ t, d: (at[i + 1] ?? c.e) - t }));
}

// Splits one beat into even steps that stay on the bar's own grid
function split(h, step) {
  const at = [h.t];
  for (let k = Math.floor(h.t / step + EPS) + 1; k * step < h.t + h.d - EPS; k++) at.push(k * step);
  return at.map((t, i) => ({ t, d: (at[i + 1] ?? h.t + h.d) - t }));
}

// Scale notes that don't rub against the chord, and the chord's own
function passing(chord, scale) {
  const tones = chord.iv.map((v) => mod12(chord.root + v));
  return { tones, steps: [...scale.filter((s) => tones.includes(s) || !tones.some((t) => !scale.includes(t) && [1, 11].includes(mod12(t - s)))), ...tones] };
}

// Notes a bass can lean on under a chord. One a semitone below a note of the chord grinds against it,
// even octaves apart, so those are out: E under Dm9, which has an F, or B under Cmaj7.
function firm(chord, scale) {
  const tones = chord.iv.map((v) => mod12(chord.root + v));
  const near = (p, by) => tones.includes(mod12(p + by));
  const fits = (p) => p === mod12(chord.bass) || (!near(p, 1) && (tones.includes(p) || !near(p, -1)));
  return { tones: tones.filter(fits), steps: [...new Set([mod12(chord.bass), ...tones, ...scale])].filter(fits) };
}

/** Where the bar divides in two, on a beat: 2 and 2 in 4/4, 2 and 1 in 3/4. */
const halfOf = (bar, pulse) => Math.ceil(bar / pulse / 2 - EPS) * pulse;

/** Which step of its bar a hit is. */
const stepIn = (t, bar, step) => Math.round((((t % bar) + bar) % bar) / step);

// Beats like house and reggae leave out the one on purpose; the rest are built on it
const offbeat = (pattern) => !/x/i.test(pattern[0]);

// The busy version of a comping pattern keeps its accents. On-beat patterns get the eighths
// that have room around them; off-beat ones get an echo, so the beat itself stays empty.
function busier(pattern) {
  const hit = (s) => /x/i.test(pattern[(s + pattern.length) % pattern.length]);
  return [...pattern].map((ch, s) => {
    if (hit(s)) return ch;
    if (offbeat(pattern)) return hit(s - 1) ? 'x' : ch;
    return s % 2 === 0 && !hit(s - 1) && !hit(s + 1) ? 'x' : ch;
  }).join('');
}

// A chord that changes inside a bar is played as it changes, not at the pattern's next hit
function arrive(hits, c, pattern, bar) {
  const mid = !isOn(c.s, bar);
  if (!mid || offbeat(pattern) || !hits.length || hits[0].t < c.s + EPS) return hits;
  return [{ t: c.s, d: hits[0].t - c.s, acc: 1 }, ...hits];
}

// A chord pulled early or pushed late takes its first hit with it
function placed(hits, c, step) {
  if (!hits.length || Math.abs(c.s - c.s0) > EPS) {
    const rest = hits.filter((h) => Math.abs(h.t - c.s0) > EPS && h.t > c.s + EPS);
    const until = rest[0]?.t ?? c.e;
    return [{ t: c.s, d: Math.min(until - c.s, Math.max(step, hits[0]?.d ?? step)), acc: 1.05, i: 0 }, ...rest];
  }
  return hits;
}

const inSixteenths = (beat) => [beat.comp, beat.bass, ...Object.values(beat.kit)].some((p) => [...p].some((ch, s) => s % 2 && /x/i.test(ch)));

// A sketch's band brings its beat along, if that's in the song's time signature
function lookOf(style, song) {
  const S = STARTERS[style];
  if (!S) return null;
  const beatId = BEATS[S.beat].meter.join() === BEATS[song.beat].meter.join() ? S.beat : song.beat;
  return { style, beatId, beat: BEATS[beatId], sixteenths: inSixteenths(BEATS[beatId]) };
}

/** The part as it plays on a chord: its style, and how busy it is. */
function playsOn(part, chord) {
  const own = chord.parts?.[part.id]?.plays;
  if (stylesFor(part.inst).includes(own)) return { ...part, style: own };
  if (PLAYING[chord.style]) return { ...part, style: styleIn(chord.style, part.inst) };
  return STARTERS[chord.style] ? playedIn(chord.style, part) : part;
}

/**
 * What a part plays on a chord, and how. The chord's word to this one part comes first, then its word
 * to everyone, then what the part usually plays. What and how are looked up apart, so neither changes the other.
 */
function askedOf(part, chord) {
  const I = INSTRUMENTS[part.inst];
  const how = HOWS[chord.parts?.[part.id]?.how] ?? HOWS[chord.how] ?? null;
  let plays = playsOn(part, chord);
  // Cinematic comes to different notes when it's short: driving ones, not held
  if (plays.style === 'cinematic') plays = { ...plays, style: how?.short ? 'drive' : I.bass ? 'roots' : I.long ? 'hold' : 'arpUpDown' };
  return { part: plays, how, dry: !!how?.short || (plays.style !== part.style && DRY.includes(plays.style)) };
}

/** Makes every part of the song. Everything in the result is in ticks. */
function generate(song) {
  const mood = MOODS[song.mood];
  const groove = GROOVES[song.groove];
  const beat = BEATS[song.beat];
  const bar = barOf(song.beat);
  const key = songKey(song);
  const scale = scaleOf(key);
  const pulse = beat.meter[1] === 8 ? 1.5 : 1; // the beat you'd tap your foot to
  const total = song.chords.reduce((n, c) => n + c.len, 0);
  const length = Math.round(total * PPQ);
  const sixteenths = inSixteenths(beat);
  const ms = (n) => (n * song.bpm * PPQ) / 60000;

  // Swing: stretches the first half of each pair and squeezes the second
  const swing8 = beat.meter[1] === 8 ? 0.5 : (song.swing ?? groove.swing8 * 100) / 100;
  const bend = (t, size, at) => {
    const n = Math.floor(t / size + EPS);
    const p = Math.max(0, t / size - n);
    return (n + (p < 0.5 ? p * 2 * at : at + (p - 0.5) * 2 * (1 - at))) * size;
  };
  const warp = (t) => bend(bend(t, 0.5, groove.swing16), 1, swing8);
  const tick = (t) => clamp(Math.round(warp(t) * PPQ), 0, length);

  let at = 0;
  const chords = song.chords.map((c) => {
    const parsed = parseChord(c.n) ?? { rest: true, iv: [] };
    const look = lookOf(c.style, song);
    const out = { n: c.n, s0: at, e0: at + c.len, len: c.len, nudge: c.nudge || 0, look, asks: { style: c.style, how: c.how, parts: c.parts }, chord: song.colour ? colourChord(parsed, mood.colour, scale) : parsed };
    at += c.len;
    return out;
  });
  chords.forEach((c, i) => {
    const room = Math.min(c.len, chords[i - 1]?.len ?? 0) / 2;
    c.s = i ? c.s0 + clamp(c.nudge, -room, c.len / 2) : 0;
  });
  chords.forEach((c, i) => {
    c.e = chords[i + 1]?.s ?? total;
    c.tick = tick(c.s);
    c.end = tick(c.e);
  });
  // Stretches in one style, for the drums, which play across the chords
  const stretches = [];
  for (const { s0, e0, look } of chords) {
    const last = stretches.at(-1);
    if (last && last.look?.style === look?.style) last.to = e0;
    else stretches.push({ from: s0, to: e0, look, beat: look?.beat ?? beat, beatId: look?.beatId ?? song.beat });
  }
  const stretchAt = (t) => stretches.find((x) => t < x.to - EPS) ?? stretches.at(-1);
  const secs = (t) => (t * 60) / song.bpm;
  // Shared by every part, so the band speeds up, drags, swells and calms down together
  const drift = swell(rng(song.seed * 53 + 7), BAND.driftLag, pulse, total);
  const loud = swell(rng(song.seed * 97 + 3), PIANO.swellLag, 2, secs(total));
  const human = song.human / 50; // 1 is as loose as the players measured
  // Building tension grows over four bars at a time, or what's left, and lets go on the next downbeat
  const climb = bar * 4;
  const climbs = Math.max(1, Math.round(total / climb));
  const rise = (t) => {
    const k = Math.min(climbs - 1, Math.floor(t / climb + EPS));
    return clamp((t - k * climb) / ((k === climbs - 1 ? total : (k + 1) * climb) - k * climb), 0, 1);
  };
  // Two players showing off at once is a mess, so those with the same style take a bar each
  const asked = new Map(song.parts.map((p) => [p.id, chords.map((c) => askedOf(p, c.asks))]));
  chords.forEach((c, i) => { c.i = i; });
  const chordAt = (t) => {
    let [lo, hi] = [0, chords.length - 1];
    while (lo < hi) { const k = (lo + hi + 1) >> 1; if (chords[k].s0 <= t + EPS) lo = k; else hi = k - 1; }
    return chords[lo];
  };
  const ask = (part, c) => asked.get(part.id)[c.i];
  const myTurn = (part, t) => {
    const c = chordAt(t);
    const all = song.parts.filter((p) => ask(p, c).part.style === part.style && !INSTRUMENTS[p.inst].bass && !INSTRUMENTS[p.inst].drums && (!p.mute || p.id === part.id));
    return all[Math.floor(t / bar + EPS) % all.length]?.id === part.id;
  };
  const quickest = 15000 / song.bpm < 85 ? 0.5 : 0.25; // sixteenths, while hands can keep up
  const ctx = { rise, myTurn, ask, chordAt, quickest, human, drift, loud: (t) => loud(secs(t)), song, mood, groove, beat, bar, scale, pulse, sixteenths, total, length, ms, tick, chords, warp, stretches, stretchAt };
  ctx.shares = share(ctx);
  // What each chord has in it so far, for the next part to fit around
  ctx.sounding = chords.map((c, i) => song.parts.filter((p) => !p.mute).map((p) => ctx.shares[i].get(p.id)).filter((n) => n !== undefined));
  const parts = song.parts.map((p) => makePart(p, ctx));
  // Drums live on channel 10; everyone else gets the next free channel
  let ch = 0;
  for (const p of parts) {
    if (p.drums) { p.channel = 10; continue; }
    ch = (ch % 16) + 1;
    if (ch === 10) ch = 11;
    p.channel = ch;
  }
  return { song, parts, chords, key, length, bar: bar * PPQ, meter: beat.meter };
}

/** Louder and softer, in decibels, as a part was asked to be. Chords in a row asked the same make one arc. */
function forceOf(part, { chords, ask, tick }) {
  const runs = [];
  for (const c of chords) {
    const { how } = ask(part, c);
    if (runs.length && runs.at(-1).how === how) runs.at(-1).to = tick(c.e);
    else runs.push({ how, from: tick(c.s), to: tick(c.e) });
  }
  if (!runs.some((x) => x.how)) return null;
  return (t) => {
    const { how, from, to } = runs.find((x) => t < x.to) ?? runs.at(-1);
    if (!how) return 0;
    const [a, b, c] = how.arc ?? [0, 0, 0];
    const x = clamp((t - from) / (to - from), 0, 1) * 2;
    const ease = (y) => (1 - Math.cos(y * Math.PI)) / 2;
    return (how.db ?? 0) + (x < 1 ? a + (b - a) * ease(x) : b + (c - b) * ease(x - 1));
  };
}

/**
 * Players with one note each make up the chords between them, so no two parts are written without
 * the other. A muted one keeps its note: muting is for listening, and shouldn't change the rest.
 * Returns, for each chord, each part's pitch by its id.
 */
function share({ song, chords, mood, ask }) {
  const bassed = song.parts.some((p) => INSTRUMENTS[p.inst].bass);
  const seen = new Map();
  const rows = [];
  const out = chords.map(() => new Map());
  chords.forEach((c, i) => {
    if (c.chord.rest) return;
    const players = song.parts.filter((p) => INSTRUMENTS[p.inst].one && !INSTRUMENTS[p.inst].bass && SHARED.includes(ask(p, c).part.style)).map((p) => {
      const I = INSTRUMENTS[p.inst];
      return { id: p.id, center: clamp(I.center + p.octave * 12 + mood.shift * 0.4, I.lo + 5, I.hi - 5), lo: I.lo, hi: I.hi };
    }).sort((a, b) => a.center - b.center);
    if (!players.length) return;
    const same = `${c.n} ${players.map((p) => p.id)}`;
    if (!seen.has(same)) seen.set(same, shareOut(c.chord, players, bassed));
    rows.push({ i, players, all: seen.get(same) });
  });
  if (rows.length) leadAll(rows.map((r) => r.all), (k) => chords[rows[k].i].chord.bass).forEach((v, k) => rows[k].players.forEach((p, j) => out[rows[k].i].set(p.id, v[j])));
  return out;
}

/**
 * Fits a part's chord around what other parts already hold. A note a semitone from one of theirs, there or
 * an octave up, is left to whoever else has it, or moved an octave if nobody does.
 */
function makeRoom(notes, others, chord, part, { song }) {
  if (!others.length) return notes;
  const bassed = song.parts.some((p) => INSTRUMENTS[p.inst].bass && !p.mute && p.id !== part.id);
  const rubs = (n) => others.some((m) => [1, 13].includes(Math.abs(n - m)));
  const { lo, hi } = INSTRUMENTS[part.inst];
  const shift = part.octave * 12;
  const out = [...notes];
  for (const n of notes) {
    if (!rubs(n)) continue;
    const at = out.indexOf(n);
    const covered = others.some((m) => mod12(m - n) === 0) || (bassed && mod12(n) === mod12(chord.bass));
    const moved = [n - 12, n + 12].find((q) => q >= lo + shift && q <= hi + shift && !rubs(q) && !out.some((m) => Math.abs(m - q) < 2));
    if (covered && out.length > 2) out.splice(at, 1);
    else if (moved !== undefined) out[at] = moved;
  }
  return out.sort((a, b) => a - b);
}

function makePart(part, ctx) {
  const { song, groove, ms, tick, chords, length, pulse, bar, ask, chordAt, mood } = ctx;
  const I = INSTRUMENTS[part.inst];
  const rand = rng(song.seed * 7919 + part.id * 104729);
  const { human } = ctx;
  const raw = [];
  // delay is in ms; lean is extra loudness for this note within its chord;
  // even marks a note in a flowing run, where players shape the line and hardly mark the beat
  const emit = (c, t, d, p, v = 1, delay = 0, lean = 0, even = false) => raw.push({ c, t, d, p, v, delay, lean, even });

  if (I.drums) drums(part, ctx, emit, rand, raw);
  else {
    let prev = null;
    const line = { last: null };
    const held = []; // chords to hold on through where they share notes
    chords.forEach((c, i) => {
      if (c.chord.rest || c.e - c.s < EPS) return;
      const shift = part.octave * 12;
      const { part: how, how: manner } = ask(part, c);
      const holds = I.long && !manner?.short && how.density < 2 && how.style === (I.bass ? 'roots' : 'hold');
      const hold = (notes) => held.push({ from: c.s, to: c.e, notes, c, density: how.density });
      const here = c.look ? { ...ctx, ...c.look } : ctx;
      if (I.bass && holds) return hold([bassRoot(c, I, shift)]);
      if (I.bass) return bassLine(how, c, chords[i + 1] ?? chords[0], I, shift, here, emit, rand);
      if (how.style === 'melody') return melody(how, c, I, shift, here, emit, line);
      const mine = ctx.shares[i].get(part.id);
      if (mine !== undefined) return holds ? hold([mine]) : chordPart(how, c, [mine], I, shift, here, emit, rand, line);
      const lift = Math.round(mood.shift * 0.7);
      const notes = voice(c.chord, prev, {
        size: I.one ? 3 : I.size, center: I.center + lift, lo: I.lo + Math.min(0, lift), hi: I.hi, open: mood.open && !I.one && c.chord.iv.length > 2, rootless: false,
      });
      prev = notes; // the hand leads on from the whole chord, whatever it leaves to others
      const kept = makeRoom(notes.map((n) => n + shift), ctx.sounding[i], c.chord, part, ctx).map((n) => n - shift);
      if (!part.mute) ctx.sounding[i].push(...kept.map((n) => n + shift));
      if (holds) return hold(kept.map((n) => n + shift));
      chordPart(how, c, kept.map((n) => n + shift), I, shift, here, emit, rand, line);
    });
    sustain(held, I, ctx, emit, rand, raw);
  }

  // Groove, dynamics and human looseness. Notes struck together move together, and
  // each moment leans on the one before instead of jumping about at random.
  const times = [...new Set(raw.map((n) => Math.round(n.t * 96)))].sort((x, y) => x - y);
  const early = wander(rand, I.drums ? BAND.drumLag : PIANO.noteLag);
  const touch = wander(rand, PIANO.touchLag);
  const own = I.drums ? BAND.drumMs : PIANO.noteMs;
  const loose = new Map(times.map((k) => [k, { ms: clamp(early(), -2.2, 2.2) * own * human, v: touch() * PIANO.touch * human }]));
  // The band can breathe around the beat, but not wander off it, least of all when notes come fast
  const reach = Math.min(16 * human, (60000 / song.bpm / 4) * 0.15);
  const tether = (x) => (reach ? reach * Math.tanh(x / reach) : 0);
  const mid = raw.reduce((n, x) => n + x.p, 0) / raw.length;
  const force = forceOf(part, ctx);
  // Where the next note starts, for playing that joins every one up
  const starts = [...new Set(raw.map((n) => n.t))].sort((x, y) => x - y);
  const following = new Map(starts.map((t, i) => [t, starts.slice(i + 1, i + 4).find((x) => x > t + 0.05)]));
  let notes = [];
  for (const n of raw) {
    const L = loose.get(Math.round(n.t * 96));
    const { how } = ask(part, n.c ?? chordAt(n.t));
    const range = mood.range * (how?.range ?? 1);
    const inBar = n.t % bar;
    const onPulse = Math.abs(n.t / pulse - Math.round(n.t / pulse)) < 0.01;
    const on8 = Math.abs(n.t * 2 - Math.round(n.t * 2)) < 0.01;
    // Measured drum loudness already knows the bar; everyone else gets it here
    const metric = n.set ? 1 : inBar < 0.01 ? 1.06 : onPulse ? 1 : on8 ? (1 + groove.ghost) / 2 : groove.ghost;
    const beatWeight = n.even ? 1 + (metric - 1) * 0.3 : metric;
    const phrase = Math.sin(((n.t % (bar * 4)) / (bar * 4)) * Math.PI) * 5 - 2 + ctx.loud(n.t) * 5 * human * mood.range;
    const accent = 1 + (n.v * beatWeight - 1) * range;
    const line = I.drums ? 0 : clamp((n.p - mid) * PIANO.perSemitone, -6, 6);
    const late = I.drums && n.p === DRUM_NOTES.kick ? 0 : groove.late + (onPulse ? 0 : groove.off);
    const lean = ctx.drift(n.t) * BAND.driftMs * human;
    // The beat is what the ear holds on to, so it strays less than what's between
    const stray = onPulse && !I.drums ? clamp(L.ms, -10 * human, 10 * human) : L.ms;
    const t = clamp(tick(n.t) + Math.round(ms(late + tether(lean + stray) + n.delay)), 0, length - 1);
    // Fingers come up by the chord change, so nothing old is caught by the next pedal press
    const stop = n.c ? n.until ?? n.c.end : length;
    let end = n.c ? Math.min(tick(n.t + n.d), stop) : Math.min(t + ms(60), length);
    if (n.c && how?.short) end = Math.min(end, t + Math.max(ms(70), Math.min((end - t) * how.short, ms(how.most))));
    if (n.c && how?.smooth) end = Math.max(end, Math.min(stop, tick(following.get(n.t) ?? n.c.e)));
    const base = n.set ? n.set + (I.vel - 88) + mood.vel * 0.7 + (n.v - 1) * 20 : (I.vel + mood.vel) * accent;
    const v = clamp(Math.round((base + phrase + L.v + line + n.lean + (force ? force(t) * 3 : 0)) * (part.level / 100)), 1, 127);
    let p = Math.round(n.p);
    // Nobody can play below or above their instrument
    if (I.one) { while (p < I.lo) p += 12; while (p > I.hi) p -= 12; }
    if (p < 0 || p > 127) continue;
    notes.push({ t, d: Math.max(Math.round(end) - t, 0), p, v, limit: stop });
  }
  const pedalled = part.pedal && !I.drums;
  const moves = pedalled ? pedal(ctx, (c) => ask(part, c).dry) : [];
  if (pedalled) {
    // Hands hold a new chord down until the foot is back to catch it
    for (let i = 1; i < moves.length; i++) {
      if (!moves[i].down) continue;
      for (const n of notes) if (n.t < moves[i].t && n.t > moves[i - 1].t - ms(80)) n.d = Math.max(n.d, Math.min(n.limit, moves[i].t + Math.round(ms(25))) - n.t);
    }
  }
  notes = tidy(notes.filter((n) => n.d >= 12).map(({ limit, ...n }) => n), length);

  if (I.one) for (let i = 0; i + 1 < notes.length; i++) notes[i].d = Math.max(10, Math.min(notes[i].d, notes[i + 1].t - notes[i].t));

  const { out } = song.pedal;
  // Held sounds get their player's swells, joins and breaths; strums are already played in
  const fades = song.fades ?? { cc: 11, amount: 1 };
  let curve = [];
  if (I.fade && fades.amount) {
    const made = shapePart(notes, { inst: part.inst, amount: fades.amount, ppq: PPQ, length, msPerTick: () => 1 / ms(1), ties: true, force });
    notes = tidy(made.notes, length);
    curve = made.curve;
  }
  return {
    id: part.id, inst: part.inst, name: I.name, gm: I.gm, sound: I.sound, drums: !!I.drums, mute: part.mute,
    notes: pedalled && out === 'notes' ? tidy(ringOn(notes, moves, length), length) : notes,
    // What you hear: the pedal played out as note lengths
    heard: pedalled ? tidy(ringOn(notes, moves, length), length) : notes,
    pedal: moves,
    cc: [...(pedalled && out === 'cc' ? footwork(moves, ctx) : []), ...curve.map((e) => ({ t: e.t, cc: fades.cc, v: e.v }))],
    curve,
  };
}

// Chords on a sound that doesn't die away. Only the notes that change are played.
function sustain(held, I, { song, bar, human, tick }, emit, rand, raw) {
  const kept = holdOver(held, {
    most: I.long * (held.some((s) => s.density) ? 1 : 1.5), secs: (from, to) => ((to - from) * 60) / song.bpm, bar,
  });
  let down = [];
  for (const n of kept) {
    const { c, notes } = held[n.i];
    down = down.filter((o) => o.to > n.from + EPS);
    const over = down.filter((o) => o.from < n.from - EPS).length;
    down.push(n);
    const top = notes.length > 1 && n.p === Math.max(...notes);
    // One that joins others already sounding comes in under them
    emit(c, n.from, n.to - n.from, n.p, 1 - 0.1 * (over / notes.length), clamp(gauss(rand) * 7, -14, 14) * human, (top ? PIANO.topLoud / 2 : 0) + gauss(rand) * 3 * human);
    raw.at(-1).until = tick(n.to);
  }
}

// One pitch can't sound twice at once: the earlier note stops where the next begins
function tidy(notes, length) {
  const last = new Map();
  const out = [];
  for (const n of [...notes].sort((a, b) => a.t - b.t || b.d - a.d)) {
    const before = last.get(n.p);
    if (before && before.t + before.d > n.t) {
      if (n.t - before.t < 12) { before.v = Math.max(before.v, n.v); before.d = Math.max(before.d, n.t + n.d - before.t); continue; }
      before.d = n.t - before.t;
    }
    const m = { ...n, d: Math.min(n.d, length - n.t) };
    last.set(n.p, m);
    out.push(m);
  }
  return out;
}

/**
 * Pedal moves: up just after each new chord lands, so the old one is still
 * ringing as the new one starts, then down again once it's clear.
 */
function pedal({ song, chords, length, ms, tick, bar, pulse, human, groove, drift }, dry) {
  // The foot follows the hands: behind the beat when they are
  const foot = (t) => (t > 0 && t < length ? clamp(t + Math.round(ms(groove.late + drift(t / PPQ) * BAND.driftMs * human)), 1, length - 1) : t);
  const rand = rng(song.seed * 17 + 5); // one foot: the same for every part
  const marks = new Map(); // tick -> is there a chord to catch
  for (const c of chords) {
    const catches = !c.chord.rest && !dry(c); // the foot stays off where notes are short
    marks.set(foot(c.tick), catches);
    const step = song.pedal.change === 'bar' ? bar : song.pedal.change === 'half' ? halfOf(bar, pulse) : 0;
    if (step && catches) {
      for (const h of gridHits(step, c.s, c.e, bar)) if (h.t > c.s + 0.25) marks.set(foot(tick(h.t)), true);
    }
  }
  const at = [...marks].sort((a, b) => a[0] - b[0]);
  const out = [];
  let down = false;
  at.forEach(([t, catches], i) => {
    const room = ((at[i + 1]?.[0] ?? length) - t) / 2; // quick changes need quick feet
    const gap = Math.max(1, Math.min(room, ms(song.pedal.gap * (1 + clamp(gauss(rand), -1.5, 1.5) * 0.25 * Math.min(1, human)))));
    const wait = Math.min(1, human) * clamp(PIANO.pedalLift + gauss(rand) * PIANO.pedalSpread, -20, 70);
    if (down) out.push({ t: Math.max(out.at(-1).t + 1, t + Math.round(Math.min(ms(wait), gap * 0.6))), down: false });
    down = false;
    const press = i === 0 && t === 0 ? 0 : Math.max((out.at(-1)?.t ?? 0) + 1, t + Math.round(gap));
    if (catches && press < (at[i + 1]?.[0] ?? length)) { out.push({ t: press, down: true }); down = true; }
  });
  if (down) out.push({ t: length, down: false });
  return out;
}

// The controller messages for those moves. A real pedal travels, so instruments that
// read half-pedalling hear it pass through; a plain on/off pedal switches midway.
function footwork(moves, { song, ms, length }) {
  const { cc, on, off, smooth } = song.pedal;
  const out = [];
  moves.forEach((m, i) => {
    const [from, to] = m.down ? [off, on] : [on, off];
    const room = Math.min(m.t - (moves[i - 1]?.t ?? 0), (moves[i + 1]?.t ?? Infinity) - m.t) / 2;
    const travel = smooth && m.t > 0 && m.t < length ? Math.min(ms(20), room) : 0;
    if (travel < 4) return out.push({ t: m.t, cc, v: to });
    for (const [at, share] of [[-1, 0.2], [-0.4, 0.42], [0, 0.6], [0.5, 0.85], [1, 1]]) {
      const v = Math.round(from + (to - from) * share);
      const t = Math.round(m.t + at * travel);
      if (v !== out.at(-1)?.v) out.push({ t, cc, v });
    }
  });
  return out;
}

// Holds each note for as long as the pedal would have held it
function ringOn(notes, moves, length) {
  return notes.map((n) => {
    const end = n.t + n.d;
    let down = false;
    for (const m of moves) {
      if (m.t > end || (m.t === end && !m.down)) {
        return down ? { ...n, d: Math.max(n.d, m.t - n.t) } : n;
      }
      down = m.down;
    }
    return down ? { ...n, d: length - n.t } : n;
  });
}

const rate = (density, pulse) => [pulse, 0.5, 0.25][density]; // sparse, medium, busy

function chordPart(part, c, notes, I, shift, ctx, emit, rand, line) {
  const { mood, beat, pulse, bar, human } = ctx;
  const { style, density } = part;
  const span = c.e - c.s;
  // A bass note under a rolled chord starts the roll
  const before = new Map();
  const roots = [];
  const under = (t, d, p, v) => roots.push([t, d, p, v]);
  // Fingers never land quite together: the top note leads and sings, the rest sit under it
  const roll = (list, t, d, v = 1, spread = mood.roll) => {
    // Rolled now and then, not every time. A roll leads up to the beat, so the top note, which
    // carries the tune, lands on it. Starting there instead would leave the tune behind.
    const across = rand() < 0.3 ? Math.min(60, spread * (list.length - 1)) : 0;
    if (across) before.set(t, across);
    list.forEach((p, i) => {
      const top = i === list.length - 1 && i > 0;
      const finger = top ? clamp(gauss(rand) * PIANO.chordMs * 0.4 - PIANO.topEarly, -16, 0) * human : gauss(rand) * PIANO.chordMs * human;
      const weight = (top ? PIANO.topLoud : i ? 0 : PIANO.bassLoud) + gauss(rand) * 5 * human;
      emit(c, t, d, p, v, (list.length > 1 ? i / (list.length - 1) - 1 : 0) * across + clamp(finger, -22 * human, 22 * human), weight);
    });
  };
  // How long a key stays down before the next one: sometimes short of it, sometimes past it
  const held = (d) => d * clamp(PIANO.hold * (0.45 + mood.legato * 0.6) + gauss(rand) * PIANO.holdSpread * 0.7 * human, 0.3, 1.4);
  // On weak beats a player often touches only part of the chord
  const some = (h, list) => (weak(h) && list.length > 2 && rand() < 0.4 * Math.min(1, human) ? list.slice(1) : list);
  const strum = (list, t, d, v) => {
    const gap = Math.max(7, mood.roll * 0.7) * (1 + gauss(rand) * 0.2 * human); // no two strokes at one speed
    // The pick is on its way before the beat, so the top string lands on it either way
    const start = list.at(-1) > list[0] ? -gap * (list.length - 1) : 0;
    list.forEach((p, i) => emit(c, t, d, p, v, start + i * gap + gauss(rand) * 1.5 * human, gauss(rand) * 4 * human - i));
  };
  const weak = (h) => !isOn(h.t, pulse);
  const drop = (h) => weak(h) && rand() < mood.skip;
  const leftAt = (I.left ?? 45) + shift;
  const root = near(c.chord.bass, leftAt, 24);
  const fifth = near(c.chord.root + (c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0), root + 6, 24);
  const upper = notes.filter((n) => n > root + 2);

  const half = halfOf(bar, pulse);
  const grid = (step) => placed(gridHits(step, c.s, c.e, bar), c, step);

  if (FINGERS[style]) FINGERS[style]({ part, c, notes, I, shift, ctx, emit, under, rand, line, roll, held, root, fifth, upper, half });
  else if (style === 'hold') {
    const hits = density ? grid(density === 1 ? bar : half) : [{ t: c.s, d: span, acc: 1 }];
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) roll(notes, h.t, Math.min(h.d, c.e - h.t), h.acc);
    if (c.chord.bass !== c.chord.root && I.left) under(c.s, span, root);
  } else if (style === 'pulse') {
    const step = density === 2 ? pulse / (pulse === 1.5 ? 3 : 2) : density === 1 ? pulse : Math.min(bar, pulse * 2);
    for (const h of grid(step)) roll(notes, h.t, h.d * mood.legato, h.acc, mood.roll / 2);
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  } else if (style === 'short') {
    // Off the string: about half of each step sounds, and never long enough to swell
    for (const h of grid(rate(density, pulse))) if (!drop(h)) roll(notes, h.t, Math.min(h.d * 0.55, (0.3 * ctx.song.bpm) / 60), h.acc, 0);
  } else if (style === 'drive') {
    for (const h of driving(grid, density, ctx)) roll(notes.slice(-3), h.t, h.d, h.acc, 0);
    if (I.left) for (const h of grid(bar)) under(h.t, pulse, root, 1.1);
  } else if (style === 'comp' || style === 'strum') {
    const swap = density === 2 ? busier(beat.comp) : beat.comp;
    let hits = patternHits(swap, c.s, c.e);
    if (density === 0) hits = hits.filter((h, i) => i % 2 === 0);
    hits = vary(arrive(hits.filter((h) => !drop(h)), c, swap, bar), c, ctx, rand);
    hits = placed(hits, c, 0.5);
    hits.forEach((h) => {
      const d = Math.min(h.d * (style === 'strum' ? 1 : mood.legato), c.e - h.t);
      if (style === 'strum') {
        const up = Math.round(h.t * 4) % 4 === 2; // off-beats are upstrokes
        strum(up ? [...notes].reverse().slice(0, 4) : notes, h.t, d, up ? h.acc * 0.88 : h.acc);
      } else roll(some(h, notes), h.t, d, h.acc, mood.roll / 3);
    });
    if (I.left && style === 'comp') under(c.s, Math.min(span, bar) * 0.9, root, 0.95);
  } else if (style === 'ballad') {
    // Left hand: root, then fifth halfway (on three in 3/4). Right hand: chord on the pulse, broken between
    grid(half).forEach((h, i) => under(h.t, Math.min(h.d, c.e - h.t), i % 2 ? fifth : root, i % 2 ? 0.85 : 1));
    const seq = upper.length ? upper : notes;
    grid(rate(density, pulse)).forEach((h, i) => {
      const beatNo = Math.round(((h.t % bar) / pulse) * 100) / 100;
      if (i === 0) roll(seq, h.t, Math.min(pulse, c.e - h.t), 0.95);
      else if (Number.isInteger(beatNo) && beatNo % 2 === 0) roll(seq.slice(-2), h.t, Math.min(pulse, c.e - h.t), 0.92);
      else if (!drop(h)) emit(c, h.t, Math.min(held(h.d * 1.5), c.e - h.t), seq[(i * 2 + (i >> 2)) % seq.length], 0.86, 0, 0, true);
    });
  } else if (style === 'stride') {
    const step = density === 2 ? 0.5 : pulse;
    grid(step).forEach((h, i) => {
      const n = stepIn(h.t, bar, step);
      const low = i === 0 || n === 0 || (bar === 4 && n % 2 === 0);
      if (low) under(h.t, h.d, i === 0 || n === 0 ? root - (root > 40 ? 12 : 0) : fifth - 12 < 31 ? fifth : fifth - 12, 1.05);
      else if (density || n === 1) roll(upper.length ? upper : notes, h.t, h.d * mood.legato, 0.88, mood.roll / 2);
    });
  } else {
    // Arpeggios: the chord spread over about an octave and a half
    const step = rate(density, pulse);
    const tones = [...notes, ...notes.map((n) => n + 12)].filter((n) => n <= I.hi + shift + 4).slice(0, notes.length + 2);
    const down = tones.slice(1, -1).reverse();
    const [low, high, inner] = [notes[0], notes.at(-1), notes[1] ?? notes[0]];
    // Alberti figures come in fours; three to a beat or a bar needs its own shape
    const perBeat = Math.round(pulse / step);
    const figure = perBeat === 3 ? [low, inner, high] : perBeat % 3 && Math.round(bar / step) % 4 === 0 ? [low, high, inner, high] : [low, high, inner, high, inner, high];
    const run = { arpUp: tones, arpUpDown: [...tones, ...down], alberti: figure }[style];
    let last = -1;
    let from = 0;
    grid(step).forEach((h, i) => {
      if (i && isOn(h.t, bar)) from = i; // the shape starts again with the bar
      if (i && drop(h)) return;
      let p = run?.[(i - from) % run.length];
      if (!run) {
        const pool = tones.filter((n) => n !== last);
        p = i === 0 ? tones[0] : pool[Math.floor(rand() * pool.length)] ?? tones[0];
      }
      last = p;
      emit(c, h.t, Math.min(held(h.d), c.e - h.t), p, weak(h) ? 0.95 : 1.02, 0, 0, true);
    });
    if (I.left) under(c.s, span * 0.95, root, 0.95);
  }
  for (const [t, d, p, v] of roots) emit(c, t, d, p, v, -(before.get(t) ?? 0));
}

// Repeated notes that push a scene along. In four, accents in threes pull against the beat.
function driving(grid, density, { bar, pulse, quickest }) {
  const step = [pulse, 0.5, quickest][density];
  return grid(step).map((h) => {
    const n = stepIn(h.t, bar, 0.5);
    const strong = bar === 4 && density ? [0, 3, 6].includes(n) && isOn(h.t, 0.5) : isOn(h.t, pulse);
    return { ...h, acc: strong ? 1.12 : 0.86 };
  });
}

// Finger work. A beat at a time, so every figure starts on a beat whatever the time signature.
const FINGERS = {
  // One soft touch of the chord, then single notes and pairs with room around them
  light({ part, c, notes, I, ctx, emit, under, rand, roll, held, root, fifth, half }) {
    const { pulse, bar, mood } = ctx;
    if (I.left) beatsOf(c, half).forEach((h, i) => isOn(h.t % bar, half) || !i ? under(h.t, h.d, i % 2 ? fifth : root, i % 2 ? 0.7 : 0.82) : 0);
    const order = notes.length > 3 ? [1, 3, 2, 3, 0, 2] : [0, 2, 1, 2];
    let k = part.id; // players of the same chord start from different notes
    beatsOf(c, pulse).forEach((b, i) => split(b, part.density && !I.slow ? 0.5 : pulse).forEach((h, j) => {
      const p = notes[order[k++ % order.length] % notes.length];
      if (!i && !j && !I.solo) return roll(notes.slice(-3), h.t, b.d, 0.8);
      if (j && part.density < 2 && rand() < 0.22 + mood.skip) return;
      const pair = !j && !I.solo && rand() < 0.35 ? notes.find((n) => Math.abs(n - p) > 2 && Math.abs(n - p) < 10) : undefined;
      const d = Math.min(I.solo ? held(h.d) : h.d * 1.8, c.e - h.t);
      emit(c, h.t, d, p, j ? 0.74 : 0.82, 0, 0, true);
      if (pair !== undefined) emit(c, h.t, d, pair, 0.72, 0, 0, true);
    }));
  },

  // Runs, broken chords and turns over a held chord, each beat landing on a chord note
  fancy({ part, c, notes, I, shift, ctx, emit, rand, line, held, root, half }) {
    const { pulse, bar, scale, myTurn, quickest } = ctx;
    const { tones, steps } = passing(c.chord, scale);
    if (I.left) for (const h of split({ t: c.s, d: c.e - c.s }, bar)) emit(c, h.t, h.d * 0.97, root, 0.92);
    if (!I.solo) for (const h of split({ t: c.s, d: c.e - c.s }, bar)) for (const p of notes.slice(0, 2)) emit(c, h.t, h.d * 0.95, p, 0.74);
    const hi = I.hi + shift;
    const lo = Math.min(hi - 14, I.solo ? I.center + shift - 5 : notes[1] + 2);
    const seek = (p, dir, pool) => {
      let q = p + dir;
      while (!pool.includes(mod12(q))) q += dir;
      return q;
    };
    const step = Math.max(quickest, part.density && !I.slow ? 0.25 : 0.5);
    let p = line.last ?? near(tones[0], Math.round((lo + hi) / 2));
    let dir = line.dir ?? 1;
    beatsOf(c, pulse).forEach((b, i) => {
      if (p > hi - 4) dir = -1; else if (p < lo + 3) dir = 1; else if (rand() < 0.25) dir = -dir;
      // Every beat begins on a chord note; the first of a chord takes the nearest, so lines join up
      p = i === 0 && tones.includes(mod12(p + dir)) ? p + dir : seek(p, dir, tones);
      if (p > hi) p = seek(hi + 1, -1, tones);
      if (p < lo) p = seek(lo - 1, 1, tones);
      if (!myTurn(part, b.t)) {
        // Someone else has the run: long notes underneath it
        if (i === 0 || isOn(b.t % bar, half)) emit(c, b.t, Math.min(half, c.e - b.t), p, 0.82);
        return;
      }
      const slots = split(b, step);
      // Now and then the line rests on a note at the end of the bar, to breathe
      if (part.density < 2 && i && b.t % bar >= bar - pulse - EPS && rand() < 0.4) return emit(c, b.t, b.d * 0.9, p, 1, 0, 0, true);
      const kind = rand();
      const centre = p;
      slots.forEach((h, j) => {
        if (j) {
          if (kind < 0.25) p = j % 2 === 0 ? centre : seek(centre, j % 4 === 1 ? 1 : -1, steps); // a turn around the note
          else p = seek(p, dir, kind < 0.6 ? tones : steps);
          if (p > hi || p < lo) { dir = -dir; p = seek(seek(p, dir, steps), dir, steps); }
        }
        emit(c, h.t, Math.min(held(h.d), c.e - h.t), p, j ? 0.88 : 1.04, 0, 0, true);
      });
    });
    line.last = p;
    line.dir = dir;
  },

  // High, soft chord notes over a quiet bed: drops, pairs and little ripples
  tinkle({ part, c, notes, I, shift, ctx, emit, under, rand, roll, root }) {
    const { pulse, bar, scale, myTurn, quickest } = ctx;
    const { density } = part;
    for (const h of split({ t: c.s, d: c.e - c.s }, bar)) {
      if (I.left) under(h.t, h.d, root, 0.8);
      if (!I.solo) roll(notes.slice(0, 3), h.t, h.d, 0.72);
    }
    const hi = Math.min(108, I.hi + shift + (I.pedal || !I.fade ? 12 : 5));
    const { tones, steps } = passing(c.chord, scale);
    const pool = [];
    for (let p = Math.max(hi - 19, Math.min(hi - 11, notes.at(-1) + 1)); p <= hi; p++) if (tones.includes(mod12(p))) pool.push(p);
    const beats = beatsOf(c, pulse);
    let quiet = true;
    beats.forEach((b, i) => {
      if (!myTurn(part, b.t)) return;
      if (isOn(b.t, bar)) quiet = true;
      const last = i === beats.length - 1 || isOn(b.t + b.d, bar);
      const chance = [0.35, 0.6, 0.95][density] * (isOn(b.t, bar) ? 0.5 : 1);
      if (rand() > chance && !(last && quiet)) return; // but no bar goes by without one
      quiet = false;
      const at = Math.floor(rand() * pool.length);
      const ripple = density && !I.slow && rand() < (density === 2 ? 0.6 : 0.35);
      const slots = split(b, ripple ? Math.max(quickest, 0.25) : rand() < 0.5 ? 0.5 : pulse);
      const dir = at > pool.length / 2 ? -1 : 1;
      slots.forEach((h, j) => {
        const p = pool[clamp(at + dir * j, 0, pool.length - 1)];
        if (j && p === pool[clamp(at + dir * (j - 1), 0, pool.length - 1)]) return;
        emit(c, h.t, Math.min(j === slots.length - 1 ? pulse : h.d * 1.5, c.e - h.t), p, 0.74 - j * 0.03, 0, 0, true);
      });
      // A quick flick into the note from its neighbour
      if (!ripple && !I.slow && b.t > c.s + EPS && rand() < 0.3) {
        const above = [1, 2].map((n) => pool[at] + n).find((n) => steps.includes(mod12(n)));
        if (above) emit(c, b.t, 0.02, above, 0.6, -60, 0, true); // over as the note itself lands
      }
    });
  },

  // Rocks between the halves of the chord, faster, louder and higher until the phrase lets go
  build({ part, c, notes, I, shift, ctx, emit, roll, root, fifth }) {
    const { pulse, rise, quickest } = ctx;
    const speeds = [pulse, 0.5, Math.max(quickest, part.density && !I.slow ? 0.25 : 0.5)];
    beatsOf(c, pulse).forEach((b, i) => {
      const r = rise(b.t);
      const v = 0.72 + r * 0.5;
      const list = [...notes];
      for (let k = Math.floor(r * 3); k > 0; k--) if (list[0] + 12 <= I.hi + shift) { list.push(list.shift() + 12); list.sort((x, y) => x - y); }
      const cut = Math.max(1, list.length >> 1);
      const step = speeds[Math.min(2, Math.floor(r * 3 + (part.density === 2 ? 0.7 : 0)))];
      if (I.left && (i === 0 || r >= 0.5 || Math.round(b.t / pulse) % 2 === 0)) emit(c, b.t, b.d * (r < 0.5 ? 1 : 0.8), i % 2 && r < 0.5 ? fifth : root, v);
      if (!i && !I.solo) roll(list, b.t, step === pulse ? b.d : step, v, 0);
      split(b, step).forEach((h, j) => {
        if (!i && !j && !I.solo) return;
        const high = step === pulse ? i % 2 : j % 2;
        const half = I.solo ? [high ? list.at(-1) : list.at(-2) ?? list[0]] : high ? list.slice(cut) : list.slice(0, cut);
        for (const p of half) emit(c, h.t, h.d * 0.95, p, v * (j ? 0.94 : 1.04), 0, 0, true);
      });
    });
  },
};

// Players don't loop: now and then a weak hit is left out, or a quick one leads into the next
function vary(hits, c, { human, pulse, sixteenths }, rand) {
  const often = 0.12 * Math.min(1.5, human);
  const lead = sixteenths ? 0.25 : 0.5; // sixteenths only where the beat has them
  const out = [];
  hits.forEach((h, i) => {
    if (i && !isOn(h.t, pulse) && rand() < often) return;
    out.push(h);
    const next = hits[i + 1]?.t ?? c.e;
    if (next - h.t >= 1 && next < c.e && rand() < often) {
      h.d = Math.min(h.d, next - h.t - lead);
      out.push({ t: next - lead, d: lead * 0.8, acc: 0.72 });
    }
  });
  return out;
}

const bassRoot = (c, I, shift) => near(c.chord.bass, I.center + shift - 2, I.lo + shift, I.hi + shift);

function bassLine(part, c, next, I, shift, ctx, emit, rand) {
  const { song, mood, beat, bar, pulse, scale, human, rise, quickest } = ctx;
  const lo = I.lo + shift;
  const hi = I.hi + shift;
  const root = bassRoot(c, I, shift);
  const fifthIv = c.chord.iv.find((v) => v >= 6 && v <= 8) ?? 0;
  const { tones, steps } = firm(c.chord, scale);
  // The root again if the fifth would grind, as it does under a flat sixth or thirteenth
  // Down here a step away from the piano's left hand is only mud
  const lefts = song.parts.filter((x) => !x.mute && x.id !== part.id && INSTRUMENTS[x.inst].left).map((x) => near(c.chord.bass, INSTRUMENTS[x.inst].left + x.octave * 12, 0, 127));
  const clear = (p) => !lefts.some((l) => p !== l && Math.abs(p - l) < 3);
  const solid = (p) => (steps.includes(mod12(p)) && clear(p) ? p : root);
  const fifth = solid(near(c.chord.root + fifthIv, root + 4, lo, hi));
  const { style, density } = part;
  const base = 0.7 + mood.legato * 0.3;
  const len = () => clamp(base + gauss(rand) * 0.08 * human, 0.4, 1.02);
  const half = halfOf(bar, pulse);
  const grid = (step) => placed(gridHits(step, c.s, c.e, bar), c, step);
  if (style === 'drive') {
    for (const h of driving(grid, density, ctx)) emit(c, h.t, h.d, root, h.acc);
  } else if (style === 'roots') {
    const hits = density ? grid(density === 1 ? bar : half) : [{ t: c.s, d: c.e - c.s, acc: 1 }];
    if (hits[0].t > c.s + EPS) hits.unshift({ t: c.s, d: hits[0].t - c.s, acc: 1 });
    for (const h of hits) emit(c, h.t, Math.min(h.d * len(), c.e - h.t), root, h.acc);
  } else if (style === 'follow') {
    let hits = patternHits(beat.bass, c.s, c.e);
    if (density === 0) hits = hits.filter((h) => h.acc > 1 || isOn(h.t, pulse));
    placed(vary(arrive(hits, c, beat.bass, bar), c, ctx, rand), c, 0.5).forEach((h, i, all) => {
      const colour = density === 2 && i > 0 && rand() < 0.45;
      const p = colour ? (rand() < 0.5 ? near(c.chord.bass, root + 12, lo, hi) : fifth) : i === all.length - 1 && i > 1 && density ? fifth : root;
      emit(c, h.t, Math.min(h.d * len(), c.e - h.t), p, h.acc);
    });
  } else if (style === 'rootFifth') {
    const step = density === 2 ? pulse : half;
    grid(step).forEach((h, i) => {
      const odd = i > 0 && stepIn(h.t, bar, step) % 2 === 1;
      emit(c, h.t, h.d * len(), odd ? fifth : root, odd ? 0.92 : 1);
      if (density === 1 && h.d >= 1 && h.t + h.d < c.e + EPS) emit(c, h.t + h.d - 0.5, 0.45, odd ? root : fifth, 0.78);
    });
  } else if (style === 'arpUp') {
    const third = solid(near(c.chord.root + (c.chord.iv.find((v) => v >= 2 && v <= 5) ?? 0), root + 15, lo, hi + 5));
    const run = [root, fifth > root ? fifth : root, root + 12 <= hi + 5 ? root + 12 : root, third > root ? third : root];
    let from = 0;
    grid(rate(density, pulse)).forEach((h, i) => {
      if (isOn(h.t, bar)) from = i;
      emit(c, h.t, h.d * len(), run[(i - from) % run.length], isOn(h.t, pulse) ? 1 : 0.86);
    });
  } else if (style === 'light') {
    // The root, then a quiet touch of the fifth or octave halfway
    beatsOf(c, half).forEach((h, i) => {
      if (i && !density) return;
      emit(c, h.t, h.d * len(), i % 2 ? (rand() < 0.6 ? fifth : near(c.chord.bass, root + 12, lo, hi)) : root, i ? 0.74 : 0.86);
      if (density === 2 && h.d >= 1) emit(c, h.t + h.d - 0.5, 0.4, fifth, 0.66);
    });
  } else if (style === 'fancy') {
    // Octaves and fifths in eighths, then a quick climb into each new bar or chord
    const goal = next.chord.rest ? root : near(next.chord.bass, root, lo, hi);
    const step = Math.max(quickest, density ? 0.25 : 0.5);
    const beats = beatsOf(c, pulse);
    beats.forEach((b, i) => {
      const end = i === beats.length - 1;
      if (i && (end || (isOn(b.t + b.d, bar) && rand() < 0.4))) {
        const slots = split(b, step);
        const to = end ? goal : root;
        const line = [];
        const dir = to - slots.length * 2 < lo ? -1 : 1; // come from below, unless there's no room
        for (let p = to - dir; line.length < slots.length; p -= dir) if (steps.includes(mod12(p))) line.unshift(p);
        slots.forEach((h, j) => emit(c, h.t, h.d * 0.9 * len(), clamp(line[j], lo, hi + 5), j ? 0.86 : 1));
        return;
      }
      split(b, 0.5).forEach((h, j) => {
        const p = !j ? (i % 2 ? fifth : root) : rand() < 0.5 ? near(c.chord.bass, root + 12, lo, hi) : fifth;
        emit(c, h.t, h.d * 0.85 * len(), p, j ? 0.84 : 1.02);
        if (density === 2 && step === 0.25 && j && rand() < 0.4) emit(c, h.t + 0.25, 0.2, p, 0.7);
      });
    });
  } else if (style === 'build') {
    // The root, struck more often and harder as the phrase climbs
    const top = near(c.chord.bass, root + 12, lo, hi);
    beatsOf(c, pulse).forEach((b, i) => {
      const r = rise(b.t);
      if (r < 0.25 && i && !isOn(b.t % bar, half)) return;
      const step = r < 0.5 ? pulse : r < 0.8 || !density ? 0.5 : quickest;
      split(b, step).forEach((h, j) => emit(c, h.t, h.d * 0.85, r > 0.8 && j % 2 ? top : root, (0.76 + r * 0.42) * (j ? 0.93 : 1)));
    });
  } else if (style === 'octaves') {
    const step = rate(density, pulse);
    const top = root + 12 <= hi + 5 ? root + 12 : root;
    // Low then high, or low, high, high where the beat or bar comes in threes
    const group = Math.round((density ? pulse : bar) / step);
    grid(step).forEach((h, i) => {
      const n = stepIn(h.t, bar, step);
      const up = i > 0 && (group === 3 ? n % 3 : n % 2) > 0;
      emit(c, h.t, h.d * 0.8 * len(), up ? top : root, up ? 0.88 : 1.03);
    });
  } else {
    // Walking: root on arrival, chord and scale steps between, then the closest firm note to the next chord
    const hits = grid(density === 0 ? Math.min(bar, pulse * 2) : pulse);
    const goal = next.chord.rest ? root : near(next.chord.bass, root, lo, hi);
    const strong = tones.length > 1 ? tones : steps;
    let p = root;
    hits.forEach((h, i) => {
      if (i === 0) p = root;
      else if (i === hits.length - 1) {
        const side = p > goal ? 1 : -1;
        const ways = [1, 2, -1, -2, 3, 4, 5, -5, -3, -4].map((by) => goal + side * by).filter((q) => q >= lo && q <= hi && steps.includes(mod12(q)) && clear(q));
        // Not the note just played, if there's another way in
        const fresh = ways.filter((q) => q !== p);
        p = (fresh.length > 1 && Math.abs(fresh[1] - goal) < 3 && rand() < 0.3 ? fresh[1] : fresh[0]) ?? ways[0] ?? root;
      } else {
        const dir = goal === root ? (rand() < 0.5 ? 1 : -1) : goal > p ? 1 : -1;
        const pool = i % 2 === 0 ? strong : steps;
        let q = p + dir;
        while (!pool.includes(mod12(q)) || !clear(q) || (i % 2 === 0 && Math.abs(q - p) < 2)) q += dir;
        if (q > hi || q < lo) { q = p - dir; while (!pool.includes(mod12(q)) || !clear(q)) q -= dir; }
        p = q > hi || q < lo ? root : q;
      }
            emit(c, h.t, h.d * 0.95 * len(), p, bar === 4 && stepIn(h.t, bar, pulse) % 2 ? 1.04 : 0.98); // two and four lead in 4/4
      if (density === 2 && rand() < 0.35 && h.d >= 1 && i < hits.length - 1) emit(c, h.t + 0.5, 0.3, p, 0.72);
    });
  }
}

// A tune: a two-bar rhythm that comes back, chord notes on strong beats, steps between
function melody(part, c, I, shift, ctx, emit, line) {
  const { song, mood, scale, pulse, bar, human } = ctx;
  if (!line.rhythm) {
    const r = rng(song.seed * 31 + part.id);
    line.rand = r;
    line.rhythm = [];
    const step = 0.5;
    const chance = [0.22, 0.48, 0.8][part.density] * (1 - mood.skip);
    for (let t = 0; t < bar * 2 - EPS; t += step) {
      const strong = Math.abs(t % bar) < EPS;
      const onPulse = Math.abs(t / pulse - Math.round(t / pulse)) < EPS;
      if (r() < (strong ? 0.9 : onPulse ? chance + 0.2 : chance)) line.rhythm.push(t);
    }
    // An off-beat note leans on the beat before or after it, or the tune loses its footing
    const all = new Set(line.rhythm);
    line.rhythm = line.rhythm.filter((t) => {
      const beat = Math.floor(t / pulse + EPS) * pulse;
      return isOn(t, pulse) || all.has(beat) || all.has((beat + pulse) % (bar * 2));
    });
    if (!line.rhythm.length) line.rhythm.push(0);
  }
  const r = line.rand;
  const { tones, steps } = passing(c.chord, scale);
  const lo = I.lo + shift + 2;
  const hi = I.hi + shift - 6;
  const home = clamp(I.center + shift + mood.shift, lo + 5, hi - 5);
  const loop = bar * 2;
  const times = [];
  for (let k = Math.floor(c.s / loop); k * loop < c.e; k++) for (const t of line.rhythm) times.push(k * loop + t);
  const hits = placed(times.filter((t) => t >= c.s - EPS && t < c.e - EPS).map((t) => ({ t, d: 0.5, acc: 1 })), c, 0.5);
  let p = line.last ?? near(tones[1] ?? tones[0], home);
  hits.forEach((h, i) => {
    const until = hits[i + 1]?.t ?? c.e;
    const strong = i === 0 || until - h.t >= pulse;
    const pool = strong ? tones : steps;
    const dir = p > home + 7 ? -1 : p < home - 7 ? 1 : r() < 0.5 ? 1 : -1;
    if (!(strong && pool.includes(mod12(p)) && r() < 0.3)) {
      let q = p + dir;
      while (!pool.includes(mod12(q))) q += dir;
      if (!strong && r() < 0.15) { q += dir; while (!pool.includes(mod12(q))) q += dir; }
      p = q;
    }
    emit(c, h.t, Math.min((until - h.t) * clamp(0.6 + mood.legato * 0.38 + gauss(r) * 0.12 * human, 0.35, 1.08), bar), p, strong ? 1.03 : 0.94, 0, 0, true);
  });
  line.last = p;
}

function drums(part, ctx, emit, rand, raw) {
  const { total, bar, human, pulse, rise, quickest, stretches, stretchAt, ask, chordAt, chords } = ctx;
  // What's asked for can change from chord to chord
  const at = (t) => {
    const p = ask(part, chordAt(t)).part;
    const [light, fancy, build] = ['light', 'fancy', 'build'].map((s) => s === p.style);
    return { light, fancy, build, density: fancy ? 2 : light ? Math.max(0, p.density - 1) : p.density };
  };
  const feelAt = (t) => DRUMS[DRUM_FAMILY[stretchAt(t).beatId]];
  const role = (piece) => (piece === 'kick' ? 'kick' : ['snare', 'rim', 'clap'].includes(piece) ? 'snare' : 'hat');
  // set is the loudness drummers give this piece on this sixteenth
  const hit = (piece, t, v = 1, soft = 0) => {
    const [vel, late] = feelAt(t)?.[role(piece)] ?? [];
    const pos = Math.round((t % bar) * 4) % 16;
    const foot = piece === 'pedalhat' ? -12 : null; // the foot comes down ahead of the hands
    emit(null, t, 0.2, DRUM_NOTES[piece], v, (foot ?? late?.[pos] ?? 0) * Math.min(1.2, human));
    if (vel) raw.at(-1).set = (piece === 'pedalhat' ? 58 : vel[pos]) - soft + gauss(rand) * 5 * human;
  };
  // How much louder or softer this moment is: light playing is soft, and tension grows
  const push = (t, { light, build } = at(t)) => (light ? -20 : build ? rise(t) * 26 - 16 : 0);
  const lift = () => { const n = raw.at(-1); if (n.set) n.set += push(n.t); else n.v *= 1 + push(n.t) / 88; };
  const taken = new Set();
  for (const { from, to, beat, beatId } of stretches) for (const [part0, pattern] of Object.entries(beat.kit)) {
    const feel = DRUMS[DRUM_FAMILY[beatId]];
    for (const h of patternHits(pattern, from, to)) {
      const { light, build, density } = at(h.t);
      const piece = light && ['snare', 'clap'].includes(part0) ? 'rim' : part0;
      // Tension starts with the kick and cymbals, and the snare joins later
      if (build && role(piece) === 'snare' && rise(h.t) < 0.25) continue;
      const cym = piece === 'hat' || piece === 'ride';
      if (density === 0 && cym && !isOn(h.t, pulse)) continue;
      taken.add(`${role(piece)}${h.t}`);
      hit(piece, h.t, h.acc * (feel || !cym ? 1 : 0.78));
      lift();
      if (density === 2 && piece === 'hat' && rand() < 0.4 && pattern[Math.round(h.t * 4 + 1) % pattern.length] === '.') hit('hat', h.t + 0.25);
    }
  }
  // Ghost notes: the quiet snare taps between the main hits
  const ghosts = ({ beat, beatId }, { light, fancy, build, density }) => (beat.kit.snare && DRUMS[DRUM_FAMILY[beatId]] && !light && !build ? [0, 0.12, 0.24][density] * Math.min(1, human) * (beatId === 'funk' || beatId === 'hiphop' ? 1.4 : 0.7) * (fancy ? 1.6 : 1) : 0);
  const last = at(total - EPS);
  const filled = last.density && !last.light && !last.build && total >= bar * 4;
  for (let s = 1; s < (filled ? total - 1 : total) * 4; s += 2) {
    const t = s / 4;
    if (!taken.has(`snare${t}`) && rand() < ghosts(stretchAt(t), at(t))) hit('snare', t, 1, 4);
  }
  const drumAt = (t) => DRUM_NOTES[stretchAt(t).beat.kit.snare || at(t).build ? 'snare' : 'rim'];
  const all = chords.map((c) => at(c.s0));
  if (all.some((x) => x.build)) {
    // A roll that doubles up as the phrase runs out
    for (let k = 0; k * 0.25 < total - EPS; k++) {
      const t = k * 0.25;
      const r = rise(t);
      const { build, density } = at(t);
      if (!build || r < 0.5 || t % (r < 0.75 || !density ? 0.5 : quickest) || taken.has(`snare${t}`)) continue;
      emit(null, t, 0.2, drumAt(t));
      raw.at(-1).set = 38 + (r - 0.5) * 130 + (isOn(t, pulse) ? 8 : 0) + gauss(rand) * 4 * human;
    }
  }
  if (all.some((x) => x.fancy)) {
    // A quick answer on the last beat of every other bar
    for (let end = bar * 2; end < total - EPS; end += bar * 2) {
      for (let t = end - pulse; t < end - EPS; t += quickest) {
        if (!at(t).fancy || taken.has(`snare${t}`) || rand() < 0.25) continue;
        emit(null, t, 0.2, drumAt(t));
        raw.at(-1).set = 60 + (1 - (end - t) / pulse) * 36 + gauss(rand) * 5 * human;
      }
    }
  }
  if (filled) {
    // A short fill to turn the loop around, never quite the same
    const shape = [[[1, 72], [0.75, 80], [0.5, 92], [0.25, 108]], [[0.75, 84], [0.5, 74], [0.25, 104]], [[0.5, 90], [0.25, 106]]][Math.floor(rand() * 3)];
    for (const [back, v] of shape) if (!taken.has(`snare${total - back}`)) { emit(null, total - back, 0.2, drumAt(total - back)); raw.at(-1).set = v + gauss(rand) * 5 * human; }
  }
}

return { PPQ, barOf, unitOf, rng, newPart, starterSong, songKey, playsOn, generate, tidy, footwork, ringOn };
})();
const midiModule = (() => {
// Writes Standard MIDI Files.
const { PPQ } = engineModule;

const varLen = (n) => {
  const out = [n & 127];
  while ((n >>= 7)) out.unshift((n & 127) | 128);
  return out;
};
const text = (type, s) => {
  const b = [...new TextEncoder().encode(s)];
  return [0xff, type, ...varLen(b.length), ...b];
};
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(events, end) {
  // At the same moment: notes end, then the pedal moves, then new notes start
  events.sort((a, b) => a.t - b.t || a.o - b.o);
  const body = [];
  let at = 0;
  for (const e of events) {
    body.push(...varLen(e.t - at), ...e.b);
    at = e.t;
  }
  body.push(...varLen(Math.max(0, end - at)), 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

function conductor(result) {
  const { song, chords, meter } = result;
  const us = Math.round(60e6 / song.bpm);
  return [
    { t: 0, o: 0, b: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] },
    { t: 0, o: 0, b: [0xff, 0x58, 4, meter[0], Math.log2(meter[1]), meter[1] === 8 ? 36 : 24, 8] },
    ...chords.map((c) => ({ t: c.tick, o: 1, b: text(6, c.n) })),
  ];
}

function partEvents(part, programs) {
  const ch = part.channel - 1;
  const ev = [{ t: 0, o: 0, b: text(3, part.name) }];
  if (programs && !part.drums) ev.push({ t: 0, o: 1, b: [0xc0 | ch, part.gm] });
  for (const c of part.cc) ev.push({ t: c.t, o: 3, b: [0xb0 | ch, c.cc, c.v] });
  for (const n of part.notes) {
    ev.push({ t: n.t, o: 4, b: [0x90 | ch, n.p, n.v] });
    ev.push({ t: n.t + n.d, o: 2, b: [0x80 | ch, n.p, 0] });
  }
  return ev;
}

/**
 * Turns generate()'s result into the bytes of a .mid file.
 * With onlyPart (a part id) the file holds that part alone, as a single track.
 */
function toMidi(result, { onlyPart } = {}) {
  const { song, parts, length } = result;
  const programs = song.programs !== false;
  const chosen = parts.filter((p) => (onlyPart ? p.id === onlyPart : !p.mute));
  const tracks = onlyPart
    ? chosen.map((p) => chunk([...conductor(result), ...partEvents(p, programs)], length))
    : [chunk([{ t: 0, o: 0, b: text(3, song.title || 'midigen') }, ...conductor(result)], length),
      ...chosen.map((p) => chunk(partEvents(p, programs), length))];
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, onlyPart ? 0 : 1, 0, tracks.length, PPQ >> 8, PPQ & 255];
  return Uint8Array.from([...head, ...tracks.flat()]);
}

/**
 * Writes an opened file back with some parts repaired. changes: a Map from one of
 * file.parts to { notes, cc, curve, fadeCc, pedalIn }, as fixBand returns them. A cc or
 * curve that's null leaves the file's own pedal or loudness as it was.
 */
function rewriteMidi(file, changes) {
  const tracks = file.tracks.map((events, track) => {
    const mine = file.parts.filter((p) => p.track === track);
    const dropped = new Set();
    for (const p of mine) {
      const to = changes.get(p);
      if (to?.cc) dropped.add(`${p.channel - 1} ${to.pedalIn ?? 64}`);
      if (to?.curve) dropped.add(`${p.channel - 1} ${to.fadeCc}`);
    }
    const out = events.filter((e) => !dropped.has(`${e.ch} ${e.cc}`));
    for (const p of mine) {
      const c = p.channel - 1;
      const to = changes.get(p) ?? p;
      for (const n of to.notes) out.push({ t: n.t, o: 4, b: [0x90 | c, n.p, n.v] }, { t: n.t + n.d, o: 2, b: [0x80 | c, n.p, 0] });
      if (to === p) continue;
      for (const e of to.cc ?? []) out.push({ t: e.t, o: 3, b: [0xb0 | c, e.cc, e.v] });
      for (const e of to.curve ?? []) out.push({ t: e.t, o: 3, b: [0xb0 | c, to.fadeCc, e.v] });
    }
    return chunk(out.map((e) => ({ ...e })), file.length);
  });
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, file.format, 0, tracks.length, file.ppq >> 8, file.ppq & 255];
  return Uint8Array.from([...head, ...tracks.flat()]);
}

/**
 * Writes a song held as plain lists: { ppq, tempos: [{ t, us }], meter, length,
 * parts: [{ name, channel, notes, cc }] }. In cc, 128 is pitch bend and 129 channel pressure.
 */
function songFile({ ppq, tempos, meter, length, parts }) {
  const lead = [
    ...tempos.map(({ t, us }) => ({ t, o: 0, b: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] })),
    { t: 0, o: 0, b: [0xff, 0x58, 4, meter[0], Math.log2(meter[1]), 24, 8] },
  ];
  const tracks = [chunk(lead, length), ...parts.map((p) => {
    const ch = p.channel - 1;
    const ev = [{ t: 0, o: 0, b: text(3, p.name) }];
    for (const { t, cc, v } of p.cc) ev.push({ t, o: 3, b: cc === 128 ? [0xe0 | ch, v & 127, v >> 7] : cc === 129 ? [0xd0 | ch, v] : [0xb0 | ch, cc, v] });
    for (const n of p.notes) ev.push({ t: n.t, o: 4, b: [0x90 | ch, n.p, n.v] }, { t: n.t + n.d, o: 2, b: [0x80 | ch, n.p, 0] });
    return chunk(ev, length);
  })];
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, ppq >> 8, ppq & 255, ...tracks.flat()]);
}

return { toMidi, rewriteMidi, songFile };
})();
const readModule = (() => {
// Opens a MIDI file, keeping every event so it can be written back unharmed.
const { PPQ } = engineModule;
const { INSTRUMENTS } = presetsModule;

/**
 * Returns { ppq, format, tracks, parts, tempos, meter, length }. Times are in ticks,
 * scaled up when the file is coarser than Midigen's own 480 to a quarter note.
 * A part is one channel of one track: { track, channel, name, program, notes, cc }.
 * In cc, 128 is pitch bend and 129 channel pressure.
 */
function readMidi(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (i) => String.fromCharCode(...b.subarray(i, i + 4));
  if (b.length < 14 || tag(0) !== 'MThd') throw new Error('That isn’t a MIDI file');
  const division = v.getUint16(12);
  if (!division || division & 0x8000) throw new Error('This file counts in film frames, not beats, so it can’t be fixed here');
  const k = Math.ceil(PPQ / division);
  const out = { ppq: division * k, format: v.getUint16(8), tracks: [], parts: [], tempos: [], meter: [4, 4], length: 0 };
  for (let i = 8 + v.getUint32(4); i + 8 <= b.length;) {
    const end = Math.min(b.length, i + 8 + v.getUint32(i + 4));
    if (tag(i) !== 'MTrk') { i = end; continue; }
    i += 8;
    const track = out.tracks.length;
    const events = [];
    const parts = new Map();
    const open = new Map();
    let name = '';
    let t = 0;
    let status = 0;
    const size = () => { let n = 0; let x; do { x = b[i++]; n = n * 128 + (x & 127); } while (x & 128 && i < end); return n; };
    const part = (ch) => {
      if (!parts.has(ch)) parts.set(ch, { track, channel: ch + 1, name: '', program: null, notes: [], cc: [] });
      return parts.get(ch);
    };
    while (i < end) {
      t += size() * k;
      const from = i;
      if (b[i] & 128) status = b[i++];
      if (status === 0xff || status === 0xf0 || status === 0xf7) {
        const type = status === 0xff ? b[i++] : null;
        const n = size();
        const data = b.slice(i, i + n);
        i += n;
        if (type === 0x2f) break;
        if (type === 0x03 && !name) name = new TextDecoder().decode(data).trim();
        if (type === 0x51) out.tempos.push({ t, us: (data[0] << 16) | (data[1] << 8) | data[2] });
        if (type === 0x58 && !out.metered) { out.meter = [data[0], 2 ** data[1]]; out.metered = true; }
        events.push({ t, o: 0, b: [...b.slice(from, i)] });
        status = 0;
        continue;
      }
      if (status < 0x80 || i >= end) throw new Error('This MIDI file is damaged');
      const kind = status & 0xf0;
      const ch = status & 15;
      const x = b[i++];
      const y = kind === 0xc0 || kind === 0xd0 ? null : b[i++];
      if (kind === 0x90 && y) {
        const n = { t, d: null, p: x, v: y };
        const id = ch * 128 + x;
        open.set(id, [...(open.get(id) ?? []), n]);
        part(ch).notes.push(n);
      } else if (kind === 0x80 || kind === 0x90) {
        const n = open.get(ch * 128 + x)?.shift();
        if (n) n.d = Math.max(1, t - n.t);
      } else {
        const e = { t, o: 1, ch, b: y === null ? [status, x] : [status, x, y] };
        if (kind === 0xb0) { e.o = 3; e.cc = x; part(ch).cc.push({ t, cc: x, v: y }); }
        if (kind === 0xe0) part(ch).cc.push({ t, cc: 128, v: x | (y << 7) });
        if (kind === 0xd0) part(ch).cc.push({ t, cc: 129, v: x });
        if (kind === 0xc0) part(ch).program ??= x;
        events.push(e);
      }
    }
    for (const p of parts.values()) {
      for (const n of p.notes) n.d ??= Math.max(1, t - n.t); // never let go: ends with the track
      p.name = name;
      if (p.notes.length) out.parts.push(p);
    }
    out.tracks.push(events);
    out.length = Math.max(out.length, t);
    i = end;
  }
  out.tempos.sort((a, c) => a.t - c.t);
  out.hasTempo = out.tempos.length > 0;
  if (!out.parts.length) throw new Error('There are no notes in this file');
  return out;
}

/** A guess at what's playing, from the channel, the sound asked for, the name and the range. */
function guessInstrument({ channel, program, name, notes }) {
  if (channel === 10) return 'drums';
  // A part Midigen made says exactly what it is
  const own = Object.keys(INSTRUMENTS).find((id) => INSTRUMENTS[id].name === name);
  if (own) return own;
  const said = [[/drum|kit|perc/i, 'drums'], [/(double|contra) ?bass(?!oon)/i, 'basses'], [/bass(?!oon)/i, 'bass'], [/rhodes|e\.?p\b|electric p|wurl/i, 'epiano'], [/piano|keys|grand/i, 'piano'], [/organ/i, 'organ'], [/guit/i, 'guitar'], [/string|violin|viola|cello|orchestra/i, 'strings'], [/brass|trumpet|trombone|horn|tuba/i, 'brass'], [/flute|sax|oboe|clarinet|bassoon|wind/i, 'wind'], [/pad/i, 'pad'], [/lead/i, 'lead'], [/pluck|arp/i, 'pluck']].find(([re]) => re.test(name));
  if (said) return said[1];
  if (program) {
    const g = program >> 3;
    if (program === 4 || program === 5) return 'epiano';
    return ['piano', 'pluck', 'organ', 'guitar', 'bass', 'strings', 'strings', 'brass', 'wind', 'wind', 'lead', 'pad', 'pad'][g] ?? 'piano';
  }
  const mean = notes.reduce((s, n) => s + n.p, 0) / notes.length;
  return mean < 44 ? 'bass' : 'piano';
}

return { readMidi, guessInstrument };
})();
const fixModule = (() => {
// Repairs a played part: pulls mistakes back in, leaves the feel alone.
const { PIANO, gauss, wander } = feelModule;
const { rng, tidy, ringOn, footwork } = engineModule;
const { INSTRUMENTS } = presetsModule;
const { shapePart } = shapeModule;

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
const GRIDS = { 8: [0, 0.5], 16: [0, 0.25, 0.5, 0.75], 3: [0, 1 / 3, 2 / 3], 6: [0, 1 / 6, 1 / 3, 0.5, 2 / 3, 5 / 6], 32: [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] };

function nearest(t, ppq, points) {
  const beat = Math.floor(t / ppq);
  const f = t / ppq - beat;
  let best = 1;
  for (const p of points) if (Math.abs(f - p) < Math.abs(f - best)) best = p;
  return (beat + best) * ppq;
}

// Compares each grid with chance: 0 is a perfect fit, 1 is no better than random
function findGrid(times, ppq) {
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
function fixBand(players, opts) {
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
const fixPart = (notes, cc, opts) => fixBand([{ notes, cc, ...opts }], opts)[0];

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
const pedalMoves = (cc, number = 64) => toMoves(cc.filter((e) => e.cc === number));

/** Moments where the harmony moves on: a new bass note, with mostly new notes above it. */
function harmonyChanges(notes, ppq, bar = ppq * 4) {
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

return { GRIDS, nearest, findGrid, fixBand, fixPart, pedalMoves, harmonyChanges };
})();
const reportModule = (() => {
// Says in plain words what a repair did to one part.
const GRID_NAMES = { 8: 'eighths', 16: 'sixteenths', 3: 'triplets', 6: 'sixteenth triplets', 32: '32nds', swing: 'swung eighths' };
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Sentences about a report from fixBand. count: notes in the part. amount: the timing fix asked for. */
function describe(r, { count, amount }) {
  const out = [];
  if (r.free) out.push('This wasn’t played to the song’s tempo, so its timing against the beat is left alone.');
  else if (amount) {
    out.push(r.stiff ? 'This was exactly on the grid, so it’s been given a player’s timing.'
      : `Timing: ${r.moved} of ${s(count, 'note')} moved. Typical distance from the beat went from ${Math.round(r.before)} to ${Math.round(r.after)} ms. Lined up to ${GRID_NAMES[r.grid.id]}.`);
  }
  if (r.doubles) out.push(`${s(r.doubles, 'accidental double hit')} removed.`);
  const p = r.pedal;
  if (p) {
    const did = [p.added && 'there was none, so it’s been played in to follow the chords', p.muddy && `${s(p.muddy, 'change')} added where chords ran together`,
      p.retimed && `${s(p.retimed, 'badly timed change')} moved`, p.jitter && `${s(p.jitter, 'flutter')} removed`, p.stuck && 'no longer left down at the end'].filter(Boolean);
    out.push(`Pedal: ${did.length ? did.join('; ') : 'already clean'}.`);
  }
  const f = r.shape;
  if (f) {
    const did = [f.short && f.swells && `${s(f.short, 'short note')} kept short and level`, f.swells && 'fades and swells added', f.joined && `${s(f.joined, 'note')} joined into slurs`, f.breaths && `${s(f.breaths, 'breath')} added`, f.strums && `${s(f.strums, 'chord')} strummed`].filter(Boolean);
    if (did.length) out.push(`${did.join('; ').replace(/^./, (c) => c.toUpperCase())}.`);
    if (f.kept) out.push('It already had fades of its own, so those are kept.');
  }
  return out;
}

return { describe };
})();
const tempoModule = (() => {
// Hears how fast a part was really played, when it wasn't played to the song's tempo.
// Works in ms: the ticks it came in say nothing about its own beat.
const { findGrid } = fixModule;
const { noteName } = theoryModule;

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
function clockOf(tempos, ppq) {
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
function hearTempo(parts, { ppq, tempos }) {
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
function tellTempo(heard, { ppq, tempos, meter, where = 'Your song' }) {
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

return { clockOf, hearTempo, tellTempo };
})();
const suggestModule = (() => {
// Chords to add to a progression. They follow from the chords that are picked, lead into the one
// that comes next, and keep to the key, the mood and how rich the chords around them are.
const { parseChord, scaleOf, diatonic, usesFlats, noteName, mod12, overBass, asksOf } = theoryModule;
const { MOODS } = presetsModule;
const { songKey, barOf, rng } = engineModule;

const EPS = 1e-6;
const suffixOf = (n) => overBass(n).replace(/^[A-Ga-g](?:##?|bb?|♯|♭)?/, '');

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
function suggest(song, picked, take = 0) {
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
  const fresh = [...ideas.values()].at(-1).map((w) => ({ n: w.n, len, nudge: 0, ...asksOf(chords[last] ?? {}) }));
  return { chords: [...chords.slice(0, from), ...fresh, ...chords.slice(from)], from, count };
}

return { suggest };
})();
const createModule = (() => {
// The Create page, as the Studio One plug-in asks for it. JSON text in and out, and times at
// 960 ticks to a beat. A sketch is a song as generate() reads it, and its parts may each name
// a channel (0 for the usual one).
const { parseChord, parseProgression, progressionText, diatonic, bassNames, keyName, rebar, carryOver } = theoryModule;
const { FADE_INPUTS } = shapeModule;
const { INSTRUMENTS, styleName, stylesFor, MOODS, GROOVES, BEATS, PEDAL_INPUTS, STARTERS, WHOLE, HOWS } = presetsModule;
const { generate, playsOn, starterSong, songKey, barOf, unitOf, PPQ } = engineModule;
const { suggest } = suggestModule;
const { toMidi } = midiModule;

const K = 960 / PPQ;
const list = (table, more = () => ({})) => Object.entries(table).map(([id, v]) => ({ id, name: v.name, ...more(v, id) }));

const TAKEN = { 0: 'picks sound banks', 32: 'picks sound banks', 7: 'is volume', 10: 'is left and right', ...Object.fromEntries([6, 38, 98, 99, 100, 101].map((n) => [n, 'edits instrument settings'])) };
/** Says in words what the pedal settings will send, and warns when they won't work. */
function pedalNote({ cc, on, off, out }, parts) {
  const users = parts.filter((p) => p.pedal.length && !p.mute).map((p) => p.name).join(', ');
  if (!users) return 'No part has its pedal on. Turn it on under More in Parts.';
  if (out === 'notes') return `${users}: no pedal data is sent; notes are lengthened instead.`;
  if (on === off) return 'Up and down send the same value, so the pedal will never move.';
  return `${users}: CC ${cc}, ${on} for down and ${off} for up.${TAKEN[cc] ? ` CC ${cc} ${TAKEN[cc]} on most instruments, so check it's the one you want.` : ''}`;
}

/** Everything there is to choose from */
const createAbout = () => JSON.stringify({
  moods: list(MOODS),
  grooves: list(GROOVES, (g) => ({ swing: Math.round(g.swing8 * 100) })),
  beats: list(BEATS, (b, id) => ({ name: `${b.name}, ${b.meter.join('/')}`, meter: b.meter, bar: barOf(id), unit: unitOf(id) })),
  instruments: list(INSTRUMENTS, (i, id) => ({ family: i.family ?? '', style: i.style, pedal: i.pedal, drums: !!i.drums, fades: !!i.fade, styles: stylesFor(id).map((s) => ({ id: s, name: styleName(id, s) })) })),
  starters: list(STARTERS),
  whole: list(WHOLE),
  hows: list(HOWS),
  keys: [{ id: 'auto', name: 'Work it out' }, ...['major', 'minor'].flatMap((mode) => Array.from({ length: 12 }, (_, tonic) => ({ id: `${tonic}:${mode}`, name: keyName({ tonic, mode }) })))],
  pedals: PEDAL_INPUTS.map((p) => ({ id: `${p.cc}`, name: `${p.cc}: ${p.name}` })),
  fades: FADE_INPUTS.map((f) => ({ id: `${f.cc}`, name: `${f.cc}: ${f.name}` })),
});

const createStart = (id) => JSON.stringify({ ...starterSong(STARTERS[id] ? id : 'lateNight'), fades: { cc: 11, amount: 1 } });

/** Adds chords that go with the ones picked; each take gives another idea */
function createSuggest(json) {
  const { sketch, picked, take } = JSON.parse(json);
  return JSON.stringify(suggest(sketch, picked, take));
}

/** Reads typed chords. Ones that were early or late, or had a style, keep it. */
function createRead(json) {
  const { sketch: s, text } = JSON.parse(json);
  const { chords, bad } = parseProgression(text, barOf(s.beat), unitOf(s.beat));
  return JSON.stringify({ chords: carryOver(chords, s.chords), says: bad.length ? `Can’t read ${bad.join(', ')}` : chords.length ? '' : 'Write at least one chord' });
}

/** The sketch's chords, fitted to another beat. They keep their number of bars, and their lengths if the bar is the same. */
function createRebar(json) {
  const { sketch: s, beat } = JSON.parse(json);
  const [from, to] = [s.beat, beat].map((b) => ({ bar: barOf(b), unit: unitOf(b) }));
  return JSON.stringify(from.bar === to.bar && from.unit === to.unit ? s.chords : rebar(s.chords, from, to));
}

// The chords go round as many times as asked before anything is played, so no two rounds are the same
function play(sketch, bpm, repeat = 1, used = []) {
  const r = generate({ ...sketch, bpm, chords: Array.from({ length: repeat }, () => sketch.chords).flat() });
  // Parts with no channel of their own keep off the ones the song and the other parts are on
  const taken = new Set([...used, ...sketch.parts.map((p) => p.channel)]);
  const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => c !== 10 && !taken.has(c));
  r.parts.forEach((p, i) => { p.channel = sketch.parts[i].channel || (p.drums && !taken.has(10) ? 10 : free.shift()) || p.channel; });
  return r;
}

function createPlay(json) {
  const { sketch, bpm, repeat, used } = JSON.parse(json);
  const r = play(sketch, bpm, repeat, used);
  const bar = barOf(sketch.beat);
  const { pedal, fades } = sketch;
  return JSON.stringify({
    key: keyName(r.key), length: (r.length / repeat) * K, whole: r.length * K, meter: r.meter,
    text: progressionText(sketch.chords, bar, unitOf(sketch.beat)),
    palette: diatonic(songKey(sketch), sketch.chords.some((c) => /7|9|11|13/.test(c.n))),
    basses: bassNames(songKey(sketch)),
    chords: r.chords.slice(0, sketch.chords.length).map((c, i) => ({ from: c.tick * K, to: c.end * K, ok: !!parseChord(c.n),
      plays: Object.fromEntries(sketch.parts.map((p) => [p.id, playsOn(p, sketch.chords[i]).style])) })),
    pedal: pedalNote(pedal, r.parts),
    parts: r.parts.map((p) => ({
      id: p.id, long: !!INSTRUMENTS[p.inst].long, name: p.name, channel: p.channel, drums: p.drums, mute: p.mute,
      notes: p.notes.map((n) => [n.t * K, n.d * K, n.p, n.v]),
      cc: [...p.cc].sort((a, b) => a.t - b.t).map((e) => [e.t * K, e.cc, e.v]),
      feet: p.pedal.map((m) => [m.t * K, +m.down]),
      // Where each controller goes when the music stops: foot up, and ordinary loudness
      rests: [...(p.pedal.length && pedal.out === 'cc' ? [[pedal.cc, pedal.off]] : []), ...(p.curve.length ? [[fades.cc, 100]] : [])],
    })),
  });
}

/** The bytes of a MIDI file: every part that isn't muted, or just the one with the id `only` */
function createSave(json) {
  const { sketch, bpm, repeat, only, used } = JSON.parse(json);
  return JSON.stringify([...toMidi(play(sketch, bpm, repeat, used), { onlyPart: only ?? undefined })]);
}

return { pedalNote, createAbout, createStart, createSuggest, createRead, createRebar, createPlay, createSave };
})();
const fitModule = (() => {
// Works out the chords of MIDI that's already there, so new parts can be added that fit it.
const { parseChord, detectKey, noteName, usesFlats, mod12 } = theoryModule;
const { INSTRUMENTS, BEATS } = presetsModule;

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
function fitChords({ parts, bar }, most = 64) {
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
function fitBeat(now, meter) {
  const fits = (id) => BEATS[id]?.meter.join() === meter.join();
  return fits(now) ? now : Object.keys(BEATS).find((id) => id === 'pop' && fits(id)) ?? Object.keys(BEATS).find(fits) ?? now;
}

/** Sets a sketch to play along with some parts, on channels they don't use */
function fitSketch(json) {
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

return { fitChords, fitBeat, fitSketch };
})();
const listenModule = (() => {
// Listens to MIDI that's already there: its chords, key, tune, touch, pedal and timing, so a new
// part can be written to go with it. docs/accompany.md says where the method comes from.
const { parseChord, parseProgression, noteName, usesFlats, scaleOf, mod12, keyName } = theoryModule;
const { ringOn } = engineModule;
const { INSTRUMENTS } = presetsModule;
const { findGrid, nearest, pedalMoves } = fixModule;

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
function bestPath(gain, cost) {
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
function listen(parts, { ppq, bar, length, meter, pedalIn = 64 }) {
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
function chordText({ chords, bar, ppq, pulse, first }) {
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
function useChords(heard, text) {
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
function placeChords(heard, list) {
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
function describeListening(h) {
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

return { bestPath, listen, chordText, useChords, placeChords, describeListening };
})();
const accompanyModule = (() => {
// Writes a new part to go with one that's already there. listen.js hears it; this chooses the
// notes. The rules, and where they come from, are in docs/accompany.md.
const { mod12, scaleOf, noteName, usesFlats } = theoryModule;
const { INSTRUMENTS, MOODS, BEATS } = presetsModule;
const { PIANO, gauss, wander } = feelModule;
const { rng, tidy, footwork } = engineModule;
const { shapePart } = shapeModule;
const { muddy, leading, cheapest, holdOver } = voicingModule;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const EPS = 1e-6;

const LINES = {
  auto: 'Suits the style',
  roots: 'Long root notes', lock: 'Follow the left hand', groove: 'The style’s own rhythm', rootFifth: 'Root and fifth',
  octaves: 'Octave bounce', melodic: 'Melodic, with passing notes', walking: 'Walking line',
  held: 'Held chords', counter: 'Countermelody', rhythm: 'Rhythmic chords', short: 'Short, repeated notes', arp: 'Arpeggio',
};
const BASS = ['auto', 'roots', 'lock', 'groove', 'rootFifth', 'octaves', 'melodic', 'walking'];
const UPPER = ['auto', 'held', 'counter', 'rhythm', 'short', 'arp'];
const linesFor = (inst) => (INSTRUMENTS[inst].bass ? BASS : UPPER);
const ACCOMPANISTS = Object.keys(INSTRUMENTS).filter((i) => !INSTRUMENTS[i].drums);

// beat: whose rhythm it borrows. bass, upper: the usual lines. strict: how much parallel fifths and
// octaves matter. rich: whether held chords may take a seventh or ninth.
const MANNERS = {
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
const FEELINGS = { match: PLAIN, ...MOODS };

/** Which line `auto` comes to */
function lineFor({ inst, line, style, mood }) {
  if (line !== 'auto' && linesFor(inst).includes(line)) return line;
  const I = INSTRUMENTS[inst];
  const M = MANNERS[style];
  if (I.bass) return M.bass;
  if (I.tune) return 'counter';
  if (['pluck', 'harp'].includes(inst)) return 'arp';
  if (['piano', 'epiano', 'guitar'].includes(inst)) return M.upper === 'held' ? 'arp' : 'rhythm';
  if (I.fade === 'strings' && ['tense', 'energetic', 'epic'].includes(mood) && ['cinematic', 'rock', 'house'].includes(style)) return 'short';
  return M.upper;
}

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
function accompany(heard, want, opts) {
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
  if (I.long && line === 'roots' && density < 2) {
    const all = path.map(({ p, h }) => ({ from: h.t, to: h.until, notes: [p] }));
    return holdOver(all, { most: lasts(I, density), secs: secsOf(ctx), bar: heard.free ? 0 : bar }).map(({ p, from, to, i }) => ({ t: from, end: to, p, acc: 1, c: hits[i].c }));
  }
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

// How many seconds a note can be held, or for busy parts, until about two bars are up
const lasts = (I, density) => (I.long ?? Infinity) * [1.5, 1, 0.5][density];
const secsOf = ({ msPerTick }) => (from, to) => ((to - from) * (msPerTick(from) + msPerTick(to)) * 0.5) / 1000;

function chordal(ctx) {
  const { heard, chords, line, density, I, mood, want, rand, tally } = ctx;
  const { ppq, bar, pulse } = heard;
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
    const all = spans.map((s, i) => ({ from: s.t, to: s.end, notes: voiced[i] }));
    // Anything that fades has to be struck again. The rest holds what the next chord shares.
    const kept = holdOver(all, {
      most: lasts(I, density), secs: secsOf(ctx), bar: heard.free ? 0 : bar,
      apart: (i) => !I.long || (density === 2 && spans[i].c === spans[i - 1].c),
    });
    for (const n of kept) for (let i = n.i + 1; i < spans.length && spans[i].t < n.to - EPS; i++) if (spans[i].c !== spans[i - 1].c) tally.tied = (tally.tied ?? 0) + 1;
    return kept.map(({ p, from, to, i }) => ({ t: from, end: to, p, acc: 1, c: spans[i].c, k: voiced[i].indexOf(p), of: voiced[i].length }));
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
  const size = I.one && line !== 'arp' ? 1 : line === 'held' || line === 'arp' ? clamp([2, I.size > 3 ? 4 : 3, 4][density] - (I.size < 4 && density === 2 ? 1 : 0), 2, 4) : clamp(I.size, 2, density ? 4 : 3);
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
    // A player with one note looks for what the other new parts haven't got
    const taken = size === 1 ? others.filter((n) => n.t < s.end - heard.ppq / 4 && n.t + n.d > s.t + heard.ppq / 4).map((n) => n.p) : [];
    const sung = new Set(taken.map(mod12));
    const judged = all.map((v) => {
      const has = v.map(mod12);
      const n = (p) => has.filter((x) => x === p).length;
      let cost = Math.abs(v.reduce((a, b) => a + b, 0) / size - center) * 0.16;
      if (size === 1) cost += (sung.has(has[0]) ? 1.2 : 0) + (taken.includes(v[0]) ? 1 : 0) + ([third, seventh].includes(has[0]) ? 0 : 0.5);
      else if (third !== undefined && !n(third)) cost += 3;
      if (size > 1 && seventh !== undefined && !n(seventh)) cost += 1.6;
      if (size > 1 && third === undefined && c.iv.length > 2 && !n(tones[1])) cost += 2; // what makes it a sus
      if (size > 1 && !n(c.root)) cost += hasBass ? 0.25 : 1.4;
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
  for (let i = 0; i + 1 < notes.length; i++) if (I.bass || I.one || runAt(notes[i].t).line === 'counter') notes[i].d = Math.max(10, Math.min(notes[i].d, notes[i + 1].t - notes[i].t));

  let curve = [];
  if (opts.fades !== 0) {
    const made = shapePart(notes, { inst: want.inst, amount: opts.fades ?? 1, ppq, length, msPerTick: ms, rand, ties: true });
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

return { LINES, linesFor, ACCOMPANISTS, MANNERS, FEELINGS, lineFor, accompany };
})();
const mixModule = (() => {
// Turns what the plug-in measured on each track into mixing pointers. Where the numbers come
// from is in docs/mix.md. Tone is given as third-octave bands, each a share of the track in dB.

const centre = (i) => 1000 * 2 ** ((i - 16) / 3);
const hz = (f) => (f >= 950 ? `${+(f / 1000).toFixed(f < 9500 ? 1 : 0)} kHz` : `${Math.round(f / (f < 100 ? 5 : 10)) * (f < 100 ? 5 : 10)} Hz`);
const near = (v, step = 1) => { const n = Math.round(v / step) * step; return `${+n.toFixed(1)}`.replace('-', '−'); };
const signed = (v, step) => (v > 0 ? '+' : '') + near(v, step);
const sum = (list) => 10 * Math.log10(list.reduce((s, x) => s + 10 ** (x / 10), 0) || 1e-12);
const mean = (list) => list.reduce((s, x) => s + x, 0) / list.length;

/** The bands whose centres lie between two frequencies */
const between = (bands, lo, hi) => bands.filter((_, i) => centre(i) >= lo * 0.95 && centre(i) <= hi * 1.05);
// How strong a region is for its place: finished mixes fall about 2 dB an octave in these bands
const lift = (bands, lo, hi) => { const l = bands.map((b, i) => [b + (2 * (i - 16)) / 3, centre(i)]).filter(([, f]) => f >= lo * 0.95 && f <= hi * 1.05); return mean(l.map((x) => x[0])); };

/** What a track can be. `group` is whose level it shares, `low` is where it stops being useful. */
const ROLES = {
  lead: { name: 'Lead vocal', group: 'vocals', low: 80, words: /\b(lead ?vo\w*|main ?vo\w*|vocals?|vox|voice|singer|rap|verse|chorus vo\w*|ld ?v\w*)\b/ },
  backing: { name: 'Backing vocals', group: 'vocals', low: 120, words: /\b(bg?v'?s?|bvs?|back\w* ?(vo\w*|sing\w*)|harmon(y|ies)|choir|doubles?|ad ?libs?|oohs?|aahs?)\b/ },
  kick: { name: 'Kick', group: 'drums', low: 30, words: /\b(kick|kik|bd|bass ?drum|kck)\b/ },
  snare: { name: 'Snare or clap', group: 'drums', low: 90, words: /\b(snare|snr|sd|claps?|rim\w*)\b/ },
  toms: { name: 'Toms', group: 'drums', low: 60, words: /\b(toms?|floor ?tom)\b/ },
  cymbals: { name: 'Hats and cymbals', group: 'drums', low: 200, words: /\b(hats?|hi-?hats?|hh|cymbals?|ride|crash|overheads?|oh|shakers?|tamb\w*)\b/ },
  drums: { name: 'Whole drum kit', group: 'drums', low: 30, words: /\b(drums?|kit|beat|perc\w*|loops?|breaks?|rooms?)\b/ },
  bass: { name: 'Bass', group: 'bass', low: 30, words: /\b(bass|sub|808s?|bs|moog)\b/ },
  acoustic: { name: 'Acoustic guitar', group: 'other', low: 80, words: /\b(ac\w* ?(gtr|guitars?)|ac(oustic)?|nylon|ukulele|uke|banjo|mandolin)\b/ },
  guitar: { name: 'Electric guitar', group: 'other', low: 80, words: /\b(gtrs?|guitars?|e?gtr|riff|strat|tele|amp|electric)\b/ },
  keys: { name: 'Piano or keys', group: 'other', low: 40, words: /\b(piano|pno|keys?|rhodes|wurl\w*|organ|clav\w*|ep|b3)\b/ },
  strings: { name: 'Strings, brass or winds', group: 'other', low: 60, words: /\b(strings?|str|violins?|violas?|cell(o|i)|orch\w*|brass|horns?|trumpets?|trombones?|sax\w*|flutes?|clarinets?|oboes?|winds?)\b/ },
  pad: { name: 'Pad', group: 'other', low: 120, words: /\b(pads?|atmos?\w*|ambien\w*|drones?|textures?)\b/ },
  synth: { name: 'Synth', group: 'other', low: 60, words: /\b(synths?|syn|lead|arps?|plucks?|stabs?|saw|seq\w*)\b/ },
  other: { name: 'Something else', group: 'other', low: 30, words: /(?!)/ },
};
const mixRoles = () => JSON.stringify(Object.entries(ROLES).map(([id, r]) => ({ id, name: r.name })));

/** Goes by the track's name, then by its sound */
function guessRole(name, r) {
  const words = ` ${name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[_\-.#\d]+/g, ' ')} `;
  // "Bass drum", "bass guitar", "synth bass" and "backing vocals" each hold another role's word
  if (/\b808/.test(name.toLowerCase())) return 'bass';
  if (/\bbass\b(?! ?drum)/.test(words)) return 'bass';
  for (const id of ['backing', 'kick', 'snare', 'toms', 'cymbals', 'acoustic', 'guitar', 'keys', 'pad', 'strings', 'drums', 'bass', 'lead', 'synth']) if (ROLES[id].words.test(words)) return id;
  if (!r) return 'other';
  const low = sum(between(r.bands, 25, 160));
  if (low > -1.5) return r.crest > 11 ? 'kick' : 'bass';
  if (sum(between(r.bands, 4000, 20000)) > -2) return 'cymbals';
  return 'other';
}

// Average loudness against the whole mix, and the spread between songs, in 62 mixed pop and
// rock songs (Ward and others, 2017)
const BALANCE = {
  vocals: { name: 'Vocals', at: -3.6, spread: 1.3 },
  drums: { name: 'Drums', at: -6.5, spread: 2.5 },
  bass: { name: 'Bass', at: -8.1, spread: 3 },
  other: { name: 'Everything else', at: -5, spread: 1.9 },
};

// Loudness range that starts to sound uneven for each kind of part, and how to even it out
const EVEN = {
  lead: [8, 'Try 3:1, attack 10 ms, release 80 ms, and lower the threshold until loud words dip 3 to 6 dB. If one line still jumps out, turn that clip down first.'],
  backing: [7, 'Try 4:1, attack 5 ms, release 80 ms, for 4 to 6 dB of gain reduction. Backing parts can be held tighter than the lead.'],
  bass: [6, 'Try 4:1, attack 25 ms, release 100 ms, for 3 to 6 dB of gain reduction, so every note holds the bottom up.'],
  acoustic: [9, 'Try 3:1, attack 20 ms, release 100 ms, for 2 to 4 dB of gain reduction.'],
  guitar: [9, 'Try 3:1, attack 20 ms, release 100 ms, for 2 to 4 dB. Distorted guitar is already even, so check the arrangement first.'],
  keys: [11, 'Try 2:1, attack 25 ms, release 150 ms, for 2 to 3 dB of gain reduction.'],
};
const DRUM = new Set(['kick', 'snare', 'toms', 'drums']);

const eq = (text, how, weight) => ({ area: 'EQ', text, how, weight });

function tone(role, r) {
  const out = [];
  const { bands } = r;
  const low = ROLES[role].low;
  const under = sum(bands.filter((_, i) => centre(i) < low * 0.8));
  if (under > (low < 50 ? -12 : -20)) {
    out.push(eq(`There’s rumble under ${hz(low)} that this part doesn’t need.`, `Turn on Pro EQ’s low cut and raise it to about ${hz(low)}. Stop when you hear the part get thinner, then back off a little.`, under > -10 ? 6 : 4));
  }
  const body = !['kick', 'bass', 'toms', 'cymbals'].includes(role);
  if (body) {
    const mud = lift(bands, 200, 400) - lift(bands, 630, 2500);
    if (mud > 8) out.push(eq(`It’s heavy around 200 to 400 Hz, which makes a mix sound muddy.`, `Cut 2 to 4 dB with a wide bell (Q about 1) near ${hz(centre(loudest(bands, 200, 400)))}. Judge it with the other tracks playing.`, 4 + Math.min(2, (mud - 8) / 4)));
  }
  if (['lead', 'backing', 'guitar', 'synth', 'cymbals', 'acoustic', 'strings'].includes(role)) {
    const harsh = lift(bands, 2500, 4000) - (lift(bands, 1000, 1600) + lift(bands, 6300, 8000)) / 2;
    if (harsh > 7) out.push(eq('It pushes hard between 2.5 and 4 kHz, where ears tire fastest.', `Cut 2 to 3 dB near ${hz(centre(loudest(bands, 2500, 4000)))}, or use a dynamic band there so it only dips on harsh moments.`, 4.5));
  }
  if (role === 'lead' || role === 'backing') {
    const ess = lift(bands, 5000, 10000) - lift(bands, 1000, 4000);
    if (ess > 3) out.push(eq('The S sounds are strong.', `Add a de-esser near ${hz(centre(loudest(bands, 5000, 10000)))} and lower its threshold until it takes 3 to 5 dB off each S. Put it after the compressor.`, 5));
    if (role === 'lead' && lift(bands, 8000, 16000) - lift(bands, 1000, 4000) < -16) out.push(eq('It’s dull above 8 kHz.', 'Add 2 to 3 dB with a high shelf at 10 kHz. If the S sounds get sharp, de-ess after it.', 3));
  }
  // One narrow band standing over its neighbours
  if (!['bass', 'kick', 'toms', 'cymbals'].includes(role)) {
    const ring = bands.map((b, i) => (centre(i) > 240 && centre(i) < 8500 ? [b - mean([bands[i - 3], bands[i - 2], bands[i + 2], bands[i + 3]]), i] : [0, i])).sort((a, b) => b[0] - a[0])[0];
    if (ring[0] > 11) out.push(eq(`One spot near ${hz(centre(ring[1]))} stands well above the rest.`, 'If it rings or honks when you solo it, cut 3 to 5 dB there with a narrow bell (Q about 5). If it’s just the notes being played, leave it.', 3));
  }
  return out;
}
const loudest = (bands, lo, hi) => bands.map((b, i) => [centre(i) >= lo * 0.95 && centre(i) <= hi * 1.05 ? b : -999, i]).sort((a, b) => b[0] - a[0])[0][1];

function dynamics(role, r) {
  const out = [];
  const even = EVEN[role];
  if (even && r.range > even[0] && r.active >= 10) out.push({ area: 'Compression', text: `Its level wanders by ${near(r.range)} LU, so quiet moments may get lost.`, how: even[1], weight: 5 + Math.min(2, (r.range - even[0]) / 4) });
  if (DRUM.has(role)) {
    if (r.crest < 8) out.push({ area: 'Compression', text: `The hits only stand ${near(r.crest)} dB over the average, so the punch is getting flattened.`, how: 'Slow the compressor’s attack to 20 to 30 ms so each hit gets through, or raise the threshold. With no compressor on, try a transient shaper.', weight: 5 });
    else if (r.crest > 20) out.push({ area: 'Compression', text: `The hits jump ${near(r.crest)} dB over the average.`, how: 'Try 4:1, attack 10 ms, release 60 ms, for 3 to 5 dB of gain reduction, to bring out the body between hits.', weight: 3.5 });
  } else if (role !== 'cymbals' && role !== 'pad' && r.crest < 6 && r.range < 3 && r.active >= 10) {
    out.push({ area: 'Compression', text: `It’s already very even: peaks sit just ${near(r.crest)} dB over the average.`, how: 'It doesn’t need more compression. If it sounds lifeless, ease the threshold up.', weight: 2.5 });
  }
  if (r.spike > 6) out.push({ area: 'Peaks', text: `A few stray peaks go ${near(r.spike)} dB over the usual ones.`, how: 'Turn those moments down with clip gain, or catch them with a limiter taking 3 dB at most. Any compressor after that will work more smoothly.', weight: 3.5 });
  return out;
}

function level(role, r) {
  if (r.clips > 0 || r.peak >= 0) return [{ area: 'Peaks', text: `It goes past full scale (${signed(r.peak, 0.1)} dB).`, how: 'Turn down the clip or the output of the plug-in before this one, until peaks stay under −6 dB. Then bring the fader up to match.', weight: 9 }];
  if (r.peak < -30) return [{ area: 'Level', text: `The signal is very quiet before the fader (peaks at ${near(r.peak)} dB).`, how: 'Raise the clip gain until peaks reach about −12 dB, so compressors and amp models have something to work with.', weight: 4 }];
  return [];
}

function stereo(role, r, pan) {
  const out = [];
  if (r.correlation < -0.2) out.push({ area: 'Stereo', text: 'The left and right sides cancel each other, so it will fade or vanish on a mono speaker.', how: 'Flip the polarity of one side with Mixtool and listen in mono. If a widener is on, turn it down.', weight: 7 });
  if ((role === 'bass' || role === 'kick') && r.low_side > 0.15) out.push({ area: 'Stereo', text: 'Its lowest notes differ between left and right, which weakens them.', how: 'Make it mono below about 120 Hz, or take the chorus or widener off the low end.', weight: 5 });
  if (['bass', 'kick', 'lead'].includes(role) && pan != null && Math.abs(pan - 0.5) > 0.08) out.push({ area: 'Stereo', text: `It’s panned ${pan < 0.5 ? 'left' : 'right'}. This kind of part nearly always sits in the middle.`, how: 'Bring the pan back to centre, unless it’s off to the side on purpose.', weight: 4 });
  else if (Math.abs(r.lean) > 4 && ['bass', 'kick', 'lead', 'drums'].includes(role) && Math.abs(r.lean) < 59) out.push({ area: 'Stereo', text: `The ${r.lean > 0 ? 'right' : 'left'} side is ${near(Math.abs(r.lean))} dB louder.`, how: 'Even out the two sides, or make the track mono if it was one microphone.', weight: 3.5 });
  return out;
}

// Which of two tracks should make room. Lower gives way.
const FIRST = ['lead', 'kick', 'bass', 'snare', 'drums', 'backing', 'toms', 'guitar', 'keys', 'synth', 'acoustic', 'strings', 'cymbals', 'other', 'pad'];

/**
 * Reads { tracks: [{ id, name, role, chosen, kind, muted, fader, pan, report }], clashes: [{ a, b, from, to, share }] }.
 * A track with no role has it guessed. `kind` is 'track' or 'bus'; faders are in dB, or null if unknown.
 */
function mixPointers(json) {
  const { tracks, clashes } = JSON.parse(json);
  for (const t of tracks) t.role = ROLES[t.role] ? t.role : guessRole(t.name, t.report);
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const loud = (t) => t.report.lufs + (t.fader ?? 0);

  // Buses hold tracks that are already counted
  const heard = tracks.filter((t) => t.report && !t.muted && t.kind === 'track');
  const whole = sum(heard.map(loud));
  const groups = Object.entries(BALANCE).map(([id, g]) => {
    const own = heard.filter((t) => ROLES[t.role].group === id);
    return { id, ...g, count: own.length, now: own.length ? sum(own.map(loud)) - whole : null };
  }).filter((g) => g.count);
  // Against a mix of only one or two kinds of part, these averages mean nothing
  const judged = groups.length >= 3;
  const faders = heard.every((t) => t.fader != null);

  const out = tracks.filter((t) => t.chosen).map((t) => {
    const role = ROLES[t.role];
    const r = t.report;
    const base = { id: t.id, name: t.name, role: t.role, roleName: role.name };
    if (!r) return { ...base, facts: [], points: [], waiting: true };
    const points = [...level(t.role, r), ...tone(t.role, r), ...dynamics(t.role, r), ...stereo(t.role, r, t.pan)];

    const g = judged && !t.muted && t.kind === 'track' && groups.find((x) => x.id === role.group);
    if (g) {
      const off = g.now - g.at;
      if (Math.abs(off) > g.spread * 1.5) {
        const move = Math.min(4, Math.max(1, Math.round(Math.abs(off) * 2) / 2));
        const them = g.count > 1 ? `${g.name === 'Everything else' ? 'The other instruments' : g.name} together sit` : 'It sits';
        points.push({
          area: 'Level', weight: 6 + Math.min(2, Math.abs(off) / 5),
          text: `${them} ${near(Math.abs(g.now))} LU ${g.now > 0 ? 'above' : 'below'} the whole mix. Finished pop and rock mixes average ${near(Math.abs(g.at))} below.`,
          how: `Try ${g.count > 1 ? 'all of them' : 'the fader'} ${off > 0 ? 'down' : 'up'} about ${near(move, 0.5)} dB, then listen quietly: ${g.id === 'vocals' ? 'you should still catch every word' : 'nothing should jump out or drop away'}.`,
        });
      }
    }
    const rank = (x) => FIRST.indexOf(x.role);
    const mine = clashes.filter((c) => c.a === t.id || c.b === t.id).map((c) => ({ ...c, with: byId.get(c.a === t.id ? c.b : c.a) }))
      .filter((c) => c.with && !c.with.muted && !t.muted).sort((a, b) => b.share - a.share).slice(0, 2);
    for (const c of mine) {
      const where = c.to / c.from < 1.3 ? `near ${hz(c.from)}` : `between ${hz(c.from)} and ${hz(c.to)}`;
      const middle = hz(Math.sqrt(c.from * c.to));
      const yields = rank(t) > rank(c.with) || (rank(t) === rank(c.with) && t.id > c.with.id);
      const pair = [t.role, c.with.role].sort().join();
      const how = pair === 'bass,kick'
        ? `Pick one to own the very bottom. Cut the other 2 to 4 dB at ${middle}, and add a compressor on the bass keyed from the kick so it dips 2 to 3 dB on each hit.`
        : yields ? `Cut this track 2 to 3 dB with a wide bell near ${middle}. Panning the two apart helps as well.` : `Leave this one alone and cut ${c.with.name} 2 to 3 dB near ${middle}.`;
      points.push({ area: 'EQ', text: `It competes with ${c.with.name} ${where}, ${near(c.share * 100, 5)}% of the time they play together.`, how, weight: yields || pair === 'bass,kick' ? 5.5 : 3 });
    }
    points.sort((a, b) => b.weight - a.weight);
    return {
      ...base, waiting: false, bands: r.bands,
      facts: [['Loudness', `${near(r.lufs, 0.1)} LUFS`], ['Peak', `${near(r.peak, 0.1)} dB`], ['Punch', `${near(r.crest)} dB`], ['Range', `${near(r.range)} LU`], ['Fader', t.fader == null ? 'unknown' : t.fader < -90 ? 'off' : `${signed(t.fader, 0.1)} dB`]],
      points: points.slice(0, 6).map(({ area, text, how }) => ({ area, text, how })),
    };
  });
  return JSON.stringify({
    tracks: out,
    balance: judged ? groups.map((g) => ({ name: g.name, now: g.now, at: g.at, spread: g.spread })) : [],
    note: judged ? (faders ? '' : 'Your faders can’t be read here, so levels are from before them.') : 'Level pointers appear once at least three kinds of part, such as vocals, drums and bass, have been heard.',
  });
}

return { centre, hz, near, between, ROLES, mixRoles, guessRole, BALANCE, mixPointers };
})();
const masterModule = (() => {
// The steps of a master, in order, each checked against what was heard on the main output.
const { centre, hz, near } = mixModule;

const GOALS = {
  streaming: { name: 'Streaming, −14 LUFS', lo: -15, hi: -13, at: -14 },
  loud: { name: 'Loud, about −9 LUFS', lo: -10.5, hi: -7.5, at: -9 },
  open: { name: 'Open and dynamic, about −18 LUFS', lo: -20, hi: -16, at: -18 },
};
const masterGoals = () => JSON.stringify(Object.entries(GOALS).map(([id, g]) => ({ id, name: g.name })));

// The average commercial recording falls about 5 dB an octave from 100 Hz to 4 kHz, then faster,
// and is cut hard below 60 Hz (Pestana and others, 2013). In third-octave bands that's 2 dB an octave.
const TARGET = Array.from({ length: 30 }, (_, i) => {
  const f = centre(i);
  const oct = Math.log2(f / 1000);
  if (f < 60) return -2 * Math.log2(60 / 1000) - 9 * Math.log2(60 / f);
  return -2 * oct - (f > 4000 ? 1.5 * Math.log2(f / 4000) ** 2 : 0);
});
const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;

/** How far each region sits from the average record, in dB, once overall level is set aside */
function against(bands) {
  const used = bands.map((b, i) => [b - TARGET[i], centre(i)]).filter(([, f]) => f > 45 && f < 13000);
  const level = mean(used.map((x) => x[0]));
  const region = (name, lo, hi) => ({ name, lo, hi, off: mean(used.filter(([, f]) => f >= lo && f < hi).map((x) => x[0])) - level });
  return [region('Bass', 45, 140), region('Low mids', 140, 450), region('Mids', 450, 1800), region('Upper mids', 1800, 5600), region('Highs', 5600, 13000)];
}

const good = (says) => ({ status: 'good', says });
const look = (says, how) => ({ status: 'look', says, how });

/** Reads { report, goal } and returns the steps. The person ticks them; nothing here ticks itself. */
function masterSteps(json) {
  const { report: r, goal } = JSON.parse(json);
  const g = GOALS[goal] ?? GOALS.streaming;
  const step = (id, title, how, check) => ({ id, title, how, status: r ? 'you' : 'wait', says: '', ...(r && check ? check() : {}) });
  const ceiling = r && r.lufs > -13 ? -2 : -1;
  return JSON.stringify({
    seconds: r?.seconds ?? 0,
    facts: r ? [['Loudness', `${near(r.lufs, 0.1)} LUFS`], ['Loudest part', `${near(r.loudest, 0.1)} LUFS`], ['True peak', `${near(r.true_peak, 0.1)} dBTP`], ['Punch', `${near(r.crest)} dB`]] : [],
    regions: r ? against(r.bands).map(({ name, off }) => ({ name, off })) : [],
    steps: [
      step('mix', 'Start from a finished mix', 'Play the whole song with nothing on the main output yet. Leave 3 to 6 dB of room above the peaks. If one instrument bothers you, fix it in the mix, not here.', () => (r.seconds < 60
        ? look(`Heard ${near(r.seconds)} seconds so far.`, 'Play the song from start to end, so the loudest and quietest parts both count.')
        : r.clips ? look(`It clips: ${r.clips} samples hit full scale.`, 'Turn down the main output, or whatever is feeding it too hard, and play it again.') : good(`Heard ${Math.floor(r.seconds / 60)} min ${near(r.seconds % 60)} s, with no clipping.`))),
      step('reference', 'Line up a reference', 'Pick a released song in the same style. Put it on a track that skips your master chain, and turn it down until it’s as loud as yours. Louder always seems better, so matching matters.'),
      step('tone', 'Balance the tone', 'Use Pro EQ with wide, gentle moves of 1 to 2 dB, and a low cut at 25 to 30 Hz. If you need more than 3 dB, go back to the mix.', () => {
        const off = against(r.bands).sort((a, b) => Math.abs(b.off) - Math.abs(a.off)).filter((x) => Math.abs(x.off) > 4);
        if (!off.length) return good('The balance is close to the average released record.');
        const [a] = off;
        return look(off.slice(0, 2).map((x) => `${x.name} ${near(Math.abs(x.off))} dB ${x.off > 0 ? 'over' : 'under'} the average record`).join('. ') + '.', `Try ${a.off > 0 ? 'cutting' : 'adding'} 1 to 2 dB with a wide bell near ${hz(Math.sqrt(a.lo * a.hi))}, then compare with your reference. Styles differ, so trust the reference over the average.`);
      }),
      step('glue', 'Glue it with light compression', 'Try 1.5:1 to 2:1, attack 30 ms, release on auto or about 100 ms, and only 1 to 2 dB of gain reduction. Match the level and bypass it: if it isn’t better, leave it off.', () => (r.crest < 8
        ? look(`Peaks stand only ${near(r.crest)} dB over the average, so it’s already squeezed.`, 'Skip this step, or ease off the compressor and limiter that are on now.')
        : r.range > 12 && goal !== 'open' ? look(`Loudness moves by ${near(r.range)} LU, which is a lot for a pop or rock song.`, 'Raise the quiet sections with volume automation first. Compress after that.')
          : good(`Peaks stand ${near(r.crest)} dB over the average, and loudness moves by ${near(r.range)} LU.`))),
      step('stereo', 'Check the stereo and mono', 'Press the Mono switch on the main output. The vocal, bass and drums should stay as strong. Keep everything below about 120 Hz in the middle.', () => (r.correlation < 0.1
        ? look(`Left and right have little in common (correlation ${near(r.correlation, 0.1)}).`, 'Turn down any widener, then look for a track that vanishes in mono.')
        : r.low_side > 0.12 ? look('The low end differs between left and right.', 'Make it mono below 120 Hz, and check the bass and kick tracks for stereo effects.')
          : Math.abs(r.lean) > 1.5 ? look(`The ${r.lean > 0 ? 'right' : 'left'} side is ${near(Math.abs(r.lean), 0.1)} dB louder overall.`, 'Check the panning in the mix. Two parts on the same side is the usual cause.')
            : good(`The low end is centred, and the sides fold down well (correlation ${near(r.correlation, 0.1)}).`))),
      step('loudness', 'Set the loudness', `Put a limiter last. Raise its input until the loudness reads about ${near(g.at)} LUFS, with no more than 3 dB of limiting on the loudest hits.`, () => {
        if (r.lufs >= g.lo && r.lufs <= g.hi) return good(`${near(r.lufs, 0.1)} LUFS, right for this goal.`);
        const by = g.at - r.lufs;
        if (by > 0) return look(`${near(r.lufs, 0.1)} LUFS, ${near(by, 0.5)} dB under the goal.`, r.true_peak + by > ceiling + 4 ? `Raise the limiter’s input about ${near(by, 0.5)} dB. That will push peaks hard, so get part of it from the mix: turn down whatever peaks highest.` : `Raise the limiter’s input about ${near(by, 0.5)} dB.`);
        return look(`${near(r.lufs, 0.1)} LUFS, ${near(-by, 0.5)} dB over the goal.`, `Lower the limiter’s input about ${near(-by, 0.5)} dB.${goal === 'streaming' ? ' Spotify would turn it down to −14 anyway, so the extra squeeze buys nothing there.' : ''}`);
      }),
      step('peaks', 'Set the peak ceiling', 'Set the limiter’s ceiling to −1 dB with true peak on. Spotify suggests −2 dB if the song is louder than −14 LUFS, because encoding pushes peaks up.', () => (r.true_peak > -0.9
        ? look(`True peak is ${near(r.true_peak, 0.1)} dBTP.`, `Lower the limiter’s ceiling to ${near(ceiling)} dB.`)
        : r.true_peak > ceiling + 0.1 ? look(`True peak is ${near(r.true_peak, 0.1)} dBTP. That’s fine at −14 LUFS, but this is louder.`, 'Spotify suggests −2 dB for songs this loud. Many released records stay at −1, so it’s your call.')
          : good(`True peak is ${near(r.true_peak, 0.1)} dBTP.`))),
      step('listen', 'Listen somewhere else', 'Try headphones, a phone, and the car, all at low volume. Note what bothers you in more than one place, and fix only that.'),
      step('ends', 'Check the start and end', 'Leave a moment of silence before the first sound, and let the last one ring out fully before the fade ends. Listen for clicks.'),
      step('export', 'Export', 'Export a 24-bit WAV at the song’s own sample rate. Only add dither if you need a 16-bit copy, and only once. Then listen to the exported file from start to end.'),
    ],
  });
}

return { GOALS, masterGoals, TARGET, against, masterSteps };
})();
const pluginModule = (() => {
// What the Studio One plug-in asks of Midigen. Everything goes in and out as JSON text,
// with notes as [t, d, p, v] and controllers as [t, number, value], 960 ticks to a beat.
const { INSTRUMENTS } = presetsModule;
const { hasFades } = shapeModule;
const { fixBand, GRIDS } = fixModule;
const { describe } = reportModule;
const { hearTempo, tellTempo } = tempoModule;
const { songFile } = midiModule;
const { readMidi, guessInstrument } = readModule;
const { createAbout, createStart, createSuggest, createRead, createRebar, createPlay, createSave } = createModule;
const { fitSketch } = fitModule;
const { diatonic, bassNames, keyName, overBass, parseChord } = theoryModule;
const { listen, chordText, useChords, placeChords, describeListening } = listenModule;
const { accompany, lineFor, linesFor, LINES, MANNERS, FEELINGS, ACCOMPANISTS } = accompanyModule;
const { mixPointers, mixRoles } = mixModule;
const { masterSteps, masterGoals } = masterModule;

const PPQ = 960;
const notes = (l) => l.map(([t, d, p, v]) => ({ t, d, p, v }));
const cc = (l) => l.map(([t, n, v]) => ({ t, cc: n, v }));
const flatNotes = (l) => l.map((n) => [n.t, n.d, n.p, n.v]);
const flatCc = (l) => l.map((e) => [e.t, e.cc, e.v]);
const clock = (tempos) => {
  let k = 0;
  return (t) => {
    while (k && tempos[k].t > t) k--;
    while (tempos[k + 1]?.t <= t) k++;
    return (tempos[k]?.us ?? 500000) / PPQ / 1000;
  };
};

const about = () => JSON.stringify(Object.entries(INSTRUMENTS).map(([id, I]) => ({ id, name: I.name, pedal: !!I.pedal, fades: hasFades(id), shaped: hasFades(id) || !!I.bass || id === 'guitar' })));

/** Repairs every part together. A part whose inst is empty has its instrument guessed. */
function fix(json) {
  const { length, bar, tempos, amount, grid, pedalIn, pedalOut, fadeCc, parts } = JSON.parse(json);
  const names = parts.map((p) => (INSTRUMENTS[p.inst] ? p.inst : guessInstrument({ channel: p.channel, program: null, name: p.name, notes: notes(p.notes) })));
  const msPerTick = clock(tempos);
  const done = fixBand(parts.map((p, i) => ({ notes: notes(p.notes), cc: cc(p.cc), inst: names[i], pedal: p.pedal, fades: p.fades, fadeCc, early: p.early })), {
    amount, pedal: true, grid: GRIDS[grid] ? grid : 'auto', pedalIn, pedalOut: { cc: pedalOut }, ppq: PPQ, length, msPerTick, bar,
  });
  return JSON.stringify(done.map((r, i) => {
    const kept = cc(parts[i].cc).filter((e) => !(r.cc && e.cc === pedalIn) && !(r.curve && e.cc === fadeCc));
    const all = [...kept, ...(r.cc ?? []), ...(r.curve ?? []).map((e) => ({ ...e, cc: fadeCc }))].sort((a, b) => a.t - b.t);
    return { inst: names[i], notes: flatNotes(r.notes), cc: flatCc(all), free: r.report.free, says: describe(r.report, { count: parts[i].notes.length, amount }) };
  }));
}

/** For parts that weren't played to the song's tempo: what it sounds like, and what to change in the song. */
function tempo(json) {
  const { tempos, meter, parts } = JSON.parse(json);
  const song = { ppq: PPQ, tempos, meter };
  return JSON.stringify(tellTempo(hearTempo(parts.map((p) => ({ notes: notes(p.notes), drums: !!INSTRUMENTS[p.inst]?.drums })), song), song));
}

/** Opens a MIDI file, given as a list of bytes. Each part gets a channel of its own. */
function open(json) {
  const f = readMidi(Uint8Array.from(JSON.parse(json)));
  const k = PPQ / f.ppq;
  const at = (t) => Math.round(t * k);
  if (f.parts.length > 16) throw new Error('This file has more than 16 parts. Split it and open one half at a time.');
  const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => !f.parts.some((p) => p.channel === c));
  const used = new Set();
  return JSON.stringify({
    length: at(f.length), meter: f.meter, tempos: f.tempos.length ? f.tempos.map((m) => ({ t: at(m.t), us: m.us })) : [{ t: 0, us: 500000 }],
    parts: f.parts.map((p) => {
      const channel = used.has(p.channel) ? free.shift() : p.channel;
      used.add(channel);
      return { channel, name: p.name, inst: guessInstrument(p), notes: p.notes.map((n) => [at(n.t), Math.max(1, at(n.d)), n.p, n.v]), cc: p.cc.map((e) => [at(e.t), e.cc, e.v]) };
    }),
  });
}

/** The bytes of a MIDI file, as a list, with a track for each part. */
function save(json) {
  const s = JSON.parse(json);
  return JSON.stringify([...songFile({ ...s, ppq: PPQ, parts: s.parts.map((p) => ({ ...p, notes: notes(p.notes), cc: cc(p.cc) })) })]);
}

// The Mix and Master pages, which the plug-in only shows inside Studio One
const mix = (json) => mixPointers(json);
const master = (json) => masterSteps(json);
const roles = () => mixRoles();
const goals = () => masterGoals();

// The Create page. The build can't pass exports on, so each is wrapped.
const choices = () => createAbout();
const start = (id) => createStart(id);
const suggest = (json) => createSuggest(json);
const read = (json) => createRead(json);
const rebar = (json) => createRebar(json);
const play = (json) => createPlay(json);
const saveMade = (json) => createSave(json);
const fit = (json) => fitSketch(json);

// The Accompany page: what a new part can be, what the track is, and the part itself
const named = (table) => Object.entries(table).map(([id, v]) => ({ id, name: v.name }));
const accompanists = () => JSON.stringify({
  moods: named(FEELINGS), styles: named(MANNERS),
  instruments: ACCOMPANISTS.map((id) => ({ id, name: INSTRUMENTS[id].name, bass: !!INSTRUMENTS[id].bass, lines: linesFor(id).map((l) => ({ id: l, name: LINES[l] })) })),
});

// Listening is most of the work, and every change of a chord or a part asks about the same track again
let last = { to: '', heard: null };
// Chords the user laid out or typed stand in for the ones it heard. If typed ones can't be read, says so and keeps to its own.
function hear({ parts, bar, meter, length, pedalIn, chords, own }) {
  const to = JSON.stringify([parts, bar, meter, length, pedalIn]);
  if (last.to !== to) last = { to, heard: listen(parts.map((p) => ({ inst: p.inst, notes: notes(p.notes), cc: cc(p.cc) })), { ppq: PPQ, bar, meter, length, pedalIn }) };
  const { heard } = last;
  if (own?.length) return { heard: placeChords(heard, own), wrong: '' };
  if (!chords?.trim()) return { heard, wrong: '' };
  try { return { heard: useChords(heard, chords), wrong: '' }; } catch (e) { return { heard, wrong: e.message }; }
}

// The key's own chords, then the ones used most here
function paletteFor({ key, chords }) {
  const often = new Map();
  for (const c of chords) if (!c.rest) { const n = overBass(c.n); often.set(n, (often.get(n) ?? 0) + 1); }
  return [...new Set([...diatonic(key), ...[...often].sort((a, b) => b[1] - a[1]).map(([n]) => n)])].slice(0, 16);
}

/** What the Accompany page shows of the track. A chord's edges can go to its strikes, or to steps of the beat if it has one. */
function listenTo(json) {
  const { heard, wrong } = hear(JSON.parse(json));
  return JSON.stringify({
    text: chordText(heard), says: describeListening(heard), wrong, first: heard.first + 1, key: keyName(heard.key), length: heard.length,
    chords: heard.chords.map((c) => ({ n: c.n, from: Math.round(c.t), to: Math.round(c.end), style: c.style ?? '', ok: !!parseChord(c.n) })),
    palette: paletteFor(heard), basses: bassNames(heard.key), strikes: heard.free ? heard.groups.map((g) => g.on) : [],
  });
}

/** want: the part, as accompany() has it. others: notes of the other new parts, and whether one is a bass. */
function addPart(json) {
  const ask = JSON.parse(json);
  const { heard } = hear(ask);
  const r = accompany(heard, ask.want, { msPerTick: clock(ask.tempos), fadeCc: ask.fadeCc, pedalOut: ask.pedalOut, others: ask.others.flatMap((o) => notes(o)), bass: ask.bass });
  return JSON.stringify({ line: lineFor(ask.want), notes: flatNotes(r.notes), cc: flatCc(r.cc), says: r.says });
}

return { about, fix, tempo, open, save, mix, master, roles, goals, choices, start, suggest, read, rebar, play, saveMade, fit, accompanists, listenTo, addPart };
})();
globalThis.midigen = pluginModule;
