//! Parts written to go with a track that's already there. src/listen.js hears the track, and
//! src/accompany.js writes the part. A written part is an edited one that also has its recipe,
//! so it plays, saves and can be changed by hand like any other.
use crate::advice::Named;
use crate::brain::{Engine, Repaired, Shared, finished};
use crate::edit::Edit;
use crate::laid::Laid;
use crate::song::{Part, Song, fresh};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::{Arc, Mutex};

/// What the user asked for
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Recipe {
    pub inst: String,
    pub mood: String,
    pub style: String,
    pub line: String,
    /// 0 sparse, 1 medium, 2 busy
    pub density: u8,
    pub octave: i32,
    pub seed: u32,
    /// What was written, in words
    #[serde(default)]
    pub says: Vec<String>,
    /// Tells whether the notes are still as they were written
    #[serde(default)]
    pub mark: u32,
    /// Which music it was written to, or 0 if it's still to be written
    #[serde(default)]
    pub heard: u32,
}

impl Recipe {
    pub fn new(inst: &str) -> Self {
        Self { inst: inst.into(), mood: "match".into(), style: "match".into(), line: "auto".into(), density: 1, octave: 0, seed: 1, says: vec![], mark: 0, heard: 0 }
    }
    /// Whether two recipes ask for the same thing
    pub fn asks(&self, o: &Self) -> bool {
        (&self.inst, &self.mood, &self.style, &self.line, self.density, self.octave, self.seed) == (&o.inst, &o.mood, &o.style, &o.line, o.density, o.octave, o.seed)
    }
}

/// A number that differs when the notes or curves do
fn mark(e: &Edit) -> u32 {
    let all = e.notes.iter().flatten().chain(e.cc.iter().flatten());
    all.fold(2_166_136_261, |h, n| (h ^ *n as u32).wrapping_mul(16_777_619))
}

/// Whether a written part has been changed by hand since
pub fn by_hand(p: &Part) -> bool {
    match (&p.recipe, &p.edit) {
        (Some(r), Some(e)) => r.heard != 0 && mark(e) != r.mark,
        _ => false,
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Accompanist {
    pub id: String,
    pub name: String,
    pub bass: bool,
    pub lines: Vec<Named>,
}

/// Everything there is to choose from
#[derive(Clone, Debug, Deserialize)]
pub struct Band {
    pub moods: Vec<Named>,
    pub styles: Vec<Named>,
    pub instruments: Vec<Accompanist>,
}

/// What it heard in the track
#[derive(Clone, Debug, Deserialize)]
pub struct Reading {
    /// The chords, a bar at a time
    pub text: String,
    pub says: Vec<String>,
    /// Why typed chords couldn't be used, if they couldn't
    pub wrong: String,
    /// The bar the chords start at, from 1
    pub first: i32,
    pub key: String,
    /// In ticks
    pub length: i32,
    pub chords: Vec<Laid>,
    /// Chords worth offering: the key's own, and ones used often
    pub palette: Vec<String>,
    /// The notes a chord can have in the bass, spelled for the key
    pub basses: Vec<String>,
    /// When anything was struck, if it wasn't played to the beat
    pub strikes: Vec<i32>,
    /// What the user had said about the chords when this was read
    #[serde(skip)]
    pub told: (u8, String, Vec<Laid>),
    /// Which music it is, as the recipes of parts written to it have it
    #[serde(skip)]
    pub heard: u32,
}

impl Reading {
    /// Whether it's about the chords as they are now, and not still being worked out
    pub fn current(&self, song: &Song) -> bool {
        self.told.0 == song.template && self.told.1 == song.chords && self.told.2 == song.own
    }
}

#[derive(Debug, Deserialize)]
pub struct Written {
    pub notes: Vec<[i32; 4]>,
    pub cc: Vec<[i32; 3]>,
    pub says: Vec<String>,
}

fn is_bass(inst: &str) -> bool {
    ["bass", "synthbass"].contains(&inst)
}

fn bar(song: &Song) -> i32 {
    (3840 * song.meter.0 / song.meter.1.max(1)).max(1)
}

/// What the engine needs to hear the track. `parts` is what each of the song's parts plays.
fn track(song: &Song, parts: &[Repaired], pedal: u8) -> Result<serde_json::Value, String> {
    if let Some(v) = song.tune() {
        let end = v.notes.iter().map(|n| n[0] + n[1]).max().ok_or(if v.says.is_empty() { "Listening to it…" } else { &v.says })?;
        let bar = bar(song);
        return Ok(json!({ "parts": [], "tune": v.notes, "bar": bar, "meter": song.meter, "length": (end + bar - 1) / bar * bar, "pedalIn": pedal, "chords": song.chords, "own": song.own }));
    }
    let chosen: Vec<_> = song.parts.iter().zip(parts).filter(|(p, r)| p.recipe.is_none() && !r.notes.is_empty() && (song.template == 0 || song.template == p.channel)).collect();
    if chosen.is_empty() {
        let none = song.parts.iter().all(|p| p.recipe.is_some());
        return Err(if none { "Pick your vocal under Go with, once you’ve played the song through." } else { "There’s nothing on that track yet. Play it once, or pick another." }.into());
    }
    let end = chosen.iter().flat_map(|(_, r)| r.notes.iter().map(|n| n[0] + n[1])).max().unwrap_or(0);
    let bar = bar(song);
    let list: Vec<_> = chosen.iter().map(|(_, r)| json!({ "inst": r.inst, "notes": r.notes, "cc": r.cc })).collect();
    Ok(json!({ "parts": list, "bar": bar, "meter": song.meter, "length": (end + bar - 1) / bar * bar, "pedalIn": pedal, "chords": song.chords, "own": song.own }))
}

/// The parts as they play: repaired, or as they were heard
pub fn playing(song: &Song, repaired: &[Repaired], fixed: bool) -> Vec<Repaired> {
    let mut list = finished(song, repaired);
    if !fixed {
        for (p, r) in song.parts.iter().zip(&mut list) {
            if p.edit.as_ref().is_none_or(|e| !e.on) {
                (r.notes, r.cc) = (p.notes.clone(), p.cc.clone());
            }
        }
    }
    list
}

/// Keeps a tune that's played as MIDI in step with its track. Returns whether it changed.
pub fn retune(engine: &Engine, song: &Mutex<Song>, now: &Song, repaired: &[Repaired], fixed: bool) -> bool {
    let Some(v) = now.vocal.as_ref().filter(|v| v.channel != 0) else { return false };
    let list = playing(now, repaired, fixed);
    let Some((_, r)) = now.parts.iter().zip(&list).find(|(p, _)| p.channel == v.channel) else { return false };
    let Ok(m) = engine.hear_line(&r.notes) else { return false };
    if m.notes == v.notes && m.says == v.says {
        return false;
    }
    let mut real = song.lock().unwrap();
    let Some(w) = real.vocal.as_mut().filter(|w| w.channel == v.channel) else { return false };
    (w.notes, w.says) = (m.notes, m.says);
    real.hand = fresh();
    true
}

#[derive(Debug, Deserialize)]
pub struct Suited {
    pub chords: Vec<Laid>,
    pub says: String,
}

impl Engine {
    /// Chords laid out along a tune, changed to go with it. Take 0 changes only the ones that clash.
    pub fn suit(&self, chords: &[Laid], tune: &[[i32; 4]], picked: &[usize], take: u32) -> Result<Suited, String> {
        self.ask("suitTune", json!({ "chords": chords, "tune": tune, "picked": picked, "take": take }).to_string())
    }

    pub fn band(&self) -> Result<Band, String> {
        self.ask("accompanists", String::new())
    }

    pub fn listen_to(&self, song: &Song, parts: &[Repaired], pedal: u8) -> Result<Reading, String> {
        self.ask("listenTo", track(song, parts, pedal)?.to_string())
    }

    /// Writes the part on `channel` afresh, minding everything else that plays
    pub fn write(&self, song: &Song, parts: &[Repaired], pedal: u8, channel: u8) -> Result<Written, String> {
        let want = song.parts.iter().find(|p| p.channel == channel).and_then(|p| p.recipe.as_ref()).ok_or("That part is gone.")?;
        let mut ask = track(song, parts, pedal)?;
        let template = |p: &Part| p.recipe.is_none() && (song.template == 0 || song.template == p.channel);
        let others: Vec<_> = song.parts.iter().zip(parts).filter(|(p, r)| p.channel != channel && !template(p) && r.inst != "drums" && !r.notes.is_empty()).collect();
        ask["want"] = json!({ "inst": want.inst, "mood": want.mood, "style": want.style, "line": want.line, "density": want.density, "octave": want.octave, "seed": want.seed });
        ask["others"] = others.iter().map(|(_, r)| json!(r.notes)).collect();
        // With everything there is to go with, that includes what's sung
        if let Some(v) = song.vocal.as_ref().filter(|v| song.template == 0 && v.channel == 0) {
            ask["others"].as_array_mut().into_iter().for_each(|o| o.push(json!(v.notes)));
        }
        ask["bass"] = others.iter().any(|(p, _)| is_bass(&p.inst)).into();
        ask["tempos"] = json!(song.tempos);
        ask["fadeCc"] = song.fade_cc.into();
        ask["pedalOut"] = song.pedal_out.into();
        self.ask("addPart", ask.to_string())
    }
}

/// Keeps written parts in step with the track: writes any that are new, whose settings changed,
/// or whose track, chords or timing did. Ones changed by hand since are left as they are.
/// `read` is what the page was last told about; it's told again when `show` is set.
pub fn follow(engine: &Engine, song: &Mutex<Song>, now: &Song, repaired: &[Repaired], fixed: bool, show: bool, read: &mut u32, shared: &Shared) {
    if !show && now.parts.iter().all(|p| p.recipe.is_none()) {
        return;
    }
    let pedal = if fixed { now.pedal_out } else { now.pedal_in };
    let mut list = playing(now, repaired, fixed);
    let heard = match track(now, &list, pedal) {
        // The same music and chords give the same number, which is never 0
        Ok(t) => format!("{t}{}", if now.template == 0 { json!(now.vocal.as_ref().filter(|v| v.channel == 0).map(|v| &v.notes)).to_string() } else { String::new() }).bytes().fold(2_166_136_261, |h: u32, b| (h ^ b as u32).wrapping_mul(16_777_619)) | 1,
        Err(e) => {
            let mut v = shared.view.lock().unwrap();
            (v.reading, v.band_says) = (None, e);
            *read = 0;
            return;
        }
    };
    let told = || (now.template, now.chords.clone(), now.own.clone());
    if show && *read != heard {
        *read = heard;
        let r = engine.listen_to(now, &list, pedal);
        let mut v = shared.view.lock().unwrap();
        (v.reading, v.band_says) = match r {
            Ok(r) => (Some(Arc::new(Reading { told: told(), heard, ..r })), String::new()),
            Err(e) => (None, e),
        };
    } else if show {
        // The same music by another name, such as the only track picked in place of everything
        let mut v = shared.view.lock().unwrap();
        if let Some(r) = v.reading.clone().filter(|r| !r.current(now)) {
            v.reading = Some(Arc::new(Reading { told: told(), ..(*r).clone() }));
        }
    }
    let mut now = now.clone();
    let due = |p: &Part| p.recipe.as_ref().is_some_and(|r| r.heard == 0 || (r.heard != heard && !by_hand(p)));
    let mut order: Vec<usize> = (0..now.parts.len()).filter(|i| due(&now.parts[*i])).collect();
    // Basses first, so the others can sit on them
    order.sort_by_key(|i| !is_bass(&now.parts[*i].inst));
    if !order.is_empty() {
        shared.view.lock().unwrap().band_says.clear();
    }
    for i in order {
        let channel = now.parts[i].channel;
        match engine.write(&now, &list, pedal, channel) {
            Ok(w) => {
                let edit = Edit { notes: w.notes, cc: w.cc, on: true };
                (list[i].notes, list[i].cc) = (edit.notes.clone(), edit.cc.clone());
                let mut real = song.lock().unwrap();
                let Some(p) = real.parts.iter_mut().find(|p| p.channel == channel) else { continue };
                let Some(r) = &mut p.recipe else { continue };
                // Changed again while this was being written: that's done next time round
                let same = now.parts[i].recipe.as_ref().is_some_and(|was| was.asks(r));
                (r.says, r.mark, r.heard) = (w.says, mark(&edit), if same { heard } else { 0 });
                p.edit = Some(edit);
                now.parts[i] = p.clone();
                real.hand = fresh();
            }
            Err(e) => shared.view.lock().unwrap().band_says = format!("That couldn’t be written: {e}"),
        }
    }
}

/// The written parts alone, as a MIDI file
pub fn save(engine: &Engine, song: &Song, repaired: &[Repaired]) -> Result<Vec<u8>, String> {
    let keep = |p: &Part| p.recipe.is_some();
    let list: Vec<_> = song.parts.iter().zip(finished(song, repaired)).filter(|(p, _)| keep(p)).map(|(_, r)| r).collect();
    if list.is_empty() {
        return Err("there’s nothing to save yet".into());
    }
    let mut only = song.clone();
    only.parts.retain(keep);
    engine.save(&only, &list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::song::Tempo;

    /// Four bars of piano with its pedal, and a drum track
    fn piano() -> Song {
        let mut p = Part { inst: "piano".into(), ..Part::new(1) };
        let mut d = Part { inst: "drums".into(), ..Part::new(10) };
        for (b, chord) in [[48, 60, 64, 67], [45, 60, 64, 69], [41, 60, 65, 69], [43, 59, 62, 67]].iter().enumerate() {
            let at = b as i32 * 3840;
            for k in 0..4 {
                p.notes.extend(chord.iter().map(|n| [at + k * 960, 900, *n, 75]));
                d.notes.push([at + k * 960, 100, 36, 100]);
            }
            p.cc.extend([[at + 20, 64, 0], [at + 140, 64, 127]]);
        }
        Song { parts: vec![p, d], tempos: vec![Tempo::new(0, 90.0)], heard: vec![(0, 15360)], ..Default::default() }
    }

    fn add(song: &mut Song, inst: &str) -> u8 {
        let channel = song.free_channel(&[]).unwrap();
        song.put(Part { inst: inst.into(), edit: Some(Edit { on: true, ..Default::default() }), recipe: Some(Recipe::new(inst)), ..Part::new(channel) }, 90.0);
        channel
    }

    #[test]
    fn writes_a_bass_and_strings_to_a_piano() {
        let e = Engine::new().unwrap();
        let band = e.band().unwrap();
        assert!(band.instruments.iter().all(|i| i.id != "drums" && i.lines.len() > 4) && band.moods.len() == 10 && band.styles.len() > 8);
        let mut s = piano();
        let (strings, bass) = (add(&mut s, "strings"), add(&mut s, "bass"));
        assert_eq!((strings, bass), (2, 3));
        let (song, shared) = (Mutex::new(s.clone()), Shared::default());
        let fixed = e.repair(&s, 80).unwrap();
        let mut read = 0;
        follow(&e, &song, &s, &fixed, true, true, &mut read, &shared);
        assert_eq!(shared.view.lock().unwrap().reading.as_ref().unwrap().text, "C | Am | F | G");
        assert_eq!(shared.view.lock().unwrap().band_says, "");
        let done = song.lock().unwrap().clone();
        assert_ne!(done.hand, s.hand);
        let notes = |c: u8| done.parts.iter().find(|p| p.channel == c).unwrap().edit.clone().unwrap();
        for (b, root) in [0, 9, 5, 7].iter().enumerate() {
            let first = notes(bass).notes.iter().find(|n| (n[0] - b as i32 * 3840).abs() < 150).copied().unwrap();
            assert_eq!(first[2] % 12, *root, "bar {}", b + 1);
        }
        let top = notes(bass).notes.iter().map(|n| n[2]).max().unwrap();
        assert!(top < 52 && notes(strings).notes.iter().all(|n| n[2] > top), "the strings sit over the bass");
        assert!(notes(strings).cc.iter().filter(|c| c[1] == 11).count() > 20, "and swell");
        assert!(done.parts.iter().filter(|p| p.recipe.is_some()).all(|p| !by_hand(p) && !p.recipe.as_ref().unwrap().says.is_empty()));

        // With nothing changed there's nothing to write
        let fixed = e.repair(&done, 80).unwrap();
        follow(&e, &song, &done, &fixed, true, true, &mut read, &shared);
        assert_eq!(song.lock().unwrap().hand, done.hand);
        // New chords bring the parts along, but not one that was changed by hand
        let mut other = done.clone();
        other.chords = "Dm | G | C | F".into();
        other.parts.iter_mut().find(|p| p.channel == strings).unwrap().edit.as_mut().unwrap().notes.pop();
        *song.lock().unwrap() = other.clone();
        follow(&e, &song, &other, &fixed, true, false, &mut read, &shared);
        let new = song.lock().unwrap().clone();
        let part = |s: &Song, c: u8| s.parts.iter().find(|p| p.channel == c).unwrap().clone();
        assert_ne!(part(&new, bass), part(&other, bass));
        assert_eq!(part(&new, strings), part(&other, strings));

        // Only the new parts are in the file
        let mut back = Song::default();
        e.open(&save(&e, &done, &fixed).unwrap()).unwrap().fill(&mut back);
        assert_eq!(back.parts.iter().map(|p| p.channel).collect::<Vec<_>>(), [2, 3]);
        // Changing one by hand is noticed
        let mut p = done.parts.iter().find(|p| p.channel == bass).unwrap().clone();
        p.edit.as_mut().unwrap().notes[0][2] += 1;
        assert!(by_hand(&p));
        // And it's all kept with the song
        let kept: Song = serde_json::from_str(&serde_json::to_string(&done).unwrap()).unwrap();
        assert_eq!(kept.parts, done.parts);
    }

    #[test]
    fn follows_typed_chords_and_the_track_that_was_picked() {
        let e = Engine::new().unwrap();
        let mut s = piano();
        let bass = add(&mut s, "bass");
        let r = e.repair(&s, 0).unwrap();
        s.chords = "Dm | G | C | F".into();
        let first = |s: &Song| e.write(s, &playing(s, &r, false), 64, bass).unwrap().notes[0][2] % 12;
        assert_eq!(first(&s), 2);
        s.chords = "Dm | H7".into();
        assert!(e.listen_to(&s, &playing(&s, &r, false), 64).unwrap().wrong.contains("H7"));
        assert_eq!(first(&s), 0, "it keeps to its own when they can't be read");
        s.template = 10;
        assert!(e.listen_to(&s, &playing(&s, &r, false), 64).unwrap_err().contains("drums"));
        s.template = 7;
        assert!(e.listen_to(&s, &playing(&s, &r, false), 64).unwrap_err().contains("nothing on that track"));
    }
}
