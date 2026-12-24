// What the Studio One plug-in asks of Midigen. Everything goes in and out as JSON text,
// with notes as [t, d, p, v] and controllers as [t, number, value], 960 ticks to a beat.
import { INSTRUMENTS } from './presets.js';
import { hasFades } from './shape.js';
import { fixBand, GRIDS } from './fix.js';
import { describe } from './report.js';
import { hearTempo, tellTempo } from './tempo.js';
import { songFile } from './midi.js';
import { readMidi, guessInstrument } from './read.js';
import { createAbout, createStart, createSuggest, createRead, createRebar, createPlay, createSave, createHear, createFitVocal, createSuitTune, inSketch } from './create.js';
import { chordsFor } from './suggest.js';
import { sungIn, roughness, ROUGH } from './vocal.js';
import { fitSketch } from './fit.js';
import { diatonic, bassNames, keyName, overBass, parseChord } from './theory.js';
import { listen, chordText, useChords, placeChords, describeListening } from './listen.js';
import { accompany, lineFor, linesFor, LINES, MANNERS, FEELINGS, ACCOMPANISTS } from './accompany.js';
import { mixPointers, mixRoles } from './mix.js';
import { masterSteps, masterGoals } from './master.js';

const PPQ = 960;
const notes = (l) => l.map(([t, d, p, v]) => ({ t, d, p, v }));
const cc = (l) => l.map(([t, n, v]) => ({ t, cc: n, v }));
const flatNotes = (l) => l.map((n) => [n.t, n.d, n.p, n.v]);
const flatCc = (l) => l.map((e) => [e.t, e.cc, e.v]);
const clock = (tempos) => {
  let k = 0;
  return (t) => {
    while (k && tempos[k].t > t) k--;
    while (tempos[k + 1]?.t <= t) k++;
    return (tempos[k]?.us ?? 500000) / PPQ / 1000;
  };
};

export const about = () => JSON.stringify(Object.entries(INSTRUMENTS).map(([id, I]) => ({ id, name: I.name, pedal: !!I.pedal, fades: hasFades(id), shaped: hasFades(id) || !!I.bass || id === 'guitar' })));

/** Repairs every part together. A part whose inst is empty has its instrument guessed. */
export function fix(json) {
  const { length, bar, tempos, amount, grid, pedalIn, pedalOut, fadeCc, parts } = JSON.parse(json);
  const names = parts.map((p) => (INSTRUMENTS[p.inst] ? p.inst : guessInstrument({ channel: p.channel, program: null, name: p.name, notes: notes(p.notes) })));
  const msPerTick = clock(tempos);
  const done = fixBand(parts.map((p, i) => ({ notes: notes(p.notes), cc: cc(p.cc), inst: names[i], pedal: p.pedal, fades: p.fades, fadeCc, early: p.early })), {
    amount, pedal: true, grid: GRIDS[grid] ? grid : 'auto', pedalIn, pedalOut: { cc: pedalOut }, ppq: PPQ, length, msPerTick, bar,
  });
  return JSON.stringify(done.map((r, i) => {
    const kept = cc(parts[i].cc).filter((e) => !(r.cc && e.cc === pedalIn) && !(r.curve && e.cc === fadeCc));
    const all = [...kept, ...(r.cc ?? []), ...(r.curve ?? []).map((e) => ({ ...e, cc: fadeCc }))].sort((a, b) => a.t - b.t);
    return { inst: names[i], notes: flatNotes(r.notes), cc: flatCc(all), free: r.report.free, says: describe(r.report, { count: parts[i].notes.length, amount }) };
  }));
}

/** For parts that weren't played to the song's tempo: what it sounds like, and what to change in the song. */
export function tempo(json) {
  const { tempos, meter, parts } = JSON.parse(json);
  const song = { ppq: PPQ, tempos, meter };
  return JSON.stringify(tellTempo(hearTempo(parts.map((p) => ({ notes: notes(p.notes), drums: !!INSTRUMENTS[p.inst]?.drums })), song), song));
}

/** Opens a MIDI file, given as a list of bytes. Each part gets a channel of its own. */
export function open(json) {
  const f = readMidi(Uint8Array.from(JSON.parse(json)));
  const k = PPQ / f.ppq;
  const at = (t) => Math.round(t * k);
  if (f.parts.length > 16) throw new Error('This file has more than 16 parts. Split it and open one half at a time.');
  const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => !f.parts.some((p) => p.channel === c));
  const used = new Set();
  return JSON.stringify({
    length: at(f.length), meter: f.meter, tempos: f.tempos.length ? f.tempos.map((m) => ({ t: at(m.t), us: m.us })) : [{ t: 0, us: 500000 }],
    parts: f.parts.map((p) => {
      const channel = used.has(p.channel) ? free.shift() : p.channel;
      used.add(channel);
      return { channel, name: p.name, inst: guessInstrument(p), notes: p.notes.map((n) => [at(n.t), Math.max(1, at(n.d)), n.p, n.v]), cc: p.cc.map((e) => [at(e.t), e.cc, e.v]) };
    }),
  });
}

/** The bytes of a MIDI file, as a list, with a track for each part. */
export function save(json) {
  const s = JSON.parse(json);
  return JSON.stringify([...songFile({ ...s, ppq: PPQ, parts: s.parts.map((p) => ({ ...p, notes: notes(p.notes), cc: cc(p.cc) })) })]);
}

// The Mix and Master pages, which the plug-in only shows inside Studio One
export const mix = (json) => mixPointers(json);
export const master = (json) => masterSteps(json);
export const roles = () => mixRoles();
export const goals = () => masterGoals();

// The Create page. The build can't pass exports on, so each is wrapped.
export const choices = () => createAbout();
export const start = (id) => createStart(id);
export const suggest = (json) => createSuggest(json);
export const read = (json) => createRead(json);
export const rebar = (json) => createRebar(json);
export const play = (json) => createPlay(json);
export const saveMade = (json) => createSave(json);
export const fit = (json) => fitSketch(json);
export const hearVocal = (json) => createHear(json);
export const fitVocal = (json) => createFitVocal(json);

// The Accompany page: what a new part can be, what the track is, and the part itself
const named = (table) => Object.entries(table).map(([id, v]) => ({ id, name: v.name }));
export const accompanists = () => JSON.stringify({
  moods: named(FEELINGS), styles: named(MANNERS),
  instruments: ACCOMPANISTS.map((id) => ({ id, name: INSTRUMENTS[id].name, bass: !!INSTRUMENTS[id].bass, lines: linesFor(id).map((l) => ({ id: l, name: LINES[l] })) })),
});

// Listening is most of the work, and every change of a chord or a part asks about the same track again
let last = { to: '', heard: null };
// A tune on its own, such as a vocal. It has no chords to hear, so it's given some that suit it.
function hearTune(tune, opts) {
  const { bar, length } = opts;
  // Singers are never quite on the beat, and new parts shouldn't copy that
  const step = PPQ / 4;
  const heard = listen([{ inst: 'lead', notes: tune.map((n) => ({ ...n, t: Math.round(n.t / step) * step })), cc: [] }], opts);
  const from = heard.first * bar;
  const names = chordsFor(inSketch(tune.map((n) => [n.t, n.d, n.p]), from), heard.key, Math.max(1, Math.ceil((length - from) / bar)), bar / PPQ);
  const list = names.map((n, i) => ({ n, from: from + i * bar, to: from + (i + 1) * bar }));
  // The same chord again is one long one
  const chords = list.reduce((out, c) => { if (out.at(-1)?.n === c.n) out.at(-1).to = c.to; else out.push(c); return out; }, from ? [{ n: 'NC', from: 0, to: from }] : []);
  return { ...placeChords(heard, chords), sung: tune };
}

// Chords the user laid out or typed stand in for the ones it heard. If typed ones can't be read, says so and keeps to its own.
function hear({ parts, bar, meter, length, pedalIn, chords, own, tune }) {
  const to = JSON.stringify([parts, bar, meter, length, pedalIn, tune]);
  if (last.to !== to) last = { to, heard: tune ? hearTune(notes(tune), { ppq: PPQ, bar, meter, length }) : listen(parts.map((p) => ({ inst: p.inst, notes: notes(p.notes), cc: cc(p.cc) })), { ppq: PPQ, bar, meter, length, pedalIn }) };
  const { heard } = last;
  if (own?.length) return { heard: placeChords(heard, own), wrong: '' };
  if (!chords?.trim()) return { heard, wrong: '' };
  try { return { heard: useChords(heard, chords), wrong: '' }; } catch (e) { return { heard, wrong: e.message }; }
}

// The key's own chords, then the ones used most here
function paletteFor({ key, chords }) {
  const often = new Map();
  for (const c of chords) if (!c.rest) { const n = overBass(c.n); often.set(n, (often.get(n) ?? 0) + 1); }
  return [...new Set([...diatonic(key), ...[...often].sort((a, b) => b[1] - a[1]).map(([n]) => n)])].slice(0, 16);
}

/** What the Accompany page shows of the track. A chord's edges can go to its strikes, or to steps of the beat if it has one. */
export function listenTo(json) {
  const { heard, wrong } = hear(JSON.parse(json));
  return JSON.stringify({
    text: chordText(heard), says: heard.sung ? [`In ${keyName(heard.key)}, with chords to suit what’s sung.`] : describeListening(heard), wrong, first: heard.first + 1, key: keyName(heard.key), length: heard.length,
    chords: heard.chords.map((c) => ({ n: c.n, from: Math.round(c.t), to: Math.round(c.end), style: c.style ?? '', ok: !!parseChord(c.n), ...(heard.sung ? { rubs: !c.rest && roughness(c, sungIn(heard.sung, c.t, c.end, PPQ)) > ROUGH } : {}) })),
    palette: paletteFor(heard), basses: bassNames(heard.key), strikes: heard.free ? heard.groups.map((g) => g.on) : [],
  });
}

export const suitTune = (json) => createSuitTune(json);

/** want: the part, as accompany() has it. others: notes of the other new parts, and whether one is a bass. */
export function addPart(json) {
  const ask = JSON.parse(json);
  const { heard } = hear(ask);
  const r = accompany(heard, ask.want, { msPerTick: clock(ask.tempos), fadeCc: ask.fadeCc, pedalOut: ask.pedalOut, others: ask.others.flatMap((o) => notes(o)), bass: ask.bass });
  return JSON.stringify({ line: lineFor(ask.want), notes: flatNotes(r.notes), cc: flatCc(r.cc), says: r.says });
}
