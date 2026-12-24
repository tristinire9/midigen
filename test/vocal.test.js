import test from 'node:test';
import assert from 'node:assert/strict';
import { notesFromVoice, topLine, sungIn, roughness, ROUGH } from '../src/vocal.js';
import { createHear, createFitVocal, createPlay, createStart, createSave } from '../src/create.js';
import { generate, starterSong, newPart, rng } from '../src/engine.js';
import { INSTRUMENTS, STARTERS } from '../src/presets.js';
import { parseChord, mod12 } from '../src/theory.js';

/** A singer's pitch track at 120 BPM: 19.2 ticks to a 10 ms frame. notes: [frame, frames, pitch] */
function sing(notes, { flat = 0, vibrato = 0.6, scoop = 1.5, seed = 1 } = {}) {
  const r = rng(seed);
  const out = [];
  for (const [from, long, p] of notes) for (let i = 0; i < long; i++) {
    const shake = i > 25 ? vibrato * Math.sin((i / 100) * 2 * Math.PI * 5.5) : 0;
    const up = -scoop * Math.max(0, 1 - i / Math.min(6, long / 4)); // quicker into quick notes
    out.push([from + i, (from + i) * 19.2, p + flat + shake + up + (r() - 0.5) * 0.2, 0.9, -20 + (r() - 0.5) * 4]);
  }
  return out;
}
const brief = (list) => list.map((n) => n.p);

test('a voice becomes the notes it sang, through scoops, vibrato and poor tuning', () => {
  const line = [[0, 45, 64], [50, 20, 65], [72, 90, 67], [185, 12, 67], [197, 12, 65], [209, 60, 64], [300, 80, 60]];
  for (const how of [{}, { flat: -0.35 }, { flat: 0.3 }, { vibrato: 0.8 }, { scoop: 3 }]) {
    const got = notesFromVoice(sing(line, how));
    assert.deepEqual(brief(got), brief(line.map(([, , p]) => ({ p }))), JSON.stringify(how));
    got.forEach((n, i) => {
      assert.ok(Math.abs(n.t / 19.2 - line[i][0]) < 7, `starts on time: ${n.t / 19.2} for ${line[i][0]}`);
      assert.ok(i === 0 || got[i - 1].t + got[i - 1].d <= n.t, 'one at a time');
    });
  }
});

test('a consonant doesn’t split a held note, and a rest does', () => {
  assert.deepEqual(brief(notesFromVoice(sing([[0, 50, 62], [56, 50, 62], [140, 50, 62]], { scoop: 0 }))), [62, 62]);
});

test('a quick turn is heard, and wide vibrato isn’t one', () => {
  assert.deepEqual(brief(notesFromVoice(sing([[0, 60, 64], [60, 13, 65], [73, 60, 64]], { scoop: 0 }))), [64, 65, 64]);
  for (const vibrato of [0.8, 1.1]) assert.deepEqual(brief(notesFromVoice(sing([[0, 200, 66]], { vibrato }))), [66], `${vibrato}`);
});

test('breath, noise and octave slips aren’t notes', () => {
  assert.deepEqual(notesFromVoice([]), []);
  const r = rng(4);
  const hiss = Array.from({ length: 300 }, (_, i) => [i, i * 19.2, 40 + r() * 40, 0.3, -30]);
  assert.deepEqual(notesFromVoice(hiss), []);
  const track = sing([[0, 100, 62]]);
  for (let i = 40; i < 46; i++) track[i][2] += 12;
  const faint = Array.from({ length: 50 }, (_, i) => [200 + i, (200 + i) * 19.2, 55, 0.9, -70]);
  assert.deepEqual(brief(notesFromVoice([...track, ...faint])), [62], 'spill from the headphones is left out');
});

test('a melody that comes as MIDI is its top line', () => {
  const n = (t, d, p) => ({ t, d, p, v: 80 });
  assert.deepEqual(topLine([n(0, 100, 60), n(0, 100, 67), n(50, 100, 72), n(120, 40, 64)]).map((x) => [x.t, x.d, x.p]), [[0, 50, 67], [50, 100, 72]]);
  const r = JSON.parse(createHear(JSON.stringify({ notes: [[0, 960, 67, 80]] })));
  assert.deepEqual(r, { notes: [[0, 960, 67, 80]], says: 'Heard 1 note, from G4 to G4.' });
});

// One long note to a bar, at 960 ticks to a beat
const bars = (pitches) => pitches.map((p, i) => [i * 3840, 3600, p, 90]);
const start = (names, id = 'lateNight') => ({ ...JSON.parse(createStart(id)), chords: names.map((n) => ({ n, len: 4, nudge: 0 })) });
const fit = (sketch, vocal, more = {}) => JSON.parse(createFitVocal(JSON.stringify({ sketch, vocal, repeat: 1, picked: [], take: 0, ...more })));
const rough = (n, p) => roughness(parseChord(n), [{ p, w: 1 }]);

test('chords that rub against the vocal are changed, and the rest are left alone', () => {
  // F over C and C over G rub; E over Am and D over G don't
  const s = start(['C', 'Am', 'G', 'G']);
  s.chords[0].style = 'lofi';
  s.chords[2].nudge = -0.25;
  const vocal = bars([65, 64, 60, 62]);
  const r = fit(s, vocal);
  assert.equal(r.chords[1].n, 'Am');
  assert.equal(r.chords[3].n, 'G');
  for (const i of [0, 2]) {
    assert.ok(rough(s.chords[i].n, vocal[i][2]) > ROUGH);
    assert.ok(rough(r.chords[i].n, vocal[i][2]) <= ROUGH, r.chords[i].n);
  }
  assert.deepEqual(r.chords.map(({ n, ...rest }) => rest), s.chords.map(({ n, ...rest }) => rest), 'lengths, timing and styles stay');
  assert.match(r.says, /Changed 2 chords/);
  assert.match(fit(r, vocal).says ?? '', /./);
  assert.match(fit({ ...s, chords: r.chords }, vocal).says, /already go/);
});

test('a sung note from outside the key gets a chord from outside it', () => {
  const s = start(['C', 'Am', 'F', 'G']);
  const vocal = bars([64, 68, 69, 67]);
  for (const take of [0, 1, 2]) {
    const { chords } = fit(s, vocal, { take });
    assert.ok(rough(chords[1].n, 68) <= ROUGH, chords[1].n);
  }
  assert.equal(fit(s, vocal).chords.filter((c, i) => c.n !== s.chords[i].n).length, 1);
});

test('shuffling gives new ideas that all go with the vocal, and only where asked', () => {
  const s = start(['C', 'Am', 'F', 'G', 'C', 'Em', 'F', 'G']);
  const vocal = bars([64, 60, 69, 67, 67, 71, 65, 62]);
  const ideas = new Set();
  for (let take = 1; take <= 8; take++) {
    const r = fit(s, vocal, { take });
    ideas.add(r.chords.map((c) => c.n).join());
    r.chords.forEach((c, i) => assert.ok(rough(c.n, vocal[i][2]) <= ROUGH, `${c.n} under ${vocal[i][2]}`));
  }
  assert.ok(ideas.size >= 6, `${ideas.size} ideas`);
  const r = fit(s, vocal, { take: 3, picked: [2, 3] });
  r.chords.forEach((c, i) => { if (i !== 2 && i !== 3) assert.equal(c.n, s.chords[i].n); });
});

test('every time round is listened to', () => {
  const s = start(['C', 'G']);
  // Fine the first time, an F over C the second
  const vocal = bars([64, 62, 65, 62]);
  assert.equal(fit(s, vocal).chords[0].n, 'C');
  assert.notEqual(fit(s, vocal, { repeat: 2 }).chords[0].n, 'C');
  const made = (repeat) => JSON.parse(createPlay(JSON.stringify({ sketch: s, bpm: 90, repeat, vocal }))).chords.map((c) => c.rubs);
  assert.deepEqual([made(1), made(2)], [[false, false], [true, false]]);
});

const clashes = (notes, vocal, ppq = 480) => notes.reduce((x, n) => x + vocal.reduce((y, s) => {
  const over = Math.min(n.t + n.d, s.t + s.d) - Math.max(n.t, s.t);
  return y + (over > ppq / 4 && [1, 11].includes(mod12(n.p - s.p)) ? over : 0);
}, 0), 0);

test('parts keep off the notes being sung, and stay under them', () => {
  for (const id in STARTERS) {
    const song = starterSong(id);
    const plain = generate(song);
    // A tune made of each chord's own notes and the odd neighbour, resting in every other bar
    const vocal = [];
    for (const [i, c] of plain.chords.entries()) if (i % 2 === 0) for (let k = 0; k < 2; k++) {
      const t = Math.round(c.tick + ((c.end - c.tick) * k) / 2);
      vocal.push({ t, d: Math.round((c.end - c.tick) / 2) - 40, p: 60 + mod12(c.chord.root + [4, 11][k]) });
    }
    const r = generate({ ...song, vocal });
    r.parts.forEach((p, i) => {
      const was = plain.parts[i];
      assert.ok(p.notes.length, `${id}: ${p.name} still plays`);
      if (p.drums || INSTRUMENTS[p.inst].bass) return assert.deepEqual(p.notes, was.notes, `${id}: ${p.name} is left alone`);
      const [a, b] = [was, p].map((x) => clashes(x.notes.filter((n) => n.p >= INSTRUMENTS[p.inst].lo), vocal)); // over the left hand
      assert.ok(b <= a * 0.5, `${id}: ${p.name} rubbed for ${a} ticks, now ${b}`);
      const sung = (n) => vocal.some((s) => n.t < s.t + s.d && n.t + n.d > s.t);
      const under = (l) => { const v = l.filter(sung).map((n) => n.v); return v.reduce((x, y) => x + y, 0) / Math.max(1, v.length); };
      if (p.notes.some(sung)) assert.ok(under(p.notes) < under(was.notes), `${id}: ${p.name} is softer under the voice`);
      for (const n of p.notes) assert.ok(n.p >= 0 && n.p < 128 && n.d >= 12 && n.t + n.d <= r.length);
    });
  }
});

test('a tune waits for the gaps', () => {
  const song = { ...starterSong('lateNight'), parts: [newPart('lead', 1, { style: 'melody', density: 2 })] };
  const vocal = [{ t: 0, d: 480 * 15, p: 67 }];
  const count = (r, from, to) => r.parts[0].notes.filter((n) => n.t >= from && n.t < to).length;
  const [was, is] = [generate(song), generate({ ...song, vocal })];
  assert.ok(count(is, 0, 480 * 15) < count(was, 0, 480 * 15) * 0.8);
  assert.equal(count(is, 480 * 16, is.length), count(was, 480 * 16, was.length));
});

test('room is only left when asked for, in what plays and what’s saved', () => {
  const s = start(['C', 'Am', 'F', 'G']);
  const ask = (more) => JSON.stringify({ sketch: s, bpm: 90, repeat: 1, ...more });
  const vocal = bars([64, 60, 65, 62]);
  const notes = (more) => JSON.stringify(JSON.parse(createPlay(ask(more))).parts);
  assert.equal(notes({ vocal, room: false }), notes({}));
  assert.notEqual(notes({ vocal, room: true }), notes({}));
  assert.equal(createSave(ask({ vocal, room: false })), createSave(ask({})));
  assert.notEqual(createSave(ask({ vocal, room: true })), createSave(ask({})));
});

test('quick passing notes hardly count', () => {
  const [c] = [parseChord('C')];
  const vocal = [{ t: 0, d: 900, p: 64 }, { t: 960, d: 100, p: 65 }, { t: 1080, d: 800, p: 67 }];
  assert.ok(roughness(c, sungIn(vocal, 0, 1920, 480)) < ROUGH);
});
