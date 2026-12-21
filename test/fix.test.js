import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart, rng } from '../src/engine.js';
import { gauss } from '../src/feel.js';
import { toMidi, rewriteMidi } from '../src/midi.js';
import { readMidi, guessInstrument } from '../src/read.js';
import { fixPart, fixBand, harmonyChanges, pedalMoves } from '../src/fix.js';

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
    const again = readMidi(rewriteMidi(f, new Map([[f.parts[0], { notes: f.parts[0].notes, cc: null }]])));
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

const trio = (over = {}) => {
  const s = { ...starterSong('lofi'), bpm: 90, groove: 'straight', swing: 50, beat: 'pop', mood: 'happy', ...over, parts: [newPart('piano', 1, { style: 'comp' }), newPart('bass', 2), newPart('drums', 3)] };
  s.chords = [...s.chords, ...s.chords];
  const f = readMidi(toMidi(generate(s)));
  return { f, ms: 60000 / s.bpm / f.ppq, names: ['piano', 'bass', 'drums'] };
};
// How far apart notes meant to land together are, across parts, in ms
const apart = (parts, ms) => {
  const at = new Map();
  parts.forEach((notes, i) => { for (const n of notes) { const k = Math.round(n.t / 120); if (!at.has(k)) at.set(k, new Map()); const m = at.get(k); m.set(i, Math.min(m.get(i) ?? Infinity, n.t)); } });
  const gaps = [];
  for (const m of at.values()) { const t = [...m.values()]; if (t.length > 1) gaps.push((Math.max(...t) - Math.min(...t)) * ms); }
  return gaps.reduce((a, b) => a + b, 0) / gaps.length;
};

test('a band is tightened together, better than part by part', () => {
  let raw = 0; let alone = 0; let band = 0; let leftBand = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const { f, ms, names } = trio({ seed });
    const bad = f.parts.map((p, i) => sloppy(p.notes, ms, 28, seed * 10 + i));
    const o = opts(f, ms, null);
    const fixed = fixBand(bad.map((notes, i) => ({ notes, cc: [], inst: names[i] })), o);
    assert.ok(fixed.every((r) => !r.report.free));
    raw += apart(bad, ms);
    alone += apart(bad.map((notes, i) => fixPart(notes, [], { ...o, inst: names[i] }).notes), ms);
    band += apart(fixed.map((r) => r.notes), ms);
    leftBand += fixed.reduce((s, r) => s + r.report.after, 0) / 3;
  }
  assert.ok(band < alone * 0.85 && band < raw * 0.5, `raw ${raw / 8}, alone ${alone / 8}, band ${band / 8}`);
  assert.ok(leftBand / 8 > 4, `still human: ${leftBand / 8}`);
});

test('a player who sits behind the band on purpose still does', () => {
  const { f, ms, names } = trio();
  const late = f.parts.map((p, i) => ({ inst: names[i], cc: [], notes: p.notes.map((n) => ({ ...n, t: Math.max(0, n.t + (i === 1 ? Math.round(11 / ms) : 0)) })) }));
  const out = fixBand(late, opts(f, ms, null));
  const lean = (r) => { const o = r.notes.map((n) => (n.t - Math.round(n.t / 120) * 120) * ms).sort((a, b) => a - b); return o[o.length >> 1]; };
  assert.ok(lean(out[1]) - lean(out[2]) > 4, `${lean(out[1])} against ${lean(out[2])}`);
});

test('a band drifting together is left drifting; one player slipping is not', () => {
  const { f, ms, names } = trio({ human: 0 });
  const wave = (t) => Math.round((14 * Math.sin((t / f.length) * Math.PI * 2)) / ms);
  const parts = f.parts.map((p, i) => ({ inst: names[i], cc: [], notes: p.notes.map((n) => ({ ...n, t: Math.max(0, n.t + wave(n.t)) })) }));
  const slip = parts[0].notes.find((n) => n.t > 4000); const when = slip.t;
  for (const n of parts[0].notes) if (Math.abs(n.t - when) < 30) n.t += Math.round(45 / ms);
  const out = fixBand(parts, opts(f, ms, null));
  const drum = out[2].notes.filter((n) => Math.abs(n.t / f.length - 0.25) < 0.04).map((n) => (n.t - Math.round(n.t / 120) * 120) * ms);
  assert.ok(drum.reduce((a, b) => a + b, 0) / drum.length > 6);
  assert.ok(Math.abs(Math.min(...out[0].notes.map((n) => Math.abs(n.t - when)))) * ms < 16);
});

test('with no click, the others close up to the drummer', () => {
  const r = rng(4); let t = 0; const hits = Array.from({ length: 60 }, () => (t += 190 + Math.round(r() * 240)));
  const drums = hits.map((x) => ({ t: x, d: 60, p: 36, v: 100 }));
  const bass = hits.map((x) => ({ t: x + Math.round((r() - 0.5) * 80), d: 100, p: 40, v: 80 }));
  const out = fixBand([{ notes: bass, cc: [], inst: 'bass' }, { notes: drums, cc: [], inst: 'drums' }], opts({ ppq: 480, length: t + 400 }, 1.1, null));
  assert.ok(out[0].report.free);
  assert.deepEqual(out[1].notes.map((n) => n.t), hits);
  const gap = (l) => l.reduce((s, n, i) => s + Math.abs(n.t - hits[i]), 0) / l.length;
  assert.ok(gap(out[0].notes) < gap(bass) * 0.6, `${gap(bass)} to ${gap(out[0].notes)}`);
});

test('the pedal follows the bass when the piano alone would not show the change', () => {
  const held = [0, 1, 2, 3].flatMap((b) => [60, 64, 67].map((p) => ({ t: b * 1920, d: 1800, p, v: 70 })));
  const bass = [36, 33, 29, 36].map((p, b) => ({ t: b * 1920, d: 1800, p, v: 80 }));
  const o = opts({ ppq: 480, length: 7680 }, 1.4, null, { bar: 1920 });
  const run = (...more) => fixBand([{ notes: held, cc: [], inst: 'piano' }, ...more], o)[0].report.pedal.added;
  assert.equal(run(), 1);
  assert.equal(run({ notes: bass, cc: [], inst: 'bass' }), 4);
});
