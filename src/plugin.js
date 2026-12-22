// What the Studio One plug-in asks of Midigen. Everything goes in and out as JSON text,
// with notes as [t, d, p, v] and controllers as [t, number, value], 960 ticks to a beat.
import { INSTRUMENTS } from './presets.js';
import { hasFades } from './shape.js';
import { fixBand, GRIDS } from './fix.js';
import { describe } from './report.js';
import { songFile } from './midi.js';
import { readMidi, guessInstrument } from './read.js';
import { createAbout, createStart, createSuggest, createRead, createPlay, createSave } from './create.js';
import { fitSketch } from './fit.js';
import { mixPointers, mixRoles } from './mix.js';
import { masterSteps, masterGoals } from './master.js';

const PPQ = 960;
const notes = (l) => l.map(([t, d, p, v]) => ({ t, d, p, v }));
const cc = (l) => l.map(([t, n, v]) => ({ t, cc: n, v }));
const flatNotes = (l) => l.map((n) => [n.t, n.d, n.p, n.v]);
const flatCc = (l) => l.map((e) => [e.t, e.cc, e.v]);

export const about = () => JSON.stringify(Object.entries(INSTRUMENTS).map(([id, I]) => ({ id, name: I.name, pedal: !!I.pedal, fades: hasFades(id), shaped: hasFades(id) || !!I.bass || id === 'guitar' })));

/** Repairs every part together. A part whose inst is empty has its instrument guessed. */
export function fix(json) {
  const { length, bar, tempos, amount, grid, pedalIn, pedalOut, fadeCc, parts } = JSON.parse(json);
  const names = parts.map((p) => (INSTRUMENTS[p.inst] ? p.inst : guessInstrument({ channel: p.channel, program: null, name: p.name, notes: notes(p.notes) })));
  let k = 0;
  const msPerTick = (t) => {
    while (k && tempos[k].t > t) k--;
    while (tempos[k + 1]?.t <= t) k++;
    return tempos[k].us / PPQ / 1000;
  };
  const done = fixBand(parts.map((p, i) => ({ notes: notes(p.notes), cc: cc(p.cc), inst: names[i], pedal: p.pedal, fades: p.fades, fadeCc, early: p.early })), {
    amount, pedal: true, grid: GRIDS[grid] ? grid : 'auto', pedalIn, pedalOut: { cc: pedalOut }, ppq: PPQ, length, msPerTick, bar,
  });
  return JSON.stringify(done.map((r, i) => {
    const kept = cc(parts[i].cc).filter((e) => !(r.cc && e.cc === pedalIn) && !(r.curve && e.cc === fadeCc));
    const all = [...kept, ...(r.cc ?? []), ...(r.curve ?? []).map((e) => ({ ...e, cc: fadeCc }))].sort((a, b) => a.t - b.t);
    return { inst: names[i], notes: flatNotes(r.notes), cc: flatCc(all), says: describe(r.report, { count: parts[i].notes.length, amount }) };
  }));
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
export const play = (json) => createPlay(json);
export const saveMade = (json) => createSave(json);
export const fit = (json) => fitSketch(json);
