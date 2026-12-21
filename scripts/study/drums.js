// Where professional drummers put each hit against the click, and how hard.
// node scripts/study/drums.js <groove folder with info.csv>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMidi, mean, sd, lag1 } from './read.js';

const PIECE = { 36: 'kick', 38: 'snare', 40: 'snare', 37: 'rim', 42: 'hat', 22: 'hat', 46: 'openhat', 26: 'openhat', 44: 'pedalhat', 51: 'ride', 59: 'ride', 53: 'ride' };
const root = process.argv[2];
const rows = readFileSync(join(root, 'info.csv'), 'utf8').trim().split('\n').slice(1).map((l) => l.split(','));
const FAM = [['jazz', /^jazz/], ['hiphop', /^hiphop/], ['shuffle', /shuffle/], ['funk', /^(funk|soul|neworleans)/], ['pop', /^pop|^gospel|^country/], ['reggae', /^reggae/], ['latin', /^latin/], ['rock', /^(rock|punk)/]];
const by = {};
for (const r of rows) {
  if (r[5] !== 'beat' || r[6] !== '4-4') continue;
  const fam = FAM.find(([, re]) => re.test(r[3]))?.[0];
  if (!fam) continue;
  const { ppq, notes } = readMidi(readFileSync(join(root, r[7])));
  const bpm = +r[4]; const ms = 60000 / bpm / ppq;
  const hits = notes.filter((n) => PIECE[n.p]).map((n) => { const g = Math.round((n.tick / ppq) * 4); return { piece: PIECE[n.p], g, pos: g % 16, off: (n.tick - (g * ppq) / 4) * ms, frac: n.tick / ppq, v: n.v }; });
  if (hits.length < 60) continue;
  const F = (by[fam] ??= { takes: 0, own: [], loose: [], lag: [], vlag: [], cells: {}, vsd: [], swing8: [], swing16: [], hatkick: [], snkick: [] });
  F.takes++;
  const on = hits.filter((h) => h.pos % 4 === 0).map((h) => h.off);
  const own = mean(on); F.own.push(own);
  for (const h of hits) (F.cells[`${h.piece}:${h.pos}`] ??= []).push([h.off - own, h.v]);
  // Swing: where the off-beat falls between its neighbours
  const beatOf = (lo, hi, unit) => { const x = notes.map((n) => ((n.tick / ppq) % unit) / unit).filter((p) => p > lo && p < hi); return x.length > 12 ? mean(x) : null; };
  const s8 = beatOf(0.4, 0.8, 1); if (s8) F.swing8.push(s8);
  const s16 = beatOf(0.35, 0.8, 0.5); if (s16) F.swing16.push(s16);
  // What's left once each piece's usual place in the bar is taken out
  const cells = {}; for (const h of hits) (cells[`${h.piece}${h.pos}`] ??= []).push(h);
  const usual = Object.fromEntries(Object.entries(cells).map(([k, a]) => [k, [mean(a.map((h) => h.off)), mean(a.map((h) => h.v))]]));
  const e = hits.filter((h) => cells[`${h.piece}${h.pos}`].length > 3).map((h) => ({ t: h.off - usual[`${h.piece}${h.pos}`][0], v: h.v - usual[`${h.piece}${h.pos}`][1] }));
  if (e.length > 30) { F.loose.push(sd(e.map((x) => x.t))); F.lag.push(lag1(e.map((x) => x.t))); F.vsd.push(sd(e.map((x) => x.v))); F.vlag.push(lag1(e.map((x) => x.v))); }
  const kick = new Map(hits.filter((h) => h.piece === 'kick').map((h) => [h.g, h.off]));
  for (const h of hits) if (kick.has(h.g)) { if (h.piece === 'hat' || h.piece === 'ride') F.hatkick.push(h.off - kick.get(h.g)); }
}
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
for (const [fam, F] of Object.entries(by)) {
  console.log(`\n== ${fam}: ${F.takes} takes | loose ${mean(F.loose).toFixed(1)} ms, lag1 ${mean(F.lag).toFixed(2)} | vel sd ${mean(F.vsd).toFixed(1)}, lag1 ${mean(F.vlag).toFixed(2)} | swing8 ${med(F.swing8)?.toFixed(3)} swing16 ${med(F.swing16)?.toFixed(3)} | own offset ${mean(F.own).toFixed(1)} | hat-kick ${mean(F.hatkick).toFixed(1)}`);
  for (const piece of ['kick', 'snare', 'rim', 'hat', 'openhat', 'pedalhat', 'ride']) {
    const n = Array.from({ length: 16 }, (_, p) => F.cells[`${piece}:${p}`] ?? []);
    const all = n.reduce((s, a) => s + a.length, 0);
    if (all < 100) continue;
    console.log(piece.padEnd(9), 'vel', n.map((a) => (a.length > 15 ? String(Math.round(med(a.map((x) => x[1])))) : '.').padStart(4)).join(''));
    console.log(' '.repeat(9), 'ms ', n.map((a) => (a.length > 15 ? String(Math.round(med(a.map((x) => x[0])))) : '.').padStart(4)).join(''));
    console.log(' '.repeat(9), '%  ', n.map((a) => String(Math.round((100 * a.length) / all)).padStart(4)).join(''));
  }
}
