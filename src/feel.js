// How people actually play, measured from recordings by scripts/study.
//
// PIANO: 1,276 performances in MAESTRO v3 (concert pianists on Disklaviers).
// DRUMS: the 4/4 beats in the Groove MIDI Dataset v1 (drummers playing to a click).
// FADES: solo string, wind and brass players in URMP. STRUM: guitarists in GuitarSet.
// These are averages and spreads taken from the recordings; no recorded notes are
// copied. docs/feel.md lists what was measured and how.

export const PIANO = {
  noteMs: 9, // how far single notes in an even run stray from it
  noteLag: 0.2, // and how much one note's error carries to the next
  touch: 6.6, // spread of loudness within a run
  touchLag: 0.28,
  perSemitone: 0.33, // higher notes in a line are played louder
  chordMs: 10.7, // per finger; gives the measured 22 ms from first to last note of a chord
  topEarly: 7, // the top note leads the middle of the chord
  topLoud: 10,
  bassLoud: -3,
  hold: 0.9, // key held, as a share of the time to the next note
  holdSpread: 0.25,
  pedalLift: 21, // ms after the new chord's bass
  pedalSpread: 30,
  swellLag: 0.67, // two-second stretches of loud and soft
};

// The band leaning ahead of the click and behind it together, then each player's own share
export const BAND = { driftMs: 10, driftLag: 0.6, drumMs: 9, drumLag: 0.2 };

// Median loudness and ms from the click for each sixteenth of the bar. Drummers' own
// overall lead or lag is taken out. Cells with too few hits are filled from their neighbours.
export const DRUMS = {
  pop: {
    kick: [[72, 50, 60, 52, 66, 50, 56, 50, 70, 50, 58, 52, 66, 52, 56, 58], [0, 6, 1, 8, 0, 12, 4, 12, -1, 4, -4, 8, 0, 14, -3, 14]],
    snare: [[36, 27, 60, 40, 118, 43, 60, 34, 80, 30, 60, 43, 122, 50, 70, 34], [4, 14, -2, 11, 1, 14, 1, 15, -3, 9, -5, 7, 1, 7, 3, 16]],
    hat: [[113, 40, 49, 47, 120, 45, 43, 45, 113, 45, 44, 45, 122, 50, 47, 52], [3, 4, -4, 2, 8, 5, 1, 2, 6, 5, 0, 6, 5, 9, 0, 2]],
  },
  rock: {
    kick: [[84, 40, 67, 52, 76, 45, 62, 55, 80, 46, 66, 58, 76, 53, 62, 56], [-1, -3, -1, -4, 2, 9, 0, 2, 0, 11, 1, -8, 1, 13, -1, 3]],
    snare: [[45, 38, 54, 46, 125, 45, 70, 38, 90, 46, 66, 60, 125, 50, 84, 43], [-2, 10, 1, 2, 3, 1, 4, 9, 1, 10, 2, 1, 3, 4, 1, 5]],
    hat: [[92, 43, 69, 55, 108, 49, 69, 55, 90, 52, 74, 55, 109, 49, 68, 54], [2, 11, 1, -5, 4, 10, 5, -6, 3, 14, 2, -3, 4, 12, 5, -5]],
  },
  funk: {
    kick: [[74, 40, 60, 54, 60, 56, 52, 52, 68, 48, 60, 54, 60, 54, 54, 48], [0, -9, -4, 18, 2, 18, 0, 20, -1, 8, -4, 20, -4, 9, -6, 12]],
    snare: [[32, 36, 40, 60, 121, 47, 52, 43, 38, 42, 45, 50, 123, 48, 70, 38], [-12, 22, -7, 23, 5, 26, -4, 20, -10, 17, -9, 15, 2, 17, -2, 21]],
    hat: [[84, 34, 55, 35, 100, 34, 55, 41, 80, 37, 62, 35, 92, 36, 58, 40], [6, 7, 1, 4, 7, 12, 6, 14, 3, 5, 0, 4, 6, 6, 5, 7]],
  },
  hiphop: {
    kick: [[82, 50, 70, 60, 64, 54, 66, 48, 76, 50, 70, 58, 68, 56, 66, 46], [-3, 16, -2, 3, -6, 5, 2, 24, -3, -4, -5, 11, -8, 6, -4, 20]],
    snare: [[50, 36, 56, 32, 124, 35, 30, 39, 60, 37, 80, 38, 125, 50, 90, 39], [-10, 24, 5, 11, 3, 22, -8, 26, -7, 20, -3, 14, 1, 18, -5, 22]],
    hat: [[100, 40, 53, 37, 110, 43, 61, 37, 95, 47, 66, 37, 112, 43, 69, 45], [2, 2, 1, 3, 9, 6, 3, -1, 3, 1, 0, -4, 2, 6, 2, 2]],
  },
  jazz: {
    kick: [[52, 40, 50, 42, 44, 42, 46, 44, 52, 42, 46, 42, 46, 42, 44, 44], [-1, 8, 6, 0, 0, 7, 10, 1, 1, -3, 8, -3, -2, 8, 12, 10]],
    snare: [[60, 38, 40, 43, 75, 37, 47, 45, 58, 42, 48, 45, 78, 42, 51, 48], [1, 12, 8, 2, 1, 10, 7, 5, -1, 10, 8, 3, 2, 10, 9, 0]],
    // Ride: the lean on two and four, and the skip note just under them
    hat: [[68, 56, 64, 57, 82, 60, 66, 62, 68, 60, 66, 56, 84, 58, 67, 60], [2, 7, 4, 2, 5, 10, 8, -5, 2, 8, 1, 1, 1, 9, 8, -4]],
  },
  latin: {
    kick: [[62, 30, 38, 46, 56, 32, 42, 40, 60, 40, 42, 46, 58, 40, 42, 40], [5, -12, 7, -6, 3, -10, 9, -12, 7, -8, 6, -8, 3, -10, 8, -12]],
    snare: [[61, 50, 45, 71, 57, 42, 67, 62, 51, 76, 45, 64, 58, 46, 50, 68], [1, 2, -4, -8, 1, 0, -9, -12, -3, 3, -4, -14, -2, -2, -5, -14]],
    hat: [[72, 38, 54, 72, 66, 40, 57, 55, 66, 50, 54, 66, 68, 45, 60, 52], [6, 12, 1, 4, 1, 7, -4, -3, -3, 9, -4, -12, -2, 8, -4, -12]],
  },
};
export const DRUM_FAMILY = { ballad: 'pop', pop: 'pop', rock: 'rock', house: 'pop', hiphop: 'hiphop', funk: 'funk', bossa: 'latin', reggae: 'funk', jazz: 'jazz' };

// Loudness in decibels across a held note, against its loudest stretch, in ten steps.
// joined: into another note. last: before a rest. phrase: note by note between rests.
// Brass players showed no common shape on joined notes, so those stay level.
// join: ms of gap still meant as a slur. breath: seconds before one is needed.
export const FADES = {
  strings: { joined: [-2, -1.8, -0.8, -0.6, -0.8, -1.4, -2.2, -2.5, -2.1, -1.5], last: [-1.4, -0.8, -0.5, -0.2, -0.1, -0.7, -2, -2.8, -4.4, -6.7], phrase: [-1.6, 0, 0.5, 0.5, 0.2, 1.1, -4.1], join: 100 },
  wind: { joined: [-1.7, -0.9, -0.5, -0.7, -0.9, -1, -1.1, -1.2, -0.8, -0.5], last: [-0.5, -0.1, -0.1, -0.4, -0.5, -1.2, -1.8, -3.2, -4.2, -5], phrase: [-0.1, 0.5, 0.4, 0.8, 0.3, 0, -2.6], join: 80, breath: 13 },
  brass: { joined: [-0.2, 0, 0, 0, 0, 0, 0, 0, -0.2, -0.4], last: [0.4, -0.2, -0.3, -0.3, -0.6, -1, -1.3, -1.9, -3.1, -6], phrase: [0, 0.3, 0, 0.4, 0.5, 0, -1.5], join: 40, breath: 8.5 },
  // Not measured: a slow bloom for pads, and for organ only the foot leaning on the swell pedal.
  // lap: ms a note that changes lasts into the next one, while others are held on
  pad: { joined: [-3, -1.6, -0.6, 0, 0, 0, -0.4, -0.9, -1.4, -2], last: [-3, -1.6, -0.6, 0, 0, -0.4, -1.2, -2.4, -4, -6], phrase: [-1, 0, 0.5, 0.5, 0.5, 0, -1.5], lap: 140 },
  organ: { joined: [0, 0], last: [0, 0], phrase: [-1, 0, 0.5, 0.5, 0.5, 0, -1], lap: 20 },
};
// Bowed and blown notes held for less than `share` of the time to the next, and under `ms`, are played
// detached. Under `quick` ms every note is short, and a gap over `gap` ms is enough. All of these stay level instead of swelling.
export const SHORT = { quick: 250, gap: 30, ms: 600, share: 0.75 };
// ms from string to string, and how much that varies from one strum to the next (as a log)
export const STRUM = { perString: 7.6, spread: 0.45 };

/** A bell-curve random number: usually near 0, rarely past 2. */
export const gauss = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

/** Looseness that wanders: each value leans on the one before, as players do. */
export function wander(rand, lag) {
  let x = gauss(rand);
  return () => (x = x * lag + gauss(rand) * Math.sqrt(1 - lag * lag));
}

/** A slow wander over time, smooth between points `every` apart. */
export function swell(rand, lag, every, until) {
  const next = wander(rand, lag);
  const at = Array.from({ length: Math.ceil(until / every) + 2 }, next);
  return (t) => {
    const i = Math.floor(t / every);
    const f = (1 - Math.cos((t / every - i) * Math.PI)) / 2;
    return at[i] * (1 - f) + at[i + 1] * f;
  };
}
