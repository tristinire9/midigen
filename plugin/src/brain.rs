//! Runs Midigen's repair engine, the same script as the desktop app, on a thread of its own.
use crate::player::{Event, Kind, Score, bit};
use crate::song::{BEND, Heard, Listener, PRESSURE, Part, Song, Tempo};
use crossbeam::channel::{Receiver, RecvTimeoutError};
use crossbeam::queue::ArrayQueue;
use rquickjs::{CatchResultExt, Context, Function, Object, Runtime};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SCRIPT: &str = include_str!("midigen.js");
// The one browser feature the engine's file reading and writing leans on
const TEXT: &str = "
globalThis.TextEncoder = class { encode(s) { const u = unescape(encodeURIComponent(s)); return Uint8Array.from(u, (c) => c.charCodeAt(0)); } };
globalThis.TextDecoder = class { decode(b) { const s = String.fromCharCode(...b); try { return decodeURIComponent(escape(s)); } catch { return s; } } };
";

#[derive(Clone, Debug, Deserialize)]
pub struct Instrument {
    pub id: String,
    pub name: String,
    pub pedal: bool,
    pub fades: bool,
    pub shaped: bool,
}

/// The engine, ready to be asked things. Text in, text out.
pub struct Engine {
    context: Context,
    _runtime: Runtime,
}

impl Engine {
    pub fn new() -> Result<Self, String> {
        let runtime = Runtime::new().map_err(|e| e.to_string())?;
        runtime.set_max_stack_size(2 << 20);
        let context = Context::full(&runtime).map_err(|e| e.to_string())?;
        context.with(|c| {
            c.eval::<(), _>(TEXT).catch(&c).map_err(|e| e.to_string())?;
            c.eval::<(), _>(SCRIPT).catch(&c).map_err(|e| e.to_string())
        })?;
        Ok(Self { context, _runtime: runtime })
    }

    pub(crate) fn ask<T: DeserializeOwned>(&self, what: &str, with: String) -> Result<T, String> {
        let text: String = self.context.with(|c| {
            let run = || -> rquickjs::Result<String> { c.globals().get::<_, Object>("midigen")?.get::<_, Function>(what)?.call((with,)) };
            run().catch(&c).map_err(|e| match e {
                rquickjs::CaughtError::Exception(x) => x.message().unwrap_or_default(),
                other => other.to_string(),
            })
        })?;
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }

    pub fn instruments(&self) -> Result<Vec<Instrument>, String> {
        self.ask("about", String::new())
    }

    pub fn repair(&self, song: &Song, amount: i32) -> Result<Vec<Repaired>, String> {
        let bar = 960.0 * 4.0 * song.meter.0 as f64 / song.meter.1.max(1) as f64;
        self.ask("fix", json!({
            "length": song.length(), "bar": bar, "tempos": song.tempos, "amount": amount, "grid": song.grid,
            "pedalIn": song.pedal_in, "pedalOut": song.pedal_out, "fadeCc": song.fade_cc, "parts": song.parts,
        }).to_string())
    }

    pub fn open(&self, bytes: &[u8]) -> Result<Opened, String> {
        self.ask("open", serde_json::to_string(bytes).map_err(|e| e.to_string())?)
    }

    pub fn save(&self, song: &Song, repaired: &[Repaired]) -> Result<Vec<u8>, String> {
        let parts: Vec<_> = song.parts.iter().zip(repaired).map(|(p, r)| json!({ "name": p.name, "channel": p.channel, "notes": r.notes, "cc": r.cc })).collect();
        self.ask("save", json!({ "length": song.length(), "tempos": song.tempos, "meter": song.meter, "parts": parts }).to_string())
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Repaired {
    pub inst: String,
    pub notes: Vec<[i32; 4]>,
    pub cc: Vec<[i32; 3]>,
    pub says: Vec<String>,
}

#[derive(Deserialize)]
pub struct Opened {
    pub length: i32,
    pub meter: (i32, i32),
    pub tempos: Vec<Tempo>,
    pub parts: Vec<OpenedPart>,
}

#[derive(Deserialize)]
pub struct OpenedPart {
    channel: u8,
    name: String,
    inst: String,
    notes: Vec<[i32; 4]>,
    cc: Vec<[i32; 3]>,
}

impl Opened {
    pub fn fill(self, song: &mut Song) {
        song.clear();
        song.parts = self.parts.into_iter().map(|p| {
            let fresh = Part::new(p.channel);
            Part { name: if p.name.is_empty() { fresh.name.clone() } else { p.name }, inst: p.inst, notes: p.notes, cc: p.cc, ..fresh }
        }).collect();
        song.parts.sort_by_key(|p| p.channel);
        song.tempos = self.tempos;
        song.meter = self.meter;
        song.heard = vec![(0, self.length)];
    }
}

pub fn score(song: &Song, repaired: &[Repaired]) -> Score {
    let mut s = Score { heard: song.heard.clone(), ..Default::default() };
    for (part, r) in song.parts.iter().zip(repaired) {
        let channel = part.channel;
        s.channels |= bit(channel);
        for &[t, d, p, v] in &r.notes {
            s.events.push(Event { at: t.max(0) as u32, channel, kind: Kind::On { pitch: p as u8, velocity: v as u8 } });
            s.events.push(Event { at: (t + d).max(1) as u32, channel, kind: Kind::Off { pitch: p as u8 } });
        }
        for &[t, number, value] in &r.cc {
            s.events.push(Event { at: t.max(0) as u32, channel, kind: Kind::Control { number, value } });
            let rest = match number {
                BEND => 8192,
                n if n == song.fade_cc as i32 => 100,
                PRESSURE | 1 | 64..=69 => 0,
                n if n == song.pedal_out as i32 => 0,
                _ => continue,
            };
            if !s.controls.contains(&(channel, number, rest)) {
                s.controls.push((channel, number, rest));
            }
        }
    }
    s.events.sort_by_key(|e| (e.at, Score::rank(&e.kind)));
    s
}

/// What the worker, the window and the audio thread share
pub struct Shared {
    pub heard: ArrayQueue<Heard>,
    /// Counts audio blocks, so the worker can tell when the host has stopped calling
    pub blocks: AtomicU32,
    /// A new score waiting for the audio thread, and old ones it has finished with
    pub score: Mutex<Option<Arc<Score>>>,
    pub score_waiting: AtomicBool,
    pub spent: ArrayQueue<Arc<Score>>,
    pub amount: AtomicU32,
    pub view: Mutex<View>,
    pub done: AtomicU64,
}

#[derive(Default)]
pub struct View {
    pub instruments: Vec<Instrument>,
    /// What was done to each channel's part
    pub says: Vec<(u8, Vec<String>)>,
    pub message: String,
    pub listening: bool,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            heard: ArrayQueue::new(1 << 15), blocks: AtomicU32::new(0), score: Mutex::new(None), score_waiting: AtomicBool::new(false),
            spent: ArrayQueue::new(64), amount: AtomicU32::new(80), view: Mutex::default(), done: AtomicU64::new(0),
        }
    }
}

pub enum Job {
    Open(PathBuf),
    Save(PathBuf),
    Quit,
}

pub fn run(jobs: Receiver<Job>, song: Arc<Mutex<Song>>, shared: Arc<Shared>) {
    let say = |text: String| shared.view.lock().unwrap().message = text;
    let engine = match Engine::new().and_then(|e| Ok((e.instruments()?, e))) {
        Ok((list, engine)) => {
            shared.view.lock().unwrap().instruments = list;
            engine
        }
        Err(e) => return say(format!("Midigen couldn’t start: {e}")),
    };
    let mut listener = Listener::default();
    let mut latest: Vec<Repaired> = vec![];
    let mut done = (0, 0);
    let mut seen = (0, Instant::now());
    loop {
        let job = jobs.recv_timeout(Duration::from_millis(80));
        while shared.spent.pop().is_some() {}
        while let Some(e) = shared.heard.pop() {
            if let Some(take) = listener.hear(e) {
                song.lock().unwrap().merge(take);
            }
        }
        // Some hosts just stop calling when the song stops
        let blocks = shared.blocks.load(Ordering::Relaxed);
        if blocks != seen.0 {
            seen = (blocks, Instant::now());
        } else if listener.listening() && seen.1.elapsed() > Duration::from_millis(1500) && let Some(take) = listener.finish() {
            song.lock().unwrap().merge(take);
        }
        shared.view.lock().unwrap().listening = listener.listening();

        if let Ok(Job::Open(path)) = &job {
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            match std::fs::read(path).map_err(|e| e.to_string()).and_then(|b| engine.open(&b)) {
                Ok(file) => {
                    file.fill(&mut song.lock().unwrap());
                    say(format!("Opened {name}. It plays from the start of your song."));
                }
                Err(e) => say(format!("{name}: {e}")),
            }
        }

        let amount = shared.amount.load(Ordering::Relaxed);
        let now = song.lock().unwrap().clone();
        if (now.rev, amount) != done {
            done = (now.rev, amount);
            let made = if now.parts.is_empty() { Ok(vec![]) } else { engine.repair(&now, amount as i32) };
            match made {
                Ok(list) => {
                    {
                        // Keep what was guessed, unless the user has chosen meanwhile
                        let mut s = song.lock().unwrap();
                        for (p, r) in now.parts.iter().zip(&list) {
                            if let Some(q) = s.parts.iter_mut().find(|q| q.channel == p.channel && q.inst.is_empty()) {
                                q.inst = r.inst.clone();
                            }
                        }
                    }
                    shared.view.lock().unwrap().says = now.parts.iter().zip(&list).map(|(p, r)| (p.channel, r.says.clone())).collect();
                    *shared.score.lock().unwrap() = Some(Arc::new(score(&now, &list)));
                    shared.score_waiting.store(true, Ordering::Release);
                    latest = list;
                }
                Err(e) => say(format!("That couldn’t be repaired: {e}")),
            }
            shared.done.store(now.rev, Ordering::Release);
        }

        match job {
            Ok(Job::Save(path)) => {
                let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                match engine.save(&now, &latest).and_then(|b| std::fs::write(&path, b).map_err(|e| e.to_string())) {
                    Ok(()) => say(format!("Saved {name}. Drag it onto your tracks.")),
                    Err(e) => say(format!("{name} wasn’t saved: {e}")),
                }
            }
            Ok(Job::Quit) | Err(RecvTimeoutError::Disconnected) => return,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn band() -> Song {
        // Four bars at 100 BPM: piano chords, bass and drums, all a little off, and a string line
        let mut parts: Vec<Part> = (1..=3).map(Part::new).chain([Part::new(10)]).collect();
        let off = |i: i32, k: i32| (i * 37 + k * 53) % 90 - 45;
        for b in 0..16 {
            let chord = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]][b as usize / 4];
            for p in chord {
                parts[0].notes.push([(b * 960 + off(b, 1)).max(0), 800, p, 70]);
            }
            parts[1].notes.push([(b * 960 + off(b, 2)).max(0), 700, chord[0] - 24, 85]);
            parts[3].notes.push([(b * 960 + off(b, 3)).max(0), 100, if b % 2 == 0 { 36 } else { 38 }, 100]);
            if b % 4 == 0 {
                parts[2].notes.push([b * 960, 3800, chord[2] + 12, 75]);
            }
        }
        for (p, i) in parts.iter_mut().zip(["", "", "strings", ""]) {
            p.inst = i.into();
            p.notes.sort_unstable();
        }
        Song { parts, tempos: vec![Tempo::new(0, 100.0)], heard: vec![(0, 15360)], ..Default::default() }
    }

    #[test]
    fn repairs_a_band_together() {
        let e = Engine::new().unwrap();
        let s = band();
        let r = e.repair(&s, 100).unwrap();
        assert_eq!(r.iter().map(|x| x.inst.as_str()).collect::<Vec<_>>(), ["piano", "bass", "strings", "drums"]);
        // How far apart the band is on each beat, in ticks
        let apart = |parts: Vec<&Vec<[i32; 4]>>| (0..16).map(|b| {
            let at: Vec<i32> = parts.iter().filter_map(|n| n.iter().map(|x| x[0]).filter(|t| (t - b * 960).abs() < 200).min()).collect();
            at.iter().max().unwrap() - at.iter().min().unwrap()
        }).sum::<i32>();
        let (was, is) = (apart(s.parts.iter().map(|p| &p.notes).collect()), apart(r.iter().map(|p| &p.notes).collect()));
        assert!(is * 2 < was, "{was} to {is}");
        assert!(r[0].cc.iter().any(|c| c[1] == 64), "piano is pedalled");
        assert!(r[2].cc.iter().filter(|c| c[1] == 11).count() > 20, "strings swell");
        assert!(r[1].cc.is_empty() && r[3].cc.is_empty());
        assert!(r.iter().all(|x| !x.says.is_empty()));
    }

    #[test]
    fn a_saved_file_opens_again() {
        let e = Engine::new().unwrap();
        let mut s = band();
        s.parts[0].name = "Pianó ♪".into();
        let r = e.repair(&s, 100).unwrap();
        let bytes = e.save(&s, &r).unwrap();
        assert_eq!(&bytes[..4], b"MThd");
        let mut back = Song::default();
        e.open(&bytes).unwrap().fill(&mut back);
        assert_eq!(back.parts.iter().map(|p| p.channel).collect::<Vec<_>>(), [1, 2, 3, 10]);
        assert_eq!(back.parts[0].name, "Pianó ♪");
        for (p, x) in back.parts.iter().zip(&r) {
            let sorted = |l: &Vec<[i32; 4]>| { let mut l = l.clone(); l.sort_unstable(); l };
            assert_eq!(sorted(&p.notes), sorted(&x.notes));
            assert_eq!(p.cc.len(), x.cc.len());
        }
        assert_eq!(e.open(&[1, 2, 3]).err().unwrap(), "That isn’t a MIDI file");
    }

    #[test]
    fn a_long_song_is_repaired_quickly() {
        let e = Engine::new().unwrap();
        let mut s = band();
        for p in &mut s.parts {
            let one = p.notes.clone();
            p.notes = (0..32).flat_map(|k| one.iter().map(move |n| [n[0] + k * 15360, n[1], n[2], n[3]])).collect();
        }
        s.heard = vec![(0, 32 * 15360)]; // five minutes
        let from = Instant::now();
        e.repair(&s, 80).unwrap();
        println!("{} notes in {:?}", s.parts.iter().map(|p| p.notes.len()).sum::<usize>(), from.elapsed());
        assert!(from.elapsed() < Duration::from_secs(20)); // this is the slow, unoptimised build
    }

    #[test]
    fn the_worker_hears_repairs_and_hands_over_a_score() {
        let (song, shared) = (Arc::new(Mutex::new(Song::default())), Arc::new(Shared::default()));
        let (tx, rx) = crossbeam::channel::unbounded();
        let worker = std::thread::spawn({ let (a, b) = (song.clone(), shared.clone()); move || run(rx, a, b) });
        shared.heard.push(Heard::Start { beat: 0.0, bpm: 100.0, meter: (4, 4) }).unwrap();
        for p in band().parts {
            for n in p.notes {
                shared.heard.push(Heard::On { beat: n[0] as f64 / 960.0, channel: p.channel, pitch: n[2] as u8, velocity: n[3] as u8 }).unwrap();
                shared.heard.push(Heard::Off { beat: (n[0] + n[1]) as f64 / 960.0, channel: p.channel, pitch: n[2] as u8 }).unwrap();
            }
        }
        // No stop is sent: the worker has to notice the host went quiet
        let until = Instant::now() + Duration::from_secs(15);
        let made = loop {
            if let Some(s) = shared.score.lock().unwrap().as_ref().filter(|s| !s.events.is_empty()) {
                break s.clone();
            }
            assert!(Instant::now() < until, "no score");
            std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(made.channels, 0b1000000111);
        assert_eq!(song.lock().unwrap().parts[1].inst, "bass");
        tx.send(Job::Quit).unwrap();
        worker.join().unwrap();
    }
}
