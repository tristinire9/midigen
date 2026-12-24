// The Create page, as the Studio One plug-in asks for it. JSON text in and out, and times at
// 960 ticks to a beat. A sketch is a song as generate() reads it, and its parts may each name
// a channel (0 for the usual one).
import { parseChord, parseProgression, progressionText, diatonic, bassNames, keyName, rebar, carryOver } from './theory.js';
import { FADE_INPUTS } from './shape.js';
import { INSTRUMENTS, STYLES, stylesFor, MOODS, GROOVES, BEATS, PEDAL_INPUTS, STARTERS } from './presets.js';
import { generate, starterSong, songKey, barOf, unitOf, PPQ } from './engine.js';
import { suggest, fitVocal } from './suggest.js';
import { notesFromVoice, topLine, describeVocal, sungIn, roughness, ROUGH } from './vocal.js';
import { toMidi } from './midi.js';

const K = 960 / PPQ;
const list = (table, more = () => ({})) => Object.entries(table).map(([id, v]) => ({ id, name: v.name, ...more(v, id) }));

const TAKEN = { 0: 'picks sound banks', 32: 'picks sound banks', 7: 'is volume', 10: 'is left and right', ...Object.fromEntries([6, 38, 98, 99, 100, 101].map((n) => [n, 'edits instrument settings'])) };
/** Says in words what the pedal settings will send, and warns when they won't work. */
export function pedalNote({ cc, on, off, out }, parts) {
  const users = parts.filter((p) => p.pedal.length && !p.mute).map((p) => p.name).join(', ');
  if (!users) return 'No part has its pedal on. Turn it on under More in Parts.';
  if (out === 'notes') return `${users}: no pedal data is sent; notes are lengthened instead.`;
  if (on === off) return 'Up and down send the same value, so the pedal will never move.';
  return `${users}: CC ${cc}, ${on} for down and ${off} for up.${TAKEN[cc] ? ` CC ${cc} ${TAKEN[cc]} on most instruments, so check it's the one you want.` : ''}`;
}

/** Everything there is to choose from */
export const createAbout = () => JSON.stringify({
  moods: list(MOODS),
  grooves: list(GROOVES, (g) => ({ swing: Math.round(g.swing8 * 100) })),
  beats: list(BEATS, (b, id) => ({ name: `${b.name}, ${b.meter.join('/')}`, meter: b.meter, bar: barOf(id), unit: unitOf(id) })),
  instruments: list(INSTRUMENTS, (i, id) => ({ style: i.style, pedal: i.pedal, drums: !!i.drums, fades: !!i.fade, styles: stylesFor(id).map((s) => ({ id: s, name: STYLES[s] })) })),
  starters: list(STARTERS),
  keys: [{ id: 'auto', name: 'Work it out' }, ...['major', 'minor'].flatMap((mode) => Array.from({ length: 12 }, (_, tonic) => ({ id: `${tonic}:${mode}`, name: keyName({ tonic, mode }) })))],
  pedals: PEDAL_INPUTS.map((p) => ({ id: `${p.cc}`, name: `${p.cc}: ${p.name}` })),
  fades: FADE_INPUTS.map((f) => ({ id: `${f.cc}`, name: `${f.cc}: ${f.name}` })),
});

export const createStart = (id) => JSON.stringify({ ...starterSong(STARTERS[id] ? id : 'lateNight'), fades: { cc: 11, amount: 1 } });

/** Adds chords that go with the ones picked; each take gives another idea */
export function createSuggest(json) {
  const { sketch, picked, take } = JSON.parse(json);
  return JSON.stringify(suggest(sketch, picked, take));
}

/** Reads typed chords. Ones that were early or late, or had a style, keep it. */
export function createRead(json) {
  const { sketch: s, text } = JSON.parse(json);
  const { chords, bad } = parseProgression(text, barOf(s.beat), unitOf(s.beat));
  return JSON.stringify({ chords: carryOver(chords, s.chords), says: bad.length ? `Can’t read ${bad.join(', ')}` : chords.length ? '' : 'Write at least one chord' });
}

/** The sketch's chords, fitted to another beat. They keep their number of bars, and their lengths if the bar is the same. */
export function createRebar(json) {
  const { sketch: s, beat } = JSON.parse(json);
  const [from, to] = [s.beat, beat].map((b) => ({ bar: barOf(b), unit: unitOf(b) }));
  return JSON.stringify(from.bar === to.bar && from.unit === to.unit ? s.chords : rebar(s.chords, from, to));
}

/** A vocal as notes, from the pitch track of a voice or from MIDI, and what was heard in words */
export function createHear(json) {
  const { track, notes } = JSON.parse(json);
  const heard = track ? notesFromVoice(track) : topLine(notes.map(([t, d, p, v]) => ({ t, d, p, v })));
  return JSON.stringify({ notes: heard.map((n) => [n.t, n.d, n.p, n.v]), says: describeVocal(heard) });
}

/** A vocal as the engine counts it, from the tick its first chord is at */
export const inSketch = (vocal, from) => sung(vocal.filter(([t, d]) => t + d > from).map(([t, d, p]) => [t - from, d, p]));

/** Chords laid out along a tune, [{ n, from, to, style }], changed to go with it. Takes are as below. */
export function createSuitTune(json) {
  const { chords, tune, picked, take } = JSON.parse(json);
  const beats = chords.map((c) => ({ n: c.n, len: (c.to - c.from) / (PPQ * K) }));
  const r = fitVocal({ chords: beats }, inSketch(tune, chords[0]?.from ?? 0), { picked, take });
  return JSON.stringify({ chords: chords.map((c, i) => ({ ...c, n: r.chords[i].n })), says: tellFit(r.changed, take) });
}

const sung = (vocal) => (vocal ?? []).map(([t, d, p]) => ({ t: t / K, d: d / K, p }));

/** The sketch's chords, moved to go with a vocal. Take 0 changes only what rubs; others are new ideas. */
export function createFitVocal(json) {
  const { sketch, vocal, repeat, picked, take } = JSON.parse(json);
  const { chords, changed } = fitVocal(sketch, sung(vocal), { repeat, picked, take });
  return JSON.stringify({ chords, says: tellFit(changed, take) });
}

/** What fitting chords to a vocal came to, in words. Empty if any changed, as that can be seen. */
export function tellFit(changed, take) {
  return changed ? '' : take ? 'No other chords would suit the vocal here.' : 'The chords already go with the vocal, so none were changed.';
}

// The chords go round as many times as asked before anything is played, so no two rounds are the same
function play(sketch, bpm, repeat = 1, used = [], vocal = []) {
  const r = generate({ ...sketch, vocal: sung(vocal), bpm, chords: Array.from({ length: repeat }, () => sketch.chords).flat() });
  // Parts with no channel of their own keep off the ones the song and the other parts are on
  const taken = new Set([...used, ...sketch.parts.map((p) => p.channel)]);
  const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => c !== 10 && !taken.has(c));
  r.parts.forEach((p, i) => { p.channel = sketch.parts[i].channel || (p.drums && !taken.has(10) ? 10 : free.shift()) || p.channel; });
  return r;
}

export function createPlay(json) {
  const { sketch, bpm, repeat, used, vocal } = JSON.parse(json);
  const r = play(sketch, bpm, repeat, used, vocal);
  const voice = sung(vocal);
  // Each time round has its own words, so a chord rubs if it does in any of them
  const rubs = (i) => r.chords.some((c, k) => k % sketch.chords.length === i && roughness(c.chord, sungIn(voice, c.tick, c.end, PPQ)) > ROUGH);
  const bar = barOf(sketch.beat);
  const { pedal, fades } = sketch;
  return JSON.stringify({
    key: keyName(r.key), length: (r.length / repeat) * K, whole: r.length * K, meter: r.meter,
    text: progressionText(sketch.chords, bar, unitOf(sketch.beat)),
    palette: diatonic(songKey(sketch), sketch.chords.some((c) => /7|9|11|13/.test(c.n))),
    basses: bassNames(songKey(sketch)),
    chords: r.chords.slice(0, sketch.chords.length).map((c, i) => ({ from: c.tick * K, to: c.end * K, ok: !!parseChord(c.n), rubs: rubs(i) })),
    pedal: pedalNote(pedal, r.parts),
    parts: r.parts.map((p) => ({
      id: p.id, name: p.name, channel: p.channel, drums: p.drums, mute: p.mute,
      notes: p.notes.map((n) => [n.t * K, n.d * K, n.p, n.v]),
      cc: [...p.cc].sort((a, b) => a.t - b.t).map((e) => [e.t * K, e.cc, e.v]),
      feet: p.pedal.map((m) => [m.t * K, +m.down]),
      // Where each controller goes when the music stops: foot up, and ordinary loudness
      rests: [...(p.pedal.length && pedal.out === 'cc' ? [[pedal.cc, pedal.off]] : []), ...(p.curve.length ? [[fades.cc, 100]] : [])],
    })),
  });
}

/** The bytes of a MIDI file: every part that isn't muted, or just the one with the id `only` */
export function createSave(json) {
  const { sketch, bpm, repeat, only, used, vocal } = JSON.parse(json);
  return JSON.stringify([...toMidi(play(sketch, bpm, repeat, used, vocal), { onlyPart: only ?? undefined })]);
}
