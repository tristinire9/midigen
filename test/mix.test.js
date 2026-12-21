import test from 'node:test';
import assert from 'node:assert/strict';
import { mixPointers, guessRole, centre, hz, ROLES } from '../src/mix.js';
import { masterSteps, against, TARGET, GOALS } from '../src/master.js';

// Bands that follow the average record, with some regions raised or lowered
const shape = (...moves) => {
  const b = TARGET.map((t, i) => t + moves.reduce((s, [lo, hi, by]) => s + (centre(i) >= lo * 0.95 && centre(i) <= hi * 1.05 ? by : 0), 0));
  const all = 10 * Math.log10(b.reduce((s, x) => s + 10 ** (x / 10), 0));
  return b.map((x) => x - all);
};
const report = (more = {}) => ({ seconds: 180, active: 150, lufs: -20, loudest: -17, range: 5, peak: -8, true_peak: -7.8, rms: -20, crest: 12, spike: 2, clips: 0, correlation: 0.8, lean: 0, low_side: 0.01, bands: shape([20, 100, -40]), ...more });
let id = 0;
const track = (name, r = {}, more = {}) => ({ id: ++id, name, role: '', chosen: true, kind: 'track', muted: false, fader: 0, pan: 0.5, report: report(r), ...more });
const ask = (tracks, clashes = []) => JSON.parse(mixPointers(JSON.stringify({ tracks, clashes })));
const said = (t, area) => t.points.filter((p) => p.area === area).map((p) => `${p.text} ${p.how}`).join(' ');

test('track names say what the track is', () => {
  for (const [name, role] of Object.entries({
    'Lead Vox': 'lead', Vocals: 'lead', 'BGV 2': 'backing', 'Backing Vocals L': 'backing', 'Vocal Harmony': 'backing', Kick_01: 'kick', 'Bass Drum': 'kick', 'Snare Top': 'snare', HiHat: 'cymbals', 'OH L': 'cymbals',
    'Drum Bus': 'drums', Bass: 'bass', 'Synth Bass': 'bass', 'Bass Guitar': 'bass', '808': 'bass', 'Gtr L': 'guitar', 'Acoustic Guitar': 'acoustic', 'AcGtr 1': 'acoustic', Piano: 'keys', Strings: 'strings', 'Warm Pad': 'pad', 'Synth Lead': 'synth', 'Track 7': 'other',
  })) assert.equal(guessRole(name, report()), role, name);
  assert.equal(guessRole('Track 1', report({ bands: shape([200, 20000, -40]), crest: 7 })), 'bass');
  assert.equal(guessRole('Track 1', report({ bands: shape([200, 20000, -40]), crest: 16 })), 'kick');
  assert.ok(Object.keys(ROLES).every((r) => guessRole(ROLES[r].name, null)));
});

test('a track with nothing wrong gets no pointers', () => {
  for (const name of ['Vocals', 'Guitar', 'Piano', 'Snare', 'Synth']) {
    const { tracks: [t] } = ask([track(name)]);
    assert.deepEqual(t.points, [], name);
  }
});

test('each problem is named, with something to do about it', () => {
  const one = (name, r, more) => ask([track(name, r, more)]).tracks[0];
  assert.match(said(one('Vocals', { bands: shape([20, 60, 12]) }), 'EQ'), /rumble under 80 Hz.*low cut/);
  assert.match(said(one('Guitar', { bands: shape([20, 100, -40], [200, 400, 12]) }), 'EQ'), /muddy.*Cut 2 to 4 dB/);
  assert.match(said(one('Vocals', { bands: shape([20, 100, -40], [5000, 10000, 9]) }), 'EQ'), /S sounds.*de-esser near \d/);
  assert.match(said(one('Vocals', { range: 13 }), 'Compression'), /13 LU.*3:1/);
  assert.match(said(one('Bass', { range: 9 }), 'Compression'), /4:1/);
  assert.match(said(one('Snare', { crest: 5 }), 'Compression'), /punch.*attack/);
  assert.match(said(one('Piano', { clips: 40, peak: 0.6 }), 'Peaks'), /\+0.6 dB/);
  assert.match(said(one('Synth', { correlation: -0.7 }), 'Stereo'), /mono/);
  assert.match(said(one('Bass', {}, { pan: 0.2 }), 'Stereo'), /panned left/);
  assert.equal(one('Piano', { clips: 40, peak: 0.6, range: 14 }).points[0].area, 'Peaks', 'the worst comes first');
});

test('levels are judged against finished mixes, after the faders, and only with enough of the song', () => {
  const band = (vocal) => [track('Vocals', {}, { fader: vocal }), track('Drums', { lufs: -21 }), track('Bass', { lufs: -23 }), track('Guitar', { lufs: -20.5 })];
  const fine = ask(band(1));
  assert.equal(said(fine.tracks[0], 'Level'), '');
  assert.equal(fine.balance.length, 4);
  assert.match(said(ask(band(-9)).tracks[0], 'Level'), /below the whole mix.*up about 4 dB.*every word/);
  assert.match(said(ask(band(9)).tracks[0], 'Level'), /down about/);
  const two = ask([track('Vocals', {}, { fader: -20 }), track('Guitar')]);
  assert.equal(said(two.tracks[0], 'Level'), '');
  assert.match(two.note, /three kinds/);
  // A bus holds tracks that are already counted, and a muted one isn't in the mix
  const more = ask([...band(1), track('Drum Bus', { lufs: -5 }, { kind: 'bus' }), track('Loud Synth', { lufs: -5 }, { muted: true })]);
  assert.deepEqual(more.balance, fine.balance);
  assert.match(ask([...band(1), track('Pad', {}, { fader: null })]).note, /faders can’t be read/);
});

test('when two tracks compete, the less important one makes room', () => {
  const t = [track('Vocals'), track('Guitar'), track('Kick'), track('Bass'), track('Keys', {}, { chosen: false })];
  const [v, g, k, b, p] = t.map((x) => x.id);
  const r = ask(t, [{ a: g, b: v, from: 1587, to: 3175, share: 0.62 }, { a: k, b, from: 50, to: 63, share: 0.8 }, { a: g, b: p, from: 400, to: 400, share: 0.5 }]);
  assert.deepEqual(r.tracks.map((x) => x.name), ['Vocals', 'Guitar', 'Kick', 'Bass'], 'only the tracks that were chosen');
  assert.match(said(r.tracks[0], 'EQ'), /Leave this one alone and cut Guitar/);
  assert.match(said(r.tracks[1], 'EQ'), /competes with Vocals between 1.6 kHz and 3.2 kHz, 60% .*Cut this track/);
  assert.match(said(r.tracks[1], 'EQ'), /near 400 Hz/);
  assert.match(said(r.tracks[3], 'EQ'), /own the very bottom/);
});

test('a track that hasn’t played says so', () => {
  const { tracks: [t] } = ask([track('Vocals', {}, { report: null })]);
  assert.ok(t.waiting && !t.points.length);
});

const steps = (r, goal = 'streaming') => Object.fromEntries(JSON.parse(masterSteps(JSON.stringify({ report: r, goal }))).steps.map((s) => [s.id, s]));

test('a finished master passes every check', () => {
  const s = steps(report({ lufs: -14.2, true_peak: -1.1, peak: -1.3, bands: shape() }));
  for (const id of ['mix', 'tone', 'glue', 'stereo', 'loudness', 'peaks']) assert.equal(s[id].status, 'good', `${id}: ${s[id].says}`);
  for (const id of ['reference', 'listen', 'ends', 'export']) assert.equal(s[id].status, 'you', id);
});

test('each part of a master is checked', () => {
  const s = steps(report({ seconds: 20, lufs: -8, true_peak: 0.4, crest: 6, low_side: 0.4, bands: shape([45, 140, 9]) }));
  assert.match(s.mix.says, /20 seconds/);
  assert.match(s.tone.says, /^Bass \d+ dB over/);
  assert.match(s.tone.how, /cutting 1 to 2 dB/);
  assert.match(s.glue.says, /squeezed/);
  assert.match(s.stereo.says, /low end/);
  assert.match(s.loudness.says, /6 dB over/);
  assert.match(s.peaks.says, /0.4 dBTP/);
  assert.match(s.peaks.how, /−2 dB/);
  assert.equal(steps(report({ lufs: -9, true_peak: -2.2 }), 'loud').loudness.status, 'good');
  assert.match(steps(report({ lufs: -20 })).loudness.how, /Raise .* 6 dB/);
  assert.ok(Object.values(steps(null)).every((x) => x.status === 'wait' && x.how));
  assert.equal(Object.keys(GOALS).length, 3);
});

test('the average record measures as flat against itself', () => {
  assert.ok(against(TARGET).every((r) => Math.abs(r.off) < 0.01));
  assert.equal(against(shape([5600, 13000, 8])).sort((a, b) => b.off - a.off)[0].name, 'Highs');
});

test('frequencies read naturally', () => {
  assert.deepEqual([31, 63, 80, 317, 1000, 3150, 12500].map(hz), ['30 Hz', '65 Hz', '80 Hz', '320 Hz', '1 kHz', '3.1 kHz', '13 kHz']);
});

test('nothing shown has a stray number in it', () => {
  const all = JSON.stringify([ask([track('Vocals', { range: 20, spike: 9, clips: 3 }), track('Bass'), track('Drums')]), steps(report({ lufs: -30 }))]);
  assert.doesNotMatch(all, /NaN|undefined|Infinity|\bnull (dB|LU)/);
});

test('the script the plug-in runs answers everything it is asked', async () => {
  const { buildPlugin } = await import('../scripts/build.js');
  const { createContext, runInContext } = await import('node:vm');
  const c = createContext({});
  runInContext(await buildPlugin(), c);
  const t = [track('Vocals', { range: 13 })];
  assert.deepEqual(JSON.parse(c.midigen.mix(JSON.stringify({ tracks: t, clashes: [] }))), ask(t));
  assert.equal(JSON.parse(c.midigen.master(JSON.stringify({ report: null, goal: '' }))).steps.length, 10);
  assert.ok(JSON.parse(c.midigen.roles('')).length > 10 && JSON.parse(c.midigen.goals('')).length === 3 && JSON.parse(c.midigen.about()).length > 5);
});
