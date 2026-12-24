// Opens a MIDI file, keeping every event so it can be written back unharmed.
import { PPQ } from './engine.js';
import { INSTRUMENTS } from './presets.js';

/**
 * Returns { ppq, format, tracks, parts, tempos, meter, length }. Times are in ticks,
 * scaled up when the file is coarser than Midigen's own 480 to a quarter note.
 * A part is one channel of one track: { track, channel, name, program, notes, cc }.
 * In cc, 128 is pitch bend and 129 channel pressure.
 */
export function readMidi(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (i) => String.fromCharCode(...b.subarray(i, i + 4));
  if (b.length < 14 || tag(0) !== 'MThd') throw new Error('That isn’t a MIDI file');
  const division = v.getUint16(12);
  if (!division || division & 0x8000) throw new Error('This file counts in film frames, not beats, so it can’t be fixed here');
  const k = Math.ceil(PPQ / division);
  const out = { ppq: division * k, format: v.getUint16(8), tracks: [], parts: [], tempos: [], meter: [4, 4], length: 0 };
  for (let i = 8 + v.getUint32(4); i + 8 <= b.length;) {
    const end = Math.min(b.length, i + 8 + v.getUint32(i + 4));
    if (tag(i) !== 'MTrk') { i = end; continue; }
    i += 8;
    const track = out.tracks.length;
    const events = [];
    const parts = new Map();
    const open = new Map();
    let name = '';
    let t = 0;
    let status = 0;
    const size = () => { let n = 0; let x; do { x = b[i++]; n = n * 128 + (x & 127); } while (x & 128 && i < end); return n; };
    const part = (ch) => {
      if (!parts.has(ch)) parts.set(ch, { track, channel: ch + 1, name: '', program: null, notes: [], cc: [] });
      return parts.get(ch);
    };
    while (i < end) {
      t += size() * k;
      const from = i;
      if (b[i] & 128) status = b[i++];
      if (status === 0xff || status === 0xf0 || status === 0xf7) {
        const type = status === 0xff ? b[i++] : null;
        const n = size();
        const data = b.slice(i, i + n);
        i += n;
        if (type === 0x2f) break;
        if (type === 0x03 && !name) name = new TextDecoder().decode(data).trim();
        if (type === 0x51) out.tempos.push({ t, us: (data[0] << 16) | (data[1] << 8) | data[2] });
        if (type === 0x58 && !out.metered) { out.meter = [data[0], 2 ** data[1]]; out.metered = true; }
        events.push({ t, o: 0, b: [...b.slice(from, i)] });
        status = 0;
        continue;
      }
      if (status < 0x80 || i >= end) throw new Error('This MIDI file is damaged');
      const kind = status & 0xf0;
      const ch = status & 15;
      const x = b[i++];
      const y = kind === 0xc0 || kind === 0xd0 ? null : b[i++];
      if (kind === 0x90 && y) {
        const n = { t, d: null, p: x, v: y };
        const id = ch * 128 + x;
        open.set(id, [...(open.get(id) ?? []), n]);
        part(ch).notes.push(n);
      } else if (kind === 0x80 || kind === 0x90) {
        const n = open.get(ch * 128 + x)?.shift();
        if (n) n.d = Math.max(1, t - n.t);
      } else {
        const e = { t, o: 1, ch, b: y === null ? [status, x] : [status, x, y] };
        if (kind === 0xb0) { e.o = 3; e.cc = x; part(ch).cc.push({ t, cc: x, v: y }); }
        if (kind === 0xe0) part(ch).cc.push({ t, cc: 128, v: x | (y << 7) });
        if (kind === 0xd0) part(ch).cc.push({ t, cc: 129, v: x });
        if (kind === 0xc0) part(ch).program ??= x;
        events.push(e);
      }
    }
    for (const p of parts.values()) {
      for (const n of p.notes) n.d ??= Math.max(1, t - n.t); // never let go: ends with the track
      p.name = name;
      if (p.notes.length) out.parts.push(p);
    }
    out.tracks.push(events);
    out.length = Math.max(out.length, t);
    i = end;
  }
  out.tempos.sort((a, c) => a.t - c.t);
  out.hasTempo = out.tempos.length > 0;
  if (!out.parts.length) throw new Error('There are no notes in this file');
  return out;
}

/** A guess at what's playing, from the channel, the sound asked for, the name and the range. */
export function guessInstrument({ channel, program, name, notes }) {
  if (channel === 10) return 'drums';
  // A part Midigen made says exactly what it is
  const own = Object.keys(INSTRUMENTS).find((id) => INSTRUMENTS[id].name === name);
  if (own) return own;
  const said = [[/drum|kit|perc/i, 'drums'], [/(double|contra) ?bass(?!oon)/i, 'basses'], [/bass(?!oon)/i, 'bass'], [/rhodes|e\.?p\b|electric p|wurl/i, 'epiano'], [/piano|keys|grand/i, 'piano'], [/organ/i, 'organ'], [/guit/i, 'guitar'], [/string|violin|viola|cello|orchestra/i, 'strings'], [/brass|trumpet|trombone|horn|tuba/i, 'brass'], [/flute|sax|oboe|clarinet|bassoon|wind/i, 'wind'], [/pad/i, 'pad'], [/lead/i, 'lead'], [/pluck|arp/i, 'pluck']].find(([re]) => re.test(name));
  if (said) return said[1];
  if (program) {
    const g = program >> 3;
    if (program === 4 || program === 5) return 'epiano';
    return ['piano', 'pluck', 'organ', 'guitar', 'bass', 'strings', 'strings', 'brass', 'wind', 'wind', 'lead', 'pad', 'pad'][g] ?? 'piano';
  }
  const mean = notes.reduce((s, n) => s + n.p, 0) / notes.length;
  return mean < 44 ? 'bass' : 'piano';
}
