//! What's on the Create page: a sketch of a song, and the music made from it. The music comes
//! from src/create.js, the same engine as the desktop app. Saved inside the DAW's song.
use crate::advice::Named;
use crate::brain::Engine;
use crate::player::{Event, Kind, Score, bit};
use crate::song::fresh;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;

/// What one part is asked for on a chord. Empty is the same as everyone.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Ask {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub plays: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub how: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Chord {
    pub n: String,
    /// In quarter notes
    pub len: f64,
    /// Early (below 0) or late, in quarter notes
    #[serde(default)]
    pub nudge: f64,
    /// What everyone plays on it, or empty for what each part usually does
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub style: String,
    /// How everyone plays it, or empty to suit the mood
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub how: String,
    /// The same for single parts, by their ids
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub parts: BTreeMap<u32, Ask>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pedal {
    pub cc: u8,
    pub on: u8,
    pub off: u8,
    pub gap: u32,
    pub change: String,
    pub out: String,
    pub smooth: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fades {
    pub cc: u8,
    pub amount: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Player {
    pub id: u32,
    pub inst: String,
    pub style: String,
    /// 0 sparse, 1 medium, 2 busy
    pub density: u8,
    pub octave: i32,
    pub level: u32,
    pub pedal: bool,
    pub mute: bool,
    /// 1 to 16, or 0 for the usual one
    #[serde(default)]
    pub channel: u8,
}

impl Chord {
    /// What's asked of a part, or of everyone
    pub fn asks(&self, part: Option<u32>, how: bool) -> &str {
        let (plays, manner) = match part {
            None => (&self.style, &self.how),
            Some(id) => match self.parts.get(&id) {
                Some(a) => (&a.plays, &a.how),
                None => return "",
            },
        };
        if how { manner } else { plays }
    }
    /// What's asked of everyone takes over from what single parts were asked
    pub fn ask(&mut self, part: Option<u32>, how: bool, want: &str) {
        let set = |a: &mut Ask, to: &str| *(if how { &mut a.how } else { &mut a.plays }) = to.into();
        if let Some(id) = part {
            set(self.parts.entry(id).or_default(), want);
        } else {
            *(if how { &mut self.how } else { &mut self.style }) = want.into();
            self.parts.values_mut().for_each(|a| set(a, ""));
        }
        self.parts.retain(|_, a| *a != Ask::default());
    }
}

/// What every one of these chords asks for alike, as `commonAsks` in `src/theory.js`. A chord added asks for it too.
pub fn common_asks(chords: &[Chord]) -> Chord {
    let mut out = Chord::default();
    let Some(first) = chords.first() else { return out };
    for of in std::iter::once(None).chain(first.parts.keys().map(|id| Some(*id))) {
        for how in [false, true] {
            let want = first.asks(of, how);
            if !want.is_empty() && chords.iter().all(|c| c.asks(of, how) == want) {
                out.ask(of, how, want);
            }
        }
    }
    out
}

/// A sketch fitted to music that's already there
#[derive(Deserialize)]
pub struct Fitted {
    pub tune: Tune,
    pub bar: i32,
    pub says: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tune {
    pub title: String,
    /// The tempo the idea was written for. It plays at the song's.
    pub bpm: f64,
    pub mood: String,
    pub groove: String,
    pub beat: String,
    pub swing: u32,
    pub human: u32,
    pub colour: bool,
    pub key: String,
    pub seed: u32,
    pub programs: bool,
    pub chords: Vec<Chord>,
    pub pedal: Pedal,
    pub fades: Fades,
    pub parts: Vec<Player>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sketch {
    /// None until the page is first opened
    pub tune: Option<Tune>,
    /// Whether it plays along with the song
    pub plays: bool,
    /// The bar of the song it starts at, from 1
    pub bar: i32,
    pub repeat: u32,
    #[serde(skip, default = "fresh")]
    pub rev: u64,
}

impl Default for Sketch {
    fn default() -> Self {
        Self { tune: None, plays: true, bar: 1, repeat: 1, rev: fresh() }
    }
}

impl Sketch {
    pub fn touch(&mut self) {
        self.rev = fresh();
    }
    pub fn same(&self, o: &Self) -> bool {
        (&self.tune, self.plays, self.bar, self.repeat) == (&o.tune, o.plays, o.bar, o.repeat)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Groove {
    pub id: String,
    pub name: String,
    pub swing: u32,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Beat {
    pub id: String,
    pub name: String,
    pub meter: (i32, i32),
    /// Lengths of a bar and of one beat, in quarter notes
    pub bar: f64,
    pub unit: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Playable {
    /// Where it's listed: Orchestra, or empty
    pub family: String,
    pub id: String,
    pub name: String,
    pub style: String,
    pub pedal: bool,
    pub drums: bool,
    pub fades: bool,
    pub styles: Vec<Named>,
}

/// Everything there is to choose from
#[derive(Clone, Debug, Deserialize)]
pub struct Choices {
    pub moods: Vec<Named>,
    pub grooves: Vec<Groove>,
    pub beats: Vec<Beat>,
    pub instruments: Vec<Playable>,
    pub starters: Vec<Named>,
    /// What everyone can play on a chord, and how anyone can
    pub whole: Vec<Named>,
    pub hows: Vec<Named>,
    pub keys: Vec<Named>,
    pub pedals: Vec<Named>,
    pub fades: Vec<Named>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Placed {
    pub from: i32,
    pub to: i32,
    /// False if the chord can't be read, and so is silent
    pub ok: bool,
    /// What each part plays on it, by the part's id
    pub plays: BTreeMap<u32, String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct MadePart {
    pub id: u32,
    /// Its notes go on for as long as they're held
    pub long: bool,
    pub name: String,
    pub channel: u8,
    pub drums: bool,
    pub mute: bool,
    /// [start, length, pitch, velocity]
    pub notes: Vec<[i32; 4]>,
    /// [time, number, value]
    pub cc: Vec<[i32; 3]>,
    /// The pedal: [time, 1 for down]
    pub feet: Vec<[i32; 2]>,
    pub rests: Vec<[i32; 2]>,
}

/// The music, starting from 0
#[derive(Clone, Debug, Deserialize)]
pub struct Made {
    pub key: String,
    /// Once through, and with its repeats
    pub length: i32,
    pub whole: i32,
    pub meter: (i32, i32),
    pub text: String,
    pub palette: Vec<String>,
    /// The notes a chord can have in the bass, spelled for the key
    pub basses: Vec<String>,
    pub chords: Vec<Placed>,
    pub pedal: String,
    pub parts: Vec<MadePart>,
}

/// The chords with some added, and which those are
#[derive(Deserialize)]
pub struct Added {
    pub chords: Vec<Chord>,
    pub from: usize,
    pub count: usize,
}

#[derive(Deserialize)]
pub struct Typed {
    pub chords: Vec<Chord>,
    pub says: String,
}

impl Engine {
    pub fn choices(&self) -> Result<Choices, String> {
        self.ask("choices", String::new())
    }
    pub fn start(&self, id: &str) -> Result<Tune, String> {
        self.ask("start", id.into())
    }
    /// Adds chords that go with the ones picked
    pub fn suggest(&self, tune: &Tune, picked: &[usize], take: u32) -> Result<Added, String> {
        self.ask("suggest", json!({ "sketch": tune, "picked": picked, "take": take }).to_string())
    }
    pub fn read(&self, tune: &Tune, text: &str) -> Result<Typed, String> {
        self.ask("read", json!({ "sketch": tune, "text": text }).to_string())
    }
    /// The tune's chords, fitted to another beat
    pub fn rebar(&self, tune: &Tune, beat: &str) -> Result<Vec<Chord>, String> {
        self.ask("rebar", json!({ "sketch": tune, "beat": beat }).to_string())
    }
    /// `used` are channels to keep off, unless a part was told to go there
    pub fn make(&self, tune: &Tune, bpm: f64, repeat: u32, used: &[u8]) -> Result<Made, String> {
        self.ask("play", json!({ "sketch": tune, "bpm": bpm, "repeat": repeat, "used": used }).to_string())
    }
    /// Parts are [instrument, channel, notes]. Bar is in ticks.
    pub fn fit(&self, tune: &Tune, parts: &[(String, u8, Vec<[i32; 4]>)], bar: i32, meter: (i32, i32)) -> Result<Fitted, String> {
        let parts: Vec<_> = parts.iter().map(|(inst, channel, notes)| json!({ "inst": inst, "channel": channel, "notes": notes })).collect();
        self.ask("fit", json!({ "sketch": tune, "parts": parts, "bar": bar, "meter": meter }).to_string())
    }
    pub fn save_made(&self, tune: &Tune, bpm: f64, repeat: u32, only: Option<u32>, used: &[u8]) -> Result<Vec<u8>, String> {
        self.ask("saveMade", json!({ "sketch": tune, "bpm": bpm, "repeat": repeat, "only": only, "used": used }).to_string())
    }
}

/// Adds the music to what plays, from a tick of the song. It takes its channels over.
pub fn add(score: &mut Score, made: &Made, from: i32) {
    let live = || made.parts.iter().filter(|p| !p.mute && !p.notes.is_empty());
    let mask = live().fold(0, |m, p| m | bit(p.channel));
    if mask == 0 {
        return;
    }
    score.made = Some((from, from + made.whole, mask));
    score.held = live().filter(|p| p.long).fold(0, |m, p| m | bit(p.channel));
    score.edited &= !mask;
    score.events.retain(|e| mask & bit(e.channel) == 0);
    score.controls.retain(|c| mask & bit(c.0) == 0);
    // Two parts may share a channel, and then a key they share: it's let go before it's struck again
    let mut keys: Vec<(u8, [i32; 4])> = live().flat_map(|p| p.notes.iter().map(|n| (p.channel, *n))).collect();
    keys.sort_unstable_by_key(|(c, n)| (*c, n[2], n[0]));
    keys.dedup_by_key(|(c, n)| (*c, n[2], n[0]));
    for i in 0..keys.len() {
        let (channel, [t, d, pitch, velocity]) = keys[i];
        let next = keys.get(i + 1).filter(|k| k.0 == channel && k.1[2] == pitch).map_or(i32::MAX, |k| k.1[0]);
        let end = (t + d).min(next).max(t + 1);
        score.events.push(Event { at: (from + t) as u32, channel, kind: Kind::On { pitch: pitch as u8, velocity: velocity as u8 } });
        score.events.push(Event { at: (from + end) as u32, channel, kind: Kind::Off { pitch: pitch as u8 } });
    }
    for p in live() {
        for &[t, number, value] in &p.cc {
            score.events.push(Event { at: (from + t).max(0) as u32, channel: p.channel, kind: Kind::Control { number, value } });
        }
        for &[number, value] in &p.rests {
            if !score.controls.contains(&(p.channel, number, value)) {
                score.controls.push((p.channel, number, value));
            }
        }
    }
    score.events.sort_by_key(|e| (e.at, Score::rank(&e.kind)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_music_for_each_sketch() {
        let e = Engine::new().unwrap();
        let c = e.choices().unwrap();
        assert!(c.instruments.len() > 10 && c.keys.len() == 25);
        for s in &c.starters {
            let mut t = e.start(&s.id).unwrap();
            let m = e.make(&t, 100.0, 2, &[]).unwrap();
            assert_eq!((m.parts.len(), m.chords.len(), m.whole), (t.parts.len(), t.chords.len(), m.length * 2), "{}", s.name);
            assert!(m.chords.iter().all(|c| c.ok) && !m.palette.is_empty());
            let r = e.suggest(&t, &[1], 1).unwrap();
            assert_eq!(r.chords.len(), t.chords.len() + r.count, "{}: nothing is lost", s.name);
            assert_eq!((&r.chords[..r.from], &r.chords[r.from + r.count..]), t.chords.split_at(r.from));
            t.chords = r.chords;
            t.chords[0].style = "lofi".into();
            t.chords[1].ask(Some(t.parts[0].id), true, "softShort");
            assert!(e.make(&t, 100.0, 1, &[]).unwrap().parts.iter().all(|p| !p.notes.is_empty()));
            assert!(!e.save_made(&t, 100.0, 1, None, &[]).unwrap().is_empty());
        }
        let t = e.start("lateNight").unwrap();
        let r = e.read(&t, "Am7 | nope | F").unwrap();
        assert_eq!((r.chords.len(), r.says.contains("nope")), (2, true));
    }

    #[test]
    fn joins_what_plays_and_takes_its_channels() {
        let e = Engine::new().unwrap();
        let mut t = e.start("lateNight").unwrap();
        for (p, channel) in t.parts.iter_mut().zip([1, 1, 3]) {
            p.channel = channel; // the bass is on the piano's channel too
        }
        let m = e.make(&t, 100.0, 1, &[]).unwrap();
        let on = |at, channel| Event { at, channel, kind: Kind::On { pitch: 60, velocity: 1 } };
        let mut s = Score { events: vec![on(0, 1), on(0, 2)], channels: 3, controls: vec![(1, 1, 0)], ..Default::default() };
        add(&mut s, &m, 3840);
        assert_eq!(s.made, Some((3840, 3840 + m.whole, bit(1) | bit(3))));
        assert!(s.events.contains(&on(0, 2)) && !s.events.contains(&on(0, 1)));
        assert!(s.controls.contains(&(1, 64, 0)) && s.controls.contains(&(3, 11, 100)) && !s.controls.contains(&(1, 1, 0)));
        assert!(s.events.is_sorted_by_key(|e| (e.at, Score::rank(&e.kind))));
        let mut down = std::collections::HashSet::new();
        for e in &s.events[1..] {
            match e.kind {
                Kind::On { pitch, .. } => assert!(down.insert((e.channel, pitch)), "struck while down"),
                Kind::Off { pitch } => assert!(down.remove(&(e.channel, pitch))),
                _ => {}
            }
        }
        assert!(down.is_empty());
    }

    #[test]
    fn a_sketch_is_saved_with_the_song() {
        let e = Engine::new().unwrap();
        let s = Sketch { tune: Some(e.start("bossa").unwrap()), bar: 9, ..Default::default() };
        let back: Sketch = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert!(back.same(&s) && back.rev != s.rev);
    }
}
