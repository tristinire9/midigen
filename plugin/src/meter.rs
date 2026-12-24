//! Measures sound: loudness, peaks, dynamics, tone and stereo. Everything is kept by its place
//! in the song, so playing a part again replaces what was heard there instead of counting twice.

/// Third-octave bands, from 25 Hz to 20 kHz
pub const BANDS: usize = 30;
/// Slices to a second
pub const PER_SECOND: usize = 10;
/// An hour of song. Anything later isn't kept.
const MOST: usize = 3600 * PER_SECOND;
const NOTHING: f64 = -120.0;

pub fn centre(band: usize) -> f64 {
    1000.0 * 2f64.powf((band as f64 - 16.0) / 3.0)
}

pub fn db(power: f64) -> f64 {
    if power > 1e-12 { 10.0 * power.log10() } else { NOTHING }
}

/// A tenth of a second. Powers are mean squares, with both sides added together.
#[derive(Clone, Copy, Debug, Default)]
pub struct Slice {
    /// K-weighted, as ITU-R BS.1770 has it
    pub loud: f32,
    pub left: f32,
    pub right: f32,
    pub cross: f32,
    /// Mean square of the louder side
    pub rms: f32,
    pub peak: f32,
    pub true_peak: f32,
    /// Samples at or past full scale
    pub clips: u32,
    /// Power below 120 Hz, and how much of it differs between the sides
    pub low: f32,
    pub low_side: f32,
    pub bands: [f32; BANDS],
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Biquad {
    pub(crate) b: [f64; 3],
    pub(crate) a: [f64; 2],
    pub(crate) z: [f64; 2],
}

impl Biquad {
    pub(crate) fn run(&mut self, x: f64) -> f64 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        y
    }
}

/// The two filters of K-weighting, worked out for any sample rate
fn k_weighting(rate: f64) -> [Biquad; 2] {
    let k = (std::f64::consts::PI * 1681.974450955533 / rate).tan();
    let (q, vh) = (0.7071752369554196, 10f64.powf(3.999843853973347 / 20.0));
    let vb = vh.powf(0.4996667741545416);
    let a0 = 1.0 + k / q + k * k;
    let shelf = Biquad {
        b: [(vh + vb * k / q + k * k) / a0, 2.0 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0],
        a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
        z: [0.0; 2],
    };
    let k = (std::f64::consts::PI * 38.13547087602444 / rate).tan();
    let q = 0.5003270373238773;
    let a0 = 1.0 + k / q + k * k;
    [shelf, Biquad { b: [1.0, -2.0, 1.0], a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0], z: [0.0; 2] }]
}

const TAPS: usize = 12;
/// Finds peaks between the samples by drawing three more in each gap
struct Between {
    taps: [[f32; TAPS]; 3],
    past: [[f32; TAPS]; 2],
    at: usize,
}

impl Between {
    fn new() -> Self {
        let mut taps = [[0.0; TAPS]; 3];
        for (p, row) in taps.iter_mut().enumerate() {
            let shift = (p + 1) as f64 / 4.0;
            for (i, t) in row.iter_mut().enumerate() {
                let x = (i as f64 - (TAPS / 2) as f64 + shift) * std::f64::consts::PI;
                let w = (x / (TAPS / 2) as f64 / 2.0).cos().powi(2);
                *t = (if x.abs() < 1e-9 { 1.0 } else { x.sin() / x } * w) as f32;
            }
            let sum: f32 = row.iter().sum();
            row.iter_mut().for_each(|t| *t /= sum);
        }
        Self { taps, past: [[0.0; TAPS]; 2], at: 0 }
    }
    fn run(&mut self, l: f32, r: f32) -> f32 {
        self.at = (self.at + 1) % TAPS;
        let mut top = 0f32;
        for (past, x) in self.past.iter_mut().zip([l, r]) {
            past[self.at] = x;
            top = top.max(x.abs());
            // Quiet neighbourhoods can't hide a peak worth finding
            for row in &self.taps {
                let y: f32 = row.iter().enumerate().map(|(i, t)| t * past[(self.at + TAPS - i) % TAPS]).sum();
                top = top.max(y.abs());
            }
        }
        top
    }
}

/// A plain power-of-two Fourier transform, in place
fn fft(re: &mut [f64], im: &mut [f64], turn: &[(f64, f64)]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut size = 2;
    while size <= n {
        let (half, step) = (size / 2, n / size);
        for from in (0..n).step_by(size) {
            for k in 0..half {
                let (c, s) = turn[k * step];
                let (a, b) = (from + k, from + k + half);
                let (x, y) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                (re[b], im[b]) = (re[a] - x, im[a] - y);
                (re[a], im[a]) = (re[a] + x, im[a] + y);
            }
        }
        size *= 2;
    }
}

pub struct Meter {
    hop: usize,
    mono: bool,
    filters: [[Biquad; 2]; 2],
    between: Between,
    /// The song position the next sample should have
    expect: i64,
    /// Whether the current slice was heard from its start
    whole: bool,
    now: Slice,
    sums: [f64; 4],
    left: Vec<f32>,
    right: Vec<f32>,
    re: Vec<f64>,
    im: Vec<f64>,
    window: Vec<f64>,
    turn: Vec<(f64, f64)>,
    /// For each frequency bin, its bands and its share in each
    share: Vec<[(usize, f64); 3]>,
    low_bins: usize,
}

impl Meter {
    pub fn new(rate: f64, mono: bool) -> Self {
        let hop = (rate / PER_SECOND as f64).round() as usize;
        let n = if hop.is_power_of_two() { hop } else { hop.next_power_of_two() / 2 };
        let wide = rate / n as f64;
        let share = (0..=n / 2).map(|k| {
            let (lo, hi) = ((k as f64 - 0.5).max(0.0) * wide, (k as f64 + 0.5) * wide);
            let mut out = [(0, 0.0); 3];
            let mut used = 0;
            for b in 0..BANDS {
                let (from, to) = (centre(b) * 2f64.powf(-1.0 / 6.0), centre(b) * 2f64.powf(1.0 / 6.0));
                let over = (hi.min(to) - lo.max(from)) / (hi - lo);
                if over > 0.0 && used < 3 {
                    out[used] = (b, over);
                    used += 1;
                }
            }
            out
        }).collect();
        let around = |i: usize| i as f64 / n as f64 * std::f64::consts::TAU;
        Self {
            hop, mono, filters: [k_weighting(rate); 2], between: Between::new(), expect: i64::MIN, whole: false, now: Slice::default(), sums: [0.0; 4],
            left: Vec::with_capacity(hop), right: Vec::with_capacity(hop), re: vec![0.0; n], im: vec![0.0; n],
            window: (0..n).map(|i| 0.5 - 0.5 * around(i).cos()).collect(), turn: (0..n / 2).map(|i| (around(i).cos(), -around(i).sin())).collect(),
            share, low_bins: (120.0 / wide) as usize,
        }
    }

    fn start(&mut self, whole: bool) {
        self.whole = whole;
        self.now = Slice::default();
        self.sums = [0.0; 4];
        self.left.clear();
        self.right.clear();
    }

    /// Hears some sound that starts at a sample of the song. For a mono track, give it twice.
    pub fn hear(&mut self, at: i64, left: &[f32], right: &[f32], mut done: impl FnMut(usize, Slice)) {
        if at != self.expect {
            self.start(false); // a jump, so what's half heard is no use
        }
        self.expect = at + left.len() as i64;
        // A mono track reaches both speakers 3 dB down, so together they're as loud as the track
        let scale = if self.mono { std::f32::consts::FRAC_1_SQRT_2 } else { 1.0 };
        for (i, (&l, &r)) in left.iter().zip(right).enumerate() {
            let t = at + i as i64;
            if t >= 0 && t % self.hop as i64 == 0 {
                self.start(true);
            }
            let (l, r) = if l.is_finite() && r.is_finite() { (l, r) } else { (0.0, 0.0) };
            let top = l.abs().max(r.abs());
            self.now.peak = self.now.peak.max(top);
            self.now.clips += (top >= 1.0) as u32;
            self.now.true_peak = self.now.true_peak.max(self.between.run(l, r));
            let (l, r) = (l * scale, r * scale);
            for (f, x) in self.filters.iter_mut().zip([l, r]) {
                let y = f[0].run(x as f64);
                self.sums[0] += f[1].run(y).powi(2);
            }
            self.sums[1] += (l * l) as f64;
            self.sums[2] += (r * r) as f64;
            self.sums[3] += (l * r) as f64;
            if self.whole {
                self.left.push(l);
                self.right.push(r);
                if self.left.len() == self.hop {
                    let place = (t / self.hop as i64) as usize;
                    let slice = self.finish();
                    done(place, slice);
                    self.start(false);
                }
            }
        }
    }

    fn finish(&mut self) -> Slice {
        let mut s = self.now;
        let [loud, left, right, cross] = self.sums.map(|x| (x / self.hop as f64) as f32);
        (s.loud, s.left, s.right, s.cross) = (loud, left, right, cross);
        s.rms = left.max(right) * if self.mono { 2.0 } else { 1.0 };
        // Both sides fit in one transform: left as the real part, right as the imaginary
        let n = self.re.len();
        let skip = (self.hop - n) / 2;
        let mut weight = 0.0;
        for i in 0..n {
            let w = self.window[i];
            weight += w * w;
            self.re[i] = self.left[skip + i] as f64 * w;
            self.im[i] = self.right[skip + i] as f64 * w;
        }
        fft(&mut self.re, &mut self.im, &self.turn);
        let mut bands = [0f64; BANDS];
        let (mut low, mut side) = (0.0, 0.0);
        for k in 1..=n / 2 {
            let m = n - k;
            let (a, b, c, d) = (self.re[k], self.im[k], self.re[m], self.im[m]);
            let half = if k == n / 2 { 0.5 } else { 1.0 };
            let power = (a * a + b * b + c * c + d * d) * half / (n as f64 * weight);
            for &(band, part) in self.share[k].iter().filter(|x| x.1 > 0.0) {
                bands[band] += power * part;
            }
            if k <= self.low_bins {
                // left minus right, from the two halves of the transform
                let (lr, li, rr, ri) = ((a + c) / 2.0, (b - d) / 2.0, (b + d) / 2.0, (c - a) / 2.0);
                low += power;
                side += ((lr - rr).powi(2) + (li - ri).powi(2)) / (n as f64 * weight);
            }
        }
        for (to, from) in s.bands.iter_mut().zip(bands) {
            *to = from as f32;
        }
        (s.low, s.low_side) = (low as f32, side as f32);
        s
    }
}

/// What has been heard of one channel
#[derive(Clone, Default)]
pub struct Take {
    pub slices: Vec<Option<Slice>>,
}

#[derive(Clone, Debug, Default)]
pub struct Report {
    pub seconds: f64,
    /// Time when it was playing, not resting
    pub active: f64,
    pub lufs: f64,
    pub loudest: f64,
    /// Loudness range, as EBU Tech 3342 has it
    pub range: f64,
    pub peak: f64,
    pub true_peak: f64,
    pub rms: f64,
    /// Usual peaks above the average level, leaving out the odd stray one
    pub crest: f64,
    /// How far the highest peak stands over the usual ones
    pub spike: f64,
    pub clips: u32,
    /// 1 when both sides match, 0 when they're unrelated, below 0 when they cancel
    pub correlation: f64,
    /// Right over left, dB
    pub lean: f64,
    /// Share of the sound below 120 Hz that differs between the sides
    pub low_side: f64,
    /// Share of the power in each band, dB
    pub bands: [f64; BANDS],
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    let at = p * (sorted.len() - 1) as f64;
    let (lo, hi) = (at.floor() as usize, at.ceil() as usize);
    sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo as f64)
}

const LUFS: f64 = -0.691;

impl Take {
    pub fn keep(&mut self, place: usize, slice: Slice) {
        if place >= MOST {
            return;
        }
        if self.slices.len() <= place {
            self.slices.resize(place + 1, None);
        }
        self.slices[place] = Some(slice);
    }

    /// Average K-weighted power over each run of slices that was heard without a gap
    fn runs(&self, long: usize, step: usize) -> Vec<f64> {
        self.slices.windows(long).step_by(step)
            .filter_map(|w| w.iter().map(|s| s.as_ref().map(|s| s.loud as f64)).sum::<Option<f64>>().map(|p| p / long as f64))
            .collect()
    }

    /// Quieter than this, a slice counts as a rest
    fn floor(&self) -> f64 {
        let l = gated(&self.runs(4, 1), -10.0).map_or(-70.0, |p| LUFS + db(p));
        10f64.powf(((l - 20.0).max(-70.0) - LUFS) / 10.0)
    }

    pub fn report(&self) -> Option<Report> {
        let whole = gated(&self.runs(4, 1), -10.0)?;
        let floor = self.floor();
        let on: Vec<&Slice> = self.slices.iter().flatten().filter(|s| s.loud as f64 >= floor).collect();
        if on.is_empty() {
            return None;
        }
        let sum = |f: fn(&Slice) -> f32| on.iter().map(|s| f(s) as f64).sum::<f64>();
        let mut r = Report {
            seconds: self.slices.iter().flatten().count() as f64 / PER_SECOND as f64,
            active: on.len() as f64 / PER_SECOND as f64,
            lufs: LUFS + db(whole),
            ..Default::default()
        };
        let long = self.runs(30, 10);
        r.loudest = LUFS + db(self.runs(30, 1).into_iter().fold(whole.min(1e-12), f64::max));
        if r.loudest < -70.0 {
            r.loudest = r.lufs;
        }
        let mut kept: Vec<f64> = match gated(&long, -20.0).map(|_| over(&long, -20.0)) {
            Some(l) => l.into_iter().map(db).collect(),
            None => vec![],
        };
        kept.sort_by(f64::total_cmp);
        if kept.len() > 1 {
            r.range = percentile(&kept, 0.95) - percentile(&kept, 0.10);
        }
        let all = self.slices.iter().flatten();
        r.peak = 2.0 * db(all.clone().map(|s| s.peak as f64).fold(0.0, f64::max));
        r.true_peak = 2.0 * db(all.clone().map(|s| s.true_peak as f64).fold(0.0, f64::max));
        r.clips = all.map(|s| s.clips).sum();
        r.rms = db(sum(|s| s.rms) / on.len() as f64);
        let mut tops: Vec<f64> = on.iter().map(|s| 2.0 * db(s.peak as f64)).collect();
        tops.sort_by(f64::total_cmp);
        let usual = percentile(&tops, 0.95);
        (r.crest, r.spike) = (usual - r.rms, r.peak - usual);
        let (left, right) = (sum(|s| s.left), sum(|s| s.right));
        r.correlation = if left > 1e-12 && right > 1e-12 { (sum(|s| s.cross) / (left * right).sqrt()).clamp(-1.0, 1.0) } else { 0.0 };
        r.lean = (db(right) - db(left)).clamp(-60.0, 60.0);
        r.low_side = (sum(|s| s.low_side) / sum(|s| s.low).max(1e-12)).clamp(0.0, 1.0);
        let mut bands = [0f64; BANDS];
        for s in &on {
            for (to, b) in bands.iter_mut().zip(s.bands) {
                *to += b as f64;
            }
        }
        let total = bands.iter().sum::<f64>().max(1e-12);
        r.bands = bands.map(|b| db(b / total));
        Some(r)
    }
}

/// The blocks that count: over -70 LUFS, and not too far under the average of those that are
fn over(blocks: &[f64], under: f64) -> Vec<f64> {
    let loud: Vec<f64> = blocks.iter().copied().filter(|p| LUFS + db(*p) > -70.0).collect();
    if loud.is_empty() {
        return loud;
    }
    let line = loud.iter().sum::<f64>() / loud.len() as f64 * 10f64.powf(under / 10.0);
    loud.into_iter().filter(|p| *p > line).collect()
}
fn gated(blocks: &[f64], under: f64) -> Option<f64> {
    let kept = over(blocks, under);
    (!kept.is_empty()).then(|| kept.iter().sum::<f64>() / kept.len() as f64)
}

/// Where two tracks get in each other's way
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clash {
    /// Hz
    pub from: f64,
    pub to: f64,
    /// Share of the time they play together that they clash
    pub share: f64,
}

/// Looks for a stretch of bands where both tracks are strong at the same moments. Gains are
/// what the faders do to each, as power.
pub fn clash(a: &Take, gain_a: f64, b: &Take, gain_b: f64) -> Option<Clash> {
    let (floor_a, floor_b) = (a.floor(), b.floor());
    let both: Vec<_> = a.slices.iter().zip(&b.slices).filter_map(|(x, y)| x.as_ref().zip(y.as_ref()))
        .filter(|(x, y)| x.loud as f64 >= floor_a && y.loud as f64 >= floor_b).collect();
    if both.len() < 2 * PER_SECOND {
        return None;
    }
    // A finished mix falls about 2 dB an octave in third-octave bands. Measured against that,
    // low notes don't hide everything above them.
    let tilt: [f64; BANDS] = std::array::from_fn(|i| 10f64.powf(0.2 * (i as f64 - 16.0) / 3.0));
    let mut hits = [0f64; BANDS];
    let step = (both.len() / 900).max(1);
    for (x, y) in both.iter().step_by(step) {
        let lift = |s: &Slice, g: f64| -> [f64; BANDS] { std::array::from_fn(|i| s.bands[i] as f64 * tilt[i] * g) };
        let (p, q) = (lift(x, gain_a), lift(y, gain_b));
        let (top_p, top_q) = (p.iter().copied().fold(0.0, f64::max), q.iter().copied().fold(0.0, f64::max));
        for i in 2..BANDS {
            // Each within 10 dB of its own strongest band, and within 8 dB of the other
            let strong = p[i] > top_p * 0.1 && q[i] > top_q * 0.1;
            if strong && p[i] < q[i] * 6.3 && q[i] < p[i] * 6.3 {
                hits[i] += 1.0;
            }
        }
    }
    let of = both.len().div_ceil(step) as f64;
    let top = (0..BANDS).max_by(|a, b| hits[*a].total_cmp(&hits[*b]))?;
    let share = hits[top] / of;
    if share < 0.4 {
        return None;
    }
    let (mut lo, mut hi) = (top, top);
    while lo > 0 && hits[lo - 1] > hits[top] * 0.7 { lo -= 1; }
    while hi + 1 < BANDS && hits[hi + 1] > hits[top] * 0.7 { hi += 1; }
    Some(Clash { from: centre(lo), to: centre(hi), share })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn play(rate: f64, seconds: f64, mono: bool, f: impl Fn(f64) -> (f64, f64)) -> Take {
        let mut m = Meter::new(rate, mono);
        let mut take = Take::default();
        let (l, r): (Vec<f32>, Vec<f32>) = (0..(rate * seconds) as usize).map(|i| f(i as f64 / rate)).map(|(l, r)| (l as f32, r as f32)).unzip();
        for (i, (l, r)) in l.chunks(441).zip(r.chunks(441)).enumerate() {
            m.hear(i as i64 * 441, l, r, |p, s| take.keep(p, s));
        }
        take
    }
    fn near(a: f64, b: f64, by: f64) {
        assert!((a - b).abs() <= by, "{a} should be {b}");
    }
    fn sine(hz: f64, level: f64) -> impl Fn(f64) -> f64 {
        move |t| (TAU * hz * t).sin() * 10f64.powf(level / 20.0)
    }

    #[test]
    fn loudness_matches_the_standard() {
        // EBU Tech 3341, case 1: a 1 kHz tone at -23 dBFS on both sides reads -23 LUFS
        for rate in [44100.0, 48000.0, 96000.0] {
            let s = sine(1000.0, -23.0);
            let r = play(rate, 20.0, false, |t| (s(t), s(t))).report().unwrap();
            near(r.lufs, -23.0, 0.1);
            near(r.loudest, -23.0, 0.1);
            near(r.range, 0.0, 0.1);
        }
        // Case 3: quiet stretches either side don't count
        let r = play(48000.0, 80.0, false, |t| { let x = sine(1000.0, if (10.0..70.0).contains(&t) { -23.0 } else { -36.0 })(t); (x, x) }).report().unwrap();
        near(r.lufs, -23.0, 0.1);
        // Tech 3342, case 1: 20 s at -20 then 20 s at -30 has a range of 10
        let r = play(48000.0, 40.0, false, |t| { let x = sine(1000.0, if t < 20.0 { -20.0 } else { -30.0 })(t); (x, x) }).report().unwrap();
        near(r.range, 10.0, 1.0);
    }

    #[test]
    fn a_mono_track_is_as_loud_as_its_one_side() {
        let s = sine(1000.0, -20.0);
        let r = play(48000.0, 5.0, true, |t| (s(t), s(t))).report().unwrap();
        near(r.lufs, -23.0, 0.1);
        near(r.peak, -20.0, 0.1);
        near(r.rms, -23.0, 0.1);
    }

    #[test]
    fn finds_peaks_between_samples() {
        // A quarter of the sample rate, 45 degrees off: every sample is 3 dB under the real peak
        let r = play(48000.0, 2.0, false, |t| { let x = (TAU * 12000.0 * t + TAU / 8.0).sin() * 0.5; (x, x) }).report().unwrap();
        near(r.peak, -9.03, 0.1);
        near(r.true_peak, -6.02, 0.5);
        assert_eq!(r.clips, 0);
    }

    #[test]
    fn hears_tone_and_stereo() {
        for (hz, band) in [(100.0, 6), (1000.0, 16), (8000.0, 25)] {
            let s = sine(hz, -12.0);
            let r = play(44100.0, 3.0, false, |t| (s(t), s(t))).report().unwrap();
            assert!(r.bands[band] > -1.0, "{hz}: {:?}", r.bands);
            near(r.correlation, 1.0, 0.01);
            near(r.low_side, 0.0, 0.01);
        }
        let s = sine(60.0, -12.0);
        let r = play(48000.0, 3.0, false, |t| (s(t), -s(t))).report().unwrap();
        near(r.correlation, -1.0, 0.01);
        near(r.low_side, 1.0, 0.05);
        let r = play(48000.0, 3.0, false, |t| (s(t), s(t) * 0.5)).report().unwrap();
        near(r.lean, -6.0, 0.1);
        near(r.crest, 3.0, 0.2);
        // Bands add up to the whole
        let total: f64 = r.bands.iter().map(|b| 10f64.powf(b / 10.0)).sum();
        near(total, 1.0, 0.001);
    }

    #[test]
    fn hearing_a_part_again_replaces_it() {
        let mut m = Meter::new(48000.0, false);
        let mut take = Take::default();
        let s = |level: f64| -> Vec<f32> { (0..96000).map(|i| sine(500.0, level)(i as f64 / 48000.0) as f32).collect() };
        let (loud, soft) = (s(-10.0), s(-30.0));
        m.hear(0, &loud, &loud, |p, s| take.keep(p, s));
        assert_eq!(take.slices.len(), 20);
        m.hear(0, &soft, &soft, |p, s| take.keep(p, s));
        assert_eq!(take.slices.len(), 20);
        near(take.report().unwrap().rms, -33.0, 0.3);
        // Joining part way into a slice keeps only whole ones
        let mut late = Take::default();
        m.hear(100, &loud, &loud, |p, s| late.keep(p, s));
        assert!(late.slices[0].is_none() && late.slices[1].is_some());
        assert!(Take::default().report().is_none());
    }

    #[test]
    fn two_tracks_in_the_same_place_clash() {
        let (a, b, c) = (sine(300.0, -18.0), sine(310.0, -20.0), sine(3000.0, -20.0));
        let one = play(48000.0, 6.0, false, |t| (a(t), a(t)));
        let two = play(48000.0, 6.0, false, |t| (b(t), b(t)));
        let far = play(48000.0, 6.0, false, |t| (c(t), c(t)));
        let hit = clash(&one, 1.0, &two, 1.0).unwrap();
        assert!(hit.from >= 240.0 && hit.to <= 400.0 && hit.share > 0.9, "{hit:?}");
        assert_eq!(clash(&one, 1.0, &far, 1.0), None);
        assert_eq!(clash(&one, 1.0, &two, 0.01), None, "a fader well down ends it");
        let later = play(48000.0, 6.0, false, |t| if t < 3.0 { (0.0, 0.0) } else { (b(t), b(t)) });
        let early = play(48000.0, 6.0, false, |t| if t < 3.0 { (a(t), a(t)) } else { (0.0, 0.0) });
        assert_eq!(clash(&early, 1.0, &later, 1.0), None, "they never play together");
    }
}
