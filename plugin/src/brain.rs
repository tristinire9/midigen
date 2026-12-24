//! Runs Midigen's repair engine, the same script as the desktop app, on a thread of its own.
use crate::accompany::{self, Band, Reading, Suited};
use crate::create::{self, Choices, Made, Sketch};
use crate::desk::Strip;
use crate::laid::Laid;
use crate::player::{Event, Kind, Score, bit};
use crate::song::{BEND, Heard, Listener, PRESSURE, Part, Song, Tempo, Vocal};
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

    /// Lets go of whatever is being worked out as soon as `quit` is set
    pub fn stop_with(&self, quit: Arc<AtomicBool>) {
        self._runtime.set_interrupt_handler(Some(Box::new(move || quit.load(Ordering::Relaxed))));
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

    /// Listens for the tempo of parts that weren't played to the song's
    pub fn tempo(&self, song: &Song) -> Result<Advice, String> {
        let parts: Vec<_> = song.parts.iter().filter(|p| p.recipe.is_none()).collect();
        self.ask("tempo", json!({ "tempos": song.tempos, "meter": song.meter, "parts": parts }).to_string())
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
    /// It wasn't played to the song's tempo
    #[serde(default)]
    pub free: bool,
}

/// What tempo the parts sound like, and what to change in the song to suit
#[derive(Clone, Debug, Deserialize)]
pub struct Advice {
    pub line: String,
    pub steps: Vec<String>,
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

/// What each part comes to: the user's own version where there is one, else the repaired one
pub fn finished(song: &Song, repaired: &[Repaired]) -> Vec<Repaired> {
    song.parts.iter().zip(repaired).map(|(p, r)| match p.edit.as_ref().filter(|e| e.on) {
        Some(e) => Repaired { inst: r.inst.clone(), notes: e.tidy(), cc: e.cc.clone(), says: vec![], free: false },
        None => r.clone(),
    }).collect()
}

pub fn score(song: &Song, repaired: &[Repaired]) -> Score {
    let mut s = Score { heard: song.heard.clone(), ..Default::default() };
    s.edited = song.parts.iter().filter(|p| p.edit.as_ref().is_some_and(|e| e.on)).fold(0, |m, p| m | bit(p.channel));
    let repaired = &finished(song, repaired);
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
    /// The plug-in is closing, so the worker should drop everything
    pub quit: Arc<AtomicBool>,
    /// Whether the song's parts play as they were, not fixed
    pub original: AtomicBool,
    /// Whether the Accompany page has been opened
    pub accompanying: AtomicBool,
    pub view: Mutex<View>,
    pub done: AtomicU64,
    /// The song's tempo and place in beats, as bits, and its meter. 0 until the host says.
    pub bpm: AtomicU64,
    /// Notes to sound once, so the user hears what they clicked
    pub taps: ArrayQueue<Event>,
    /// The channel of a part the Edit page should open on, or 0
    pub open_on: AtomicU32,
    pub beat: AtomicU64,
    pub meter: AtomicU32,
}

impl Shared {
    /// Channels the Create page's parts are on
    pub fn made_on(&self) -> Vec<u8> {
        self.view.lock().unwrap().made.iter().flat_map(|m| m.parts.iter().map(|p| p.channel)).collect()
    }
    /// The song's tempo, if the host has said
    pub fn bpm(&self) -> Option<f64> {
        Some(f64::from_bits(self.bpm.load(Ordering::Relaxed))).filter(|b| *b > 0.0)
    }
    pub fn meter(&self) -> (i32, i32) {
        match self.meter.load(Ordering::Relaxed) {
            0 => (4, 4),
            m => ((m >> 8) as i32, (m & 255) as i32),
        }
    }
    /// Ticks in a bar of the song
    pub fn bar(&self) -> i32 {
        let (n, d) = self.meter();
        3840 * n / d.max(1)
    }
}

#[derive(Default)]
pub struct View {
    pub instruments: Vec<Instrument>,
    /// What was done to each channel's part
    pub says: Vec<(u8, Vec<String>)>,
    /// Set when the parts weren't played to the song's tempo
    pub tempo: Option<Arc<Advice>>,
    pub message: String,
    pub listening: bool,
    pub choices: Option<Arc<Choices>>,
    /// What the Create page made last
    pub made: Option<Arc<Made>>,
    pub create_says: String,
    /// Chords just added to the sketch, for the Create page to select: the first, and how many
    pub added: Option<(usize, usize)>,
    /// For the Accompany page: its choices, what it heard, and what went wrong or was saved
    pub band: Option<Arc<Band>>,
    pub reading: Option<Arc<Reading>>,
    /// Its chords, just fitted to the tune, for the page to take up
    pub suited: Option<Suited>,
    pub band_says: String,
    /// The parts as repaired, by channel, and as the edit page starts from
    pub fixed: Arc<Vec<(u8, Repaired)>>,
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            heard: ArrayQueue::new(1 << 15), blocks: AtomicU32::new(0), score: Mutex::new(None), score_waiting: AtomicBool::new(false),
            spent: ArrayQueue::new(64), amount: AtomicU32::new(80), quit: Arc::default(), original: AtomicBool::new(false), accompanying: AtomicBool::new(false), view: Mutex::default(), done: AtomicU64::new(0), bpm: AtomicU64::new(0), taps: ArrayQueue::new(32), open_on: AtomicU32::new(0), beat: AtomicU64::new(0), meter: AtomicU32::new(0),
        }
    }
}

pub enum Job {
    Open(PathBuf),
    Save(PathBuf),
    /// Start the sketch over from one of the ready ones
    Start(String),
    /// Add chords that go with these ones; each take is another idea
    Suggest(Vec<usize>, u32),
    /// Hear what was sung on a channel with Midigen Mix
    Vocal(Arc<Strip>),
    /// Fit these chords to the tune the Accompany page goes with: the ones picked, or all. Takes are as below.
    Suit(Vec<Laid>, Vec<usize>, u32),
    /// Fit the chords to the vocal: these ones if there are several, or all. Take 0 changes only what clashes.
    FitVocal(Vec<usize>, u32),
    /// Read the chords of the parts that are there, for new ones to go with them
    Fit,
    /// Chords, as typed
    Read(String),
    /// Change the beat, and fit the chords to it
    Beat(String),
    /// The made music as a file: all of it, or one part
    SaveMade(PathBuf, Option<u32>),
    /// A file for each part, in a folder
    SaveEach(PathBuf),
    /// The parts written on the Accompany page, as a file
    SaveWritten(PathBuf),
    Quit,
}

pub fn run(jobs: Receiver<Job>, song: Arc<Mutex<Song>>, sketch: Arc<Mutex<Sketch>>, shared: Arc<Shared>) {
    let say = |text: String| shared.view.lock().unwrap().message = text;
    let engine = match Engine::new().and_then(|e| Ok((e.instruments()?, e))) {
        Ok((list, engine)) => {
            let mut v = shared.view.lock().unwrap();
            v.instruments = list;
            v.choices = engine.choices().ok().map(Arc::new);
            v.band = engine.band().ok().map(Arc::new);
            drop(v);
            engine
        }
        Err(e) => return say(format!("Midigen couldn’t start: {e}")),
    };
    engine.stop_with(shared.quit.clone());
    let mut listener = Listener::default();
    let mut latest: Vec<Repaired> = vec![];
    let mut done = (0, 0);
    let mut hand = 0;
    let mut timed = 0;
    // What the accompaniment was last checked against, and the music the page was told about
    let (mut followed, mut read) = ((0, 0, 0, false, false), 0);
    let mut fixed = Score::default();
    // What the made music was last made from: the sketch, the tempo, and the tick it starts at
    let mut made_for = (0, 0.0, 0);
    let mut made_over: Vec<[i32; 4]> = vec![];
    let mut made: Option<Arc<Made>> = None;
    let mut made_off: Vec<u8> = vec![];
    let mut seen = (0, Instant::now());
    loop {
        let job = jobs.recv_timeout(Duration::from_millis(80));
        if shared.quit.load(Ordering::Relaxed) {
            return;
        }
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

        let used: Vec<u8> = song.lock().unwrap().parts.iter().map(|p| p.channel).collect();
        match &job {
            Ok(Job::Vocal(strip)) => vocal(&engine, strip, &song, &shared),
            Ok(Job::Suit(chords, picked, take)) => {
                let tune = song.lock().unwrap().tune().map(|v| v.notes.clone()).unwrap_or_default();
                let done = engine.suit(chords, &tune, picked, *take);
                let mut v = shared.view.lock().unwrap();
                match done {
                    Ok(s) => v.suited = Some(s),
                    Err(e) => v.band_says = format!("That didn’t work: {e}"),
                }
            }
            _ => {}
        }
        let voice = song.lock().unwrap().vocal.clone().filter(|v| v.on);
        create_job(&engine, &job, &sketch, voice.as_ref(), &shared, &used);
        let mut fresh = false;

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
                    let mut v = shared.view.lock().unwrap();
                    v.says = now.parts.iter().zip(&list).map(|(p, r)| (p.channel, r.says.clone())).collect();
                    v.fixed = Arc::new(now.parts.iter().zip(&list).map(|(p, r)| (p.channel, r.clone())).collect());
                    hand = 0;
                    latest = list;
                }
                Err(e) => say(format!("That couldn’t be repaired: {e}")),
            }
            shared.done.store(now.rev, Ordering::Release);
        }

        if hand != now.hand && latest.len() == now.parts.len() {
            hand = now.hand;
            fixed = score(&now, &latest);
            fresh = true;
        }
        if matches!(job, Ok(Job::Fit)) {
            fit(&engine, &now, &finished(&now, &latest), &sketch, &shared);
        }
        let (as_fixed, show) = (!shared.original.load(Ordering::Relaxed), shared.accompanying.load(Ordering::Relaxed));
        let key = (now.rev, now.hand, amount, as_fixed, show);
        if key != followed && latest.len() == now.parts.len() {
            followed = key;
            // A tune that changed is gone by next time round
            if !accompany::retune(&engine, &song, &now, &latest, as_fixed) {
                accompany::follow(&engine, &song, &now, &latest, as_fixed, show, &mut read, &shared);
            }
        }

        let s = sketch.lock().unwrap().clone();
        if let Some(tune) = &s.tune {
            // A tempo that changes on the way would have it made again and again, so it waits for a stop
            let (bpm, from) = if listener.listening() && made_for.1 > 0.0 { (made_for.1, made_for.2) } else { (shared.bpm().unwrap_or(tune.bpm), (s.bar - 1).max(0) * shared.bar()) };
            // Starting elsewhere needs nothing new, unless the sketch changed too
            let from = if s.rev != made_for.0 { (s.bar - 1).max(0) * shared.bar() } else { from };
            // A vocal stays where it is in the song, so starting elsewhere puts other words over the chords
            let over = now.vocal.as_ref().filter(|v| v.on).map_or(vec![], |v| v.from(from));
            if (s.rev, bpm) != (made_for.0, made_for.1) || made_off != used || made_over != over {
                fresh = true;
                (made_off, made_over) = (used, over);
                match engine.make(tune, bpm, s.repeat.clamp(1, 64), &made_off, &made_over) {
                    Ok(m) => made = Some(Arc::new(m)),
                    Err(e) => shared.view.lock().unwrap().create_says = format!("That couldn’t be made: {e}"),
                }
                shared.view.lock().unwrap().made = made.clone();
            }
            fresh |= (s.rev, bpm, from) != made_for;
            made_for = (s.rev, bpm, from);
        }
        if fresh {
            let mut all = Score { events: fixed.events.clone(), heard: fixed.heard.clone(), channels: fixed.channels, controls: fixed.controls.clone(), edited: fixed.edited, made: None };
            if let Some(m) = made.as_ref().filter(|_| s.plays) {
                create::add(&mut all, m, made_for.2);
            }
            *shared.score.lock().unwrap() = Some(Arc::new(all));
            shared.score_waiting.store(true, Ordering::Release);
        }

        // Last, so the music never waits for it
        if timed != now.rev && latest.len() == now.parts.len() {
            timed = now.rev;
            let advice = if latest.iter().any(|r| r.free) { engine.tempo(&now).ok().map(Arc::new) } else { None };
            shared.view.lock().unwrap().tempo = advice;
        }

        match job {
            Ok(Job::Save(path)) => {
                let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                match engine.save(&now, &finished(&now, &latest)).and_then(|b| std::fs::write(&path, b).map_err(|e| e.to_string())) {
                    Ok(()) => say(format!("Saved {name}. Drag it onto your tracks.")),
                    Err(e) => say(format!("{name} wasn’t saved: {e}")),
                }
            }
            Ok(Job::SaveWritten(path)) => {
                let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                let done = accompany::save(&engine, &now, &latest).and_then(|b| std::fs::write(&path, b).map_err(|e| e.to_string()));
                shared.view.lock().unwrap().band_says = match done {
                    Ok(()) => format!("Saved {name}. Drag it in at the start of your song."),
                    Err(e) => format!("{name} wasn’t saved: {e}"),
                };
            }
            Ok(Job::Quit) | Err(RecvTimeoutError::Disconnected) => return,
            _ => {}
        }
    }
}

/// Sets the Create page up to play along with the parts that are there
fn fit(engine: &Engine, song: &Song, parts: &[Repaired], sketch: &Mutex<Sketch>, shared: &Shared) {
    let list: Vec<_> = song.parts.iter().zip(parts).map(|(p, r)| (r.inst.clone(), p.channel, r.notes.clone())).collect();
    let now = sketch.lock().unwrap().tune.clone();
    let tune = now.map_or_else(|| engine.start("lateNight"), Ok);
    let says = tune.and_then(|t| engine.fit(&t, &list, 3840 * song.meter.0 / song.meter.1.max(1), song.meter)).map(|f| {
        let mut s = sketch.lock().unwrap();
        (s.tune, s.bar, s.repeat) = (Some(f.tune), f.bar, 1);
        s.touch();
        f.says
    });
    shared.view.lock().unwrap().create_says = says.unwrap_or_else(|e| format!("That didn’t work: {e}"));
}

/// Hears a vocal, for new parts and chords to go with
fn vocal(engine: &Engine, strip: &Strip, song: &Mutex<Song>, shared: &Shared) {
    // Copied out first, so nothing waits for the engine
    let sung = strip.sung.lock().unwrap().clone();
    let (notes, says) = match engine.hear_voice(&sung) {
        Ok(m) => (m.notes, m.says),
        Err(e) => (vec![], format!("That couldn’t be heard: {e}")),
    };
    let mut s = song.lock().unwrap();
    // No MIDI has said how the song goes, so the host does
    if s.heard.is_empty() && s.parts.iter().all(|p| p.recipe.is_some()) {
        s.meter = shared.meter();
        if let Some(bpm) = shared.bpm() {
            s.tempos = vec![Tempo::new(0, bpm)];
        }
    }
    s.vocal = Some(Vocal { name: strip.name(), channel: 0, notes, says, on: s.vocal.as_ref().is_none_or(|v| v.on) });
    s.hand = crate::song::fresh();
}

/// Does what the Create page asked for
fn create_job(engine: &Engine, job: &Result<Job, RecvTimeoutError>, sketch: &Mutex<Sketch>, voice: Option<&Vocal>, shared: &Shared, used: &[u8]) {
    let now = sketch.lock().unwrap().clone();
    let bpm = |s: &Sketch| shared.bpm().unwrap_or(s.tune.as_ref().map_or(120.0, |t| t.bpm));
    // Only what was asked for is changed, in case the user has moved on
    let change = |with: &dyn Fn(&mut create::Tune)| {
        let mut s = sketch.lock().unwrap();
        if let Some(t) = &mut s.tune {
            with(t);
            s.touch();
        }
    };
    let name = |p: &PathBuf| p.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let from = (now.bar - 1).max(0) * shared.bar();
    let over = voice.map_or(vec![], |v| v.from(from));
    let write = |only, path: &PathBuf| {
        let tune = now.tune.as_ref().ok_or("There’s nothing to save yet")?;
        engine.save_made(tune, bpm(&now), now.repeat.clamp(1, 64), only, used, &over).and_then(|b| std::fs::write(path, b).map_err(|e| e.to_string()))
    };
    let says: Result<String, String> = match (job, &now.tune) {
        (Ok(Job::Start(id)), _) => engine.start(id).map(|t| {
            let mut s = sketch.lock().unwrap();
            s.tune = Some(t);
            s.touch();
            String::new()
        }),
        (Ok(Job::Suggest(picked, take)), _) => {
            // Keeps the lock, as below, so no change made meanwhile is lost
            let mut s = sketch.lock().unwrap();
            let Some(t) = &mut s.tune else { return };
            match engine.suggest(t, picked, *take) {
                Ok(r) => {
                    t.chords = r.chords;
                    s.touch();
                    drop(s);
                    shared.view.lock().unwrap().added = Some((r.from, r.count));
                    Ok(String::new())
                }
                Err(e) => Err(e),
            }
        }
        (Ok(Job::FitVocal(picked, take)), _) => {
            let mut s = sketch.lock().unwrap();
            let repeat = s.repeat.clamp(1, 64);
            let Some(t) = &mut s.tune else { return };
            match engine.fit_vocal(t, repeat, &over, picked, *take) {
                Ok(r) => {
                    if r.chords != t.chords {
                        t.chords = r.chords;
                        s.touch();
                    }
                    Ok(r.says)
                }
                Err(e) => Err(e),
            }
        }
        (Ok(Job::Read(text)), Some(t)) => engine.read(t, text).map(|r| {
            if !r.chords.is_empty() {
                change(&|t| t.chords = r.chords.clone());
            }
            r.says
        }),
        (Ok(Job::Beat(beat)), _) => {
            // Quick enough to keep the lock, so the chords fitted are the ones there now, and both change at once
            let mut s = sketch.lock().unwrap();
            let Some(t) = &mut s.tune else { return };
            match engine.rebar(t, beat) {
                Ok(chords) => {
                    (t.chords, t.beat) = (chords, beat.clone());
                    s.touch();
                    Ok(String::new())
                }
                Err(e) => Err(e),
            }
        }
        (Ok(Job::SaveMade(path, only)), _) => write(*only, path).map(|_| format!("Saved {}. Drag it into your song.", name(path))),
        (Ok(Job::SaveEach(folder)), Some(t)) => (|| {
            let made = engine.make(t, bpm(&now), 1, used, &over)?;
            let live: Vec<_> = made.parts.iter().filter(|p| !p.mute).collect();
            for (i, p) in live.iter().enumerate() {
                let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric() || " -_".contains(*c)).collect::<String>().trim().replace(' ', "-").to_lowercase();
                let title = Some(plain(&t.title)).filter(|t| !t.is_empty()).unwrap_or("midigen".into());
                write(Some(p.id), &folder.join(format!("{title}-{}-{}.mid", i + 1, plain(&p.name))))?;
            }
            Ok(format!("Saved {} files in {}. Drag them into your song.", live.len(), name(folder)))
        })(),
        _ => return,
    };
    shared.view.lock().unwrap().create_says = says.unwrap_or_else(|e| format!("That didn’t work: {e}"));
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
    fn work_stops_when_the_plugin_closes() {
        let e = Engine::new().unwrap();
        let quit = Arc::new(AtomicBool::new(false));
        e.stop_with(quit.clone());
        assert!(e.instruments().is_ok());
        quit.store(true, Ordering::Relaxed);
        let notes = (0..20000).map(|i| [i * 240, 200, 40 + i % 40, 80]).collect();
        let song = Song { parts: vec![Part { notes, ..Part::new(1) }], tempos: vec![crate::song::Tempo::new(0, 120.0)], ..Default::default() };
        let from = Instant::now();
        assert!(e.repair(&song, 80).is_err());
        assert!(from.elapsed() < Duration::from_secs(2));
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
    fn a_band_at_another_tempo_is_told_which() {
        let e = Engine::new().unwrap();
        let mut s = band();
        assert!(e.repair(&s, 80).unwrap().iter().all(|r| !r.free));
        // Five minutes played at 100, in a song at 122.7, starting between beats
        for p in &mut s.parts {
            let one = p.notes.clone();
            p.notes = (0..32).flat_map(|k| one.iter().map(move |n| [((n[0] + k * 15360) as f64 * 1.227) as i32 + 700, n[1], n[2], n[3]])).collect();
        }
        s.tempos = vec![Tempo::new(0, 122.7)];
        assert!(e.repair(&s, 80).unwrap().iter().all(|r| r.free));
        let from = Instant::now();
        let t = e.tempo(&s).unwrap();
        println!("{} in {:?}", t.line, from.elapsed());
        assert!(t.line.starts_with("It sounds like 100 BPM"), "{}", t.line);
        assert!(t.steps.len() >= 4);
        assert!(from.elapsed() < Duration::from_secs(10));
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
    fn what_was_changed_by_hand_is_what_plays_and_is_saved() {
        let e = Engine::new().unwrap();
        let mut s = band();
        let r = e.repair(&s, 80).unwrap();
        s.parts[1].edit = Some(crate::edit::Edit { notes: vec![[960, 400, 50, 99], [0, 2000, 50, 90]], cc: vec![[0, 11, 70]], on: true });
        let made = score(&s, &r);
        assert_eq!(made.edited, bit(2));
        let bass: Vec<_> = made.events.iter().filter(|e| e.channel == 2).map(|e| (e.at, e.kind)).collect();
        assert_eq!(bass.len(), 5, "two notes that don't overlap, and a swell");
        assert_eq!(bass.last().unwrap(), &(1360, Kind::Off { pitch: 50 }));
        let mut back = Song::default();
        e.open(&e.save(&s, &finished(&s, &r)).unwrap()).unwrap().fill(&mut back);
        assert_eq!((back.parts[1].notes.len(), back.parts[1].cc.len()), (2, 1));
        // Hearing the track again leaves it alone, and it can be set aside
        s.parts[1].notes.clear();
        assert_eq!(finished(&s, &r)[1].notes.len(), 2);
        s.parts[1].edit.as_mut().unwrap().on = false;
        assert_eq!((score(&s, &r).edited, finished(&s, &r)[1].notes.len()), (0, r[1].notes.len()));
    }

    #[test]
    fn new_parts_are_fitted_to_the_ones_there() {
        let e = Engine::new().unwrap();
        let s = band();
        let r = e.repair(&s, 80).unwrap();
        let (sketch, shared) = (Mutex::new(Sketch::default()), Shared::default());
        fit(&e, &s, &r, &sketch, &shared);
        let made = sketch.lock().unwrap().clone();
        let t = made.tune.unwrap();
        assert_eq!(t.chords.iter().map(|c| c.n.as_str()).collect::<Vec<_>>(), ["C", "Am", "F", "G"], "{}", shared.view.lock().unwrap().create_says);
        assert!(t.parts.iter().all(|p| ![1, 2, 3, 10].contains(&p.channel) && p.channel > 0));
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
        let worker = std::thread::spawn({ let (a, b) = (song.clone(), shared.clone()); move || run(rx, a, Arc::default(), b) });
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

    #[test]
    fn the_worker_makes_music_and_places_it_in_the_song() {
        let (sketch, shared) = (Arc::new(Mutex::new(Sketch { bar: 3, ..Default::default() })), Arc::new(Shared::default()));
        shared.bpm.store(90f64.to_bits(), Ordering::Relaxed);
        shared.meter.store(3 << 8 | 4, Ordering::Relaxed);
        let (tx, rx) = crossbeam::channel::unbounded();
        let worker = std::thread::spawn({ let (a, b) = (sketch.clone(), shared.clone()); move || run(rx, Arc::default(), a, b) });
        let until = |what: &str, ok: &dyn Fn(&Score) -> bool| {
            let end = Instant::now() + Duration::from_secs(15);
            while !shared.score.lock().unwrap().as_ref().is_some_and(|s| ok(s)) {
                assert!(Instant::now() < end, "{what}");
                std::thread::sleep(Duration::from_millis(30));
            }
        };
        tx.send(Job::Start("waltz".into())).unwrap();
        until("starts at bar 3 of a song in three", &|s| s.made.is_some_and(|m| m.0 == 5760 && m.2 == 0b11));
        tx.send(Job::Read("Am7 | F".into())).unwrap();
        until("follows typed chords", &|s| s.made.is_some_and(|m| m.1 - m.0 == 5760));
        let path = std::env::temp_dir().join(format!("midigen-{}.mid", std::process::id()));
        tx.send(Job::SaveMade(path.clone(), None)).unwrap();
        while !shared.view.lock().unwrap().create_says.starts_with("Saved") {
            std::thread::sleep(Duration::from_millis(30));
        }
        assert_eq!(&std::fs::read(&path).unwrap()[..4], b"MThd");
        std::fs::remove_file(path).unwrap();
        {
            let mut s = sketch.lock().unwrap();
            s.plays = false;
            s.touch();
        }
        until("falls silent when switched off", &|s| s.made.is_none() && s.events.is_empty());
        tx.send(Job::Quit).unwrap();
        worker.join().unwrap();
    }
}
