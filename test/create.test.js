import test from 'node:test';
import assert from 'node:assert/strict';
import { createAbout, createStart, createSuggest, createRead, createRebar, createPlay, createSave } from '../src/create.js';
import { readMidi } from '../src/read.js';
import { INSTRUMENTS, STARTERS } from '../src/presets.js';
import { newPart } from '../src/engine.js';

const start = (id = 'lateNight') => JSON.parse(createStart(id));
const play = (sketch, more = {}) => JSON.parse(createPlay(JSON.stringify({ sketch, bpm: 100, repeat: 1, ...more })));

test('everything the plug-in offers can be played', () => {
  const a = JSON.parse(createAbout());
  assert.equal(a.instruments.length, Object.keys(INSTRUMENTS).length);
  const s = start();
  for (const i of a.instruments) for (const style of i.styles) {
    s.parts = [newPart(i.id, 1, { style: style.id, channel: 0 })];
    const [p] = play(s).parts;
    assert.ok(p.notes.length, `${i.id} ${style.id}`);
    assert.equal(p.rests.some((r) => r[0] === 64), i.pedal && !['short', 'fancy'].includes(style.id), `${i.id} ${style.id} pedal`);
    if (i.fades && style.id === 'hold') assert.ok(p.cc.some((c) => c[1] === 11) && p.rests.some((r) => r[0] === 11), `${i.id} swells`);
  }
  for (const x of a.moods) for (const y of a.beats) assert.ok(play({ ...start(), mood: x.id, beat: y.id }).whole > 0);
  for (const x of [...a.grooves.map((g) => ({ groove: g.id })), ...a.keys.map((k) => ({ key: k.id }))]) play({ ...start(), ...x });
  for (const x of a.starters) assert.equal(start(x.id).title, STARTERS[x.id].name);
});

test('times fit the song: twice the engine’s ticks, and one chord after another', () => {
  const r = play(start());
  assert.equal(r.length, 8 * 4 * 960);
  assert.equal(r.chords[0].from, 0);
  assert.equal(r.chords.at(-1).to, r.length);
  for (const p of r.parts) for (const n of p.notes) assert.ok(n.every(Number.isInteger) && n[0] >= 0 && n[0] + n[1] <= r.whole);
});

test('going round again isn’t a copy', () => {
  const r = play(start(), { repeat: 3 });
  assert.equal(r.whole, r.length * 3);
  assert.equal(r.chords.length, 8);
  const lap = (k) => JSON.stringify(r.parts[0].notes.filter((n) => n[0] >= k * r.length && n[0] < (k + 1) * r.length).map((n) => [n[0] - k * r.length, n[2], n[3]]));
  assert.notEqual(lap(0), lap(1));
});

test('parts go to the channel they’re given', () => {
  const s = start('lofi');
  assert.deepEqual(play(s).parts.map((p) => p.channel), [1, 2, 10]);
  s.parts[0].channel = 7;
  assert.deepEqual(play(s).parts.map((p) => p.channel), [7, 1, 10]);
  // It keeps off channels the song is using, unless it's told to go there
  assert.deepEqual(play(s, { used: [1, 2, 7, 10] }).parts.map((p) => p.channel), [7, 3, 4]);
});

test('the pedal goes where it’s sent', () => {
  const s = start();
  Object.assign(s.pedal, { cc: 66, on: 100, off: 3 });
  const r = play(s);
  assert.deepEqual([...new Set(r.parts[0].cc.map((c) => c[1]))], [66]);
  assert.deepEqual(r.parts[0].rests, [[66, 3]]);
  assert.equal(r.parts[0].cc.at(-1)[2], 3, 'the foot comes up at the end');
  assert.match(r.pedal, /CC 66, 100 for down and 3 for up/);
  s.pedal.out = 'notes';
  assert.ok(!play(s).parts[0].cc.length && !play(s).parts[0].rests.length);
});

test('chords can be typed or suggested', () => {
  const s = start();
  s.chords[1].nudge = -0.25;
  const r = JSON.parse(createRead(JSON.stringify({ sketch: s, text: 'Dm9 | G13 | hello | Am7 F' })));
  assert.deepEqual(r.chords.map((c) => [c.n, c.len, c.nudge]), [['Dm9', 4, 0], ['G13', 4, -0.25], ['Am7', 2, 0], ['F', 2, 0]]);
  assert.match(r.says, /hello/);
  s.chords[1].style = 'lofi';
  const typed = (text) => JSON.parse(createRead(JSON.stringify({ sketch: s, text }))).chords.map((c) => [c.n, c.nudge, c.style]);
  const text = s.chords.map((c) => c.n);
  assert.deepEqual(typed(['Am7', ...text].join(' | '))[2], ['G13', -0.25, 'lofi'], 'timing and style stay with the chord when one is typed before it');
  assert.deepEqual(typed([text[0], 'G9', ...text.slice(2)].join(' | '))[1], ['G9', -0.25, 'lofi'], 'and when it’s retyped');
  const [a, b] = [0, 1].map((take) => createSuggest(JSON.stringify({ sketch: s, picked: [1], take })));
  assert.notEqual(a, b);
  const was = s.chords;
  const { chords, from, count } = JSON.parse(a);
  assert.deepEqual([chords.slice(0, from), chords.slice(from + count)], [was.slice(0, 2), was.slice(2)], 'nothing is replaced');
  s.chords = chords;
  assert.ok(play(s).chords.every((c) => c.ok));
  s.chords[0].n = 'H7';
  assert.ok(!play(s).chords[0].ok, 'one it can’t read plays as silence');
});

test('chords sharing a bar still change on beats in another time signature', () => {
  const s = { ...start(), beat: 'pop', chords: [{ n: 'Dm9', len: 2, nudge: 0 }, { n: 'G13', len: 2, nudge: -0.25 }, { n: 'Cmaj9', len: 4, nudge: 0.125 }] };
  const to = (beat) => JSON.parse(createRebar(JSON.stringify({ sketch: s, beat })));
  const lasting = (...lens) => s.chords.map((c, i) => ({ ...c, len: lens[i] }));
  assert.deepEqual(to('waltz'), lasting(2, 1, 3));
  assert.deepEqual(to('sixeight'), lasting(1.5, 1.5, 3));
  s.chords[0].len = 1.5; // off the beat on purpose, so it stays when only the feel changes
  assert.deepEqual(to('rock'), s.chords);
});

test('the saved file holds what was played, pedal and all', () => {
  const s = start('cinema');
  s.parts[1].channel = 5;
  const ask = { sketch: s, bpm: 93, repeat: 2 };
  const r = play(s, ask);
  const f = readMidi(Uint8Array.from(JSON.parse(createSave(JSON.stringify(ask)))));
  assert.equal(f.tempos[0].us, Math.round(60e6 / 93));
  assert.deepEqual(f.parts.map((p) => [p.channel, p.notes.length]), r.parts.map((p) => [p.channel, p.notes.length]));
  assert.ok(f.parts.some((p) => p.cc.some((c) => c.cc === 64)) && f.parts.some((p) => p.cc.some((c) => c.cc === 11)));
  const one = readMidi(Uint8Array.from(JSON.parse(createSave(JSON.stringify({ ...ask, only: 2 })))));
  assert.deepEqual(one.parts.map((p) => p.channel), [5]);
});
