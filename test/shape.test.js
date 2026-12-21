import test from 'node:test';
import assert from 'node:assert/strict';
import { shapePart, levelAt } from '../src/shape.js';
import { fixBand } from '../src/fix.js';
import { generate, starterSong, newPart } from '../src/engine.js';
import { toMidi, rewriteMidi } from '../src/midi.js';
import { readMidi, guessInstrument } from '../src/read.js';

// One tick is one ms here, so lengths read as they sound
const opts = (inst, length, more = {}) => ({ inst, ppq: 500, length, msPerTick: () => 1, rand: () => 0.5, ...more });
const line = (...n) => { let t = 0; return n.map(([d, gap = 0, p]) => { const x = { t, d, p, v: 80 }; t += d + gap; return x; }); };
const db = (c, t) => 20 * Math.log10(levelAt(c, t));

test('a held string note swells, then fades before a rest', () => {
  const { curve } = shapePart(line([2000, 1000, 67], [2000, 0, 69]), opts('strings', 6000));
  assert.ok(db(curve, 800) > db(curve, 50) + 0.7 && db(curve, 800) < db(curve, 50) + 3);
  assert.ok(db(curve, 1980) < db(curve, 800) - 3.5, `${db(curve, 1980)}`);
  assert.ok(db(curve, 3000) > db(curve, 1980) + 2.5, 'comes back up for the next note');
  assert.ok(curve.every((e, i) => e.v >= 1 && e.v <= 127 && (!i || e.t > curve[i - 1].t)));
  assert.equal(curve.at(-1).v, 100);
});

test('joined notes dip instead of dying away', () => {
  const { curve, notes, report } = shapePart(line([2000, 20, 67], [2000, 0, 69]), opts('strings', 4100));
  assert.ok(Math.min(...curve.filter((e) => e.t > 100 && e.t < 2300).map((e) => db(curve, e.t))) > -3);
  assert.ok(notes[0].t + notes[0].d > notes[1].t, 'overlapped into a slur');
  assert.equal(report.joined, 1);
});

test('strength scales the fades, and none leaves the part alone', () => {
  const part = line([2000, 1000, 67], [2000, 0, 69]);
  const low = (amount) => Math.min(...shapePart(part, opts('strings', 6000, { amount })).curve.map((e) => e.v));
  assert.ok(low(1.5) < low(1) && low(1) < low(0.5));
  assert.deepEqual(shapePart(part, opts('strings', 6000, { amount: 0 })), { notes: part, curve: [], report: { joined: 0, breaths: 0, strums: 0 } });
});

test('a tune over a held chord does not pump it', () => {
  const part = [48, 55, 64].map((p) => ({ t: 0, d: 4000, p, v: 80 })).concat([0, 1, 2, 3].map((i) => ({ t: 1000 * i + 500, d: 400, p: 72 + i, v: 80 })));
  const { curve } = shapePart(part, opts('strings', 5000));
  let turns = 0; let way = 0;
  for (let i = 1; i < curve.length - 1; i++) { const w = Math.sign(curve[i].v - curve[i - 1].v); if (w !== way) turns++; way = w; }
  assert.ok(turns <= 3, `${turns} turns`);
});

test('repeated notes are let go, winds breathe, strings need not', () => {
  const same = shapePart(line([1000, 0, 67], [1000, 0, 67]), opts('brass', 2100)).notes;
  assert.ok(same[1].t - same[0].t - same[0].d >= 20);
  const long = Array.from({ length: 40 }, (_, i) => [i % 4 === 3 ? 900 : 450, 0, 60 + (i % 7)]);
  const total = long.reduce((s, n) => s + n[0], 0);
  const wind = shapePart(line(...long), opts('wind', total));
  assert.ok(wind.report.breaths >= 1 && wind.report.breaths <= 3);
  assert.equal(shapePart(line(...long), opts('strings', total)).report.breaths, 0);
});

test('blocked guitar chords are strummed down on the beat and up between', () => {
  const chord = (t) => [45, 52, 57, 60, 64].map((p) => ({ t, d: 200, p, v: 90 }));
  const { notes, report, curve } = shapePart([0, 500, 750, 1000].flatMap(chord), opts('guitar', 1500));
  assert.equal(report.strums, 4);
  assert.equal(curve.length, 0);
  const order = (near) => notes.filter((n) => Math.abs(n.t - near) < 100).map((n) => n.p);
  assert.deepEqual(order(500), [45, 52, 57, 60, 64]);
  assert.deepEqual(order(750), [64, 60, 57, 52, 45]);
  const played = notes.filter((n) => Math.abs(n.t - 500) < 100);
  assert.ok(played.at(-1).t - played[0].t > 15 && played.at(-1).t - played[0].t < 60);
  const already = chord(500).map((n, i) => ({ ...n, t: n.t + i * 9 }));
  assert.equal(shapePart(already, opts('guitar', 1500)).report.strums, 0);
});

test('fades reach the file, on the controller asked for, and a ridden one is kept', () => {
  const s = { ...starterSong('lofi'), parts: [newPart('strings', 1, { style: 'hold' }), newPart('bass', 2)], fades: { cc: 1, amount: 1 } };
  const f = readMidi(toMidi(generate(s)));
  assert.ok(new Set(f.parts[0].cc.filter((e) => e.cc === 1).map((e) => e.v)).size > 8);
  assert.equal(f.parts[1].cc.length, 0);
  const plain = readMidi(toMidi(generate({ ...s, fades: { cc: 1, amount: 0 } })));
  assert.equal(plain.parts[0].cc.length, 0);
  const o = { amount: 80, pedal: true, ppq: f.ppq, length: f.length, msPerTick: () => 1.3 };
  const fix = (cc) => fixBand(plain.parts.map((p, i) => ({ notes: p.notes, cc: i ? [] : cc, inst: ['strings', 'bass'][i], fades: 1, fadeCc: 11 })), o);
  const [strings, bass] = fix([]);
  assert.ok(strings.curve.length > 20 && bass.curve === null);
  const out = readMidi(rewriteMidi(plain, new Map([[plain.parts[0], strings], [plain.parts[1], bass]])));
  assert.equal(out.parts[0].cc.length, strings.curve.length);
  assert.equal(out.parts[1].notes.length, bass.notes.length);
  const [ridden] = fix(Array.from({ length: 30 }, (_, i) => ({ t: i * 50, cc: 1, v: 40 + i })));
  assert.ok(ridden.curve === null && ridden.report.shape.kept);
});

test('a slow instrument can be played ahead of the beat', () => {
  const part = line([400, 100, 60], [400, 100, 62], [400, 100, 64]);
  const o = { amount: 0, pedal: false, ppq: 500, length: 1500, msPerTick: () => 1 };
  const [r] = fixBand([{ notes: part, cc: [], inst: 'strings', early: 60 }], o);
  assert.deepEqual(r.notes.map((n) => n.t), [0, 440, 940]);
});

test('brass and winds are recognised', () => {
  const g = (o) => guessInstrument({ channel: 1, program: null, name: '', notes: [{ p: 60 }], ...o });
  assert.deepEqual([g({ name: 'French Horns' }), g({ name: 'Alto Sax' }), g({ program: 56 }), g({ program: 73 })], ['brass', 'wind', 'brass', 'wind']);
});
