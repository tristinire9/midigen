// How tight the main hits are: spread of the middle half of each piece's hits,
// within a take, so fills and stray notes don't count.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMidi, quant } from './read.js';

const root = process.argv[2];
const out = { kick: [], backbeat: [], hat: [], hatVel: [], kickVel: [], backbeatVel: [] };
for (const l of readFileSync(join(root, 'info.csv'), 'utf8').trim().split('\n').slice(1)) {
  const r = l.split(',');
  if (r[5] !== 'beat' || r[6] !== '4-4') continue;
  const { ppq, notes } = readMidi(readFileSync(join(root, r[7])));
  const get = (ps, ok) => notes.filter((n) => ps.includes(n.p)).map((n) => ({ g: Math.round((n.tick / ppq) * 4), n })).filter((h) => ok(h.g % 16, h.n))
    .map((h) => [(h.n.tick / ppq - h.g / 4) * (60000 / +r[4]), h.n.v]);
  for (const [k, a] of [['kick', get([36], (p) => p === 0)], ['backbeat', get([38, 40], (p, n) => (p === 4 || p === 12) && n.v > 70)], ['hat', get([42, 22], (p) => p % 4 === 0)]]) {
    if (a.length < 12) continue;
    const iqr = (x) => { const [q1, q3] = quant(x, [0.25, 0.75]); return (q3 - q1) / 1.349; };
    out[k].push(iqr(a.map((x) => x[0]))); out[`${k}Vel`].push(iqr(a.map((x) => x[1])));
  }
}
for (const [k, a] of Object.entries(out)) console.log(k.padEnd(12), 'sd across takes 25/50/75%', quant(a, [0.25, 0.5, 0.75]).join(' '), 'takes', a.length);
