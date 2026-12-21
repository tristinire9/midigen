// Reads a .mid file into notes and pedal moves, in ticks and seconds.
export function readMidi(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ppq = v.getUint16(12);
  let i = 8 + v.getUint32(4);
  const ev = [];
  const tempo = [{ t: 0, us: 500000 }];
  while (i + 8 <= b.length) {
    const end = i + 8 + v.getUint32(i + 4);
    i += 8;
    let t = 0;
    let run = 0;
    const vl = () => { let n = 0; let x; do { x = b[i++]; n = n * 128 + (x & 127); } while (x & 128); return n; };
    while (i < end) {
      t += vl();
      let st = b[i];
      if (st & 128) i++; else st = run;
      if (st === 0xff) {
        const type = b[i++]; const n = vl();
        if (type === 0x51) tempo.push({ t, us: (b[i] << 16) | (b[i + 1] << 8) | b[i + 2] });
        i += n;
      } else if (st === 0xf0 || st === 0xf7) i += vl();
      else {
        run = st;
        const two = (st & 0xf0) !== 0xc0 && (st & 0xf0) !== 0xd0;
        ev.push({ t, st: st & 0xf0, a: b[i], b: two ? b[i + 1] : 0 });
        i += two ? 2 : 1;
      }
    }
    i = end;
  }
  tempo.sort((x, y) => x.t - y.t);
  const marks = [{ t: 0, s: 0, us: 500000 }];
  for (const m of tempo) {
    const p = marks.at(-1);
    const s = p.s + ((m.t - p.t) * p.us) / ppq / 1e6;
    if (m.t === p.t) p.us = m.us; else marks.push({ t: m.t, s, us: m.us });
  }
  const sec = (t) => { let m = marks[0]; for (const x of marks) if (x.t <= t) m = x; else break; return m.s + ((t - m.t) * m.us) / ppq / 1e6; };
  ev.sort((x, y) => x.t - y.t);
  const open = new Map();
  const notes = [];
  const pedal = [];
  for (const e of ev) {
    if (e.st === 0x90 && e.b) { const n = { tick: e.t, s: sec(e.t), p: e.a, v: e.b, off: null }; open.set(e.a, n); notes.push(n); }
    else if (e.st === 0x80 || e.st === 0x90) { const n = open.get(e.a); if (n) { n.off = sec(e.t); open.delete(e.a); } }
    else if (e.st === 0xb0 && e.a === 64) pedal.push({ s: sec(e.t), v: e.b });
  }
  return { ppq, notes: notes.filter((n) => n.off !== null), pedal };
}

export const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
export const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
export const quant = (a, qs = [0.1, 0.25, 0.5, 0.75, 0.9]) => { const s = [...a].sort((x, y) => x - y); return qs.map((q) => +(s[Math.floor(q * (s.length - 1))] ?? NaN).toFixed(3)); };
/** How much one value tells you about the next, from -1 to 1. */
export const lag1 = (a) => { const m = mean(a); let n = 0; let d = 0; a.forEach((x, i) => { d += (x - m) ** 2; if (i) n += (x - m) * (a[i - 1] - m); }); return d ? n / d : 0; };
