// Runs the fixer over the drummers' own takes: good playing should hardly move.
// node scripts/study/check-fix.js <groove folder>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMidi } from '../../src/read.js';
import { fixPart } from '../../src/fix.js';
import { quant } from './read.js';

const root = process.argv[2];
const b = []; const a = []; const moved = []; let free = 0; let n = 0; const grids = {};
for (const l of readFileSync(join(root, 'info.csv'), 'utf8').trim().split('\n').slice(1)) {
  const r = l.split(',');
  if (r[5] !== 'beat') continue;
  const f = readMidi(readFileSync(join(root, r[7])));
  const p = f.parts[0];
  if (p.notes.length < 60) continue;
  const ms = 60000 / +r[4] / f.ppq;
  const { report } = fixPart(p.notes, p.cc, { inst: 'drums', amount: 100, pedal: false, ppq: f.ppq, length: f.length, msPerTick: () => ms });
  n++; if (report.free) free++; b.push(report.before); a.push(report.after); moved.push(report.moved / p.notes.length); grids[report.grid.id] = (grids[report.grid.id] ?? 0) + 1;
}
console.log('takes', n, 'judged off the click', free, 'grids', grids);
console.log('ms from the grid before', quant(b).join(' '), '| after', quant(a).join(' '), '| share of notes moved', quant(moved).join(' '));
