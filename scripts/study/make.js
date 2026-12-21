// Exports Midigen's own playing so the other scripts here can measure it the same way.
// node scripts/study/make.js <new folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generate, starterSong, newPart } from '../../src/engine.js';
import { toMidi } from '../../src/midi.js';
import { BEATS } from '../../src/presets.js';

const root = process.argv[2];
for (const d of ['piano', 'drums/x']) mkdirSync(join(root, d), { recursive: true });
const rows = ['drummer,session,id,style,bpm,beat_type,time_signature,midi_filename'];
const fam = { ballad: 'pop', pop: 'pop', rock: 'rock', house: 'pop', hiphop: 'hiphop', funk: 'funk', bossa: 'latin', reggae: 'reggae', jazz: 'jazz' };
for (let seed = 1; seed <= 12; seed++) {
  for (const style of ['ballad', 'comp', 'pulse', 'arpUpDown', 'arpRandom', 'hold']) {
    const s = { ...starterSong('lateNight'), seed, bpm: 80, groove: 'straight', swing: 50, parts: [newPart('piano', 1, { style, density: style === 'hold' ? 1 : 2 })] };
    s.chords = [...s.chords, ...s.chords, ...s.chords];
    writeFileSync(join(root, 'piano', `${style}-${seed}.mid`), toMidi(generate(s)));
  }
  for (const beat of Object.keys(fam)) {
    if (BEATS[beat].meter[1] !== 4) continue;
    const s = { ...starterSong('lofi'), beat, seed, bpm: 100, groove: 'straight', swing: 50, mood: 'dark', parts: [newPart('drums', 1)] };
    s.chords = Array.from({ length: 16 }, () => ({ n: 'C', len: 4, nudge: 0 }));
    writeFileSync(join(root, 'drums/x', `${beat}-${seed}.mid`), toMidi(generate(s)));
    rows.push(`x,x,x/${beat}-${seed},${fam[beat]},100,beat,4-4,x/${beat}-${seed}.mid`);
  }
}
writeFileSync(join(root, 'drums/info.csv'), rows.join('\n'));
