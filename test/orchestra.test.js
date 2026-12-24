import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart } from '../src/engine.js';
import { holdOver } from '../src/voicing.js';
import { INSTRUMENTS, STARTERS } from '../src/presets.js';
import { parseChord, mod12 } from '../src/theory.js';
import { guessInstrument } from '../src/read.js';
import { listen } from '../src/listen.js';
import { accompany } from '../src/accompany.js';

const song = (chords, parts, more = {}) => ({
  ...starterSong('lateNight'), bpm: 90, groove: 'straight', chords: chords.map((n) => (typeof n === 'string' ? { n, len: 4, nudge: 0 } : n)), parts, ...more,
});
const play = (...a) => generate(song(...a));
const secs = (ticks, bpm = 90) => (ticks / 480) * (60 / bpm);
const near = (a, b, by = 40) => Math.abs(a - b) <= by;
const sounding = (notes, t) => notes.filter((n) => n.t <= t && n.t + n.d > t);

test('a note the next chord shares is held, and only what changes is played', () => {
  for (const inst of ['strings', 'pad', 'organ', 'brass', 'choir', 'lead']) for (let seed = 1; seed < 6; seed++) {
    const { notes } = play(['C', 'Am'], [newPart(inst, 1, { style: 'hold' })], { seed }).parts[0];
    const at = (from, to) => new Set(sounding(notes, from + (to - from) / 2).map((n) => n.p));
    const [a, b] = [at(0, 1920), at(1920, 3840)];
    const both = [...a].filter((p) => b.has(p));
    assert.ok(both.length, `${inst}: the chords share notes`);
    for (const p of both) assert.equal(notes.filter((n) => n.p === p).length, 1, `${inst} takes ${p} again`);
  }
});

test('a held note is taken again when its player runs out, on a change and not all at once', () => {
  for (const inst of ['strings', 'brass', 'pad', 'violins', 'cello', 'basses']) {
    const { notes } = play(Array(24).fill('C'), [newPart(inst, 1, { style: INSTRUMENTS[inst].bass ? 'roots' : 'hold' })]).parts[0];
    for (const n of notes) assert.ok(secs(n.d) <= INSTRUMENTS[inst].long + 0.3, `${inst} holds ${secs(n.d)} s`);
    for (const n of notes) assert.ok(secs(n.d) > INSTRUMENTS[inst].long / 4, `${inst} restarts a stub of ${secs(n.d)} s`);
    if (inst !== 'strings') continue;
    const later = notes.filter((n) => n.t > 100);
    assert.ok(later.some((n) => sounding(notes, n.t).some((o) => o.t < n.t - 200)), 'others carry on across it');
  }
});

test('it looks ahead: a note about to leave isn’t taken again just before', () => {
  // Ten seconds of a note that can last eight: split near the middle, not at eight
  const spans = [0, 1, 2, 3, 4].map((i) => ({ from: i * 2, to: i * 2 + 2, notes: [60] }));
  const o = { most: 8, secs: (a, b) => b - a, bar: 0 };
  assert.deepEqual(holdOver(spans, o).map((n) => n.to - n.from).sort(), [4, 6]);
  assert.equal(holdOver(spans.slice(0, 4), o).length, 1);
  // A gap, or a chord without it, ends it
  assert.equal(holdOver([spans[0], spans[2]], o).length, 2);
  assert.equal(holdOver([spans[0], { ...spans[1], notes: [62] }, spans[2]], o).length, 3);
});

test('sounds that die away, and busy parts, are still struck with every chord', () => {
  for (const p of [newPart('piano', 1, { style: 'hold', pedal: false }), newPart('strings', 1, { style: 'hold', density: 2 }), newPart('strings', 1, { style: 'pulse' })]) {
    const { notes } = play(['C', 'C', 'C'], [p]).parts[0];
    for (const bar of [0, 1920, 3840]) assert.ok(notes.filter((n) => near(n.t, bar)).length >= 3, `${p.inst} ${p.style} at ${bar}`);
  }
});

test('silence ends a held note', () => {
  const { notes } = play(['C', 'NC', 'C'], [newPart('strings', 1)]).parts[0];
  assert.ok(!sounding(notes, 1920 + 900).length && notes.some((n) => n.t > 3700));
});

test('the swell hardly dips when most of a chord is held', () => {
  const low = (chords) => {
    const { curve } = play(chords, [newPart('strings', 1)], { seed: 2, human: 0 }).parts[0];
    return Math.min(...curve.filter((e) => near(e.t, 1920, 150)).map((e) => e.v), 127);
  };
  // C to Am changes one note, C to Db changes them all
  assert.ok(low(['C', 'Am', 'C']) > low(['C', 'Db', 'C']), `${low(['C', 'Am', 'C'])} and ${low(['C', 'Db', 'C'])}`);
});

test('notes that change are joined, with no hole between chords', () => {
  for (const inst of ['strings', 'pad', 'organ', 'violins2', 'cellos']) {
    const { notes } = play(['C', 'F', 'G', 'C'], [newPart(inst, 1)]).parts[0];
    for (const n of notes) {
      const end = n.t + n.d;
      if (end > 7600) continue;
      const next = notes.filter((m) => m.t > n.t && near(m.t, end, 200));
      if (next.some((m) => m.p !== n.p) && !next.some((m) => m.p === n.p)) assert.ok(next.some((m) => m.t <= end), `${inst}: a hole at ${end}`);
    }
  }
});

test('single players share each chord out, in their own registers', () => {
  const desk = ['violins', 'violins2', 'violas', 'cellos'];
  const parts = [...desk.map((id, i) => newPart(id, i + 1)), newPart('basses', 9)];
  const names = ['Cmaj7', 'Am7', 'Dm7', 'G7', 'Em', 'F', 'C/E', 'G'];
  for (let seed = 1; seed < 4; seed++) {
    const r = play(names, parts, { seed });
    names.forEach((name, b) => {
      const at = b * 1920 + 960;
      const now = r.parts.map((p) => sounding(p.notes, at).map((n) => n.p));
      now.forEach((ps, i) => assert.equal(ps.length, 1, `${parts[i].inst} plays one note at a time`));
      const ps = now.flat();
      const chord = parseChord(name);
      const third = mod12(chord.root + chord.iv.find((v) => v === 3 || v === 4));
      assert.ok(ps.some((p) => mod12(p) === third), `${name} has its third`);
      assert.equal(mod12(ps[4]), chord.bass, 'the basses have the bass note');
      for (let i = 1; i < 4; i++) assert.ok(ps[i] <= ps[i - 1], `${name}: ${parts[i].inst} stays under the one above`);
      assert.ok(new Set(ps.slice(0, 4).map(mod12)).size >= 3, `${name} is whole`);
    });
  }
});

test('muting one player leaves the others’ notes alone, and deleting one shares them out again', () => {
  const parts = ['violins', 'violas', 'cellos'].map((id, i) => newPart(id, i + 1));
  const pitches = (ps) => play(['Dm7', 'G7', 'Cmaj7'], ps).parts.map((p) => p.notes.map((n) => n.p).join());
  assert.deepEqual(pitches(parts.map((p, i) => ({ ...p, mute: i === 1 }))), pitches(parts));
  assert.equal(pitches(parts.slice(0, 2)).length, 2);
});

test('nobody plays outside their instrument', () => {
  for (const [inst, I] of Object.entries(INSTRUMENTS)) if (I.one) for (const octave of [-2, 0, 2]) for (const style of I.bass ? ['roots', 'walking', 'fancy'] : ['hold', 'melody', 'fancy', 'tinkle', 'arpUp']) {
    const { notes } = play(['C', 'F#m7', 'Bb', 'E7'], [newPart(inst, 1, { style, octave })]).parts[0];
    for (const n of notes) assert.ok(n.p >= I.lo && n.p <= I.hi, `${inst} ${style} ${octave}: ${n.p}`);
    for (let i = 1; i < notes.length; i++) assert.ok(notes[i - 1].t + notes[i - 1].d - notes[i].t < 40, `${inst} ${style}: two notes at once`);
  }
});

test('the orchestra sketch plays, and its parts are known when they come back', () => {
  const r = generate(starterSong('orchestra'));
  assert.equal(r.parts.length, STARTERS.orchestra.parts.length);
  assert.ok(r.parts.every((p) => p.notes.length));
  for (const [id, I] of Object.entries(INSTRUMENTS)) assert.equal(guessInstrument({ channel: 1, program: I.gm, name: I.name, notes: [{ p: 60 }] }), id);
  assert.equal(guessInstrument({ channel: 1, name: 'Bassoon 1', notes: [{ p: 45 }] }), 'wind');
});

test('Accompany adds single players that fill out the chord between them', () => {
  const chords = [[48, 60, 64, 67], [45, 60, 64, 69], [41, 57, 60, 65], [43, 59, 62, 67]];
  const notes = chords.flatMap((c, b) => c.map((p) => ({ t: b * 1920, d: 1850, p, v: 74 })));
  const heard = listen([{ inst: 'piano', notes, cc: [] }], { ppq: 480, bar: 1920, meter: [4, 4], length: 7680 });
  const done = [];
  for (const inst of ['violins', 'violins2', 'violas']) {
    const r = accompany(heard, { inst, mood: 'match', style: 'match', line: 'held', density: 1, octave: 0, seed: 1 }, { msPerTick: () => 500 / 480, others: done.flat() });
    for (let i = 1; i < r.notes.length; i++) assert.ok(r.notes[i].t >= r.notes[i - 1].t + 400, `${inst} plays one note at a time`);
    done.push(r.notes);
  }
  chords.forEach((_, b) => assert.ok(new Set(done.flatMap((n) => sounding(n, b * 1920 + 960).map((x) => mod12(x.p)))).size >= 2));
});
