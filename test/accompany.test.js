import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, starterSong, newPart, rng } from '../src/engine.js';
import { listen, chordText, useChords, placeChords, describeListening } from '../src/listen.js';
import { accompany, linesFor, lineFor, leading, muddy, LINES, MANNERS, FEELINGS, ACCOMPANISTS } from '../src/accompany.js';
import { accompanists, listenTo, addPart, suitTune } from '../src/plugin.js';
import { INSTRUMENTS, STARTERS } from '../src/presets.js';
import { parseChord, mod12, keyName } from '../src/theory.js';

const block = (t, d, ...ps) => ps.map((p) => ({ t, d, p, v: 80 }));
const four = [[48, 60, 64, 67], [45, 60, 64, 69], [41, 60, 65, 69], [43, 59, 62, 67]]; // C Am F G
const opts = (over = {}) => ({ ppq: 960, bar: 3840, length: 15360, meter: [4, 4], ...over });
const hear = (notes, over, cc = []) => listen([{ inst: 'piano', notes, cc }], opts(over));
const want = (inst, over = {}) => ({ inst, mood: 'match', style: 'match', line: 'auto', density: 1, octave: 0, seed: 1, ...over });
const ms = { msPerTick: () => 0.6 };
// A piano part from the app's own sketches, and the chords it was given
const played = (id, style, seed = 1) => {
  const s = { ...starterSong(id), seed, parts: [newPart('piano', 1, { style })] };
  const r = generate(s);
  return { r, notes: r.parts[0].notes, heard: listen([{ inst: 'piano', notes: r.parts[0].notes, cc: r.parts[0].cc }], { ppq: 480, bar: r.bar, length: r.length, meter: r.meter }), ms: { msPerTick: () => 60000 / s.bpm / 480 } };
};
const all = Object.keys(STARTERS).flatMap((id) => ['ballad', 'comp', 'arpUpDown', 'alberti'].map((style) => played(id, style)));

test('hears the chords in a single part, however it’s played', () => {
  let right = 0;
  let n = 0;
  for (const { r, heard } of all) for (const c of r.chords) {
    const mid = (c.tick + c.end) / 2;
    n++;
    right += heard.chords.find((x) => x.t <= mid && x.end > mid)?.root === parseChord(c.n).root;
  }
  assert.ok(right / n > 0.92, `${right} of ${n}`);
});

test('chords can change anywhere, be inverted, and stop', () => {
  assert.equal(chordText(hear(four.flatMap((c, b) => block(b * 3840, 3700, ...c)))), 'C | Am | F | G');
  assert.equal(chordText(hear(four.flatMap((c, b) => block(b * 1920, 1900, ...c)), { length: 7680 })), 'C Am | F G');
  assert.equal(chordText(hear([...block(0, 2800, ...four[0]), ...block(2880, 900, ...four[3]), ...block(3840, 3800, ...four[1])], { length: 7680 })), 'C:3 G:1 | Am');
  assert.equal(chordText(hear([...block(0, 3800, 48, 60, 64, 67), ...block(3840, 3800, 47, 62, 67, 71)], { length: 7680 })), 'C | G/B');
  const late = hear([...block(3840, 3700, ...four[0]), ...block(11520, 3700, ...four[1])]);
  assert.deepEqual([late.first, chordText(late)], [1, 'C | NC | Am']);
  for (const [meter, bar] of [[[3, 4], 2880], [[5, 4], 4800], [[7, 8], 3360], [[6, 8], 2880], [[12, 8], 5760]]) {
    const h = hear(four.flatMap((c, b) => block(b * bar, bar - 60, ...c)), { meter, bar, length: bar * 4 });
    assert.equal(chordText(h), 'C | Am | F | G', meter.join('/'));
    for (const inst of ['bass', 'strings']) for (const line of linesFor(inst)) assert.ok(accompany(h, want(inst, { line, style: 'funk' }), ms).notes.length >= 4, `${meter} ${line}`);
  }
});

test('the pedal joins a broken chord together, and lifting it parts them', () => {
  // One note at a time: only the pedal says they belong together
  const broken = four.flatMap((c, b) => c.map((p, i) => ({ t: b * 3840 + i * 480, d: 200, p, v: 80 })));
  const cc = four.flatMap((_, b) => [{ t: b * 3840 + 5, cc: 64, v: 127 }, { t: b * 3840 + 3800, cc: 64, v: 0 }]);
  const h = hear(broken, {}, cc);
  assert.equal(chordText(h), 'C | Am | F | G');
  assert.ok(h.pedalled > 0.9 && h.clears > 0.9);
  assert.match(describeListening(h).join(' '), /pedal changing with the chords/);
  const stuck = hear(broken, {}, [{ t: 0, cc: 64, v: 127 }]);
  assert.equal(chordText(stuck), 'C | Am | F | G', 'a pedal left down doesn’t smear them');
  assert.match(describeListening(stuck).join(' '), /left down/);
});

test('tells a major key from the minor one with the same notes', () => {
  const key = (...chords) => keyName(hear(chords.flatMap((c, b) => block(b * 3840, 3700, ...c)), { length: chords.length * 3840 }).key);
  assert.equal(key(...four), 'C major');
  assert.equal(key([50, 60, 65, 69], [43, 59, 65, 67], four[0], four[1]), 'C major');
  assert.equal(key([45, 60, 64, 69], [50, 62, 65, 69], [40, 56, 62, 64], [45, 60, 64, 69]), 'A minor');
});

test('every instrument, line, mood and style writes something playable', () => {
  const { heard, r, ms: time } = played('lateNight', 'ballad');
  const check = (w) => {
    const a = accompany(heard, w, time);
    const label = JSON.stringify(w);
    assert.ok(a.notes.length && a.says.length, label);
    const last = new Map();
    for (const n of a.notes) {
      assert.ok(n.t >= 0 && n.d > 0 && Number.isInteger(n.t) && Number.isInteger(n.d) && n.t + n.d <= r.length && n.v > 0 && n.v < 128, label);
      assert.ok(n.p >= INSTRUMENTS[w.inst].lo && n.p <= INSTRUMENTS[w.inst].hi + 5, `${label} plays ${n.p}`);
      assert.ok((last.get(n.p) ?? 0) <= n.t, `${label} strikes a key that’s down`);
      last.set(n.p, n.t + n.d);
    }
    assert.ok(a.cc.every((e, i) => Number.isInteger(e.t) && (!i || e.t >= a.cc[i - 1].t)), label);
    return a;
  };
  for (const inst of ACCOMPANISTS) for (const line of linesFor(inst)) for (const density of [0, 1, 2]) check(want(inst, { line, density }));
  for (const inst of ['bass', 'strings']) for (const mood of Object.keys(FEELINGS)) for (const style of Object.keys(MANNERS)) check(want(inst, { mood, style }));
  assert.deepEqual(accompany(heard, want('strings'), time), accompany(heard, want('strings'), time), 'the same again when asked again');
  assert.notDeepEqual(accompany(heard, want('strings'), time).notes, accompany(heard, want('strings', { seed: 2 }), time).notes);
});

test('the bass carries the harmony, under the track', () => {
  let landed = 0;
  let changes = 0;
  for (const { heard, notes, ms: time } of all) for (const line of ['roots', 'melodic', 'walking', 'lock', 'groove']) {
    const a = accompany(heard, want('bass', { line, style: 'pop' }), time);
    for (const c of heard.chords) { if (c.rest) continue; changes++; landed += a.notes.some((n) => Math.abs(n.t - c.t) < 100 && n.p % 12 === c.bass); }
    // A bass note a touch early can still catch the last 40 ms of the chord before
    const brush = 40 / time.msPerTick();
    for (const n of a.notes) for (const m of notes) if (m.t < n.t + n.d - brush && m.t + m.d > n.t + brush) assert.ok(n.p <= m.p, 'never above the left hand');
    a.notes.forEach((n, i) => assert.ok(!i || a.notes[i - 1].t + a.notes[i - 1].d <= n.t + 25, 'one note at a time'));
  }
  assert.ok(landed / changes > 0.97, `${landed} of ${changes}`);
});

test('a walking line steps into each new chord', () => {
  const h = hear(four.flatMap((c, b) => block(b * 3840, 3700, ...c)));
  for (let seed = 1; seed < 9; seed++) {
    const { notes } = accompany(h, want('bass', { line: 'walking', seed }), ms);
    assert.equal(notes.length, 16);
    for (const i of [4, 8, 12]) assert.ok([1, 2, 5, 7].includes(Math.abs(notes[i].p - notes[i - 1].p)), `${notes[i - 1].p} to ${notes[i].p}`);
    assert.ok(notes.every((n, i) => !i || Math.abs(n.p - notes[i - 1].p) <= 12));
  }
});

test('held chords are led like voices', () => {
  let steps = 0;
  let moved = 0;
  let parallel = 0;
  let third = 0;
  let chords = 0;
  for (const { heard, ms: time } of all) {
    const a = accompany(heard, want('strings', { line: 'held', style: 'classical' }), time);
    let was = null;
    for (const c of heard.chords) {
      if (c.rest) { was = null; continue; }
      const mid = c.t + Math.min(c.end - c.t, heard.bar) / 2;
      const now = [...new Set(a.notes.filter((n) => n.t <= mid && n.t + n.d > mid).map((n) => n.p))].sort((x, y) => x - y);
      now.forEach((p, i) => assert.ok(!i || !muddy(now[i - 1], p), `${now[i - 1]} and ${p} are too close so low`));
      const iii = c.iv.find((v) => v === 3 || v === 4);
      if (iii) { chords++; third += now.some((p) => p % 12 === mod12(c.root + iii)); }
      if (was?.length === now.length) {
        steps++;
        moved += now.reduce((s, p, i) => s + Math.abs(p - was[i]), 0) / now.length;
        parallel += now.some((p, i) => now.some((q, j) => j > i && (p - was[i]) * (q - was[j]) > 0 && (q - p) % 12 === (was[j] - was[i]) % 12 && [0, 7].includes((q - p) % 12)));
      }
      was = now;
    }
  }
  assert.ok(third / chords > 0.95, `third in ${third} of ${chords}`);
  assert.ok(moved / steps < 2, `each voice moves ${(moved / steps).toFixed(2)} semitones`);
  assert.ok(parallel / steps < 0.03, `${parallel} parallels in ${steps}`);
  assert.ok(leading([48, 55, 64], [50, 57, 65], 1, 0, 2) > leading([48, 55, 64], [48, 57, 65], 1, 0, 5), 'parallel fifths cost more');
});

test('a note both chords share is held, and the long ones swell', () => {
  const h = hear(four.flatMap((c, b) => block(b * 3840, 3700, ...c)));
  const a = accompany(h, want('strings', { line: 'held' }), ms);
  assert.ok(a.notes.some((n) => n.d > 5000) && /held on into the next chord/.test(a.says.join()));
  assert.ok(a.cc.filter((e) => e.cc === 11).length > 20);
  const piano = accompany(h, want('piano', { line: 'held' }), ms);
  assert.ok(piano.cc.some((e) => e.cc === 64 && e.v === 127) && piano.cc.filter((e) => e.cc === 64).at(-1).v === 0, 'a piano gets a pedal, and lets it go');
});

test('new parts keep out of the way', () => {
  // How much of the new part sits a semitone, or an octave and one, from something in the track
  const clash = (a, notes) => a.notes.reduce((s, n) => s + notes.reduce((x, m) => x + ([1, 13].includes(Math.abs(n.p - m.p)) ? Math.max(0, Math.min(n.t + n.d, m.t + m.d) - Math.max(n.t, m.t)) : 0), 0), 0) / a.notes.reduce((s, n) => s + n.d, 0);
  for (const line of ['held', 'counter', 'rhythm']) {
    const mean = all.reduce((s, x) => s + clash(accompany(x.heard, want('strings', { line, mood: 'dreamy' }), x.ms), x.notes), 0) / all.length;
    assert.ok(mean < 0.08, `${line}: ${mean.toFixed(3)}`);
  }
  // A countermelody moves while the tune is still
  const tune = [...[0, 1, 2, 3].flatMap((b) => block(b * 3840, 3700, ...four[b].slice(0, 2))), ...[0, 1, 2, 3].flatMap((b) => [0, 480, 960, 1440].map((t, i) => ({ t: b * 3840 + t, d: i === 3 ? 2300 : 460, p: 76 + [0, 1, -1, 0][i], v: 85 })))];
  const { notes } = accompany(hear(tune), want('strings', { line: 'counter' }), ms);
  const at = (from, to) => notes.filter((n) => n.t % 3840 > from && n.t % 3840 < to).length;
  assert.ok(at(1800, 3700) > at(200, 1700), `${at(1800, 3700)} against ${at(200, 1700)}`);
});

test('it plays with the player: their timing, loudness and swing', () => {
  const r = rng(5);
  const slip = Array.from({ length: 16 }, () => Math.round((r() - 0.5) * 120));
  const pulse = four.flatMap((c, b) => [0, 1, 2, 3].flatMap((k) => block(Math.max(0, b * 3840 + k * 960 + slip[b * 4 + k]), 800, ...c)));
  const { notes } = accompany(hear(pulse), want('bass', { line: 'walking' }), ms);
  const off = notes.reduce((s, n, i) => s + Math.abs(n.t - Math.max(0, i * 960 + slip[i])), 0) / 16;
  const grid = slip.reduce((s, x) => s + Math.abs(x), 0) / 16;
  assert.ok(off < grid / 2, `${off.toFixed(0)} ticks from the player, who is ${grid.toFixed(0)} from the click`);

  const loud = (v) => { const a = accompany(hear(pulse.map((n) => ({ ...n, v }))), want('bass'), ms); return a.notes.reduce((s, n) => s + n.v, 0) / a.notes.length; };
  assert.ok(loud(100) > loud(45) + 12);

  const swung = four.flatMap((c, b) => [0, 1, 2, 3].flatMap((k) => [...block(b * 3840 + k * 960, 500, ...c), ...block(b * 3840 + k * 960 + 624, 300, c[3] + 12)]));
  const offs = accompany(hear(swung), want('bass', { line: 'octaves' }), ms).notes.map((n) => (n.t / 960) % 1).filter((x) => x > 0.3 && x < 0.9);
  assert.ok(offs.length > 10 && offs.every((x) => Math.abs(x - 0.65) < 0.05), offs.map((x) => x.toFixed(2)).join(' '));
});

test('follows a player with no beat by what they strike', () => {
  const r = rng(4);
  let t = 0;
  const notes = [...four, ...four, ...four].flatMap((c) => { t += 1700 + Math.floor(r() * 2100); return block(t, 1500, ...c); });
  const h = hear(notes, { length: Math.ceil((t + 1600) / 3840) * 3840 });
  assert.ok(h.free);
  const a = accompany(h, want('bass', { line: 'roots' }), ms);
  assert.ok(a.notes[0].t > notes[0].t - 60, 'and waits for them to start');
  assert.ok(a.notes.filter((n) => notes.some((m) => Math.abs(m.t - n.t) < 60)).length / a.notes.length > 0.75, 'it lands where they do');

  // With more struck inside each chord, there's more for a style to do
  const inside = notes.flatMap((n) => [n, { ...n, t: n.t + 520, d: 400 }, { ...n, t: n.t + 1130, d: 400 }]).sort((x, y) => x.t - y.t);
  const busy = hear(inside, { length: h.length });
  assert.ok(busy.free);
  const strikes = [...new Set(inside.map((n) => n.t))];
  const count = (w) => {
    const { notes: made } = accompany(busy, w, ms);
    assert.ok(made.filter((n) => strikes.some((t) => Math.abs(t - n.t) < 70)).length / made.length > 0.9, `${w.line} ${w.style}`);
    return made.length;
  };
  assert.ok(count(want('bass', { line: 'walking', density: 2 })) > count(want('bass', { line: 'roots', density: 0 })) * 1.5);
  assert.ok(count(want('strings', { style: 'rock' })) > count(want('strings')) * 1.5);
});

test('chords can be laid out, and each have a style', () => {
  const h = hear(four.flatMap((c, b) => block(b * 3840, 3700, ...c)));
  const lay = (...l) => l.map(([n, from, to, style]) => ({ n, from, to, style }));
  const g = placeChords(h, lay(['C', 0, 2000], ['Q7', 2000, 3840], ['Am', 3840, 7680, 'jazz']));
  assert.deepEqual(g.chords.map((c) => [c.n, c.t, c.end, !!c.rest]), [['C', 0, 2000, false], ['Q7', 2000, 3840, true], ['Am', 3840, 7680, false], ['F', 7680, 11520, false], ['G', 11520, 15360, false]], 'music past the last keeps its own');
  const plain = accompany(h, want('bass', { line: 'roots' }), ms);
  const mixed = accompany(placeChords(h, lay(['C', 0, 3840], ['Am', 3840, 7680, 'jazz'], ['F', 7680, 11520], ['G', 11520, 15360])), want('bass', { line: 'roots' }), ms);
  const per = (a) => [0, 1, 2, 3].map((b) => a.notes.filter((n) => Math.floor((n.t + 200) / 3840) === b).length);
  assert.deepEqual([per(plain), per(mixed)], [[1, 1, 1, 1], [1, 4, 1, 1]], 'only that chord walks');
  assert.match(mixed.says.join(' '), /1 chord has a style of its own/);
  for (const inst of ACCOMPANISTS) for (const style of Object.keys(MANNERS)) assert.ok(accompany(placeChords(h, lay(['C', 0, 3840], ['Am', 3840, 9000, style])), want(inst), ms).notes.length);
});

test('chords can be put right', () => {
  const h = hear(four.flatMap((c, b) => block(b * 3840, 3700, ...c)));
  const g = useChords(h, 'C | Am | Dm7 | G7sus4');
  assert.equal(chordText(g), 'C | Am | Dm7 | G7sus4');
  assert.equal(accompany(g, want('bass', { line: 'roots' }), ms).notes[2].p % 12, 2);
  assert.throws(() => useChords(h, 'C | H7'), /H7/);
  assert.equal(chordText(useChords(h, chordText(h))), chordText(h));
  assert.throws(() => listen([{ inst: 'drums', notes: block(0, 100, 36), cc: [] }], opts()), /drums/);
});

test('answers the plug-in', () => {
  const a = JSON.parse(accompanists());
  assert.ok(a.instruments.every((i) => i.lines[0].id === 'auto' && i.lines.every((l) => l.name === LINES[l.id])));
  assert.equal(lineFor(want('bass', { style: 'jazz' })), 'walking');
  assert.equal(lineFor(want('strings', { line: 'walking' })), 'held', 'a line it can’t play falls back');
  const flat = (n) => [n.t, n.d, n.p, n.v];
  const ask = { parts: [{ inst: 'piano', notes: four.flatMap((c, b) => block(b * 3840, 3700, ...c)).map(flat), cc: [] }], bar: 3840, meter: [4, 4], length: 15360, pedalIn: 64, chords: '' };
  assert.deepEqual([JSON.parse(listenTo(JSON.stringify(ask))).text, JSON.parse(listenTo(JSON.stringify({ ...ask, chords: 'H9' }))).wrong.includes('H9')], ['C | Am | F | G', true]);
  const own = [{ n: 'C', from: 0, to: 3840, style: '' }, { n: 'Dm7/G', from: 3840, to: 15360, style: 'jazz' }];
  const laid = JSON.parse(listenTo(JSON.stringify({ ...ask, own })));
  assert.deepEqual(laid.chords, own.map((c) => ({ ...c, ok: true })));
  assert.deepEqual([laid.palette.slice(0, 7), laid.basses.length, laid.strikes, laid.length], [['C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bdim'], 12, [], 15360]);
  assert.equal(JSON.parse(listenTo(JSON.stringify(ask))).text, 'C | Am | F | G', 'and what it heard is still there');
  const more = { ...ask, tempos: [{ t: 0, us: 600000 }, { t: 7680, us: 500000 }], fadeCc: 1, pedalOut: 66, others: [], bass: false };
  const s = JSON.parse(addPart(JSON.stringify({ ...more, want: want('strings') })));
  assert.ok(s.cc.length && s.cc.every((e) => e[1] === 1));
  assert.ok(JSON.parse(addPart(JSON.stringify({ ...more, want: want('piano'), others: [s.notes] }))).cc.every((e) => e[1] === 66));
});

test('a long song is quick', () => {
  const notes = Array.from({ length: 150 }, (_, b) => four[b % 4].flatMap((p, i) => [0, 1, 2, 3].map((k) => ({ t: b * 3840 + k * 960 + i * 5, d: 900, p, v: 80 })))).flat();
  const from = performance.now();
  const h = hear(notes, { length: 150 * 3840 });
  for (const w of [want('bass', { line: 'walking' }), want('strings', { line: 'held', mood: 'dreamy' }), want('strings', { line: 'counter' })]) accompany(h, w, ms);
  assert.ok(performance.now() - from < 4000);
});

test('a vocal on its own is given chords that suit it, and parts that keep out of its way', () => {
  // Bars 2 to 9, a little late, with a G sharp the key hasn't got
  const tune = [64, 69, 65, 67, 68, 60, 65, 64].map((p, i) => [(i + 1) * 3840 + 37 * (i % 3), 3300, p, 90]);
  const ask = { parts: [], tune, bar: 3840, meter: [4, 4], length: 9 * 3840, pedalIn: 64, chords: '', own: [] };
  const r = JSON.parse(listenTo(JSON.stringify(ask)));
  assert.deepEqual([r.chords[0].n, r.chords[0].to, r.chords.at(-1).to, r.strikes], ['NC', 3840, 9 * 3840, []]);
  assert.ok(r.chords.every((c) => c.ok && !c.rubs), r.text);
  assert.ok(new Set(r.chords.map((c) => c.n)).size > 3, r.text);
  // One put in by hand that rubs is marked, and it alone is mended
  const own = r.chords.map(({ n, from, to }) => ({ n, from, to, style: '' }));
  own[2].n = 'Ab';
  assert.deepEqual(JSON.parse(listenTo(JSON.stringify({ ...ask, own }))).chords.map((c) => c.rubs), own.map((_, i) => i === 2));
  const fit = (take, picked = []) => JSON.parse(suitTune(JSON.stringify({ chords: own, tune, picked, take }))).chords;
  const differ = (a) => a.flatMap((c, i) => (c.n === own[i].n ? [] : [i]));
  assert.deepEqual(differ(fit(0)), [2]);
  for (const take of [1, 2, 3]) {
    const now = fit(take);
    assert.ok(differ(now).length > 2 && now.every((c, i) => c.from === own[i].from && c.to === own[i].to));
    assert.ok(JSON.parse(listenTo(JSON.stringify({ ...ask, own: now }))).chords.every((c) => !c.rubs));
    assert.ok(differ(fit(take, [2, 3])).every((i) => i === 2 || i === 3));
  }
  for (const inst of ['bass', 'strings', 'piano']) {
    const want = { inst, mood: 'match', style: 'match', line: 'auto', density: 1, octave: 0, seed: 1 };
    const p = JSON.parse(addPart(JSON.stringify({ ...ask, want, tempos: [{ t: 0, us: 600000 }], fadeCc: 11, pedalOut: 64, others: [], bass: false })));
    assert.ok(p.notes.length > 6 && p.notes.every((n) => n[0] > 3600));
    if (inst === 'bass') continue;
    const long = p.notes.filter(([t, d, q]) => tune.some((s) => [1, 11].includes((((q - s[2]) % 12) + 12) % 12) && Math.min(t + d, s[0] + s[1]) - Math.max(t, s[0]) > 960));
    assert.ok(long.length <= p.notes.length * 0.1, `${inst}: ${long.length} of ${p.notes.length} rub`);
  }
});
