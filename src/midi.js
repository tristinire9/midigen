// Writes Standard MIDI Files.
import { PPQ } from './engine.js';

const varLen = (n) => {
  const out = [n & 127];
  while ((n >>= 7)) out.unshift((n & 127) | 128);
  return out;
};
const text = (type, s) => {
  const b = [...new TextEncoder().encode(s)];
  return [0xff, type, ...varLen(b.length), ...b];
};
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(events, end) {
  // At the same moment: notes end, then the pedal moves, then new notes start
  events.sort((a, b) => a.t - b.t || a.o - b.o);
  const body = [];
  let at = 0;
  for (const e of events) {
    body.push(...varLen(e.t - at), ...e.b);
    at = e.t;
  }
  body.push(...varLen(Math.max(0, end - at)), 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
}

function conductor(result) {
  const { song, chords, meter } = result;
  const us = Math.round(60e6 / song.bpm);
  return [
    { t: 0, o: 0, b: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] },
    { t: 0, o: 0, b: [0xff, 0x58, 4, meter[0], Math.log2(meter[1]), meter[1] === 8 ? 36 : 24, 8] },
    ...chords.map((c) => ({ t: c.tick, o: 1, b: text(6, c.n) })),
  ];
}

function partEvents(part, programs) {
  const ch = part.channel - 1;
  const ev = [{ t: 0, o: 0, b: text(3, part.name) }];
  if (programs && !part.drums) ev.push({ t: 0, o: 1, b: [0xc0 | ch, part.gm] });
  for (const c of part.cc) ev.push({ t: c.t, o: 3, b: [0xb0 | ch, c.cc, c.v] });
  for (const n of part.notes) {
    ev.push({ t: n.t, o: 4, b: [0x90 | ch, n.p, n.v] });
    ev.push({ t: n.t + n.d, o: 2, b: [0x80 | ch, n.p, 0] });
  }
  return ev;
}

/**
 * Turns generate()'s result into the bytes of a .mid file.
 * With onlyPart (a part id) the file holds that part alone, as a single track.
 */
export function toMidi(result, { onlyPart } = {}) {
  const { song, parts, length } = result;
  const programs = song.programs !== false;
  const chosen = parts.filter((p) => (onlyPart ? p.id === onlyPart : !p.mute));
  const tracks = onlyPart
    ? chosen.map((p) => chunk([...conductor(result), ...partEvents(p, programs)], length))
    : [chunk([{ t: 0, o: 0, b: text(3, song.title || 'midigen') }, ...conductor(result)], length),
      ...chosen.map((p) => chunk(partEvents(p, programs), length))];
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, onlyPart ? 0 : 1, 0, tracks.length, PPQ >> 8, PPQ & 255];
  return Uint8Array.from([...head, ...tracks.flat()]);
}

/**
 * Writes an opened file back with some parts repaired. changes: a Map from one of
 * file.parts to { notes, cc, curve, fadeCc, pedalIn }, as fixBand returns them. A cc or
 * curve that's null leaves the file's own pedal or loudness as it was.
 */
export function rewriteMidi(file, changes) {
  const tracks = file.tracks.map((events, track) => {
    const mine = file.parts.filter((p) => p.track === track);
    const dropped = new Set();
    for (const p of mine) {
      const to = changes.get(p);
      if (to?.cc) dropped.add(`${p.channel - 1} ${to.pedalIn ?? 64}`);
      if (to?.curve) dropped.add(`${p.channel - 1} ${to.fadeCc}`);
    }
    const out = events.filter((e) => !dropped.has(`${e.ch} ${e.cc}`));
    for (const p of mine) {
      const c = p.channel - 1;
      const to = changes.get(p) ?? p;
      for (const n of to.notes) out.push({ t: n.t, o: 4, b: [0x90 | c, n.p, n.v] }, { t: n.t + n.d, o: 2, b: [0x80 | c, n.p, 0] });
      if (to === p) continue;
      for (const e of to.cc ?? []) out.push({ t: e.t, o: 3, b: [0xb0 | c, e.cc, e.v] });
      for (const e of to.curve ?? []) out.push({ t: e.t, o: 3, b: [0xb0 | c, to.fadeCc, e.v] });
    }
    return chunk(out.map((e) => ({ ...e })), file.length);
  });
  const head = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, file.format, 0, tracks.length, file.ppq >> 8, file.ppq & 255];
  return Uint8Array.from([...head, ...tracks.flat()]);
}

/**
 * Writes a song held as plain lists: { ppq, tempos: [{ t, us }], meter, length,
 * parts: [{ name, channel, notes, cc }] }. In cc, 128 is pitch bend and 129 channel pressure.
 */
export function songFile({ ppq, tempos, meter, length, parts }) {
  const lead = [
    ...tempos.map(({ t, us }) => ({ t, o: 0, b: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] })),
    { t: 0, o: 0, b: [0xff, 0x58, 4, meter[0], Math.log2(meter[1]), 24, 8] },
  ];
  const tracks = [chunk(lead, length), ...parts.map((p) => {
    const ch = p.channel - 1;
    const ev = [{ t: 0, o: 0, b: text(3, p.name) }];
    for (const { t, cc, v } of p.cc) ev.push({ t, o: 3, b: cc === 128 ? [0xe0 | ch, v & 127, v >> 7] : cc === 129 ? [0xd0 | ch, v] : [0xb0 | ch, cc, v] });
    for (const n of p.notes) ev.push({ t: n.t, o: 4, b: [0x90 | ch, n.p, n.v] }, { t: n.t + n.d, o: 2, b: [0x80 | ch, n.p, 0] });
    return chunk(ev, length);
  })];
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, tracks.length, ppq >> 8, ppq & 255, ...tracks.flat()]);
}
