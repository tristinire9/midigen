//! Works out the pointers on a thread of its own, while a Mix or Master page is open. The rules
//! are in src/mix.js and src/master.js, run by the same engine that repairs MIDI.
use crate::brain::Engine;
use crate::desk::Strip;
use crate::meter::{Report, Take, clash};
use crossbeam::channel::{Receiver, Sender};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

#[derive(Clone, Debug, Deserialize)]
pub struct Named {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Point {
    pub area: String,
    pub text: String,
    pub how: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Track {
    pub id: u64,
    pub name: String,
    pub role: String,
    #[serde(rename = "roleName")]
    pub role_name: String,
    pub facts: Vec<(String, String)>,
    pub points: Vec<Point>,
    pub waiting: bool,
    #[serde(default)]
    pub bands: Vec<f64>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Balance {
    pub name: String,
    pub now: f64,
    pub at: f64,
    pub spread: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Mix {
    pub tracks: Vec<Track>,
    pub balance: Vec<Balance>,
    pub note: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Step {
    pub id: String,
    pub title: String,
    pub how: String,
    /// "good", "look", "you" when only a person can tell, or "wait"
    pub status: String,
    pub says: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Region {
    pub name: String,
    pub off: f64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Master {
    pub facts: Vec<(String, String)>,
    pub regions: Vec<Region>,
    pub steps: Vec<Step>,
}

#[derive(Clone, Default)]
pub struct Advice {
    pub mix: Option<Arc<Mix>>,
    pub master: Option<Arc<Master>>,
    pub roles: Vec<Named>,
    pub goals: Vec<Named>,
    pub trouble: String,
}

pub enum Ask {
    /// Every track, and whether pointers are wanted for it
    Mix(Vec<(Arc<Strip>, bool)>),
    Master(Arc<Strip>, String),
}

/// What was heard on a strip, worked out once for each time it changes
struct Known {
    rev: u64,
    take: Take,
    report: Option<Report>,
}

#[derive(Default)]
struct Memory(HashMap<u64, Known>);

impl Memory {
    fn look(&mut self, s: &Strip) {
        let rev = s.rev.load(Ordering::Relaxed);
        if self.0.get(&s.id).is_none_or(|k| k.rev != rev) {
            let take = s.take.lock().unwrap().clone();
            let report = take.report();
            self.0.insert(s.id, Known { rev, take, report });
        }
    }
    fn report(&self, id: u64) -> Value {
        self.0.get(&id).and_then(|k| k.report.as_ref()).map_or(Value::Null, |r| json!({
            "seconds": r.seconds, "active": r.active, "lufs": r.lufs, "loudest": r.loudest, "range": r.range, "peak": r.peak, "true_peak": r.true_peak,
            "rms": r.rms, "crest": r.crest, "spike": r.spike, "clips": r.clips, "correlation": r.correlation, "lean": r.lean, "low_side": r.low_side, "bands": r.bands,
        }))
    }
}

fn mix(engine: &Engine, memory: &mut Memory, tracks: &[(Arc<Strip>, bool)]) -> Result<Mix, String> {
    memory.0.retain(|id, _| tracks.iter().any(|t| t.0.id == *id));
    for (s, _) in tracks {
        memory.look(s);
    }
    let info: Vec<_> = tracks.iter().map(|(s, _)| s.info.lock().unwrap().clone()).collect();
    let gain = |i: usize| 10f64.powf(info[i].fader.unwrap_or(0.0) / 10.0);
    // A bus holds tracks that are here in their own right, so it would clash with them all
    let bus = |i: usize| info[i].kind.is_some_and(|k| k != 0 && k != 3);
    let mut clashes = vec![];
    for a in 0..tracks.len() {
        for b in a + 1..tracks.len() {
            if !(tracks[a].1 || tracks[b].1) || [a, b].iter().any(|i| info[*i].muted || bus(*i)) {
                continue;
            }
            let (x, y) = (tracks[a].0.id, tracks[b].0.id);
            if let Some(c) = clash(&memory.0[&x].take, gain(a), &memory.0[&y].take, gain(b)) {
                clashes.push(json!({ "a": x, "b": y, "from": c.from, "to": c.to, "share": c.share }));
            }
        }
    }
    let list: Vec<_> = tracks.iter().enumerate().map(|(i, (s, chosen))| json!({
        "id": s.id, "name": s.name(), "role": s.notes.lock().unwrap().role.clone(), "chosen": chosen, "kind": if bus(i) { "bus" } else { "track" },
        "muted": info[i].muted, "fader": info[i].fader, "pan": info[i].pan, "report": memory.report(s.id),
    })).collect();
    engine.ask("mix", json!({ "tracks": list, "clashes": clashes }).to_string())
}

fn master(engine: &Engine, memory: &mut Memory, strip: &Strip, goal: &str) -> Result<Master, String> {
    memory.look(strip);
    engine.ask("master", json!({ "report": memory.report(strip.id), "goal": goal }).to_string())
}

fn run(asks: Receiver<Ask>, view: Arc<Mutex<Advice>>, busy: Arc<AtomicBool>, quit: Arc<AtomicBool>) {
    let engine = match Engine::new() {
        Ok(e) => e,
        Err(e) => return view.lock().unwrap().trouble = format!("Midigen couldn’t start: {e}"),
    };
    if let (Ok(roles), Ok(goals)) = (engine.ask("roles", String::new()), engine.ask("goals", String::new())) {
        let mut v = view.lock().unwrap();
        (v.roles, v.goals) = (roles, goals);
    }
    engine.stop_with(quit.clone());
    let mut memory = Memory::default();
    while let Ok(ask) = asks.recv() {
        if quit.load(Ordering::Relaxed) {
            return;
        }
        let trouble = match ask {
            Ask::Mix(tracks) => mix(&engine, &mut memory, &tracks).map(|m| view.lock().unwrap().mix = Some(Arc::new(m))),
            Ask::Master(strip, goal) => master(&engine, &mut memory, &strip, &goal).map(|m| view.lock().unwrap().master = Some(Arc::new(m))),
        }.err();
        view.lock().unwrap().trouble = trouble.unwrap_or_default();
        busy.store(false, Ordering::Release);
    }
}

pub struct Advisor {
    asks: Option<Sender<Ask>>,
    view: Arc<Mutex<Advice>>,
    busy: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
    quit: Arc<AtomicBool>,
}

impl Default for Advisor {
    fn default() -> Self {
        let (asks, inbox) = crossbeam::channel::unbounded();
        let (view, busy) = (Arc::default(), Arc::new(AtomicBool::new(false)));
        let quit = Arc::new(AtomicBool::new(false));
        let worker = std::thread::Builder::new().name("midigen advice".into()).stack_size(8 << 20).spawn({
            let (view, busy, quit) = (Arc::clone(&view), busy.clone(), quit.clone());
            move || run(inbox, view, busy, quit)
        });
        Self { asks: Some(asks), view, busy, worker: worker.ok(), quit }
    }
}

impl Advisor {
    pub fn view(&self) -> Advice {
        self.view.lock().unwrap().clone()
    }
    pub fn busy(&self) -> bool {
        self.busy.load(Ordering::Acquire)
    }
    pub fn ask(&self, what: Ask) {
        self.busy.store(true, Ordering::Release);
        let _ = self.asks.as_ref().unwrap().send(what);
    }
}

impl Drop for Advisor {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::Relaxed);
        self.asks = None;
        if let Some(w) = self.worker.take() {
            crate::leave::part(w);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desk::pretend;
    use crate::meter::Meter;
    use std::ffi::c_void;
    use std::time::{Duration, Instant};

    fn strip(name: &'static str, main: i32, selected: i32, volume: f64, sound: impl Fn(f64) -> f64) -> Arc<Strip> {
        let host = Box::leak(pretend::host(name, main, selected, volume));
        let s = Strip::new();
        unsafe { s.meet(host as *mut _ as *mut c_void) };
        let wave: Vec<f32> = (0..48000 * 12).map(|i| sound(i as f64 / 48000.0) as f32).collect();
        Meter::new(48000.0, false).hear(0, &wave, &wave, |p, x| s.take.lock().unwrap().keep(p, x));
        s.rev.store(1, Ordering::Relaxed);
        s
    }

    fn wait(a: &Advisor) -> Advice {
        let until = Instant::now() + Duration::from_secs(20);
        while a.busy() {
            assert!(Instant::now() < until, "no advice");
            std::thread::sleep(Duration::from_millis(20));
        }
        a.view()
    }

    #[test]
    fn gives_pointers_for_the_chosen_tracks() {
        let tone = |hz: f64, a: f64| move |t: f64| (std::f64::consts::TAU * hz * t).sin() * a;
        let vocal = strip("Lead Vocal", 0, 1, 1.0, tone(500.0, 0.1));
        let guitar = strip("Guitar", 0, 1, 1.0, tone(510.0, 0.1));
        let bass = strip("Bass", 0, 0, 1.0, tone(60.0, 1.2));
        let a = Advisor::default();
        a.ask(Ask::Mix(vec![(vocal.clone(), true), (guitar.clone(), true), (bass.clone(), false)]));
        let v = wait(&a);
        assert_eq!(v.trouble, "");
        assert!(v.roles.len() > 10 && v.goals.len() == 3);
        let m = v.mix.unwrap();
        assert_eq!(m.tracks.iter().map(|t| (t.name.as_str(), t.role.as_str())).collect::<Vec<_>>(), [("Lead Vocal", "lead"), ("Guitar", "guitar")]);
        assert!(m.tracks[1].points.iter().any(|p| p.text.contains("competes with Lead Vocal near 500 Hz")), "{:?}", m.tracks[1].points);
        assert!(m.tracks[0].facts.iter().any(|f| f.0 == "Fader" && f.1 == "0 dB"), "{:?}", m.tracks[0].facts);
        assert_eq!(m.balance.len(), 3);

        // Correcting the role sticks, and one that never played says so
        bass.notes.lock().unwrap().role = "kick".into();
        bass.forget();
        a.ask(Ask::Mix(vec![(bass.clone(), true)]));
        let m = wait(&a).mix.unwrap();
        assert!(m.tracks[0].waiting && m.tracks[0].role == "kick");
        [vocal, guitar, bass].iter().for_each(|s| s.close());
    }

    #[test]
    fn checks_the_master() {
        let s = strip("Main", 1, 0, 1.0, |t| (std::f64::consts::TAU * 200.0 * t).sin() * 1.2);
        assert!(s.is_main());
        let a = Advisor::default();
        a.ask(Ask::Master(s.clone(), "streaming".into()));
        let v = wait(&a);
        assert_eq!(v.trouble, "");
        let m = v.master.unwrap();
        assert_eq!(m.steps.len(), 10);
        let step = |id: &str| m.steps.iter().find(|s| s.id == id).unwrap();
        assert_eq!((step("loudness").status.as_str(), step("peaks").status.as_str(), step("export").status.as_str()), ("look", "look", "you"));
        s.close();
    }
}
