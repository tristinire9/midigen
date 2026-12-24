import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart } from '../src/engine.js';
import { HOWS, WHOLE, INSTRUMENTS, stylesFor } from '../src/presets.js';
import { carryOver } from '../src/theory.js';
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
