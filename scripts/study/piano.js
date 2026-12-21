// What concert pianists do with timing, touch and pedal.
// node scripts/study/piano.js <folder of MAESTRO v3 .midi files>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMidi, mean, sd, quant, lag1 } from './read.js';

const files = readdirSync(process.argv[2], { recursive: true }).filter((f) => /\.midi?$/.test(f));
const spread = [], topLead = [], bassLead = [], topLoud = [], bassLoud = [], gapsNorm = [];
const lift = [], press = [], rampDown = [], rampUp = [], depth = [], downShare = [];
const runErr = [], runLag = [], runV = [], runVlag = [], perPitch = [], hold = [], drift = [], topStep = [], noteV = [], chordJit = [];
for (const f of files) {
  const { notes, pedal } = readMidi(readFileSync(join(process.argv[2], f)));
  if (notes.length < 50) continue;
  notes.sort((a, b) => a.s - b.s);
  noteV.push(...notes.filter((_, i) => i % 50 === 0).map((n) => n.v));
  const groups = [];
  for (const n of notes) { const g = groups.at(-1); if (g && n.s - g[0].s < 0.05) g.push(n); else groups.push([n]); }
  for (const g of groups) {
    if (g.length < 3 || g.length > 7) continue;
    const byP = [...g].sort((a, b) => a.p - b.p);
    const top = byP.at(-1), low = byP[0], mid = byP.slice(1, -1);
    if (top.p - low.p < 7) continue;
    spread.push((Math.max(...g.map((n) => n.s)) - g[0].s) * 1000);
    topLead.push((mean(mid.map((n) => n.s)) - top.s) * 1000);
    bassLead.push((mean(mid.map((n) => n.s)) - low.s) * 1000);
    topLoud.push(top.v - mean(mid.map((n) => n.v)));
    bassLoud.push(low.v - mean(mid.map((n) => n.v)));
  }
  // Slow swells: loudness averaged over two seconds
  const win = new Map(); for (const n of notes) { const k = Math.floor(n.s / 2); win.set(k, [...(win.get(k) ?? []), n.v]); }
  const w = [...win.values()].filter((x) => x.length > 3).map(mean); if (w.length > 8) { drift.push(sd(w)); topStep.push(lag1(w)); }
  // Even runs of single notes: how even are they really?
  let run = [];
  const flush = () => {
    if (run.length >= 12) {
      const n = run.length; const mi = (n - 1) / 2;
      const ts = run.map((g) => g.s); const mt = mean(ts);
      // take out the tempo and any steady speeding up, leaving the looseness
      const X = ts.map((_, i) => i - mi), Q = X.map((x) => x * x - mean(X.map((y) => y * y)));
      const b1 = ts.reduce((s, t, i) => s + t * X[i], 0) / X.reduce((s, x) => s + x * x, 0);
      const b2 = ts.reduce((s, t, i) => s + t * Q[i], 0) / Q.reduce((s, x) => s + x * x, 0);
      const e = ts.map((t, i) => (t - mt - b1 * X[i] - b2 * Q[i]) * 1000);
      runErr.push(sd(e) / (b1 * 1000)); chordJit.push(sd(e)); runLag.push(lag1(e));
      const vs = run.map((g) => g.v); runV.push(sd(vs)); runVlag.push(lag1(vs));
      const mp = mean(run.map((g) => g.p)), mv = mean(vs); const pp = run.reduce((s, g) => s + (g.p - mp) ** 2, 0);
      if (pp > 50) perPitch.push(run.reduce((s, g) => s + (g.p - mp) * (g.v - mv), 0) / pp);
      run.slice(0, -1).forEach((g, i) => hold.push((g.off - g.s) / (run[i + 1].s - g.s)));
    }
    run = [];
  };
  for (const g of groups) {
    if (g.length > 1) { flush(); continue; }
    const n = g[0];
    if (run.length > 1) { const d = run.at(-1).s - run.at(-2).s, e = n.s - run.at(-1).s; if (e / d > 1.4 || e / d < 0.7 || e > 0.6) flush(); }
    run.push(n);
  }
  flush();
  // Pedal: when it lifts and comes back, against the nearest new bass note
  const bass = groups.filter((g, i) => { const low = Math.min(...g.map((n) => n.p)); return low < 53 && (i === 0 || true); }).map((g) => g[0].s);
  let down = false, was = 0, up = null, on = 0, since = 0, from = null, peak = 0, j = 0;
  for (const m of pedal) {
    if (was < 10 && m.v >= 10) from = m.s;
    if (!down && m.v >= 64) {
      down = true; since = m.s; peak = m.v;
      if (from !== null) rampDown.push((m.s - from) * 1000);
      if (up !== null && m.s - up < 0.6) {
        while (j < bass.length - 1 && bass[j + 1] <= up + 0.12) j++;
        const b = [bass[j - 1], bass[j], bass[j + 1]].filter((x) => x !== undefined).sort((x, y) => Math.abs(x - up) - Math.abs(y - up))[0];
        if (Math.abs(b - up) < 0.25) { lift.push((up - b) * 1000); press.push((m.s - b) * 1000); }
      }
    } else if (down && m.v < 64) { down = false; up = m.s; on += m.s - since; depth.push(peak); rampUp.push(0); }
    if (down) peak = Math.max(peak, m.v);
    was = m.v;
  }
  downShare.push(on / notes.at(-1).s);
}
const say = (n, a) => console.log(n.padEnd(44), 'mean', mean(a).toFixed(3).padStart(8), ' 10/25/50/75/90%', quant(a).join(' '), ' n', a.length);
say('chord spread, ms', spread); say('top note ahead of middle, ms', topLead); say('bass ahead of middle, ms', bassLead);
say('top note louder than middle', topLoud); say('bass louder than middle', bassLoud);
say('note velocity', noteV); say('slow swell sd (2 s)', drift); say('slow swell lag1', topStep);
say('run looseness, ms', chordJit); say('run looseness, share of step', runErr); say('run looseness lag1', runLag);
say('run velocity sd', runV); say('run velocity lag1', runVlag); say('velocity per semitone', perPitch); say('hold / step', hold);
say('pedal lift after bass, ms', lift); say('pedal back after bass, ms', press); say('gap, ms', press.map((x, i) => x - lift[i])); say('ramp 10 to 64, ms', rampDown); say('depth', depth); say('share of time down', downShare);
