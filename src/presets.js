// What each instrument, mood, groove and beat means to the engine.
// Times inside patterns are sixteenths: "X" accent, "x" hit, "-" hold, "." rest.

// fade: which of feel.js's FADES it follows, for sounds that can swell while held.
// solo: usually one note at a time. slow: too soft an attack for quick notes.
// gm: General MIDI program, 0-based. size: most notes in a chord. vel: usual velocity.
export const INSTRUMENTS = {
  piano: { name: 'Piano', gm: 0, sound: 'keys', center: 64, lo: 48, hi: 84, size: 4, vel: 74, left: 43, pedal: true, style: 'ballad' },
  epiano: { name: 'Electric piano', gm: 4, sound: 'ep', center: 62, lo: 48, hi: 82, size: 4, vel: 70, left: 43, pedal: true, style: 'comp' },
  organ: { name: 'Organ', gm: 16, sound: 'organ', center: 62, lo: 48, hi: 80, size: 4, vel: 78, pedal: false, fade: 'organ', style: 'hold' },
  guitar: { name: 'Guitar', gm: 25, sound: 'pluck', center: 57, lo: 40, hi: 79, size: 5, vel: 76, pedal: false, style: 'strum' },
  strings: { name: 'Strings', gm: 48, sound: 'strings', center: 62, lo: 45, hi: 86, size: 4, vel: 66, pedal: false, fade: 'strings', style: 'hold' },
  brass: { name: 'Brass', gm: 61, sound: 'brass', center: 60, lo: 46, hi: 79, size: 3, vel: 80, pedal: false, fade: 'brass', solo: true, style: 'hold' },
  wind: { name: 'Flute, sax and other winds', gm: 73, sound: 'wind', center: 72, lo: 58, hi: 91, size: 3, vel: 72, pedal: false, fade: 'wind', solo: true, style: 'melody' },
  pad: { name: 'Synth pad', gm: 89, sound: 'pad', center: 62, lo: 45, hi: 84, size: 4, vel: 62, pedal: false, fade: 'pad', slow: true, style: 'hold' },
  pluck: { name: 'Synth pluck', gm: 84, sound: 'synth', center: 69, lo: 52, hi: 91, size: 4, vel: 74, pedal: false, style: 'arpUp' },
  lead: { name: 'Synth lead', gm: 81, sound: 'lead', center: 74, lo: 60, hi: 91, size: 3, vel: 82, pedal: false, solo: true, style: 'melody' },
  bass: { name: 'Bass', gm: 33, sound: 'bass', center: 38, lo: 28, hi: 52, size: 1, vel: 86, pedal: false, bass: true, style: 'follow' },
  synthbass: { name: 'Synth bass', gm: 38, sound: 'sbass', center: 36, lo: 28, hi: 50, size: 1, vel: 90, pedal: false, bass: true, style: 'octaves' },
  drums: { name: 'Drums', gm: 0, sound: 'drums', center: 0, lo: 0, hi: 127, size: 1, vel: 88, pedal: false, drums: true, style: 'kit' },
};

export const STYLES = {
  hold: 'Sustained chords',
  pulse: 'Block chords on the beat',
  short: 'Short, detached notes',
  comp: 'Rhythmic comping',
  ballad: 'Ballad, left and right hand',
  stride: 'Stride, bass then chord',
  strum: 'Strummed',
  arpUp: 'Arpeggio up',
  arpUpDown: 'Arpeggio up and down',
  arpRandom: 'Arpeggio, shuffled',
  alberti: 'Alberti, low high mid high',
  light: 'Light finger work',
  fancy: 'Fancy finger work',
  tinkle: 'Tinkles, high and soft',
  build: 'Building tension',
  melody: 'Melody line',
  follow: 'Follow the beat',
  roots: 'Long root notes',
  rootFifth: 'Root and fifth',
  octaves: 'Octave bounce',
  walking: 'Walking line',
  kit: 'Follow the beat',
};
const CHORDAL = ['hold', 'pulse', 'short', 'comp', 'ballad', 'stride', 'strum', 'arpUp', 'arpUpDown', 'arpRandom', 'alberti', 'light', 'fancy', 'tinkle', 'build', 'melody'];
const BASS = ['follow', 'roots', 'rootFifth', 'octaves', 'walking', 'arpUp', 'light', 'fancy', 'build'];
const DRUMMING = ['kit', 'light', 'fancy', 'build'];
export const stylesFor = (inst) => (INSTRUMENTS[inst].drums ? DRUMMING : INSTRUMENTS[inst].bass ? BASS : CHORDAL);

// One way of playing for the whole band, and what it means for each kind of player
export const PLAYING = {
  own: { name: 'What suits each instrument' },
  simple: { name: 'Simple chords', chords: 'hold', bass: 'roots', drums: 'kit' },
  arps: { name: 'Arpeggios', chords: 'arpUpDown', bass: 'arpUp', drums: 'kit' },
  light: { name: 'Light finger work', chords: 'light', bass: 'light', drums: 'light' },
  fancy: { name: 'Fancy finger work', chords: 'fancy', bass: 'fancy', drums: 'fancy' },
  tinkle: { name: 'Tinkles', chords: 'tinkle', bass: 'roots', drums: 'light' },
  build: { name: 'Building tension', chords: 'build', bass: 'build', drums: 'build' },
};
export const styleIn = (playing, inst) => {
  const I = INSTRUMENTS[inst];
  return PLAYING[playing]?.[I.drums ? 'drums' : I.bass ? 'bass' : 'chords'] ?? I.style;
};
/** The way of playing every part shares, or '' when they differ. */
export function playingOf({ parts, playing }) {
  const fits = (id) => parts.every((p) => p.style === styleIn(id, p.inst));
  return PLAYING[playing] && fits(playing) ? playing : Object.keys(PLAYING).find(fits) ?? '';
}

// vel: louder or softer. range: how far accents swing. shift: register in semitones.
// legato: note length. skip: chance of leaving out a weak note. roll: ms between
// the notes of a chord. colour: notes added to plain triads. open: spread voicings.
// prog: progressions, as semitones above the key note plus chord quality.
export const MOODS = {
  happy: { name: 'Happy', vel: 6, range: 1, shift: 3, legato: 0.85, skip: 0.05, roll: 0, colour: [9], open: false, mode: 'major',
    prog: ['0 7 9m 5', '0 5 7 5', '0 9m 5 7', '0 4m 5 7'] },
  sad: { name: 'Sad', vel: -12, range: 0.8, shift: -3, legato: 1, skip: 0.2, roll: 14, colour: [7], open: true, mode: 'minor',
    prog: ['0m 8 3 10', '0m 5m 8 7', '0m 10 8 7', '0m 7m 8 5m'] },
  dreamy: { name: 'Dreamy', vel: -10, range: 0.6, shift: 5, legato: 1, skip: 0.15, roll: 24, colour: [7, 9], open: true, mode: 'major',
    prog: ['0maj7 4m7 5maj7 5m6', '5maj7 0maj7 2m9 9m7', '0maj9 10maj7 5maj7 0maj9'] },
  romantic: { name: 'Romantic', vel: -4, range: 1.2, shift: 0, legato: 1, skip: 0.08, roll: 18, colour: [7], open: true, mode: 'major',
    prog: ['0maj7 9m7 2m7 7', '0 4 9m 5', '0maj7 0maj7 5maj7 5m6'] },
  chill: { name: 'Chill', vel: -8, range: 0.7, shift: 0, legato: 0.95, skip: 0.18, roll: 12, colour: [7, 9], open: false, mode: 'minor',
    prog: ['0m9 5m9 10 3maj7', '8maj7 7m7 0m9 0m9', '0m7 8maj7 3maj7 10'] },
  dark: { name: 'Dark', vel: 0, range: 1.1, shift: -7, legato: 0.95, skip: 0.1, roll: 0, colour: [], open: false, mode: 'minor',
    prog: ['0m 1 0m 7', '0m 8 5m 7', '0m 0m 8 1'] },
  epic: { name: 'Epic', vel: 14, range: 1.2, shift: -2, legato: 1, skip: 0, roll: 0, colour: [], open: true, mode: 'minor',
    prog: ['0m 8 3 10', '8 10 0m 0m', '0m 3 10 5'] },
  tense: { name: 'Tense', vel: 4, range: 1.4, shift: -4, legato: 0.55, skip: 0.05, roll: 0, colour: [7], open: false, mode: 'minor',
    prog: ['0m 1maj7 0m 7b9', '0m 6dim 5m 7', '0m 2m7b5 7 0m'] },
  energetic: { name: 'Energetic', vel: 14, range: 1.1, shift: 2, legato: 0.65, skip: 0, roll: 0, colour: [], open: false, mode: 'major',
    prog: ['9m 5 0 7', '0 10 5 0', '0 7 5 5'] },
};

// swing8 / swing16: where the off-beat falls, 0.5 is straight, 0.667 is triplets.
// late: ms behind the beat. off: extra ms on off-beats. ghost: how soft weak notes are.
export const GROOVES = {
  straight: { name: 'Straight', swing8: 0.5, swing16: 0.5, late: 0, off: 0, ghost: 0.86 },
  lightSwing: { name: 'Light swing', swing8: 0.57, swing16: 0.5, late: 4, off: 0, ghost: 0.82 },
  swing: { name: 'Swing', swing8: 0.645, swing16: 0.5, late: 6, off: 0, ghost: 0.8 },
  shuffle: { name: 'Shuffle', swing8: 0.667, swing16: 0.5, late: 0, off: 0, ghost: 0.7 },
  swing16: { name: 'Sixteenth swing', swing8: 0.5, swing16: 0.6, late: 4, off: 0, ghost: 0.76 },
  laidBack: { name: 'Laid back', swing8: 0.52, swing16: 0.54, late: 20, off: 6, ghost: 0.82 },
  drunk: { name: 'Loose lo-fi', swing8: 0.54, swing16: 0.58, late: 14, off: 14, ghost: 0.74 },
  pushed: { name: 'Pushed', swing8: 0.5, swing16: 0.5, late: -10, off: -4, ghost: 0.9 },
};

export const BEATS = {
  ballad: { name: 'Ballad', meter: [4, 4], comp: 'X-------x---x---', bass: 'X---------x-x---',
    kit: { kick: 'X.........x.....', rim: '....X.......X...', hat: 'x.x.x.x.x.x.x.x.' } },
  pop: { name: 'Pop', meter: [4, 4], comp: 'X--x--x---x-x---', bass: 'X-----x-X---x-x-',
    kit: { kick: 'X.....x.X.......', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.x.' } },
  rock: { name: 'Rock', meter: [4, 4], comp: 'X-x-x-x-X-x-x-x-', bass: 'X-x-x-x-X-x-x-x-',
    kit: { kick: 'X.......X.x.....', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.x.' } },
  house: { name: 'Four on the floor', meter: [4, 4], comp: '..x-..x-..x-..x-', bass: '..x-..x-..x-..xx',
    kit: { kick: 'X...X...X...X...', clap: '....X.......X...', openhat: '..X...X...X...X.', hat: 'x.x.x.x.x.x.x.x.' } },
  hiphop: { name: 'Hip-hop', meter: [4, 4], comp: 'X-----x---------X---------x-x---', bass: 'X--x------x-----X--x--x---x-----',
    kit: { kick: 'X..x......x.....X......x..x.....', snare: '....X.......X...', hat: 'X.x.X.x.X.x.X.xx' } },
  funk: { name: 'Funk', meter: [4, 4], comp: 'X..x..x...x..x..', bass: 'X..x..x.X..x.xx.',
    kit: { kick: 'X..x..x...x..x..', snare: '....X..x.x..X..x', hat: 'XxxxXxxxXxxxXxxx' } },
  bossa: { name: 'Bossa nova', meter: [4, 4], comp: 'X--x--x---x--x----x---x--x--x---', bass: 'X-----x-X-----x-',
    kit: { kick: 'X.....x.X.....x.', rim: 'X..x..x...x..x....x...x..x..x...', hat: 'x.x.x.x.x.x.x.x.' } },
  reggae: { name: 'Reggae', meter: [4, 4], comp: '....X-......X-..', bass: '..x-X-..x---x-..',
    kit: { kick: '........X.......', rim: '........X.......', hat: 'x.x.X.x.x.x.X.x.' } },
  film: { name: 'Film drums', meter: [4, 4], comp: 'X--x--x-X--x--x-', bass: 'X-------X-----x-',
    kit: { kick: 'X.......X.......', tom: 'x..x..x.x..x..xx' } },
  jazz: { name: 'Jazz ride', meter: [4, 4], comp: 'X-----x---------..x---------x---', bass: 'X---x---X---x---',
    kit: { ride: 'X...X.x.X...X.x.', pedalhat: '....x.......x...', kick: 'x...............' } },
  waltz: { name: 'Waltz', meter: [3, 4], comp: 'X---x---x---', bass: 'X-----------',
    kit: { kick: 'X...........', rim: '....x...x...', hat: 'x...x...x...' } },
  sixeight: { name: 'Rolling six', meter: [6, 8], comp: 'X---x-X---x-', bass: 'X-----X---x-',
    kit: { kick: 'X.........x.', snare: '......X.....', hat: 'X.x.x.X.x.x.' } },
};

export const DRUM_NOTES = { kick: 36, rim: 37, snare: 38, clap: 39, tom: 41, hat: 42, pedalhat: 44, openhat: 46, ride: 51, crash: 49 };

export const PEDAL_INPUTS = [
  { cc: 64, name: 'Sustain, the usual one' },
  { cc: 66, name: 'Sostenuto' },
  { cc: 67, name: 'Soft pedal' },
  { cc: 69, name: 'Hold 2' },
  { cc: 1, name: 'Mod wheel' },
  { cc: 4, name: 'Foot controller' },
  { cc: 11, name: 'Expression' },
];

const part = (inst, style, density = 1, level = 100, extra = {}) => ({ inst, style, density, level, ...extra });
// Also the styles a chord can be given: see playedIn
export const STARTERS = {
  lateNight: { name: 'Late-night piano', bpm: 72, mood: 'romantic', groove: 'laidBack', beat: 'ballad', text: 'Dm9 | G13 | Cmaj9 | Am7 | Dm9 | G7b9 | Cmaj7 | C6',
    parts: [part('piano', 'ballad'), part('bass', 'roots'), part('pad', 'hold', 1, 75)] },
  lofi: { name: 'Lo-fi loop', bpm: 80, mood: 'chill', groove: 'drunk', beat: 'hiphop', text: 'Fmaj9 | Em7 | Dm9 | Cmaj7',
    parts: [part('epiano', 'comp'), part('bass', 'follow'), part('drums', 'kit', 1, 90)] },
  house: { name: 'House stabs', bpm: 124, mood: 'energetic', groove: 'straight', beat: 'house', text: 'Am7 | Fmaj7 | Cmaj7 | G',
    parts: [part('piano', 'comp', 2), part('synthbass', 'follow'), part('pluck', 'arpUp', 2, 80), part('drums', 'kit')] },
  cinema: { name: 'Cinematic, sweeping', bpm: 90, mood: 'epic', groove: 'straight', beat: 'ballad', text: 'Dm | Bb | F | C | Dm | Bb | Gm | A',
    parts: [part('strings', 'hold'), part('piano', 'arpUpDown', 2, 85), part('synthbass', 'roots', 1, 90)] },
  intimate: { name: 'Cinematic, intimate', bpm: 68, mood: 'sad', groove: 'straight', beat: 'ballad', text: 'Am | F | C | G/B | Am | F | Dm | E',
    parts: [part('piano', 'light'), part('strings', 'hold', 0, 75), part('bass', 'roots', 0, 85)] },
  suspense: { name: 'Cinematic, suspense', bpm: 104, mood: 'tense', groove: 'straight', beat: 'film', text: 'Cm | Ab | Fm | G | Cm | Db | Fm | G7',
    parts: [part('strings', 'short', 2), part('piano', 'tinkle', 0, 80), part('synthbass', 'octaves', 1, 90), part('drums', 'light', 1, 80)] },
  trailer: { name: 'Cinematic, trailer', bpm: 140, mood: 'epic', groove: 'straight', beat: 'film', text: 'Em | C | G | D | Em | C | Am | B',
    parts: [part('strings', 'build', 2), part('brass', 'hold', 1, 105), part('piano', 'pulse', 1, 85), part('synthbass', 'follow', 1, 105), part('drums', 'kit', 2, 115)] },
  ambient: { name: 'Ambient', bpm: 64, mood: 'dreamy', groove: 'straight', beat: 'ballad', text: 'Fmaj9 | Cmaj7 | Am9 | Gsus4',
    parts: [part('pad', 'hold', 0), part('piano', 'tinkle', 0, 80), part('synthbass', 'roots', 0, 75)] },
  synthwave: { name: 'Synthwave', bpm: 104, mood: 'energetic', groove: 'straight', beat: 'rock', text: 'Am | F | C | G',
    parts: [part('synthbass', 'octaves', 2), part('pad', 'hold'), part('pluck', 'arpUpDown', 2, 85), part('drums', 'kit')] },
  folk: { name: 'Acoustic folk', bpm: 96, mood: 'happy', groove: 'lightSwing', beat: 'pop', text: 'G | D/F# | Em | C | G | C | D | G',
    parts: [part('guitar', 'strum'), part('piano', 'light', 0, 75), part('bass', 'rootFifth'), part('drums', 'light', 1, 70)] },
  soul: { name: 'Soul ballad', bpm: 66, mood: 'romantic', groove: 'straight', beat: 'sixeight', text: 'Cmaj7 | Em7 | Fmaj7 | G7 | Am7 | Dm7 | Fmaj7 | G7',
    parts: [part('epiano', 'ballad'), part('organ', 'hold', 1, 70), part('bass', 'follow'), part('drums', 'kit', 1, 80)] },
  jazz: { name: 'Jazz trio', bpm: 140, mood: 'chill', groove: 'swing', beat: 'jazz', text: 'Dm9 | G13 | Cmaj9 | A7b9 | Dm9 | G13 | Em7 | A7',
    parts: [part('piano', 'comp'), part('bass', 'walking'), part('drums', 'kit', 1, 80)] },
  funk: { name: 'Funk', bpm: 104, mood: 'energetic', groove: 'swing16', beat: 'funk', text: 'Em9 | A13 | Em9 | A13',
    parts: [part('epiano', 'comp', 2), part('guitar', 'short', 2, 75), part('bass', 'follow', 2), part('drums', 'kit', 2)] },
  reggae: { name: 'Reggae', bpm: 76, mood: 'happy', groove: 'shuffle', beat: 'reggae', text: 'G | C | D | C',
    parts: [part('guitar', 'comp'), part('organ', 'comp', 1, 75), part('bass', 'follow'), part('drums', 'kit')] },
  bossa: { name: 'Bossa trio', bpm: 132, mood: 'chill', groove: 'straight', beat: 'bossa', text: 'Dm7 | G7 | Cmaj7 | A7b13 | Dm7 | G7 | Cmaj7 | Cmaj7',
    parts: [part('guitar', 'comp'), part('bass', 'rootFifth'), part('drums', 'kit', 1, 70)] },
  waltz: { name: 'Slow waltz', bpm: 96, mood: 'dreamy', groove: 'straight', beat: 'waltz', text: 'Gmaj7 | Dmaj7 | Gmaj7 | Dmaj7',
    parts: [part('piano', 'stride'), part('lead', 'melody', 0, 80)] },
};

/**
 * How a part plays a chord that has one of the STARTERS as its style: as the same instrument
 * does there, or else one that plays alike. With neither, it goes on as it was.
 */
export function playedIn(id, part) {
  const kind = ({ drums, bass, solo, fade }) => [!!drums, !!bass, !!solo, !!fade].join();
  const like = STARTERS[id].parts;
  const p = like.find((x) => x.inst === part.inst) ?? like.find((x) => kind(INSTRUMENTS[x.inst]) === kind(INSTRUMENTS[part.inst]));
  return p ? { ...part, style: p.style, density: p.density } : part;
}
