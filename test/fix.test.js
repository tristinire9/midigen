import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart, rng } from '../src/engine.js';
import { gauss } from '../src/feel.js';
import { toMidi, rewriteMidi } from '../src/midi.js';
import { readMidi, guessInstrument } from '../src/read.js';
import { fixPart, harmonyChanges, pedalMoves } from '../src/fix.js';

const sd = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
const song = (inst, style, over = {}) => ({ ...starterSong('lateNight'), bpm: 90, groove: 'straight', swing: 50, mood: 'happy', ...over, parts: [newPart(inst, 1, { style, density: 1 })] });
const open = (s) => { const f = readMidi(toMidi(generate(s))); return { f, part: f.parts[0], ms: 60000 / s.bpm / f.ppq }; };
const opts = (f, ms, inst, more = {}) => ({ inst, amount: 100, pedal: true, ppq: f.ppq, length: f.length, msPerTick: () => ms, ...more });
// Knocks notes out of place, a whole chord at a time, as nerves would
const sloppy = (notes, ms, by, seed) => {
  const r = rng(seed); const at = new Map();
  return notes.map((n) => { const k = Math.round(n.t / 120); if (!at.has(k)) at.set(k, Math.round((gauss(r) * by) / ms)); return { ...n, t: Math.max(0, n.t + at.get(k)) }; });
};

test('files survive being read and written back', () => {
  for (const id of ['lofi', 'house', 'waltz']) {
    const r = generate(starterSong(id));
    const f = readMidi(toMidi(r));
    f.parts.forEach((p, i) => { assert.equal(p.notes.length, r.parts[i].notes.length); assert.equal(p.channel, r.parts[i].channel); });
    const again = readMidi(rewriteMidi(f, f.parts[0], { notes: f.parts[0].notes, cc: null }));
    const flat = (x) => x.parts.map((p) => [p.name, p.program, p.cc, [...p.notes].sort((a, b) => a.t - b.t || a.p - b.p)]);
    assert.deepEqual(flat(again), flat(f));
    assert.deepEqual([again.tempos, again.meter, again.length], [f.tempos, f.meter, f.length]);
  }
  assert.throws(() => readMidi(Uint8Array.of(1, 2, 3)));
});

test('guesses the instrument', () => {
  const g = (o) => guessInstrument({ channel: 1, program: null, name: '', notes: [{ p: 60 }], ...o });
  assert.deepEqual([g({}), g({ channel: 10 }), g({ name: 'Fretless Bass' }), g({ program: 4 }), g({ notes: [{ p: 35 }] })], ['piano', 'drums', 'bass', 'epiano', 'bass']);
});

test('a sloppy take comes back close to the good one, and stays human', () => {
  for (const [inst, style] of [['piano', 'ballad'], ['bass', 'follow'], ['drums', 'kit'], ['epiano', 'comp']]) {
    let before = 0; let after = 0; let seen = 0; const left = [];
    for (let seed = 1; seed <= 8; seed++) {
      const { f, part, ms } = open(song(inst, style, { seed }));
      const good = part.notes.map((n) => n.t);
      const bad = sloppy(part.notes, ms, 32, seed);
      const { notes, report } = fixPart(bad, part.cc, opts(f, ms, inst));
      assert.equal(report.free, false);
      const err = (list) => Math.sqrt(list.reduce((s, n) => s + (Math.min(...part.notes.map((g, i) => (g.p === n.p ? Math.abs(good[i] - n.t) : Infinity))) * ms) ** 2, 0) / list.length);
      before += err(bad); after += err(notes); seen++;
      left.push(report.after);
    }
    assert.ok(after < before * 0.62, `${inst}: ${(before / seen).toFixed(1)} to ${(after / seen).toFixed(1)} ms`);
    const loose = left.reduce((a, b) => a + b) / left.length;
    assert.ok(loose > 5 && loose < 17, `${inst} left ${loose}`);
  }
});

test('a good take is hardly touched', () => {
  const { f, part, ms } = open(song('piano', 'ballad'));
  const { notes, report } = fixPart(part.notes, part.cc, opts(f, ms, 'piano'));
  assert.equal(notes.length, part.notes.length);
  const moved = [...part.notes].sort((a, b) => a.t - b.t).map((n) => Math.min(...notes.filter((m) => m.p === n.p).map((m) => Math.abs(m.t - n.t))) * ms);
  assert.ok(moved.reduce((a, b) => a + b) / moved.length < 6);
  assert.ok(report.after > 4);
});

test('a dead-on-the-grid part is given feel, and amount 0 changes nothing', () => {
  const { f, part, ms } = open(song('piano', 'arpUp', { human: 0 }));
  const { report } = fixPart(part.notes.map((n) => ({ ...n, t: Math.round(n.t / 120) * 120 })), part.cc, opts(f, ms, 'piano'));
  assert.ok(report.stiff && report.after > 5 && report.after < 13, String(report.after));
  const same = fixPart(part.notes, part.cc, opts(f, ms, 'piano', { amount: 0, pedal: false }));
  assert.deepEqual(same.notes, [...part.notes].sort((a, b) => a.t - b.t || b.d - a.d));
  assert.equal(same.cc, null);
});

test('swing is kept, not straightened', () => {
  const { f, part, ms } = open(song('piano', 'arpUp', { swing: 64 }));
  const { report } = fixPart(sloppy(part.notes, ms, 12, 3), part.cc, opts(f, ms, 'piano'));
  assert.ok(report.grid.id === 'swing' ? Math.abs(report.grid.swing - 0.64) < 0.03 : report.grid.id === '3', JSON.stringify(report.grid));
});

test('a part played without the click is left where it is', () => {
  const r = rng(5); let t = 0;
  const notes = Array.from({ length: 60 }, (_, i) => { t += 170 + Math.round(r() * 260); return { t, d: 100, p: 60 + (i % 12), v: 70 }; });
  const { report, notes: out } = fixPart(notes, [], opts({ ppq: 480, length: t + 500 }, 1.2, 'piano', { pedal: false }));
  assert.ok(report.free);
  assert.deepEqual(out.map((n) => n.t), notes.map((n) => n.t));
});

test('pedal: added, cleared, retimed and never left down', () => {
  const s = song('piano', 'ballad'); const { f, part, ms } = open(s);
  const chords = generate(s).chords.map((c) => c.tick);
  const found = harmonyChanges(part.notes, 480);
  assert.ok(chords.filter((c) => found.some((x) => Math.abs(x - c) < 60)).length >= 7, String(found));
  const run = (cc) => { const r = fixPart(part.notes, cc, opts(f, ms, 'piano')); const m = pedalMoves(r.cc); assert.ok(m.every((x, i) => x.down === (i % 2 === 0) && (!i || x.t > m[i - 1].t))); assert.equal(m.at(-1).down, false); return { r, m }; };
  const caught = (m) => chords.slice(1).filter((c) => m.some((x) => !x.down && x.t >= c - 40 && x.t < c + 90)).length;
  const none = run([]);
  assert.ok(none.r.report.pedal.added >= 7 && caught(none.m) >= 6);
  const mud = run([{ t: 0, cc: 64, v: 127 }]);
  assert.ok(mud.r.report.pedal.muddy >= 6 && mud.r.report.pedal.stuck && caught(mud.m) >= 6);
  const late = run([{ t: 0, cc: 64, v: 127 }, ...chords.slice(1).flatMap((c) => [{ t: c + 150, cc: 64, v: 0 }, { t: c + 240, cc: 64, v: 127 }])]);
  assert.ok(late.r.report.pedal.retimed >= 6, JSON.stringify(late.r.report.pedal));
  assert.ok(caught(late.m) >= 6);
  const fine = run(part.cc);
  assert.ok(fine.r.report.pedal.retimed + fine.r.report.pedal.muddy <= 2, JSON.stringify(fine.r.report.pedal));
  assert.equal(fixPart(part.notes, part.cc, opts(f, ms, 'bass')).cc, null);
});
