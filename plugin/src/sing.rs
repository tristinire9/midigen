//! Follows the pitch of a voice, for the Create page to go with. It only says what pitch is
//! sounding every 10 ms, and where in the song. src/vocal.js makes notes of that.
//! The method is YIN: A. de Cheveigné and H. Kawahara, "YIN, a fundamental frequency estimator
//! for speech and music", 2002.
use crate::meter::Biquad;

/// Pitches to a second
pub const PER_SECOND: usize = 100;
/// An hour of song, as the meter keeps
const MOST: usize = 3600 * PER_SECOND;
/// How much sound is compared with itself, and the longest it's moved by: down to 65 Hz
const WIDE: usize = 384;
const FAR: usize = 185;
/// The shortest it's moved by: up to about 1100 Hz
const NEAR: usize = 10;
/// A dip this deep is the pitch, and later ones are only octaves of it
const DEEP: f32 = 0.15;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pitch {
    /// Where in the song, in beats
    pub beat: f64,
    /// In MIDI numbers, with decimals. 0 where there's none.
    pub key: f32,
    /// How sure it is, from 0 to 1
    pub clear: f32,
    /// dB
    pub level: f32,
}

pub struct Tracker {
    rate: f64,
    /// Every how many samples one is kept
    each: usize,
    filters: [Biquad; 2],
    /// The latest sound, thinned out
    past: Vec<f32>,
    /// Samples until the next is kept
    skip: usize,
    /// The song position the next sample should have, and the last place told
    expect: i64,
    told: i64,
    dips: Vec<f32>,
}

/// A low-pass at a quarter of the thinned-out rate, so nothing folds back onto the voice
fn smooth(rate: f64, hz: f64, q: f64) -> Biquad {
    let w = std::f64::consts::TAU * hz / rate;
    let (sin, cos) = w.sin_cos();
    let a0 = 1.0 + sin / (2.0 * q);
    Biquad { b: [(1.0 - cos) / 2.0 / a0, (1.0 - cos) / a0, (1.0 - cos) / 2.0 / a0], a: [-2.0 * cos / a0, (1.0 - sin / (2.0 * q)) / a0], z: [0.0; 2] }
}

impl Tracker {
    pub fn new(rate: f64) -> Self {
        let each = ((rate / 12000.0).round() as usize).max(1);
        let hz = (rate / each as f64 / 4.0).min(3000.0);
        // Two of these make a fourth-order Butterworth
        Self { rate, each, filters: [smooth(rate, hz, 0.5412), smooth(rate, hz, 1.3066)], past: Vec::with_capacity(4096), skip: 0, expect: i64::MIN, told: -1, dips: vec![0.0; FAR + 2] }
    }

    /// Hears some sound that starts at a sample and a beat of the song, with so many beats to a sample
    pub fn hear(&mut self, at: i64, (beat, by): (f64, f64), left: &[f32], right: &[f32], mut done: impl FnMut(usize, Pitch)) {
        if at != self.expect {
            self.past.clear();
            self.told = -1;
        }
        self.expect = at + left.len() as i64;
        let long = WIDE + FAR + 1;
        for (i, (&l, &r)) in left.iter().zip(right).enumerate() {
            let x = if l.is_finite() && r.is_finite() { (l + r) as f64 / 2.0 } else { 0.0 };
            let y = self.filters[0].run(x);
            let y = self.filters[1].run(y);
            if self.skip > 0 {
                self.skip -= 1;
                continue;
            }
            self.skip = self.each - 1;
            self.past.push(y as f32);
            if self.past.len() < long {
                continue;
            }
            // What was found is about the middle of the sound looked at
            let back = (long / 2 * self.each) as i64;
            let middle = at + i as i64 - back;
            let place = (middle as f64 * PER_SECOND as f64 / self.rate).floor() as i64;
            if place > self.told {
                self.told = place;
                if (0..MOST as i64).contains(&place) {
                    let from = self.past.len() - long;
                    let mut p = find(&self.past[from..], self.rate / self.each as f64, &mut self.dips);
                    p.beat = beat + (i as i64 - back) as f64 * by;
                    done(place as usize, p);
                }
            }
            if self.past.len() >= 4000 {
                self.past.drain(..self.past.len() - long);
            }
        }
    }
}

/// The pitch of a stretch of sound
fn find(x: &[f32], rate: f64, dips: &mut [f32]) -> Pitch {
    let power = x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32;
    let level = 10.0 * power.max(1e-12).log10();
    let none = Pitch { level, ..Default::default() };
    if level < -65.0 {
        return none;
    }
    // How unlike itself the sound is when moved along, against how unlike it was on average up to there
    let mut sum = 0.0;
    dips[0] = 1.0;
    for (by, dip) in dips.iter_mut().enumerate().skip(1) {
        let unlike: f32 = x[..WIDE].iter().zip(&x[by..]).map(|(a, b)| (a - b) * (a - b)).sum();
        sum += unlike;
        *dip = if sum > 0.0 { unlike * by as f32 / sum } else { 1.0 };
    }
    let lowest = |from: usize| {
        let mut i = from;
        while i < FAR && dips[i + 1] < dips[i] {
            i += 1;
        }
        i
    };
    let at = match (NEAR..FAR).find(|i| dips[*i] < DEEP) {
        Some(i) => lowest(i),
        None => (NEAR..FAR).min_by(|a, b| dips[*a].total_cmp(&dips[*b])).unwrap_or(NEAR),
    };
    if at <= NEAR || at >= FAR {
        return none;
    }
    // The true lowest point is between the samples
    let (a, b, c) = (dips[at - 1], dips[at], dips[at + 1]);
    let bend = a - 2.0 * b + c;
    let by = at as f32 + if bend > 0.0 { ((a - c) / (2.0 * bend)).clamp(-0.5, 0.5) } else { 0.0 };
    let hz = rate / by as f64;
    Pitch { beat: 0.0, key: (69.0 + 12.0 * (hz / 440.0).log2()) as f32, clear: (1.0 - b).clamp(0.0, 1.0), level }
}

/// The pitches heard on one channel, by their place in the song, so singing a part again replaces it
#[derive(Clone, Default)]
pub struct Sung {
    pub list: Vec<Pitch>,
}

impl Sung {
    pub fn keep(&mut self, place: usize, p: Pitch) {
        if self.list.len() <= place {
            if p.key == 0.0 {
                return;
            }
            self.list.resize(place + 1, Pitch::default());
        }
        self.list[place] = p;
    }

    /// As src/vocal.js takes it: [place, tick, pitch, clear, level] wherever there was one
    pub fn track(&self) -> Vec<(usize, f64, f32, f32, f32)> {
        let two = |x: f32| (x * 100.0).round() / 100.0;
        self.list.iter().enumerate().filter(|(_, p)| p.key > 0.0 && p.clear >= 0.6).map(|(i, p)| (i, (p.beat * 960.0).round(), two(p.key), two(p.clear), p.level.round())).collect()
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A voice-like sound: a buzz through two formants, with vibrato. Pitches are [seconds, key], and 0 is a breath.
    pub fn voice(notes: &[(f64, f64)], rate: f64) -> Vec<f32> {
        let (mut turn, mut out, mut noise) = (0.0f64, vec![], 1u32);
        for &(long, key) in notes {
            let n = (long * rate) as usize;
            for i in 0..n {
                let t = i as f64 / rate;
                noise = noise.wrapping_mul(1664525).wrapping_add(1013904223);
                let hiss = (noise >> 16) as f64 / 65536.0 - 0.5;
                if key == 0.0 {
                    out.push((hiss * 0.02) as f32);
                    continue;
                }
                let hz = 440.0 * 2f64.powf((key + 0.4 * (t * 5.5 * std::f64::consts::TAU).sin() * (t * 3.0).min(1.0) - 69.0) / 12.0);
                turn += hz / rate;
                let edge = (t / 0.02).min((long - t) / 0.02).clamp(0.0, 1.0);
                let buzz: f64 = (1..=20).map(|k| {
                    let f = hz * k as f64;
                    let formant = |at: f64, wide: f64| 1.0 / (1.0 + ((f - at) / wide).powi(2));
                    (turn * k as f64 * std::f64::consts::TAU).sin() * (formant(650.0, 120.0) + 0.5 * formant(1100.0, 150.0) + 0.05) / (k as f64).sqrt()
                }).sum();
                out.push((buzz * 0.2 * edge + hiss * 0.004) as f32);
            }
        }
        out
    }

    #[test]
    fn follows_a_voice_at_any_rate() {
        for rate in [44100.0, 48000.0, 96000.0] {
            // From a low man to a high woman
            let notes = [(0.5, 41.0), (0.3, 0.0), (0.5, 52.0), (0.5, 64.0), (0.5, 76.0), (0.5, 81.0)];
            let sound = voice(&notes, rate);
            let mut t = Tracker::new(rate);
            let mut sung = Sung::default();
            let by = 2.0 / rate; // 120 BPM
            for (i, c) in sound.chunks(500).enumerate() {
                let at = (i * 500) as i64;
                t.hear(at, (at as f64 * by, by), c, c, |place, p| sung.keep(place, p));
            }
            let mut from = 0.0;
            for (long, key) in notes {
                let inside: Vec<_> = sung.list.iter().enumerate().filter(|(i, _)| (from + 0.06..from + long - 0.06).contains(&(*i as f64 / 100.0))).map(|(i, p)| (i, *p)).collect();
                if key == 0.0 {
                    assert!(inside.iter().all(|(_, p)| p.clear < 0.6), "breath has no pitch");
                } else {
                    let right = inside.iter().filter(|(_, p)| p.clear > 0.6 && (p.key as f64 - key).abs() < 0.7).count();
                    assert!(right as f64 > inside.len() as f64 * 0.95, "{key} at {rate}: {right} of {}", inside.len());
                    let mean = inside.iter().map(|(_, p)| p.key as f64).sum::<f64>() / inside.len() as f64;
                    assert!((mean - key).abs() < 0.12, "{key} at {rate} came out {mean}");
                }
                for (i, p) in &inside {
                    assert!((p.beat - *i as f64 / 50.0).abs() < 0.025, "its place in beats matches its place in time");
                }
                from += long;
            }
        }
    }

    #[test]
    fn a_song_that_is_sung_becomes_notes_quickly() {
        // A phrase of eight seconds, over and over
        const ROUNDS: usize = 5;
        let phrase = [(0.4, 60.0), (0.2, 62.0), (0.6, 64.0), (0.15, 65.0), (0.15, 64.0), (0.9, 62.0), (0.6, 0.0), (1.0, 67.0), (0.5, 65.0), (1.5, 64.0), (2.0, 0.0)];
        let sound = voice(&phrase, 44100.0);
        let mut t = Tracker::new(44100.0);
        let mut sung = Sung::default();
        let by = 2.0 / 44100.0;
        let from = std::time::Instant::now();
        for round in 0..ROUNDS {
            for (i, c) in sound.chunks(128).enumerate() {
                let at = (round * sound.len() + i * 128) as i64;
                t.hear(at, (at as f64 * by, by), c, c, |place, p| sung.keep(place, p));
            }
        }
        let tracked = from.elapsed();
        let engine = crate::brain::Engine::new().unwrap();
        let from = std::time::Instant::now();
        if let Ok(p) = std::env::var("TRACK") { std::fs::write(p, serde_json::to_string(&sung.track()).unwrap()).unwrap(); }
        let m = engine.hear_voice(&sung).unwrap();
        println!("tracked in {tracked:?}, and made notes in {:?}", from.elapsed());
        assert!(from.elapsed().as_secs() < 12); // this is the slow, unoptimised build
        let want: Vec<i32> = phrase.iter().filter(|n| n.1 > 0.0).map(|n| n.1 as i32).collect();
        assert_eq!(m.notes.len(), want.len() * ROUNDS, "{:?}", &m.notes[..9]);
        for (i, n) in m.notes.iter().enumerate() {
            assert_eq!(n[2], want[i % want.len()], "note {i}");
        }
        let starts: Vec<i32> = phrase.iter().scan(0.0, |t, n| { let at = *t; *t += n.0; Some((at, n.1)) }).filter(|n| n.1 > 0.0).map(|n| (n.0 * 1920.0) as i32).collect();
        for (n, at) in m.notes.iter().zip(starts) {
            assert!((n[0] - at).abs() < 100, "{} for {at}", n[0]); // within 50 ms
        }
    }

    #[test]
    fn singing_it_again_replaces_it() {
        let mut s = Sung::default();
        s.keep(5, Pitch::default());
        assert!(s.list.is_empty());
        s.keep(5, Pitch { key: 60.0, clear: 0.9, ..Default::default() });
        assert_eq!(s.track().len(), 1);
        s.keep(5, Pitch::default());
        assert!(s.track().is_empty());
    }
}
