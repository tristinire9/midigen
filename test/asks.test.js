import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart } from '../src/engine.js';
import { HOWS, WHOLE, INSTRUMENTS, stylesFor } from '../src/presets.js';
import { carryOver, commonAsks, parseChord } from '../src/theory.js';
import { suggest } from '../src/suggest.js';

const song = (parts, asks = [], n = 4) => ({
  ...starterSong('lateNight'), bpm: 90, groove: 'straight', human: 0, parts,
  chords: Array.from({ length: n }, (_, i) => ({ n: ['C', 'Am', 'F', 'G'][i % 4], len: 4, nudge: 0, ...asks[i] })),
});
const notesOf = (...a) => generate(song(...a)).parts.map((p) => p.notes);
const bar = (notes, b) => notes.filter((n) => Math.round(n.t / 1920 - 0.05) === b || (n.t >= b * 1920 && n.t < (b + 1) * 1920 - 60));
const mean = (a, k) => a.reduce((s, n) => s + n[k], 0) / a.length;
const all = (ask, n = 4) => Array(n).fill(ask);

test('how changes the touch and never the notes: arpeggios can be soft and short, or long and smooth', () => {
  for (const inst of ['piano', 'violin', 'strings', 'harp', 'pluck']) {
    const p = [newPart(inst, 1, { style: 'arpUpDown', pedal: false })];
    const [was] = notesOf(p);
    const [short] = notesOf(p, all({ how: 'softShort' }));
    const [long] = notesOf(p, all({ how: 'softLong' }));
    const [hard] = notesOf(p, all({ how: 'intenseShort' }));
    for (const x of [short, long, hard]) assert.deepEqual(x.map((n) => n.p), was.map((n) => n.p), inst);
    assert.ok(mean(short, 'd') < mean(was, 'd') * 0.75 && mean(short, 'd') < mean(long, 'd') * 0.6, inst);
    assert.ok(mean(short, 'v') < mean(was, 'v') - 8 && mean(hard, 'v') > mean(was, 'v') + 6, inst);
  }
});

test('cinematic drives when it’s intense and short, and holds when it’s long and sweeping', () => {
  for (const inst of ['strings', 'violins', 'cellos', 'basses', 'brass']) {
    const p = [newPart(inst, 1, { style: 'cinematic' })];
    const [drive] = notesOf(p, all({ how: 'intenseShort' }));
    const [sweep] = notesOf(p, all({ how: 'sweeping' }));
    assert.ok(new Set(drive.map((n) => n.t)).size >= 28, `${inst} drives`);
    assert.ok(mean(drive, 'd') < 200 && mean(sweep, 'd') > 1500, inst);
  }
});

test('only the selected chords change, and a phrase swells across all of them together', () => {
  const p = [newPart('strings', 1)];
  const { curve } = generate(song(p, [{}, { how: 'growing' }, { how: 'growing' }, { how: 'growing' }, {}], 5)).parts[0];
  const at = (b) => curve.findLast((e) => e.t <= b * 1920).v;
  assert.ok(at(1.4) < at(0.4) - 8 && at(2.5) > at(1.4) && at(3.6) > at(2.5), [0.4, 1.4, 2.5, 3.6].map(at).join());
  const piano = [newPart('piano', 1, { style: 'arpUp' })];
  // A mood that never leaves notes out, as which ones is down to luck
  const play = (asks) => generate({ ...song(piano, asks), mood: 'epic' }).parts.map((p) => p.notes);
  const [was, now] = [play(), play([{}, { how: 'softShort', style: 'simple' }])].map(([n]) => n);
  assert.deepEqual(bar(now, 3).map((n) => n.p), bar(was, 3).map((n) => n.p));
  assert.notDeepEqual(bar(now, 1).map((n) => n.t), bar(was, 1).map((n) => n.t));
});

test('one part can be asked on its own, before everyone and before its usual', () => {
  const parts = [newPart('piano', 1, { style: 'hold' }), newPart('strings', 2)];
  const was = notesOf(parts);
  const one = notesOf(parts, [{}, { parts: { 1: { plays: 'arpUp', how: 'softShort' } } }]);
  assert.deepEqual(one[1], was[1], 'the strings carry on');
  assert.ok(bar(one[0], 1).length > bar(was[0], 1).length);
  const both = notesOf(parts, [{}, { style: 'arps', parts: { 2: { plays: 'hold' } } }]);
  assert.ok(bar(both[0], 1).length >= 7 && bar(both[1], 1).length <= 4, 'the strings’ own word stands');
  assert.deepEqual(notesOf(parts, [{}, { parts: { 2: { plays: 'walking' } } }])[1], was[1], 'what it can’t play is ignored');
});

test('what and how don’t change each other or the mood', () => {
  const p = [newPart('piano', 1, { style: 'hold' })];
  assert.ok(Math.abs(mean(notesOf(p, all({ style: 'simple' }))[0], 'v') - mean(notesOf(p)[0], 'v')) < 0.01);
  for (const style of ['lofi', 'house']) {
    const [plain, soft] = [notesOf(p, all({ style })), notesOf(p, all({ style, how: 'softLong' }))].map(([n]) => n);
    assert.deepEqual(soft.map((n) => n.p), plain.map((n) => n.p));
  }
});

test('the foot comes off where notes are short', () => {
  const p = [newPart('piano', 1, { style: 'arpUp' })];
  const { pedal } = generate(song(p, [{}, { how: 'softShort' }])).parts[0];
  const down = (t) => pedal.findLast((m) => m.t <= t)?.down;
  assert.deepEqual([0.5, 1.5, 2.5].map((b) => !!down(b * 1920)), [true, false, true]);
});

test('everything can be asked of everyone', () => {
  const s = song(Object.keys(INSTRUMENTS).slice(0, 14).map((id, i) => newPart(id, i + 1)));
  for (const style of ['', ...Object.keys(WHOLE)]) for (const how of ['', ...Object.keys(HOWS)]) {
    const r = generate({ ...s, chords: s.chords.map((c, i) => (i ? { ...c, style, how } : c)) });
    for (const p of r.parts) {
      assert.ok(p.notes.length, `${style} ${how} ${p.inst}`);
      for (const n of p.notes) assert.ok(n.d > 0 && n.v > 0 && n.v < 128 && n.t + n.d <= r.length, `${style} ${how} ${p.inst}`);
    }
  }
  for (const id in INSTRUMENTS) if (!INSTRUMENTS[id].drums) assert.ok(stylesFor(id).includes('cinematic'));
});

test('what a chord asks stays with it', () => {
  const ask = { style: 'arps', how: 'warm', parts: { 1: { how: 'fading' } } };
  const was = song([newPart('piano', 1)], [{}, ask]).chords;
  const typed = carryOver(['Dm', ...was.map((c) => c.n)].map((n) => ({ n, len: 4, nudge: 0 })), was);
  assert.deepEqual(typed[2], { ...was[1] });
  const more = suggest({ ...song([newPart('piano', 1)], [{}, ask]) }, [1], 0);
  assert.deepEqual(more.chords[more.from].parts, ask.parts);
});

test('a chord’s own choice decides, whatever the part usually plays', () => {
  for (const inst of ['piano', 'bass', 'strings', 'cello', 'basses', 'drums']) for (const want of stylesFor(inst)) {
    const [was] = notesOf([newPart(inst, 1, { style: want, pedal: false })]);
    for (const style of stylesFor(inst)) {
      const [now] = notesOf([newPart(inst, 1, { style, pedal: false })], all({ parts: { 1: { plays: want } } }));
      assert.deepEqual(now, was, `${inst} ${style} asked for ${want}`);
    }
  }
});

test('a chord added or typed joins in with what the rest all do', () => {
  const was = song([newPart('piano', 1)], [{ style: 'arps', how: 'warm' }, { style: 'arps' }, { style: 'arps' }, { style: 'arps' }]).chords;
  assert.deepEqual(commonAsks(was), { style: 'arps' });
  const typed = carryOver([...was.map((c) => c.n), 'Dm'].map((n) => ({ n, len: 4, nudge: 0 })), was);
  assert.equal(typed[4].style, 'arps');
  assert.deepEqual(commonAsks([]), {});
});

test('the bass never sits a semitone under a note of the chord', () => {
  const texts = ['Dm9', 'G13', 'Cmaj9', 'Am7', 'A7b13', 'Fmaj7', 'Bm7b5', 'E7#9', 'Csus4', 'C/E', 'Cadd9', 'Ebmaj7', 'F#dim7', 'G/F'];
  for (const inst of ['bass', 'synthbass', 'basses']) for (const style of stylesFor(inst)) for (let seed = 1; seed <= 4; seed++) for (const density of [0, 1, 2]) {
    const s = { ...song([newPart(inst, 1, { style, density })]), seed, chords: texts.map((n) => ({ n, len: 4, nudge: 0 })) };
    const r = generate(s);
    for (const n of r.parts[0].notes) {
      const c = r.chords.findLast((x) => x.tick <= n.t + 60);
      const chord = parseChord(c.n);
      const pc = n.p % 12;
      if (pc === chord.bass % 12) continue;
      assert.ok(!chord.iv.some((v) => (chord.root + v) % 12 === (pc + 1) % 12), `${inst} ${style} ${c.n} ${n.p}`);
    }
  }
});

test('parts holding the same chord make room for each other', () => {
  const texts = ['Cmaj7', 'Dm9', 'Fmaj9', 'Am9', 'G13', 'Cadd9'];
  const insts = ['piano', 'epiano', 'guitar', 'strings', 'pad', 'organ', 'violin', 'cello'];
  let [rubs, pairs] = [0, 0];
  for (const a of insts) for (const b of insts) if (a !== b) {
    const s = { ...song([newPart(a, 1, { style: 'hold', pedal: false }), newPart('bass', 2), newPart(b, 3, { style: 'hold', pedal: false })]), chords: texts.map((n) => ({ n, len: 4, nudge: 0 })) };
    const [x, , y] = generate(s).parts.map((p) => p.notes);
    assert.ok(y.length >= 1, `${b} still plays`);
    for (const m of x) for (const n of y) if (Math.min(m.t + m.d, n.t + n.d) - Math.max(m.t, n.t) > 480) {
      pairs++;
      if ([1, 13].includes(Math.abs(m.p - n.p))) rubs++;
    }
  }
  assert.ok(rubs < pairs * 0.01, `${rubs} of ${pairs}`);
});
