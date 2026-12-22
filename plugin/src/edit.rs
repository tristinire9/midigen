//! Changing notes and curves by hand. Notes keep their places in the list, so a selection
//! stays good while they move; playing and saving put them in order.
use serde::{Deserialize, Serialize};

pub type Note = [i32; 4]; // start, length, pitch, velocity
/// How far apart the points of a drawn curve are, in ticks: 10 ms at 120 BPM
const STEP: i32 = 20;
const LEAST: i32 = 30;

/// A part as the user has made it. It plays instead of the repaired one while `on`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Edit {
    pub notes: Vec<Note>,
    /// [time, number, value]
    pub cc: Vec<[i32; 3]>,
    pub on: bool,
}

/// One controller, as a graph shows it
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lane {
    pub number: i32,
    /// Its value when nothing moves it
    pub rest: i32,
    pub most: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Rise,
    Fade,
    Arch,
    Dip,
    /// Nothing at first, then more: how singers and strings bring in vibrato
    Late,
    Steady,
    /// From below up to the note
    Scoop,
    /// Off the end of the note, downwards
    Fall,
    Rest,
}

impl Shape {
    /// How far from rest, -1 to 1, at a point through the note
    fn at(self, x: f64) -> f64 {
        let smooth = |x: f64| { let x = x.clamp(0.0, 1.0); x * x * (3.0 - 2.0 * x) };
        match self {
            Shape::Rise => smooth(x) * 2.0 - 1.0,
            Shape::Fade => 1.0 - smooth(x) * 2.0,
            Shape::Arch => (x * std::f64::consts::PI).sin() * 2.0 - 1.0,
            Shape::Dip => 1.0 - (x * std::f64::consts::PI).sin() * 2.0,
            Shape::Late => smooth((x - 0.35) / 0.45),
            Shape::Steady => 1.0,
            Shape::Scoop => -(1.0 - smooth(x / 0.25)),
            Shape::Fall => -smooth((x - 0.7) / 0.3),
            Shape::Rest => 0.0,
        }
    }
}

impl Edit {
    pub fn end(&self) -> i32 {
        self.notes.iter().map(|n| n[0] + n[1]).max().unwrap_or(0)
    }

    /// The notes in order, with no key struck while it's still down
    pub fn tidy(&self) -> Vec<Note> {
        let mut all = self.notes.clone();
        all.sort_unstable_by_key(|n| (n[2], n[0], -n[1]));
        all.dedup_by_key(|n| (n[2], n[0]));
        for i in 1..all.len() {
            if all[i - 1][2] == all[i][2] {
                all[i - 1][1] = all[i - 1][1].min(all[i][0] - all[i - 1][0]);
            }
        }
        all.sort_unstable();
        all
    }

    /// From the start of the first of these notes to the end of the last
    pub fn span(&self, which: &[usize]) -> Option<(i32, i32)> {
        let on = || which.iter().filter_map(|i| self.notes.get(*i));
        Some((on().map(|n| n[0]).min()?, on().map(|n| n[0] + n[1]).max()?))
    }

    /// Moves notes together, stopping when the first of them reaches an edge
    pub fn shift(&mut self, which: &[usize], time: i32, pitch: i32) {
        let on: Vec<Note> = which.iter().filter_map(|i| self.notes.get(*i)).copied().collect();
        let (Some(first), Some(lo), Some(hi)) = (on.iter().map(|n| n[0]).min(), on.iter().map(|n| n[2]).min(), on.iter().map(|n| n[2]).max()) else { return };
        let (time, pitch) = (time.max(-first), pitch.clamp(-lo, 127 - hi));
        self.each(which, |n| {
            n[0] += time;
            n[2] += pitch;
        });
    }

    pub fn each(&mut self, which: &[usize], mut with: impl FnMut(&mut Note)) {
        for i in which {
            if let Some(n) = self.notes.get_mut(*i) {
                with(n);
                n[1] = n[1].max(LEAST);
                n[3] = n[3].clamp(1, 127);
            }
        }
    }

    pub fn stretch(&mut self, which: &[usize], by: i32) {
        self.each(which, |n| n[1] += by);
    }

    /// Below 1 brings loud and soft notes closer together, above 1 further apart
    pub fn contrast(&mut self, which: &[usize], by: f64) {
        let on: Vec<f64> = which.iter().filter_map(|i| self.notes.get(*i)).map(|n| n[3] as f64).collect();
        let mean = on.iter().sum::<f64>() / on.len().max(1) as f64;
        self.each(which, |n| n[3] = (mean + (n[3] as f64 - mean) * by).round() as i32);
    }

    /// Makes notes louder or softer little by little, by up to `by`
    pub fn build(&mut self, which: &[usize], by: i32) {
        let Some(from) = which.iter().filter_map(|i| self.notes.get(*i)).map(|n| n[0]).min() else { return };
        let to = which.iter().filter_map(|i| self.notes.get(*i)).map(|n| n[0]).max().unwrap_or(from);
        self.each(which, |n| n[3] += ((n[0] - from) as f64 / (to - from).max(1) as f64 * by as f64).round() as i32);
    }

    pub fn remove(&mut self, which: &[usize]) {
        let mut i = 0;
        self.notes.retain(|_| { i += 1; !which.contains(&(i - 1)) });
    }

    /// Copies notes to start where they end, on the next `grid` line. Returns the copies' places.
    pub fn repeat(&mut self, which: &[usize], grid: i32) -> Vec<usize> {
        let Some((from, to)) = self.span(which) else { return vec![] };
        // Played notes start and end near a line, not on it
        let by = (((to - from) as f64 / grid as f64).round().max(1.0) as i32) * grid;
        let at = self.notes.len();
        let copies: Vec<Note> = which.iter().filter_map(|i| self.notes.get(*i)).map(|n| [n[0] + by, n[1], n[2], n[3]]).collect();
        self.notes.extend(copies);
        (at..self.notes.len()).collect()
    }

    pub fn curve(&self, lane: Lane) -> Vec<(i32, i32)> {
        let mut list: Vec<_> = self.cc.iter().filter(|e| e[1] == lane.number).map(|e| (e[0], e[2])).collect();
        list.sort_by_key(|e| e.0);
        list
    }

    pub fn value(&self, lane: Lane, at: i32) -> i32 {
        self.curve(lane).iter().take_while(|e| e.0 <= at).last().map_or(lane.rest, |e| e.1)
    }

    /// Draws part of a curve. After it, the controller goes back to what it was doing.
    pub fn draw(&mut self, lane: Lane, from: i32, to: i32, with: impl Fn(f64) -> f64) {
        let (from, to) = (from.max(0), to.max(from.max(0) + 1));
        let after = self.value(lane, to);
        if self.curve(lane).first().is_none_or(|e| e.0 > 0) && from > 0 {
            self.cc.push([0, lane.number, lane.rest]);
        }
        self.cc.retain(|e| e[1] != lane.number || e[0] < from || e[0] > to);
        let mut last = None;
        let mut t = from;
        while t < to {
            let v = with((t - from) as f64 / (to - from) as f64).round().clamp(0.0, lane.most as f64) as i32;
            if last != Some(v) {
                self.cc.push([t, lane.number, v]);
                last = Some(v);
            }
            t += STEP;
        }
        self.cc.push([to, lane.number, after]);
        self.cc.sort_by_key(|e| e[0]);
    }

    /// A line between two points
    pub fn line(&mut self, lane: Lane, a: (i32, i32), b: (i32, i32)) {
        let (a, b) = if a.0 <= b.0 { (a, b) } else { (b, a) };
        self.draw(lane, a.0, b.0.max(a.0 + STEP), |x| a.1 as f64 + (b.1 - a.1) as f64 * x);
    }

    /// Gives a stretch a ready-made shape. `much` is 0 to 1.
    pub fn shape(&mut self, lane: Lane, from: i32, to: i32, shape: Shape, much: f64) {
        let rest = lane.rest as f64;
        // Swells move around a level a little under rest, so there's room above it
        let swell = matches!(shape, Shape::Rise | Shape::Fade | Shape::Arch | Shape::Dip);
        let (middle, reach) = if swell { (rest - much * 30.0, much * 60.0) } else if lane.rest == 0 { (0.0, much * lane.most as f64) } else { (rest, much * (lane.most as f64 - rest)) };
        self.draw(lane, from, to, |x| middle + shape.at(x) * reach);
        // draw() goes back to what was there before. A bend or vibrato always lets go instead.
        if !swell && let Some(e) = self.cc.iter_mut().rfind(|e| e[1] == lane.number && e[0] == to) {
            e[2] = lane.rest;
        }
    }

    /// Shapes each stretch, and keeps its last value while the sound dies away, so a note's
    /// tail doesn't leap back. It lets go before the next note.
    pub fn shape_each(&mut self, lane: Lane, spans: &[(i32, i32)], shape: Shape, much: f64) {
        for &(from, to) in spans {
            self.shape(lane, from, to, shape, much);
            if matches!(shape, Shape::Rise | Shape::Fade | Shape::Arch | Shape::Dip | Shape::Fall) {
                let next = self.notes.iter().map(|n| n[0] - 10).filter(|t| *t > to - 40).min().unwrap_or(i32::MAX);
                let until = next.min(to + 480);
                if until > to {
                    let v = self.value(lane, to - 1) as f64;
                    self.draw(lane, to, until, |_| v);
                }
            }
        }
    }

    /// Where the harmony changes: `moments`, with strikes of the same notes run together
    pub fn changes(&self, which: &[usize]) -> Vec<(i32, i32)> {
        let names = |from: i32| -> u32 { which.iter().filter_map(|i| self.notes.get(*i)).filter(|n| (0..100).contains(&(n[0] - from))).fold(0, |m, n| m | 1 << n[2].rem_euclid(12)) };
        let mut out: Vec<((i32, i32), u32)> = vec![];
        for m in self.moments(which) {
            let now = names(m.0);
            match out.last_mut() {
                Some((last, was)) if *was | now == *was => last.1 = m.1,
                _ => out.push((m, now)),
            }
        }
        out.into_iter().map(|o| o.0).collect()
    }

    /// The groups of notes that start together, each lasting until the next, or its own end
    pub fn moments(&self, which: &[usize]) -> Vec<(i32, i32)> {
        let mut on: Vec<Note> = which.iter().filter_map(|i| self.notes.get(*i)).copied().collect();
        on.sort_unstable();
        let mut out: Vec<(i32, i32)> = vec![];
        for n in on {
            match out.last_mut() {
                Some(last) if n[0] - last.0 < 100 => last.1 = last.1.max(n[0] + n[1]),
                _ => {
                    if let Some(last) = out.last_mut() {
                        last.1 = last.1.min(n[0]);
                    }
                    out.push((n[0], n[0] + n[1]));
                }
            }
        }
        out
    }

    /// When the pedal is down
    pub fn feet(&self, lane: Lane) -> Vec<(i32, i32)> {
        let mut out = vec![];
        let mut down = None;
        for (t, v) in self.curve(lane) {
            match down {
                None if v >= 64 => down = Some(t),
                Some(from) if v < 64 => {
                    out.push((from, t));
                    down = None;
                }
                _ => {}
            }
        }
        out.extend(down.map(|from| (from, self.end().max(from + 1))));
        out
    }

    /// Puts the pedal down, or takes it up, for a stretch
    pub fn foot(&mut self, lane: Lane, from: i32, to: i32, down: bool) {
        self.draw(lane, from, to, |_| if down { 127.0 } else { 0.0 });
    }
}

pub fn snap(t: i32, grid: i32) -> i32 {
    if grid <= 1 { t } else { (t as f64 / grid as f64).round() as i32 * grid }
}

const NAMES: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/// Middle C is C3, as Studio One has it
pub fn pitch_name(p: i32) -> String {
    format!("{}{}", NAMES[p.rem_euclid(12) as usize], p.div_euclid(12) - 2)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SWELL: Lane = Lane { number: 11, rest: 100, most: 127 };
    const BEND: Lane = Lane { number: 128, rest: 8192, most: 16383 };
    const PEDAL: Lane = Lane { number: 64, rest: 0, most: 127 };
    fn tune() -> Edit {
        Edit { notes: vec![[0, 900, 60, 60], [5, 900, 64, 80], [960, 900, 62, 100], [1920, 1900, 65, 70]], cc: vec![[0, 1, 5]], on: true }
    }

    #[test]
    fn notes_move_together_and_stop_at_the_edges() {
        let mut e = tune();
        e.shift(&[1, 2], -500, 5);
        assert_eq!((e.notes[1], e.notes[2]), ([0, 900, 69, 80], [955, 900, 67, 100]), "the first stops at 0 and the gap is kept");
        e.shift(&[0], 0, 100);
        assert_eq!(e.notes[0][2], 127);
        e.stretch(&[0], -5000);
        assert_eq!(e.notes[0][1], LEAST);
        e.shift(&[9], 1, 1); // one that isn't there
        e.remove(&[0, 2]);
        assert_eq!(e.notes, [[0, 900, 69, 80], [1920, 1900, 65, 70]]);
    }

    #[test]
    fn loudness_can_be_evened_and_built() {
        let mut e = tune();
        e.contrast(&[0, 1, 2], 0.5);
        assert_eq!(e.notes.iter().map(|n| n[3]).collect::<Vec<_>>(), [70, 80, 90, 70]);
        e.build(&[0, 2, 3], 40);
        assert_eq!(e.notes.iter().map(|n| n[3]).collect::<Vec<_>>(), [70, 80, 110, 110]);
    }

    #[test]
    fn a_copy_lands_on_the_next_line() {
        let mut e = tune();
        assert_eq!(e.repeat(&[0, 1, 2, 3], 3840), [4, 5, 6, 7]);
        assert_eq!(e.notes[5], [3845, 900, 64, 80], "the looseness is kept");
    }

    #[test]
    fn a_key_is_never_struck_while_down() {
        let e = Edit { notes: vec![[500, 800, 60, 90], [0, 900, 60, 50], [500, 100, 60, 10], [0, 900, 61, 50]], ..tune() };
        assert_eq!(e.tidy(), [[0, 500, 60, 50], [0, 900, 61, 50], [500, 800, 60, 90]]);
    }

    #[test]
    fn a_drawn_curve_changes_only_its_stretch_and_its_own_controller() {
        let mut e = tune();
        e.line(SWELL, (960, 20), (1920, 120));
        assert_eq!((e.value(SWELL, 0), e.value(SWELL, 959), e.value(SWELL, 960), e.value(SWELL, 1920)), (100, 100, 20, 100));
        assert!((e.value(SWELL, 1440) - 70).abs() <= 2);
        // Drawn backwards, over part of it
        e.line(SWELL, (1500, 0), (1400, 0));
        assert_eq!(e.value(SWELL, 1450), 0);
        assert!(e.value(SWELL, 1520) > 70);
        assert_eq!(e.value(Lane { number: 1, rest: 0, most: 127 }, 5000), 5);
        assert!(e.cc.is_sorted_by_key(|c| c[0]));
    }

    #[test]
    fn shapes_leave_things_as_they_should_be() {
        let mut e = tune();
        e.shape(SWELL, 0, 960, Shape::Arch, 1.0);
        assert!(e.value(SWELL, 480) > 120 && e.value(SWELL, 10) < 30 && e.value(SWELL, 960) == 100);
        e.shape(BEND, 960, 1920, Shape::Scoop, 0.5);
        assert!(e.value(BEND, 960) < 4200 && e.value(BEND, 1300) == 8192 && e.value(BEND, 1920) == 8192);
        e.shape(BEND, 1920, 3820, Shape::Fall, 1.0);
        assert!(e.value(BEND, 3800) < 300 && e.value(BEND, 3820) == 8192, "the next note is in tune");
        e.shape(BEND, 960, 1920, Shape::Rest, 1.0);
        assert!(e.curve(BEND).iter().filter(|c| c.0 < 1920).all(|c| c.1 == 8192));
        assert!(e.cc.iter().all(|c| c[2] >= 0 && c[2] <= 16383));
    }

    #[test]
    fn a_shape_holds_through_the_tail_and_lets_go_for_the_next_note() {
        let mut e = tune();
        e.shape_each(SWELL, &e.moments(&[0, 1, 2]), Shape::Fade, 1.0);
        let end = e.value(SWELL, 900);
        assert!(end < 45 && e.value(SWELL, 940) == end, "{end}");
        assert!(e.value(SWELL, 960) > 120, "the next note has its own");
        assert_eq!(e.value(SWELL, 1920), 100);
        e.shape_each(BEND, &[(1920, 3820)], Shape::Fall, 1.0);
        assert!(e.value(BEND, 4000) < 300 && e.value(BEND, 4300) == 8192);
        e.shape_each(BEND, &[(960, 1860)], Shape::Fall, 1.0);
        assert!(e.value(BEND, 1900) < 300 && e.value(BEND, 1920) == 8192, "the next note is in tune");
    }

    #[test]
    fn the_same_chord_again_is_not_a_change() {
        let mut e = Edit::default();
        for (t, chord) in [(0, [60, 64, 67]), (480, [64, 67, 72]), (960, [57, 60, 64]), (1440, [57, 60, 64])] {
            e.notes.extend(chord.map(|p| [t, 400, p, 80]));
        }
        assert_eq!(e.changes(&(0..12).collect::<Vec<_>>()), [(0, 880), (960, 1840)]);
    }

    #[test]
    fn chords_count_as_one_moment() {
        assert_eq!(tune().moments(&[0, 1, 2, 3]), [(0, 905), (960, 1860), (1920, 3820)]);
        assert_eq!(tune().span(&[2, 1]), Some((5, 1860)));
        assert_eq!(tune().span(&[]), None);
    }

    #[test]
    fn the_pedal_goes_down_and_up() {
        let mut e = tune();
        e.foot(PEDAL, 0, 960, true);
        e.foot(PEDAL, 1920, 3840, true);
        assert_eq!(e.feet(PEDAL), [(0, 960), (1920, 3840)]);
        e.foot(PEDAL, 2400, 2500, false);
        assert_eq!(e.feet(PEDAL), [(0, 960), (1920, 2400), (2500, 3840)]);
        e.foot(PEDAL, 800, 2000, true);
        assert_eq!(e.feet(PEDAL), [(0, 2400), (2500, 3840)]);
    }

    #[test]
    fn small_things() {
        assert_eq!((snap(130, 240), snap(110, 240), snap(7, 1)), (240, 0, 7));
        assert_eq!((pitch_name(60), pitch_name(61), pitch_name(0)), ("C3".into(), "C#3".into(), "C-2".into()));
    }
}
