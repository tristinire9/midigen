//! Runs on the audio thread: tells the listener what goes past, and plays the repaired
//! parts in time with the song. Nothing here allocates once playing.
use crate::song::{Heard, PPQ};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Off { pitch: u8 },
    Control { number: i32, value: i32 },
    On { pitch: u8, velocity: u8 },
}

/// A MIDI event: `at` is samples into the block, or a tick in a score. Channels are 1 to 16.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Event {
    pub at: u32,
    pub channel: u8,
    pub kind: Kind,
}

/// The repaired parts, ready to play
#[derive(Debug, Default)]
pub struct Score {
    /// Sorted by time, with note-offs first at any moment and note-ons last
    pub events: Vec<Event>,
    /// Outside these ticks nothing has been heard, so the song itself passes through
    pub heard: Vec<(i32, i32)>,
    pub channels: u32,
    /// The stretch where parts made on the Create page play, and their channels. They play
    /// whether the rest is fixed or original.
    pub made: Option<(i32, i32, u32)>,
    /// Of those, the channels whose notes are picked up when play starts part way through them
    pub held: u32,
    /// Channels whose parts were changed by hand. They play all through, fixed or original.
    pub edited: u32,
    /// Controllers this score moves, and where each rests
    pub controls: Vec<(u8, i32, i32)>,
}

impl Score {
    pub fn rank(kind: &Kind) -> u8 {
        match kind {
            Kind::Off { .. } => 0,
            Kind::Control { .. } => 1,
            Kind::On { .. } => 2,
        }
    }
    /// Whether the score speaks for this channel now, instead of the song
    fn covers(&self, channel: u8, beat: f64, repaired: bool) -> bool {
        let t = beat * PPQ;
        self.edited & bit(channel) != 0
            || self.is_made(channel) && self.made.is_some_and(|m| t >= m.0 as f64 && t < m.1 as f64)
            || repaired && self.channels & bit(channel) != 0 && self.heard.iter().any(|h| t >= h.0 as f64 && t < h.1 as f64)
    }
    fn is_made(&self, channel: u8) -> bool {
        self.made.is_some_and(|m| m.2 & bit(channel) != 0)
    }
    /// Channels that don't mind whether the rest is fixed or original
    fn always(&self) -> u32 {
        self.made.map_or(0, |m| m.2) | self.edited
    }
}

pub fn bit(channel: u8) -> u32 {
    1 << (channel - 1)
}

#[derive(Clone, Copy, Debug)]
pub struct Clock {
    pub playing: bool,
    /// Where this block starts, if the host says
    pub beat: Option<f64>,
    pub bpm: f64,
    pub meter: (i32, i32),
    pub rate: f64,
    pub samples: u32,
}

const KEYS: usize = 16 * 128;

pub struct Player {
    score: Option<Arc<Score>>,
    next: usize,
    /// Keys Midigen is holding, and keys passed through from the song
    ours: Box<[bool; KEYS]>,
    through: Box<[bool; KEYS]>,
    /// Loudness of the keys down where play joins the score, or 0. Only used then.
    joined: Box<[u8; KEYS]>,
    /// Where the next block should start if the song plays on
    expect: Option<f64>,
    bpm: f64,
    repaired: bool,
}

fn key(channel: u8, pitch: u8) -> usize {
    (channel as usize - 1) * 128 + pitch as usize
}

impl Default for Player {
    fn default() -> Self {
        Self { score: None, next: 0, ours: Box::new([false; KEYS]), through: Box::new([false; KEYS]), joined: Box::new([0; KEYS]), expect: None, bpm: 0.0, repaired: false }
    }
}

impl Player {
    /// Swaps in a new score and hands back the old one, to be dropped elsewhere
    pub fn load(&mut self, score: Arc<Score>, out: &mut Vec<Event>) -> Option<Arc<Score>> {
        self.hush(out);
        let old = self.score.replace(score);
        self.next = usize::MAX; // found again in the next block
        old
    }

    /// Lets go of every key and pedal Midigen is holding
    pub fn hush(&mut self, out: &mut Vec<Event>) {
        self.hush_some(out, |_| true);
    }

    fn hush_some(&mut self, out: &mut Vec<Event>, which: impl Fn(u8) -> bool) {
        for k in 0..KEYS {
            if self.ours[k] && which((k / 128 + 1) as u8) {
                self.ours[k] = false;
                out.push(Event { at: 0, channel: (k / 128 + 1) as u8, kind: Kind::Off { pitch: (k % 128) as u8 } });
            }
        }
        if let Some(s) = &self.score {
            for &(channel, number, value) in s.controls.iter().filter(|c| which(c.0)) {
                out.push(Event { at: 0, channel, kind: Kind::Control { number, value } });
            }
        }
    }

    pub fn stop(&mut self, out: &mut Vec<Event>, hear: &mut impl FnMut(Heard)) {
        if let Some(beat) = self.expect.take() {
            hear(Heard::Stop { beat });
            self.hush(out);
        }
    }

    /// One block. `incoming` is what the song sent, in order; `out` is what to send on.
    pub fn block(&mut self, clock: Clock, repaired: bool, incoming: &[Event], out: &mut Vec<Event>, hear: &mut impl FnMut(Heard)) {
        let from = out.len();
        if repaired != self.repaired {
            if self.repaired {
                let always = self.score.as_ref().map_or(0, |s| s.always());
                self.hush_some(out, |c| always & bit(c) == 0);
            }
            self.repaired = repaired;
            self.next = usize::MAX;
        }
        let Some(beat) = clock.beat.filter(|_| clock.playing && clock.bpm > 0.0) else {
            self.stop(out, hear);
            for e in incoming {
                self.pass(*e, out);
            }
            return;
        };
        let per_sample = clock.bpm / 60.0 / clock.rate;
        // A new start, or a jump: round a loop, or the playhead moved by hand
        if self.expect.is_none_or(|x| (x - beat).abs() > 0.02) {
            self.stop(out, hear);
            hear(Heard::Start { beat, bpm: clock.bpm, meter: clock.meter });
            self.bpm = clock.bpm;
            self.next = usize::MAX;
        } else if (clock.bpm - self.bpm).abs() > 0.001 {
            hear(Heard::Tempo { beat, bpm: clock.bpm });
            self.bpm = clock.bpm;
        }
        let end = beat + per_sample * clock.samples as f64;
        self.expect = Some(end);

        for e in incoming {
            let at = beat + per_sample * e.at as f64;
            hear(match e.kind {
                Kind::On { pitch, velocity } => Heard::On { beat: at, channel: e.channel, pitch, velocity },
                Kind::Off { pitch } => Heard::Off { beat: at, channel: e.channel, pitch },
                Kind::Control { number, value } => Heard::Control { beat: at, channel: e.channel, number, value },
            });
            let ours = self.score.as_ref().is_some_and(|s| s.covers(e.channel, at, repaired));
            // A key that was passed on still has to be let go
            if !ours || matches!(e.kind, Kind::Off { pitch } if self.through[key(e.channel, pitch)]) {
                self.pass(*e, out);
            }
        }

        if (repaired || self.score.as_ref().is_some_and(|s| s.always() != 0)) && let Some(score) = self.score.take() {
            if self.next == usize::MAX {
                // Joining part way: set pedals and fades to where they'd be by now
                let t = (beat * PPQ).ceil().max(0.0) as u32;
                self.next = score.events.partition_point(|e| e.at < t);
                for &(channel, number, _) in score.controls.iter().filter(|c| repaired || score.always() & bit(c.0) != 0) {
                    let same = |e: &&Event| e.channel == channel && matches!(e.kind, Kind::Control { number: n, .. } if n == number);
                    if let Some(e) = score.events[..self.next].iter().rev().find(same) {
                        out.push(Event { at: 0, ..*e });
                    }
                }
                if score.held != 0 {
                    // Strings may have been holding a note for bars, and would be silent until the next
                    self.joined.fill(0);
                    for e in score.events[..self.next].iter().filter(|e| score.held & bit(e.channel) != 0) {
                        match e.kind {
                            Kind::On { pitch, velocity } => self.joined[key(e.channel, pitch)] = velocity,
                            Kind::Off { pitch } => self.joined[key(e.channel, pitch)] = 0,
                            Kind::Control { .. } => {}
                        }
                    }
                    // One that's ending just now isn't worth starting
                    let soon = score.events[self.next..].iter().take_while(|e| e.at < t + 120);
                    for e in soon.filter(|e| score.held & bit(e.channel) != 0) {
                        if let Kind::Off { pitch } = e.kind {
                            self.joined[key(e.channel, pitch)] = 0;
                        }
                    }
                    for k in 0..KEYS {
                        if self.joined[k] > 0 && !self.ours[k] {
                            self.ours[k] = true;
                            out.push(Event { at: 0, channel: (k / 128 + 1) as u8, kind: Kind::On { pitch: (k % 128) as u8, velocity: self.joined[k] } });
                        }
                    }
                }
            }
            while let Some(e) = score.events.get(self.next) {
                let at = e.at as f64 / PPQ;
                if at >= end {
                    break;
                }
                self.next += 1;
                if !repaired && score.always() & bit(e.channel) == 0 {
                    continue;
                }
                let offset = (((at - beat) / per_sample).max(0.0) as u32).min(clock.samples.saturating_sub(1));
                match e.kind {
                    Kind::On { pitch, .. } => self.ours[key(e.channel, pitch)] = true,
                    // The end of a note that started before we joined, or was hushed
                    Kind::Off { pitch } if !self.ours[key(e.channel, pitch)] => continue,
                    Kind::Off { pitch } => self.ours[key(e.channel, pitch)] = false,
                    Kind::Control { .. } => {}
                }
                out.push(Event { at: offset, ..*e });
            }
            self.score = Some(score);
        }
        out[from..].sort_unstable_by_key(|e| (e.at, Score::rank(&e.kind)));
    }

    fn pass(&mut self, e: Event, out: &mut Vec<Event>) {
        match e.kind {
            Kind::On { pitch, .. } => self.through[key(e.channel, pitch)] = true,
            Kind::Off { pitch } => self.through[key(e.channel, pitch)] = false,
            Kind::Control { .. } => {}
        }
        out.push(e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 48000.0;
    const BLOCK: u32 = 480; // 0.02 beats at 120 BPM

    fn note(channel: u8, pitch: u8, from: u32, to: u32) -> [Event; 2] {
        [Event { at: from, channel, kind: Kind::On { pitch, velocity: 80 } }, Event { at: to, channel, kind: Kind::Off { pitch } }]
    }
    fn score() -> Arc<Score> {
        let mut events: Vec<Event> = [note(1, 60, 0, 960), note(1, 60, 960, 1920), note(2, 40, 480, 1900)].concat();
        for (at, value) in [(0, 127), (970, 0), (1100, 127), (1920, 0)] {
            events.push(Event { at, channel: 1, kind: Kind::Control { number: 64, value } });
        }
        events.sort_by_key(|e| (e.at, Score::rank(&e.kind)));
        Arc::new(Score { events, heard: vec![(0, 1920)], channels: 3, controls: vec![(1, 64, 0)], ..Default::default() })
    }
    struct Rig {
        p: Player,
        /// Absolute sample, event
        out: Vec<(u32, Event)>,
        heard: Vec<Heard>,
        now: u32,
    }
    impl Rig {
        fn new() -> Self {
            Self { p: Player::default(), out: vec![], heard: vec![], now: 0 }
        }
        fn run(&mut self, beat: Option<f64>, blocks: u32, repaired: bool, incoming: &[Event]) {
            for b in 0..blocks {
                let clock = Clock { playing: beat.is_some(), beat: beat.map(|x| x + b as f64 * 0.02), bpm: 120.0, meter: (4, 4), rate: RATE, samples: BLOCK };
                let mut out = vec![];
                let heard = &mut self.heard;
                self.p.block(clock, repaired, if b == 0 { incoming } else { &[] }, &mut out, &mut |h| heard.push(h));
                assert!(out.is_sorted_by_key(|e| e.at));
                self.out.extend(out.into_iter().map(|e| (self.now + e.at, e)));
                self.now += BLOCK;
            }
        }
        /// No key may be left down, and no pedal
        fn silent(&self) {
            let mut down = std::collections::BTreeSet::new();
            let mut pedal = 0;
            for (_, e) in &self.out {
                match e.kind {
                    Kind::On { pitch, .. } => assert!(down.insert((e.channel, pitch)), "struck while down"),
                    Kind::Off { pitch } => assert!(down.remove(&(e.channel, pitch)), "let go twice"),
                    Kind::Control { value, .. } => pedal = value,
                }
            }
            assert!(down.is_empty(), "{down:?}");
            assert_eq!(pedal, 0);
        }
    }

    #[test]
    fn plays_each_note_on_its_sample() {
        let mut r = Rig::new();
        r.p.load(score(), &mut vec![]);
        r.run(Some(0.0), 101, true, &[]);
        let ons: Vec<_> = r.out.iter().filter(|(_, e)| matches!(e.kind, Kind::On { .. })).map(|(t, e)| (*t, e.channel)).collect();
        assert_eq!(ons, [(0, 1), (12000, 2), (24000, 1)]);
        r.run(None, 1, true, &[]);
        r.silent();
    }

    #[test]
    fn stopping_or_jumping_lets_everything_go() {
        let mut r = Rig::new();
        r.p.load(score(), &mut vec![]);
        r.run(Some(0.0), 35, true, &[]);
        r.run(Some(0.5), 10, true, &[]); // jumped back
        r.run(None, 2, true, &[]);
        r.silent();
        let marks: Vec<_> = r.heard.iter().map(|h| match h { Heard::Start { .. } => 'S', Heard::Stop { .. } => 'E', _ => '?' }).collect();
        assert_eq!(marks, ['S', 'E', 'S', 'E']);
    }

    #[test]
    fn joining_halfway_puts_the_pedal_down_first() {
        let mut r = Rig::new();
        r.p.load(score(), &mut vec![]);
        r.run(Some(0.5), 1, true, &[]);
        assert_eq!(r.out[0].1.kind, Kind::Control { number: 64, value: 127 });
        r.run(None, 1, true, &[]);
        r.silent();
    }

    #[test]
    fn a_note_held_for_bars_is_picked_up_part_way() {
        let events = || [note(1, 60, 0, 1920), note(1, 64, 0, 1000), note(2, 40, 0, 1920)].concat();
        let mut s = Score { events: events(), made: Some((0, 1920, 3)), held: 1, controls: vec![(1, 64, 0)], ..Default::default() };
        s.events.sort_by_key(|e| (e.at, Score::rank(&e.kind)));
        let mut r = Rig::new();
        r.p.load(Arc::new(s), &mut vec![]);
        r.run(Some(1.0), 60, false, &[]);
        let ons: Vec<_> = r.out.iter().filter_map(|(t, e)| matches!(e.kind, Kind::On { .. }).then_some((*t, e.channel, e.kind))).collect();
        // Not the one about to end, nor the one on a sound that would have died away
        assert_eq!(ons, [(0, 1, Kind::On { pitch: 60, velocity: 80 })]);
        r.run(None, 1, false, &[]);
        r.silent();
    }

    #[test]
    fn the_original_passes_when_asked_or_where_nothing_was_heard() {
        let live = [Event { at: 5, channel: 1, kind: Kind::On { pitch: 72, velocity: 99 } }];
        let done = [Event { at: 5, channel: 1, kind: Kind::Off { pitch: 72 } }];
        for (beat, repaired, passes) in [(0.2, false, true), (0.2, true, false), (3.0, true, true)] {
            let mut r = Rig::new();
            r.p.load(score(), &mut vec![]);
            r.run(Some(beat), 1, repaired, &live);
            assert_eq!(r.out.iter().any(|(_, e)| *e == live[0]), passes, "beat {beat}, repaired {repaired}");
            assert!(r.heard.iter().any(|h| matches!(h, Heard::On { pitch: 72, .. })), "always listens");
            r.run(Some(beat + 0.02), 1, repaired, &done);
            r.run(None, 1, repaired, &[]);
            r.silent();
        }
    }

    #[test]
    fn swapping_scores_and_modes_mid_note_leaves_nothing_hanging() {
        let mut r = Rig::new();
        r.p.load(score(), &mut vec![]);
        r.run(Some(0.0), 30, true, &[]);
        let mut out = vec![];
        assert!(r.p.load(score(), &mut out).is_some());
        let now = r.now;
        r.out.extend(out.into_iter().map(|e| (now, e)));
        r.run(Some(0.6), 5, true, &[]);
        r.run(Some(0.7), 5, false, &note(1, 60, 0, 400));
        r.run(None, 1, false, &[]);
        r.silent();
    }

    #[test]
    fn made_parts_play_beside_the_original_and_only_in_their_stretch() {
        let mut s = Arc::into_inner(score()).unwrap();
        for e in note(4, 70, 960, 1400) {
            s.events.push(e);
        }
        s.events.sort_by_key(|e| (e.at, Score::rank(&e.kind)));
        s.made = Some((960, 1920, bit(4)));
        let s = Arc::new(s);
        let ons = |r: &Rig, channel: u8| r.out.iter().filter(|(_, e)| e.channel == channel && matches!(e.kind, Kind::On { .. })).count();
        let mut r = Rig::new();
        r.p.load(s.clone(), &mut vec![]);
        r.run(Some(0.0), 101, false, &[]);
        assert_eq!((ons(&r, 1), ons(&r, 2), ons(&r, 4)), (0, 0, 1), "original: only what was made");
        r.run(None, 1, false, &[]);
        r.silent();
        // Switching in the middle of a made note doesn't cut it
        let mut r = Rig::new();
        r.p.load(s.clone(), &mut vec![]);
        r.run(Some(0.0), 60, true, &[]);
        r.run(Some(1.2), 41, false, &[]);
        let off = r.out.iter().find(|(_, e)| e.channel == 4 && matches!(e.kind, Kind::Off { .. })).unwrap().0;
        assert!(off.abs_diff(35000) < 2, "{off}");
        r.run(None, 1, false, &[]);
        r.silent();
        // The song's own notes on that channel pass before the stretch, and not inside it
        for (beat, passes) in [(0.2, true), (1.6, false)] {
            let mut r = Rig::new();
            r.p.load(s.clone(), &mut vec![]);
            r.run(Some(beat), 1, true, &note(4, 72, 0, 100));
            assert_eq!(ons(&r, 4) == 1, passes, "beat {beat}");
        }
    }

    #[test]
    fn parts_changed_by_hand_play_all_through() {
        let mut s = Arc::into_inner(score()).unwrap();
        s.edited = bit(2);
        let s = Arc::new(s);
        let live = note(2, 90, 0, 100);
        for (beat, repaired) in [(0.5, false), (0.5, true), (50.0, false)] {
            let mut r = Rig::new();
            r.p.load(s.clone(), &mut vec![]);
            r.run(Some(beat), 10, repaired, &live);
            r.run(None, 1, repaired, &[]);
            r.silent();
            assert!(!r.out.iter().any(|(_, e)| matches!(e.kind, Kind::On { pitch: 90, .. })), "the track itself is never heard as well");
            assert_eq!(r.out.iter().any(|(_, e)| matches!(e.kind, Kind::On { pitch: 40, .. })), beat < 1.0);
            assert!(repaired || r.out.iter().all(|(_, e)| e.channel == 2 || !matches!(e.kind, Kind::On { .. })));
        }
    }

    #[test]
    fn keys_played_while_stopped_are_heard_but_not_kept() {
        let mut r = Rig::new();
        r.run(None, 1, true, &note(3, 50, 0, 100));
        assert_eq!(r.out.len(), 2);
        assert!(r.heard.is_empty());
    }
}
