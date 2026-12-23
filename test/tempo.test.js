import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart, rng } from '../src/engine.js';
import { gauss } from '../src/feel.js';
import { toMidi } from '../src/midi.js';
import { readMidi } from '../src/read.js';
import { fixPart } from '../src/fix.js';
import { clockOf, hearTempo, tellTempo } from '../src/tempo.js';
import { tempo } from '../src/plugin.js';

const at = (bpm) => [{ t: 0, us: Math.round(6e7 / bpm) }];
// A piano played at one tempo, as a song at another would hear it, starting `late` ms in
function heardIn(songBpm, { bpm, late = 0, bend = () => 1, ...over }) {
  const s = { ...starterSong('lateNight'), bpm, groove: 'straight', swing: 50, mood: 'happy', ...over, parts: [newPart('piano', 1, { style: 'ballad', density: 1 })] };
  s.chords = [...s.chords, ...s.chords];
  const f = readMidi(toMidi(generate(s)));
  const r = rng(3);
  const k = songBpm / bpm;
  const notes = f.parts[0].notes.map((n) => ({ ...n, t: Math.max(0, Math.round((n.t * k + ((gauss(r) * 6 + late) * songBpm * f.ppq) / 60000) + bend(n.t / f.length) * f.ppq)), d: Math.max(1, Math.round(n.d * k)) })).sort((a, b) => a.t - b.t);
  return { ppq: f.ppq, tempos: at(songBpm), meter: [4, 4], notes, length: Math.max(...notes.map((n) => n.t + n.d)) };
}
const octave = (a, b) => [0.5, 1, 2].some((k) => Math.abs((a * k) / b - 1) < 0.002);

test('ticks become ms through every tempo change', () => {
  const clock = clockOf([{ t: 0, us: 500000 }, { t: 960, us: 1000000 }], 480);
  assert.deepEqual([0, 480, 960, 1440].map((t) => Math.round(clock(t))), [0, 500, 1000, 2000]);
});

test('hears the tempo a part was played at, and with it the fix works', () => {
  for (const bpm of [72, 88, 96.5, 118]) {
    const song = heardIn(122.7, { bpm, late: 700 });
    const heard = hearTempo([song], song);
    assert.equal(heard.kind, 'steady');
    assert.ok(octave(heard.bpm, bpm), `${bpm} heard as ${heard.bpm}`);
    const run = (notes, b) => fixPart(notes, [], { inst: 'piano', amount: 80, pedal: false, ppq: song.ppq, length: song.length * 2, msPerTick: () => 60000 / b / song.ppq }).report;
    assert.ok(run(song.notes, 122.7).free);
    // As the steps say: change the tempo, keep the notes where they are in time, and move the first strong beat to a bar
    const clock = clockOf(song.tempos, song.ppq);
    const start = clock(heard.first.t);
    const moved = song.notes.map((n) => ({ ...n, t: Math.round(((clock(n.t) - start) * heard.bpm * song.ppq) / 60000) + song.ppq * 16, d: 100 }));
    assert.ok(!run(moved, heard.bpm).free);
  }
});

test('three in a bar is told from four', () => {
  const song = heardIn(120, { ...starterSong('waltz'), bpm: 100, late: 300 });
  assert.equal(hearTempo([heardIn(120, { bpm: 80 })], song).meter, 4);
  const waltz = hearTempo([song], song);
  assert.notEqual(waltz.meter, 4);
});

test('a tempo that wanders is called that, with its range', () => {
  const song = heardIn(110, { bpm: 84, bend: (x) => Math.sin(x * Math.PI * 3) * 0.6 });
  const heard = hearTempo([song], song);
  assert.equal(heard.kind, 'loose');
  assert.ok(heard.low < heard.bpm && heard.bpm < heard.high);
  assert.match(tellTempo(heard, song).line, /speeds up and slows down/);
});

test('it doesn’t make up a tempo', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const r = rng(seed); let t = 0;
    const notes = Array.from({ length: 20 + seed * 4 }, () => { t += 100 + Math.round(-Math.log(1 - r() * 0.98) * 250); return { t, d: 100, p: 40 + Math.floor(r() * 40), v: 70 }; });
    assert.equal(hearTempo([{ notes }], { ppq: 480, tempos: at(120) }).kind, 'none');
  }
  assert.equal(hearTempo([{ notes: [] }], { ppq: 480, tempos: [] }).kind, 'none');
});

test('the steps name what to change, and only that', () => {
  const heard = { kind: 'steady', bpm: 96, other: 64, meter: 3, first: { t: 480, p: 36 } };
  const far = tellTempo(heard, { ppq: 480, tempos: at(120), meter: [4, 4] });
  assert.equal(far.line, 'It sounds like 96 BPM in 3/4. Your song is at 120 in 4/4.');
  assert.match(far.steps[0], /Timebase to Seconds/);
  assert.match(far.steps[1], /tempo to 96 BPM and the time signature to 3\/4/);
  assert.match(far.steps[2], /a C, will be near bar 1, beat 1\.8/);
  assert.match(far.steps.at(-2), /try 64 BPM/);
  assert.match(far.steps.at(-1), /^Click Clear/);
  // At the right speed already, only the start is off
  const near = tellTempo({ ...heard, bpm: 60, meter: 4, first: { t: 200, p: 36 } }, { ppq: 480, tempos: at(120), meter: [4, 4] });
  assert.match(near.line, /^Your song is at 120 BPM and so is this, but it sits off the beat/);
  assert.equal(near.steps.length, 2);
});

test('the plug-in gets it as text', () => {
  const song = heardIn(122.7, { bpm: 88, late: 700 });
  const k = 960 / song.ppq;
  const said = JSON.parse(tempo(JSON.stringify({ tempos: song.tempos, meter: [4, 4], parts: [{ inst: 'piano', notes: song.notes.map((n) => [n.t * k, n.d * k, n.p, n.v]) }] })));
  assert.match(said.line, /^It sounds like (88|176|44) BPM/);
  assert.ok(said.steps.length >= 3);
});
