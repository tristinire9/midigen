import test from 'node:test';
import assert from 'node:assert/strict';
import { overBass, bassNames, chordsBefore, parseChord, parseProgression, progressionText, detectKey, diatonic, keyName, rebar } from '../src/theory.js';
import { generate, starterSong, newPart, setStyle, barOf, unitOf } from '../src/engine.js';
import { suggest } from '../src/suggest.js';
import { INSTRUMENTS, MOODS, GROOVES, BEATS, STARTERS, PLAYING, stylesFor, styleIn, playingOf } from '../src/presets.js';
import { toMidi } from '../src/midi.js';
import { zip } from '../src/zip.js';

const pcs = (s) => { const c = parseChord(s); return c && c.iv.join(' '); };

test('chord symbols', () => {
  const want = {
    C: '0 4 7', Am: '0 3 7', am: '0 3 7', 'F#m7b5': '0 3 6 10', Bbmaj7: '0 4 7 11', CM7: '0 4 7 11', 'C-7': '0 3 7 10',
    'Cm(maj7)': '0 3 7 11', CmM7: '0 3 7 11', Cdim7: '0 3 6 9', 'Cø': '0 3 6 10', 'C+7': '0 4 8 10', C7sus4: '0 5 7 10', Csus2: '0 2 7',
    C5: '0 7', C6: '0 4 7 9', 'C6/9': '0 4 7 9 14', Cadd9: '0 4 7 14', G7b9: '0 4 7 10 13', 'C7#9b13': '0 4 7 10 15 20',
    'Cmaj7#11': '0 4 7 11 18', C13: '0 4 7 10 14 21', Dm11: '0 3 7 10 14 17', C7alt: '0 4 10 15 20', 'Cmin': '0 3 7', Cmaj: '0 4 7', 'C(no3)': '0 7',
  };
  for (const [s, iv] of Object.entries(want)) assert.equal(pcs(s), iv, s);
  assert.deepEqual([parseChord('D/F#').root, parseChord('D/F#').bass], [2, 6]);
  assert.equal(parseChord('B♭m7').root, 10);
  assert.ok(parseChord('NC').rest);
  for (const s of ['', 'H7', 'Cfoo', 'Am7x', '4']) assert.equal(parseChord(s), null, s);
});

test('written progressions', () => {
  const { chords, bad } = parseProgression('C | Dm7 G7 | % | Zz | Am:3', 4);
  assert.deepEqual(chords.map((c) => [c.n, c.len]), [['C', 4], ['Dm7', 2], ['G7', 2], ['G7', 4], ['Am', 3]]);
  assert.deepEqual(bad, ['Zz']);
  assert.deepEqual(parseProgression('C G Am F', 4).chords.map((c) => c.len), [4, 4, 4, 4]);
  for (const s of ['C | Dm7 G7 | Am:3 | F:1', 'C:6 | F:2']) assert.equal(progressionText(parseProgression(s, 4).chords, 4), s);
});

test('keys', () => {
  const key = (s) => keyName(detectKey(parseProgression(s, 4).chords.map((c) => ({ chord: parseChord(c.n), len: c.len }))));
  assert.equal(key('C | G | Am | F'), 'C major');
  assert.equal(key('Am | F | C | G'), 'A minor');
  assert.equal(key('Dm7 | G7 | Cmaj7 | Cmaj7'), 'C major');
  assert.equal(key('Bb | Gm | Eb | F'), 'Bb major');
  assert.deepEqual(diatonic({ tonic: 7, mode: 'major' }), ['G', 'Am', 'Bm', 'C', 'D', 'Em', 'F#dim']);
});

const check = (song, label) => {
  const r = generate(song);
  for (const p of r.parts) {
    assert.ok(p.notes.length, `${label}: silent`);
    const ends = new Map();
    for (const n of p.notes) {
      for (const k of ['t', 'd', 'p', 'v']) assert.ok(Number.isInteger(n[k]), `${label}: ${k}=${n[k]}`);
      assert.ok(n.t >= 0 && n.d > 0 && n.t + n.d <= r.length, `${label}: time`);
      assert.ok(n.v >= 1 && n.v <= 127 && n.p >= 0 && n.p <= 127, `${label}: range`);
      assert.ok((ends.get(n.p) ?? 0) <= n.t, `${label}: overlap`);
      ends.set(n.p, n.t + n.d);
    }
    let down = false;
    for (const m of p.pedal) { assert.notEqual(m.down, down, `${label}: pedal repeats`); down = m.down; }
    assert.equal(down, false, `${label}: pedal left down`);
  }
  return r;
};

test('every instrument, style, busyness, mood, groove and beat gives valid notes', () => {
  const base = starterSong('lateNight');
  const chords = parseProgression('C | Dm7 G7/B | NC:2 | Am9:3 | F#m7b5:1.5 | E7#9:0.5', 4).chords;
  chords[1].nudge = -0.5; chords[2].nudge = 0.25;
  for (const beat in BEATS) for (const mood in MOODS) for (const inst in INSTRUMENTS) for (const style of stylesFor(inst)) for (const density of [0, 1, 2]) {
    check({ ...base, beat, mood, chords, colour: true, human: 100, parts: [newPart(inst, 1, { style, density, pedal: true })] }, [beat, mood, inst, style, density].join());
  }
  for (const groove in GROOVES) for (const s in STARTERS) check({ ...starterSong(s), groove, human: 100 }, `${s},${groove}`);
});

test('the same seed repeats, a new one differs', () => {
  const s = starterSong('lofi');
  assert.deepEqual(generate(s).parts, generate(s).parts);
  assert.notDeepEqual(generate(s).parts, generate({ ...s, seed: 2 }).parts);
});

test('choices change the music', () => {
  const s = { ...starterSong('lofi'), human: 0 };
  const avg = (r) => { const v = r.parts[0].notes.map((n) => n.v); return v.reduce((a, b) => a + b) / v.length; };
  assert.ok(avg(generate({ ...s, mood: 'epic' })) > avg(generate({ ...s, mood: 'sad' })) + 15);
  const plain = { ...s, groove: 'straight', swing: 50, parts: [newPart('pluck', 1, { style: 'arpUp' })] };
  assert.equal(generate(plain).parts[0].notes[1].t, 240);
  assert.equal(generate({ ...plain, swing: 67 }).parts[0].notes[1].t, 322);
});

test('pedal goes to the chosen controller with the chosen values', () => {
  const s = starterSong('lateNight');
  s.human = 0; s.groove = 'straight'; s.swing = 50;
  s.pedal = { ...s.pedal, cc: 11, on: 0, off: 127, smooth: false };
  const { cc, pedal } = generate(s).parts[0];
  assert.equal(cc.length, 16);
  assert.ok(cc.every((m) => m.cc === 11));
  assert.deepEqual(cc.slice(0, 3).map((m) => m.v), [0, 127, 0]);
  assert.deepEqual(pedal.slice(0, 2), [{ t: 0, down: true }, { t: 1920, down: false }]);
  assert.equal(pedal[2].t, 1920 + Math.round(0.14 * 72 / 60 * 480));
  assert.equal(generate(s).parts[1].cc.length, 0);
});

test('fingers are up before the pedal goes down on the next chord', () => {
  for (const g in GROOVES) {
    const p = generate({ ...starterSong('lateNight'), groove: g, human: 100 }).parts[0];
    for (const m of p.pedal.filter((x) => x.down && x.t)) {
      const lift = p.pedal.filter((x) => !x.down && x.t < m.t).at(-1).t;
      const chord = p.notes.filter((n) => n.t < lift - 100);
      assert.ok(!chord.some((n) => n.t + n.d > m.t), g);
    }
  }
});

test('a smooth pedal travels between the chosen values and passes the middle on time', () => {
  const s = starterSong('lateNight');
  const { cc, pedal } = generate(s).parts[0];
  assert.ok(cc.length > pedal.length * 3);
  assert.ok(cc.every((m, i) => m.v >= 0 && m.v <= 127 && (!i || m.t >= cc[i - 1].t)));
  assert.equal(cc.at(-1).v, 0);
  for (const m of pedal) assert.equal(cc.filter((x) => x.t <= m.t).at(-1).v >= 64, m.down);
});

test('writing the pedal into note lengths sends no controller and holds to the change', () => {
  const s = { ...starterSong('lateNight'), human: 0, groove: 'straight', swing: 50 };
  const p = generate({ ...s, pedal: { ...s.pedal, out: 'notes' } }).parts[0];
  assert.equal(p.cc.length, 0);
  assert.ok(p.notes.some((n) => n.t === 0 && n.t + n.d === 1920));
  assert.ok(!p.notes.some((n) => n.t < 1920 && n.t + n.d > 1920));
});

// Reads a file back without using the writer's code
function read(bytes) {
  const v = new DataView(bytes.buffer);
  const out = { format: v.getUint16(8), tracks: [], ppq: v.getUint16(12) };
  let i = 14;
  while (i < bytes.length) {
    assert.equal(String.fromCharCode(...bytes.slice(i, i + 4)), 'MTrk');
    const end = i + 8 + v.getUint32(i + 4);
    i += 8;
    const ev = []; let t = 0;
    const vl = () => { let n = 0; let b; do { b = bytes[i++]; n = n * 128 + (b & 127); } while (b & 128); return n; };
    while (i < end) {
      t += vl();
      const st = bytes[i++];
      if (st === 0xff) { const type = bytes[i++]; const n = vl(); ev.push({ t, meta: type, data: [...bytes.slice(i, i + n)] }); i += n; } else {
        const n = (st & 0xf0) === 0xc0 ? 1 : 2;
        ev.push({ t, st: st & 0xf0, ch: (st & 15) + 1, data: [...bytes.slice(i, i + n)] }); i += n;
      }
    }
    assert.equal(i, end);
    out.tracks.push(ev);
  }
  assert.equal(out.tracks.length, v.getUint16(10));
  return out;
}

test('MIDI files read back as written', () => {
  for (const id in STARTERS) {
    const r = generate(starterSong(id));
    const f = read(toMidi(r));
    assert.equal(f.format, 1);
    assert.equal(f.tracks.length, r.parts.length + 1);
    r.parts.forEach((p, i) => {
      const ev = f.tracks[i + 1];
      const held = new Set();
      let count = 0;
      for (const e of ev) {
        if (e.st) assert.equal(e.ch, p.channel);
        if (e.st === 0x90) { assert.ok(!held.has(e.data[0])); held.add(e.data[0]); count++; }
        if (e.st === 0x80) assert.ok(held.delete(e.data[0]));
      }
      assert.equal(held.size, 0);
      assert.equal(count, p.notes.length);
      assert.equal(ev.filter((e) => e.st === 0xb0).length, p.cc.length);
      assert.deepEqual([ev.at(-1).meta, ev.at(-1).t], [0x2f, r.length]);
    });
    const one = read(toMidi(r, { onlyPart: r.parts[0].id }));
    assert.equal(one.format, 0);
    assert.equal(one.tracks.length, 1);
    assert.ok(one.tracks[0].some((e) => e.meta === 0x51));
  }
});

test('suggested chords join the progression', () => {
  const names = (r) => r.chords.slice(r.from, r.from + r.count).map((c) => c.n);
  for (const mood in MOODS) for (const id in STARTERS) {
    const song = { ...starterSong(id), mood };
    const bar = barOf(song.beat);
    for (const picked of [[0], [1, 2], [song.chords.length - 1]]) {
      const ideas = Array.from({ length: 4 }, (_, take) => suggest(song, picked, take));
      assert.equal(new Set(ideas.map((r) => names(r).join())).size, 4, `${id} ${picked} each take is another idea`);
      for (const r of ideas) {
        assert.equal(r.from, picked.at(-1) + 1);
        assert.deepEqual([...r.chords.slice(0, r.from), ...r.chords.slice(r.from + r.count)], song.chords, 'every chord that was there still is');
        assert.ok(names(r).every((n) => parseChord(n)), names(r).join());
        assert.equal((r.chords.reduce((n, c) => n + c.len, 0) / bar) % 4, 0, 'whole phrases');
        const all = [...r.chords, r.chords[0]];
        for (let i = r.from; i <= r.from + r.count; i++) assert.ok(all[i].n !== all[i - 1].n, `${names(r)} repeats a chord`);
      }
    }
  }
});

test('suggestions follow the key, the chords near by and the bar', () => {
  const song = (text, over) => ({ ...starterSong('lateNight'), ...over, chords: parseProgression(text, 4).chords });
  const added = (s, picked, take) => { const r = suggest(s, picked, take); return r.chords.slice(r.from, r.from + r.count); };
  const roots = new Set();
  for (let take = 0; take < 8; take++) {
    for (const c of added(song('E | A | B | E'), [0], take)) roots.add(parseChord(c.n).root);
    assert.ok(added(song('C | F | G | C'), [3], take).every((c) => !/maj7|m7|9/.test(c.n)), 'plain chords stay plain');
  }
  assert.ok([4, 9, 11, 1].every((r) => roots.has(r)) && ![0, 5, 7, 10].some((r) => roots.has(r)), 'E major, whatever the mood');
  assert.notDeepEqual(added(song('Dm7 | G7 | Cmaj7 | Am7'), [0], 0), added(song('Dm7 | G7 | Cmaj7 | Am7'), [2], 0), 'the picked chord matters');
  assert.equal(suggest(song('Dm7 G7 | Cmaj7'), [0]).from, 2, 'a bar isn’t split');
  assert.equal(suggest(song('Dm7:3 | G7:3'), [0]).from, 1, 'unless there’s no bar line to wait for');
  for (const odd of ['NC', 'C5', 'C7sus4']) assert.ok(added(song(odd), [0], 0).length > 1, odd);
  assert.ok(added(song('Dm9/C | G13/F'), [0], 0).every((c) => !c.n.includes('/')), 'a bass note isn’t copied to other chords');
  const styled = song('Dm7 | G7');
  styled.chords[0].style = 'lofi';
  assert.ok(added(styled, [0], 0).every((c) => c.style === 'lofi') && added(styled, [1], 0).every((c) => !c.style));
});

test('a chord can have a style of its own', () => {
  const plain = { ...starterSong('bossa'), human: 0, parts: ['guitar', 'bass', 'drums', 'piano', 'strings', 'lead'].map((inst, i) => newPart(inst, i + 1)) };
  const was = generate(plain);
  assert.deepEqual(generate({ ...plain, chords: plain.chords.map((c) => ({ ...c, style: '' })) }).parts, was.parts);
  const [from, to] = [was.chords[2].tick, was.chords[3].end];
  for (const style in STARTERS) {
    const song = { ...plain, chords: plain.chords.map((c, i) => (i === 2 || i === 3 ? { ...c, style } : c)) };
    const r = check(song, style);
    assert.deepEqual(r.chords.map((c) => c.n), was.chords.map((c) => c.n), 'the harmony is the same');
    const rhythm = (x, k, a, b) => [...new Set(x.parts[k].notes.filter((n) => n.t >= a && n.t < b).map((n) => n.t))].join();
    // A style in another time signature keeps the song's own drums
    const inFour = BEATS[STARTERS[style].beat].meter.join() === '4,4';
    if (style !== 'bossa') for (const k of [0, 2, 3]) if (k !== 2 || inFour) assert.notEqual(rhythm(r, k, from, to), rhythm(was, k, from, to), `${style} ${k}`);
    // The kit has no luck of its own to spare: outside the styled bars it hits what it did, fills and ghosts aside
    const kicks = (x) => x.parts[2].notes.filter((n) => n.p === 36 && (n.t < from || n.t >= to)).map((n) => n.t).join();
    assert.equal(kicks(r), kicks(was), style);
    assert.ok(r.parts[0].notes.some((n) => n.t >= to), 'and the rest goes on');
  }
});

test('zip has its signature and entries', () => {
  const z = zip([{ name: 'a.mid', data: Uint8Array.of(1, 2, 3) }]);
  assert.equal(new DataView(z.buffer).getUint32(0, true), 0x04034b50);
  assert.equal(new DataView(z.buffer).getUint32(14, true), 0x55bc801d);
});

test('chords are played by a hand, not a grid', () => {
  const spread = []; const lead = []; const sing = []; const vels = new Set(); let onGrid = 0; let count = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const r = generate({ ...starterSong('lateNight'), mood: 'happy', groove: 'straight', swing: 50, seed, parts: [newPart('piano', 1, { style: 'hold', pedal: false })] });
    const ms = 60000 / r.song.bpm / 480;
    for (const c of r.chords.slice(1)) {
      const g = r.parts[0].notes.filter((n) => Math.abs(n.t - c.tick) * ms < 90).sort((a, b) => a.p - b.p);
      if (g.length < 4) continue;
      const top = g.pop(); const avg = (k) => g.reduce((s, n) => s + n[k], 0) / g.length;
      spread.push((Math.max(top.t, ...g.map((n) => n.t)) - Math.min(top.t, ...g.map((n) => n.t))) * ms);
      lead.push((avg('t') - top.t) * ms); sing.push(top.v - avg('v'));
      for (const n of [...g, top]) { vels.add(n.v); count++; if (n.t === c.tick) onGrid++; }
    }
  }
  const mean = (a) => a.reduce((x, y) => x + y) / a.length;
  assert.ok(mean(spread) > 13 && mean(spread) < 34, `spread ${mean(spread)}`); // the players' middle half
  assert.ok(mean(lead) > 2 && mean(lead) < 17, `lead ${mean(lead)}`);
  assert.ok(mean(sing) > 5 && mean(sing) < 18, `top ${mean(sing)}`);
  assert.ok(vels.size > 25);
  assert.ok(onGrid / count < 0.1);
});

test('the top note keeps the beat, even when the chord is rolled', () => {
  for (const [inst, style] of [['piano', 'hold'], ['piano', 'ballad'], ['piano', 'comp'], ['guitar', 'strum']]) {
    const late = [];
    for (const mood of ['dreamy', 'romantic', 'sad']) for (let seed = 1; seed <= 20; seed++) {
      const r = generate({ ...starterSong('lateNight'), mood, groove: 'straight', swing: 50, seed, parts: [newPart(inst, 1, { style })] });
      for (const c of r.chords.slice(1)) {
        const g = r.parts[0].notes.filter((n) => Math.abs(n.t - c.tick) < 90);
        if (g.length > 2) late.push(((g.reduce((a, b) => (b.p > a.p ? b : a)).t - c.tick) * 60000) / r.song.bpm / 480);
      }
    }
    late.sort((a, b) => a - b);
    assert.ok(late.length > 200 && late[Math.floor(late.length * 0.95)] < 25, `${inst} ${style}: ${late[Math.floor(late.length * 0.95)]} ms`);
  }
});

test('repeated bars are never the same twice, and no human feel means dead on the grid', () => {
  const chords = Array.from({ length: 4 }, () => ({ n: 'Am7', len: 4, nudge: 0 }));
  for (const inst of ['piano', 'bass', 'drums']) {
    const s = { ...starterSong('lofi'), groove: 'straight', swing: 50, chords, parts: [newPart(inst, 1)] };
    const bar = (r, i) => JSON.stringify(r.parts[0].notes.filter((n) => n.t >= i * 1920 && n.t < (i + 1) * 1920).map((n) => [n.t % 1920, n.p, n.v]));
    const r = generate(s);
    assert.notEqual(bar(r, 1), bar(r, 2), inst);
    if (inst === 'bass') assert.ok(generate({ ...s, human: 0 }).parts[0].notes.every((n) => n.t % 120 === 0));
  }
});

test('midigen.html and the plug-in are up to date with src (run npm run build)', async () => {
  const { build, buildPlugin } = await import('../scripts/build.js');
  const { readFile } = await import('node:fs/promises');
  assert.ok((await readFile(new URL('../midigen.html', import.meta.url), 'utf8')) === await build());
  assert.ok((await readFile(new URL('../plugin/src/midigen.js', import.meta.url), 'utf8')) === await buildPlugin());
});

// Where in its bar each note of a part is struck, played with no human feel
const places = (beat, inst, style, density, over = {}) => {
  const bar = barOf(beat);
  const chords = ['C', 'F', 'G', 'C'].map((n) => ({ n, len: bar, nudge: 0 }));
  const r = generate({ ...starterSong('lateNight'), beat, chords, mood: 'happy', groove: 'straight', swing: 50, human: 0, parts: [newPart(inst, 1, { style, density })], ...over });
  return r.parts[0].notes.map((n) => ({ ...n, at: (n.t / 480) % bar }));
};

test('parts keep to the beats of the time signature', () => {
  const on = (beat, inst, style, density, want, over) => {
    const got = [...new Set(places(beat, inst, style, density, over).map((n) => n.at))].sort((a, b) => a - b);
    assert.deepEqual(got, want, `${beat} ${style} ${density}`);
  };
  for (const [style, density, want] of [['hold', 2, [0, 2]], ['pulse', 0, [0, 2]], ['pulse', 1, [0, 1, 2]], ['ballad', 0, [0, 1, 2]], ['stride', 1, [0, 1, 2]], ['arpUp', 0, [0, 1, 2]]]) on('waltz', 'piano', style, density, want);
  for (const [style, density, want] of [['roots', 2, [0, 2]], ['rootFifth', 0, [0, 2]], ['walking', 0, [0, 2]]]) on('waltz', 'bass', style, density, want);
  for (const [style, density, want] of [['hold', 2, [0, 1.5]], ['ballad', 0, [0, 1.5]], ['arpUp', 0, [0, 1.5]], ['stride', 2, [0, 0.5, 1, 1.5, 2, 2.5]]]) on('sixeight', 'piano', style, density, want);
  // The left hand of a ballad waltz plays one and three, never the "and" of two
  const left = places('waltz', 'piano', 'ballad', 1).filter((n) => n.p < 48);
  assert.ok(left.length && left.every((n) => n.at === 0 || n.at === 2));
  // Off-beat beats stay off the beat
  for (const density of [1, 2]) assert.ok(places('house', 'strings', 'comp', density).every((n) => n.at % 1 !== 0));
});

test('no part plays quicker than an eighth in waltz and six-eight unless busy', () => {
  for (const beat of ['waltz', 'sixeight']) for (const inst of ['piano', 'bass']) for (const style of stylesFor(inst)) for (let seed = 1; seed < 6; seed++) {
    if (['strum', 'fancy', 'tinkle', 'build'].includes(style)) continue; // quick on purpose, or strummed
    const r = generate({ ...starterSong('waltz'), beat, mood: 'happy', human: 50, seed, parts: [newPart(inst, 1, { style })] });
    const ms = 60000 / r.song.bpm / 480;
    for (const n of r.parts[0].notes) assert.ok(Math.abs(n.t - Math.round(n.t / 240) * 240) * ms < 60, `${beat} ${style} ${n.t}`);
  }
});

test('chords sharing a bar change on its beats', () => {
  const lens = (s, beat) => parseProgression(s, barOf(beat), unitOf(beat)).chords.map((c) => c.len);
  assert.deepEqual(lens('C G | Am F C', 'waltz'), [2, 1, 1, 1, 1]);
  assert.deepEqual(lens('C G Am | F C', 'pop'), [2, 1, 1, 2, 2]);
  assert.deepEqual(lens('C G | F', 'sixeight'), [1.5, 1.5, 3]);
  for (const beat of ['waltz', 'pop', 'sixeight']) {
    const s = 'C G | Am F C | F | C D E F';
    assert.equal(progressionText(parseProgression(s, barOf(beat), unitOf(beat)).chords, barOf(beat), unitOf(beat)), s);
  }
  const size = (beat) => ({ bar: barOf(beat), unit: unitOf(beat) });
  const { chords } = parseProgression('C G | Am F C | F | F:8 | C', 4);
  chords[1].nudge = 0.25;
  const waltz = rebar(chords, size('pop'), size('waltz'));
  assert.deepEqual(waltz.map((c) => c.len), [2, 1, 1, 1, 1, 3, 6, 3]);
  assert.equal(waltz[1].nudge, 0.25);
  assert.deepEqual(rebar(waltz, size('waltz'), size('sixeight')).slice(0, 2).map((c) => c.len), [1.5, 1.5]);
  assert.deepEqual(rebar(waltz, size('waltz'), size('pop')).map((c) => c.len), [2, 2, 2, 1, 1, 4, 8, 4]);
});

test('human feel stays close to the beat', () => {
  const off = [];
  for (let seed = 1; seed <= 20; seed++) for (const n of places('waltz', 'piano', 'pulse', 1, { human: 50, seed, mood: 'dreamy' })) off.push(Math.abs(n.at - Math.round(n.at)) * 60000 / 72);
  off.sort((a, b) => a - b);
  assert.ok(off[Math.floor(off.length * 0.95)] < 35, `${off[Math.floor(off.length * 0.95)]}`);
});

test('every way of playing keeps each instrument on the grid and in key, in any time signature', () => {
  for (const playing in PLAYING) for (const beat of ['pop', 'waltz', 'sixeight']) for (const inst in INSTRUMENTS) for (let seed = 1; seed < 4; seed++) {
    const style = styleIn(playing, inst);
    if (style === 'strum') continue; // spread across the strings
    assert.ok(stylesFor(inst).includes(style), `${playing} ${inst}`);
    const len = barOf(beat);
    const chords = ['C', 'Am', 'F', 'G'].map((n) => ({ n, len, nudge: 0 }));
    const r = check({ ...starterSong('lateNight'), beat, chords, seed, mood: 'happy', groove: 'straight', swing: 50, human: 0, parts: [newPart(inst, 1, { style })] }, `${playing} ${beat} ${inst}`);
    const bar = len * 480;
    for (const n of r.parts[0].notes) {
      const grace = n.d < 60 * 1.5; // flicks sit just ahead of the beat
      assert.ok(n.t % 120 === 0 || (style === 'tinkle' && grace), `${playing} ${beat} ${inst} at ${n.t}`);
      if (!INSTRUMENTS[inst].drums && !INSTRUMENTS[inst].bass) assert.ok([0, 2, 4, 5, 7, 9, 11].includes(n.p % 12), `${playing} ${inst} pitch ${n.p}`);
    }
    if (!INSTRUMENTS[inst].drums) for (let b = 0; b < 4; b++) assert.ok(r.parts[0].notes.some((n) => n.t === b * bar) || (style === 'tinkle' && INSTRUMENTS[inst].solo) || style === 'melody' || style === 'follow', `${playing} ${beat} ${inst} bar ${b + 1}`);
  }
});

test('tension builds, tinkles are high and soft, and fancy players take turns', () => {
  const song = { ...starterSong('lateNight'), mood: 'happy', groove: 'straight', human: 0, chords: ['C', 'Am', 'F', 'G'].map((n) => ({ n, len: 4, nudge: 0 })) };
  const play = (...parts) => generate({ ...song, parts }).parts.map((p) => p.notes);
  const inBar = (notes, b) => notes.filter((n) => Math.floor(n.t / 1920) === b);
  const mean = (a, k) => a.reduce((s, n) => s + n[k], 0) / a.length;
  for (const inst of ['piano', 'strings', 'guitar', 'bass', 'drums']) {
    const [n] = play(newPart(inst, 1, { style: 'build' }));
    assert.ok(inBar(n, 3).length > inBar(n, 0).length * 1.5, inst);
    assert.ok(mean(inBar(n, 3), 'v') > mean(inBar(n, 0), 'v') + 8, inst);
  }
  const [tinkle] = play(newPart('piano', 1, { style: 'tinkle' }));
  assert.ok(tinkle.some((n) => n.p >= 84));
  assert.ok(mean(tinkle, 'v') < mean(play(newPart('piano', 1, { style: 'pulse' }))[0], 'v'));
  const [a, b] = play(newPart('piano', 1, { style: 'fancy' }), newPart('strings', 2, { style: 'fancy' }));
  assert.ok(inBar(a, 0).length > inBar(b, 0).length && inBar(b, 1).length > inBar(a, 1).length);
});

test('the way of playing is recognised, and quick runs lift the pedal', () => {
  const song = starterSong('lateNight');
  assert.equal(playingOf(song), '');
  for (const playing in PLAYING) {
    song.playing = playing;
    for (const p of song.parts) setStyle(p, styleIn(playing, p.inst));
    assert.equal(playingOf(song), playing);
    assert.equal(song.parts[0].pedal, playing !== 'fancy');
  }
});

test('a chord can have any bass note, typed or picked', () => {
  const named = (t) => parseProgression(t, 4).chords.map((c) => c.n);
  for (const t of ['G/F#', 'G / F#', 'G/ F#', 'G /F#']) assert.deepEqual(named(`C | ${t} | Em`), ['C', 'G/F#', 'Em'], t);
  assert.deepEqual(named('C6/9 | G / / / | D'), ['C6/9', 'G', 'D']);
  assert.equal(overBass('G', 'F#'), 'G/F#');
  assert.equal(overBass('G / B', 'F#'), 'G/F#');
  assert.equal(overBass('C6/9', 'E'), 'C6/9/E');
  assert.equal(overBass('G/F#', ''), 'G');
  for (const mode of ['major', 'minor']) for (let tonic = 0; tonic < 12; tonic++) {
    bassNames({ tonic, mode }).forEach((n, pc) => assert.equal(parseChord(overBass('G', n)).bass, pc));
  }
  const song = starterSong('lateNight');
  song.chords = parseProgression('G | G/F# | Em', 4).chords;
  song.parts = [newPart('bass', 1)];
  const r = generate(song);
  const c = r.chords[1];
  assert.equal(r.parts[0].notes.find((n) => n.t >= c.tick - 60 && n.t < c.end - 60).p % 12, 6);
});

test('finds the chord at the text cursor', () => {
  const text = 'G | G / F# Em7/D | NC';
  for (const [caret, n] of [[0, 0], [1, 1], [4, 1], [5, 2], [10, 2], [11, 2], [12, 3], [16, 3], [21, 4]]) assert.equal(chordsBefore(text, caret), n, `at ${caret}`);
});

test('a chord is never unreadable while its bass note is being typed', () => {
  for (const [before, after] of [['', ''], ['C | ', ' | Am'], ['C ', ' Am'], ['C ', ' Am7 | D']]) {
    for (const typed of ['G', 'G/', 'G/F', 'G/F#']) {
      const text = before + typed + after;
      const { chords, bad } = parseProgression(text, 4);
      assert.deepEqual(bad, [], text);
      assert.equal(chords[before ? 1 : 0].n, typed.replace(/\/$/, ''), text);
      assert.equal(chordsBefore(text, text.length), chords.length);
    }
  }
  assert.deepEqual(parseProgression('G /', 4), { chords: [{ n: 'G', len: 4, nudge: 0 }], bad: [] });
  assert.equal(overBass('G/', 'F#'), 'G/F#');
});
