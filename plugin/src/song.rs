//! What Midigen has heard, and what the user has said about it. Saved inside the DAW's song.
use crate::accompany::Recipe;
use crate::edit::Edit;
use crate::laid::Laid;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};

/// Ticks to a beat
pub const PPQ: f64 = 960.0;
/// Controller numbers past MIDI's own 0 to 127
pub const BEND: i32 = 128;
pub const PRESSURE: i32 = 129;

pub fn ticks(beat: f64) -> i32 {
    (beat * PPQ).round() as i32
}

fn yes() -> bool {
    true
}
fn one() -> f32 {
    1.0
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Part {
    /// 1 to 16
    pub channel: u8,
    pub name: String,
    /// One of Midigen's instruments, or empty until it has been guessed
    pub inst: String,
    #[serde(default = "yes")]
    pub pedal: bool,
    /// Strength of fades, slurs, breaths and strums: 0 is off, 1 is as measured
    #[serde(default = "one")]
    pub fades: f32,
    /// ms the instrument takes to speak
    #[serde(default)]
    pub early: u32,
    /// [start, length, pitch, velocity]
    pub notes: Vec<[i32; 4]>,
    /// [time, number, value]
    pub cc: Vec<[i32; 3]>,
    /// The user's own version. Hearing the track again, or repairing it, leaves this alone.
    #[serde(default)]
    pub edit: Option<Edit>,
    /// How it was written, if it was made on the Accompany page. Its music is in `edit`.
    #[serde(default)]
    pub recipe: Option<Recipe>,
}

impl Part {
    pub fn new(channel: u8) -> Self {
        Self { channel, name: format!("Channel {channel}"), inst: String::new(), pedal: true, fades: 1.0, early: 0, notes: vec![], cc: vec![], edit: None, recipe: None }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tempo {
    pub t: i32,
    /// Microseconds in a beat, as MIDI files have it
    pub us: u32,
}

impl Tempo {
    pub fn new(t: i32, bpm: f64) -> Self {
        Self { t, us: (60e6 / bpm).round() as u32 }
    }
}

static NEXT: AtomicU64 = AtomicU64::new(1);
pub fn fresh() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// As `Song::template`, new parts go with the vocal that was sung, which is on no channel
pub const SUNG: u8 = 255;

/// A melody, one note at a time. It stays where it is in the song.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Vocal {
    /// The track it was heard on
    pub name: String,
    /// The channel it came in on as MIDI, or 0 if it was sung, through Midigen Mix
    pub channel: u8,
    /// [start, length, pitch, velocity], from the start of the song
    pub notes: Vec<[i32; 4]>,
    /// What was heard, in words
    pub says: String,
    /// Whether the Create page goes with it too
    pub on: bool,
}

impl Vocal {
    /// Its notes from a tick of the song on, counted from there. One already sounding is cut to what's left.
    pub fn from(&self, from: i32) -> Vec<[i32; 4]> {
        self.notes.iter().filter(|n| n[0] + n[1] > from).map(|n| { let t = (n[0] - from).max(0); [t, n[0] + n[1] - from - t, n[2], n[3]] }).collect()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Song {
    pub parts: Vec<Part>,
    pub tempos: Vec<Tempo>,
    pub meter: (i32, i32),
    /// The stretches heard so far, in order and not touching
    pub heard: Vec<(i32, i32)>,
    pub grid: String,
    pub pedal_in: u8,
    pub pedal_out: u8,
    pub fade_cc: u8,
    /// The channel new parts are written to go with, or 0 for everything
    #[serde(default)]
    pub template: u8,
    /// What's sung, for new parts and the Create page to go with
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vocal: Option<Vocal>,
    /// Its chords, where the user has typed them all
    #[serde(default)]
    pub chords: String,
    /// Its chords, where the user has changed some of them. These come before typed ones.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub own: Vec<Laid>,
    /// Differs after every change, and after a saved song is opened
    #[serde(skip, default = "fresh")]
    pub rev: u64,
    /// Differs after every change by hand, which needs nothing repaired again
    #[serde(skip, default = "fresh")]
    pub hand: u64,
    /// Differs for other music: after a file is opened, or everything is forgotten
    #[serde(skip, default = "fresh")]
    pub born: u64,
}

impl Default for Song {
    fn default() -> Self {
        Self { parts: vec![], tempos: vec![], meter: (4, 4), heard: vec![], grid: "auto".into(), pedal_in: 64, pedal_out: 64, fade_cc: 11, template: 0, vocal: None, chords: String::new(), own: vec![], rev: fresh(), hand: fresh(), born: fresh() }
    }
}

impl Song {
    pub fn touch(&mut self) {
        self.rev = fresh();
    }

    /// The tune new parts go with, if they go with one and not with chords that were played
    pub fn tune(&self) -> Option<&Vocal> {
        self.vocal.as_ref().filter(|v| self.template == if v.channel == 0 { SUNG } else { v.channel })
    }

    /// The lowest channel no part is on, leaving 10 for drums. `also` are others to keep off.
    pub fn free_channel(&self, also: &[u8]) -> Option<u8> {
        (1..=16).find(|c| *c != 10 && !also.contains(c) && self.parts.iter().all(|p| p.channel != *c))
    }

    /// Adds a part in its place, instead of any other on its channel
    pub fn put(&mut self, part: Part, bpm: f64) {
        self.parts.retain(|p| p.channel != part.channel);
        let i = self.parts.partition_point(|p| p.channel < part.channel);
        self.parts.insert(i, part);
        if self.tempos.is_empty() {
            self.tempos.push(Tempo::new(0, bpm));
        }
        self.touch();
    }

    /// Forgets the music, and keeps the settings
    pub fn clear(&mut self) {
        self.parts.clear();
        self.tempos.clear();
        self.heard.clear();
        self.template = 0;
        self.vocal = None;
        self.chords.clear();
        self.own.clear();
        self.born = fresh();
        self.touch();
    }

    pub fn length(&self) -> i32 {
        let notes = self.parts.iter().map(|p| p.notes.iter().map(|n| n[0] + n[1]).max().unwrap_or(0).max(p.edit.as_ref().map_or(0, |e| e.end()))).max().unwrap_or(0);
        notes.max(self.heard.last().map_or(0, |h| h.1))
    }

    /// Lays a freshly heard stretch over what was there. Only the parts that played are
    /// replaced, so soloing one track doesn't wipe the others.
    pub fn merge(&mut self, take: Take) {
        let (from, to) = (take.from, take.to);
        if to - from < ticks(0.25) || take.parts.iter().all(|p| p.notes.is_empty()) {
            return;
        }
        let before = (self.parts.clone(), self.tempos.clone(), self.meter);
        let inside = |t: i32| t >= from && t < to;
        for new in take.parts.into_iter().filter(|p| !p.notes.is_empty()) {
            let i = self.parts.iter().position(|p| p.channel == new.channel).unwrap_or_else(|| {
                let i = self.parts.partition_point(|p| p.channel < new.channel);
                self.parts.insert(i, Part::new(new.channel));
                i
            });
            let part = &mut self.parts[i];
            part.notes.retain(|n| !inside(n[0]));
            part.notes.extend(new.notes);
            part.notes.sort_unstable();
            part.cc.retain(|e| !inside(e[0]));
            part.cc.extend(new.cc);
            part.cc.sort_by_key(|e| e[0]);
        }
        self.tempos.retain(|m| !inside(m.t));
        self.tempos.extend(take.tempos);
        self.tempos.sort_by_key(|m| m.t);
        self.tempos.dedup_by_key(|m| m.us);
        self.meter = take.meter;
        self.heard.push((from, to));
        self.heard.sort_unstable();
        let mut joined: Vec<(i32, i32)> = vec![];
        for h in self.heard.drain(..) {
            match joined.last_mut() {
                Some(last) if h.0 <= last.1 + 1 => last.1 = last.1.max(h.1),
                _ => joined.push(h),
            }
        }
        self.heard = joined;
        // Looping over the same music shouldn't start the repair again
        if before != (self.parts.clone(), self.tempos.clone(), self.meter) {
            self.touch();
        }
    }
}

/// One thing noticed while the song plays. Times are in beats.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Heard {
    Start { beat: f64, bpm: f64, meter: (i32, i32) },
    Tempo { beat: f64, bpm: f64 },
    On { beat: f64, channel: u8, pitch: u8, velocity: u8 },
    Off { beat: f64, channel: u8, pitch: u8 },
    Control { beat: f64, channel: u8, number: i32, value: i32 },
    Stop { beat: f64 },
}

/// Everything heard between pressing play and stopping, or one trip round a loop
#[derive(Clone, Debug)]
pub struct Take {
    from: i32,
    to: i32,
    parts: Vec<Part>,
    tempos: Vec<Tempo>,
    meter: (i32, i32),
}

/// Turns a stream of events into takes
#[derive(Default)]
pub struct Listener {
    take: Option<Take>,
    /// Keys held now: channel, pitch, start, velocity
    down: Vec<(u8, u8, i32, u8)>,
    last: f64,
}

impl Listener {
    pub fn listening(&self) -> bool {
        self.take.is_some()
    }

    /// Returns a finished take when this event ends one
    pub fn hear(&mut self, event: Heard) -> Option<Take> {
        if let Heard::Start { beat, bpm, meter } = event {
            let done = self.finish();
            self.take = Some(Take { from: ticks(beat), to: ticks(beat), parts: vec![], tempos: vec![Tempo::new(ticks(beat), bpm)], meter });
            self.last = beat;
            return done;
        }
        self.take.as_ref()?;
        match event {
            Heard::Tempo { beat, bpm } => self.take.as_mut()?.tempos.push(Tempo::new(ticks(beat), bpm)),
            Heard::On { beat, channel, pitch, velocity } => {
                self.last = beat;
                self.release(channel, pitch, ticks(beat));
                self.down.push((channel, pitch, ticks(beat), velocity));
            }
            Heard::Off { beat, channel, pitch } => {
                self.last = beat;
                self.release(channel, pitch, ticks(beat));
            }
            Heard::Control { beat, channel, number, value } => {
                self.last = beat;
                self.part(channel)?.cc.push([ticks(beat), number, value]);
            }
            Heard::Stop { beat } => {
                self.last = beat;
                return self.finish();
            }
            Heard::Start { .. } => {}
        }
        None
    }

    fn part(&mut self, channel: u8) -> Option<&mut Part> {
        let parts = &mut self.take.as_mut()?.parts;
        let i = parts.iter().position(|p| p.channel == channel).unwrap_or_else(|| {
            parts.push(Part::new(channel));
            parts.len() - 1
        });
        parts.get_mut(i)
    }

    fn release(&mut self, channel: u8, pitch: u8, at: i32) {
        if let Some(i) = self.down.iter().position(|k| k.0 == channel && k.1 == pitch) {
            let (_, _, t, v) = self.down.remove(i);
            if let Some(part) = self.part(channel) {
                part.notes.push([t, (at - t).max(1), pitch as i32, v as i32]);
            }
        }
    }

    /// Ends the take wherever it got to
    pub fn finish(&mut self) -> Option<Take> {
        let end = ticks(self.last);
        while let Some(&(channel, pitch, ..)) = self.down.first() {
            self.release(channel, pitch, end);
        }
        let mut take = self.take.take()?;
        take.to = end;
        Some(take)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(song: &mut Song, listener: &mut Listener, events: &[Heard]) {
        for e in events {
            if let Some(take) = listener.hear(*e) {
                song.merge(take);
            }
        }
    }
    fn start(beat: f64) -> Heard {
        Heard::Start { beat, bpm: 120.0, meter: (4, 4) }
    }
    fn on(beat: f64, channel: u8, pitch: u8) -> Heard {
        Heard::On { beat, channel, pitch, velocity: 90 }
    }
    fn off(beat: f64, channel: u8, pitch: u8) -> Heard {
        Heard::Off { beat, channel, pitch }
    }

    #[test]
    fn hears_several_parts_at_once() {
        let (mut s, mut l) = (Song::default(), Listener::default());
        play(&mut s, &mut l, &[start(0.0), on(0.0, 2, 40), on(0.01, 1, 60), Heard::Control { beat: 0.5, channel: 1, number: 64, value: 127 }, off(1.0, 1, 60), off(1.0, 2, 40), on(3.0, 1, 62), Heard::Stop { beat: 4.0 }]);
        assert_eq!(s.parts.iter().map(|p| p.channel).collect::<Vec<_>>(), [1, 2]);
        assert_eq!(s.parts[0].notes, [[10, 950, 60, 90], [2880, 960, 62, 90]]);
        assert_eq!(s.parts[0].cc, [[480, 64, 127]]);
        assert_eq!(s.heard, [(0, 3840)]);
        assert_eq!(s.tempos, [Tempo { t: 0, us: 500000 }]);
    }

    #[test]
    fn playing_a_stretch_again_replaces_only_that_stretch_and_only_the_parts_that_played() {
        let (mut s, mut l) = (Song::default(), Listener::default());
        play(&mut s, &mut l, &[start(0.0), on(0.0, 1, 60), off(0.5, 1, 60), on(2.0, 1, 62), off(2.5, 1, 62), on(2.0, 2, 40), off(2.5, 2, 40), Heard::Stop { beat: 4.0 }]);
        s.parts[0].inst = "piano".into();
        play(&mut s, &mut l, &[start(2.0), on(2.1, 1, 65), off(2.5, 1, 65), Heard::Stop { beat: 4.0 }]);
        assert_eq!(s.parts[0].notes.iter().map(|n| n[2]).collect::<Vec<_>>(), [60, 65]);
        assert_eq!(s.parts[0].inst, "piano");
        assert_eq!(s.parts[1].notes.len(), 1);
        assert_eq!(s.heard, [(0, 3840)]);
    }

    #[test]
    fn a_loop_of_the_same_music_changes_nothing() {
        let (mut s, mut l) = (Song::default(), Listener::default());
        let lap = [start(4.0), on(4.0, 1, 60), off(5.0, 1, 60), on(7.0, 1, 64), Heard::Tempo { beat: 8.0, bpm: 120.0 }, off(8.0, 1, 64)];
        play(&mut s, &mut l, &lap);
        play(&mut s, &mut l, &lap);
        let rev = s.rev;
        play(&mut s, &mut l, &lap);
        assert_eq!(s.rev, rev);
        assert_eq!(s.parts[0].notes.len(), 2);
    }

    #[test]
    fn silence_is_not_a_take() {
        let (mut s, mut l) = (Song::default(), Listener::default());
        play(&mut s, &mut l, &[start(0.0), on(0.0, 1, 60), off(1.0, 1, 60), Heard::Stop { beat: 4.0 }, start(0.0), Heard::Stop { beat: 8.0 }]);
        assert_eq!(s.parts[0].notes.len(), 1);
    }

    #[test]
    fn survives_being_saved_with_the_song() {
        let (mut s, mut l) = (Song::default(), Listener::default());
        play(&mut s, &mut l, &[start(0.0), on(0.0, 1, 60), off(1.0, 1, 60), Heard::Stop { beat: 4.0 }]);
        s.parts[0].fades = 0.5;
        let back: Song = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.parts, s.parts);
        assert_ne!(back.rev, s.rev); // so it's repaired again after opening
    }
}
