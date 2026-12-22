import test from 'node:test';
import assert from 'node:assert/strict';
import { fitChords, fitBeat, fitSketch } from '../src/fit.js';
import { createStart, createPlay } from '../src/create.js';
import { fix } from '../src/plugin.js';
import { STARTERS, BEATS } from '../src/presets.js';
import { parseChord } from '../src/theory.js';

const start = (id) => JSON.parse(createStart(id));
const made = (s) => JSON.parse(createPlay(JSON.stringify({ sketch: s, bpm: 100, repeat: 1 })));
const block = (t, d, ...ps) => ps.map((p) => [t, d, p, 80]);

test('reads back the chords its own players were given', () => {
  let right = 0;
  let all = 0;
  for (const id of Object.keys(STARTERS)) {
    const s = start(id);
    const r = made(s);
    const parts = r.parts.map((p, i) => ({ inst: s.parts[i].inst, notes: p.notes }));
    const f = fitChords({ parts, bar: 3840 * BEATS[s.beat].meter[0] / BEATS[s.beat].meter[1] });
    assert.equal(f.chords.reduce((n, c) => n + c.len, 0), s.chords.reduce((n, c) => n + c.len, 0), id);
    f.chords.forEach((c, i) => { all++; right += parseChord(c.n).root === parseChord(s.chords[i]?.n ?? 'C').root; });
  }
  assert.ok(right / all > 0.9, `${right} of ${all} roots`);
});

test('names simple chords, two to a bar, and silence', () => {
  const notes = [...block(3840, 3800, 60, 64, 67), ...block(7680, 1900, 57, 60, 64), ...block(9600, 1900, 53, 57, 60), ...block(15360, 3800, 55, 59, 62, 65)];
  const f = fitChords({ parts: [{ inst: 'piano', notes }], bar: 3840 });
  assert.deepEqual(f.chords.map((c) => [c.n, c.len]), [['C', 4], ['Am', 2], ['F', 2], ['NC', 4], ['G7', 4]]);
  assert.deepEqual([f.bar, f.bars, f.more], [2, 4, false]);
  // Notes a touch early still belong to their bar
  const early = notes.map(([t, ...r]) => [t - 40, ...r]);
  assert.deepEqual(fitChords({ parts: [{ inst: 'piano', notes: early }], bar: 3840 }).chords.map((c) => c.n), f.chords.map((c) => c.n));
  const long = Array.from({ length: 90 }, (_, i) => block(i * 3840, 3800, 60, 64, 67)).flat();
  assert.ok(fitChords({ parts: [{ inst: 'piano', notes: long }], bar: 3840 }).more);
  assert.throws(() => fitChords({ parts: [{ inst: 'drums', notes: block(0, 100, 36) }], bar: 3840 }), /no notes/);
});

test('new parts keep off the channels in use, and take the song’s meter', () => {
  const ask = { sketch: start('lofi'), bar: 3840, meter: [4, 4], parts: [{ inst: 'piano', channel: 1, notes: block(0, 3800, 60, 64, 67) }, { inst: 'drums', channel: 10, notes: block(0, 100, 36) }] };
  const r = JSON.parse(fitSketch(JSON.stringify(ask)));
  assert.deepEqual(r.tune.parts.map((p) => p.channel), [2, 3, 4]);
  assert.equal(r.bar, 1);
  assert.match(r.says, /1 bar\./);
  assert.ok(made(r.tune).parts.every((p) => p.notes.length));
  assert.deepEqual([fitBeat('funk', [4, 4]), fitBeat('funk', [3, 4]), fitBeat('waltz', [4, 4]), fitBeat('funk', [6, 8]), fitBeat('funk', [7, 8])], ['funk', 'waltz', 'pop', 'sixeight', 'funk']);
});

test('a new part with no notes yet doesn’t upset the repair', () => {
  const part = { channel: 1, name: '', pedal: true, fades: 1, early: 0, cc: [] };
  const ask = { length: 7680, bar: 3840, tempos: [{ t: 0, us: 500000 }], amount: 80, grid: 'auto', pedalIn: 64, pedalOut: 64, fadeCc: 11 };
  for (const parts of [[{ ...part, inst: 'strings', notes: [] }], [{ ...part, inst: 'piano', notes: [] }, { ...part, channel: 2, inst: 'bass', notes: block(0, 900, 40) }], [{ ...part, inst: 'drums', notes: [] }]]) {
    const r = JSON.parse(fix(JSON.stringify({ ...ask, parts })));
    assert.equal(r[0].notes.length, 0);
  }
});
