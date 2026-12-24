//! Loads the built plug-in the way a DAW does, plays a song through it, and reads what comes out.
//! Run `cargo build` first. `cargo test --test host -- --ignored window` opens its window under X11, to look at.
#![allow(non_snake_case, non_upper_case_globals)]
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{Class, ComPtr, ComWrapper};

#[derive(Default)]
struct Events(RefCell<Vec<Event>>);
impl Class for Events {
    type Interfaces = (IEventList,);
}
impl IEventListTrait for Events {
    unsafe fn getEventCount(&self) -> int32 {
        self.0.borrow().len() as int32
    }
    unsafe fn getEvent(&self, i: int32, e: *mut Event) -> tresult {
        unsafe { *e = self.0.borrow()[i as usize] };
        kResultOk
    }
    unsafe fn addEvent(&self, e: *mut Event) -> tresult {
        self.0.borrow_mut().push(unsafe { *e });
        kResultOk
    }
}

struct Queue(u32, i32, f64);
impl Class for Queue {
    type Interfaces = (IParamValueQueue,);
}
impl IParamValueQueueTrait for Queue {
    unsafe fn getParameterId(&self) -> ParamID {
        self.0
    }
    unsafe fn getPointCount(&self) -> int32 {
        1
    }
    unsafe fn getPoint(&self, _: int32, at: *mut int32, v: *mut ParamValue) -> tresult {
        unsafe { (*at, *v) = (self.1, self.2) };
        kResultOk
    }
    unsafe fn addPoint(&self, _: int32, _: ParamValue, _: *mut int32) -> tresult {
        kResultFalse
    }
}
struct Changes(Vec<ComPtr<IParamValueQueue>>);
impl Class for Changes {
    type Interfaces = (IParameterChanges,);
}
impl IParameterChangesTrait for Changes {
    unsafe fn getParameterCount(&self) -> int32 {
        self.0.len() as int32
    }
    unsafe fn getParameterData(&self, i: int32) -> *mut IParamValueQueue {
        self.0[i as usize].as_ptr()
    }
    unsafe fn addParameterData(&self, _: *const ParamID, _: *mut int32) -> *mut IParamValueQueue {
        std::ptr::null_mut()
    }
}

#[derive(Default)]
struct Stream(RefCell<Vec<u8>>, Cell<usize>);
impl Class for Stream {
    type Interfaces = (IBStream,);
}
impl IBStreamTrait for Stream {
    unsafe fn read(&self, to: *mut c_void, n: int32, got: *mut int32) -> tresult {
        let all = self.0.borrow();
        let n = (n as usize).min(all.len() - self.1.get());
        unsafe { std::ptr::copy_nonoverlapping(all[self.1.get()..].as_ptr(), to.cast(), n) };
        self.1.set(self.1.get() + n);
        if !got.is_null() {
            unsafe { *got = n as int32 };
        }
        kResultOk
    }
    unsafe fn write(&self, from: *mut c_void, n: int32, done: *mut int32) -> tresult {
        self.0.borrow_mut().extend_from_slice(unsafe { std::slice::from_raw_parts(from.cast(), n as usize) });
        self.1.set(self.0.borrow().len());
        if !done.is_null() {
            unsafe { *done = n };
        }
        kResultOk
    }
    unsafe fn seek(&self, to: int64, mode: int32, at: *mut int64) -> tresult {
        let base = [0, self.1.get() as i64, self.0.borrow().len() as i64][mode as usize];
        self.1.set((base + to) as usize);
        if !at.is_null() {
            unsafe { *at = base + to };
        }
        kResultOk
    }
    unsafe fn tell(&self, at: *mut int64) -> tresult {
        unsafe { *at = self.1.get() as i64 };
        kResultOk
    }
}

/// Turns of the plug-in's own knobs, which a DAW passes on to its audio side
#[derive(Default, Clone)]
struct Edits(Arc<Mutex<Vec<(u32, f64)>>>);
impl Class for Edits {
    type Interfaces = (IComponentHandler,);
}
impl IComponentHandlerTrait for Edits {
    unsafe fn beginEdit(&self, _: ParamID) -> tresult {
        kResultOk
    }
    unsafe fn performEdit(&self, id: ParamID, v: ParamValue) -> tresult {
        self.0.lock().unwrap().push((id, v));
        kResultOk
    }
    unsafe fn endEdit(&self, _: ParamID) -> tresult {
        kResultOk
    }
    unsafe fn restartComponent(&self, _: int32) -> tresult {
        kResultOk
    }
}

const RATE: f64 = 48000.0;
const BLOCK: usize = 512;
const BPM: f64 = 100.0;

/// Beat, channel (0-based), what: a pitch and velocity, a pitch let go, or a controller and value
#[derive(Clone, Copy, Debug, PartialEq)]
enum Midi {
    On(i16, i32),
    Off(i16),
    Cc(u8, i32),
}
type Line = Vec<(f64, i16, Midi)>;

struct Daw {
    part: ComPtr<IComponent>,
    audio: ComPtr<IAudioProcessor>,
    edit: ComPtr<IEditController>,
    edits: Edits,
    _handler: ComWrapper<Edits>,
    _lib: &'static libloading::Library,
}

impl Daw {
    /// Midigen itself
    fn new() -> Self {
        Self::open(0)
    }

    /// One of the plug-ins in the file: 0 is Midigen, 1 is Midigen Mix
    fn open(which: i32) -> Self {
        // Before the plug-in first asks, and always the same, so tests side by side don't mind
        unsafe { std::env::set_var("MIDIGEN_HOST", "Studio One") };
        let file = format!("{}midigen_plugin{}", std::env::consts::DLL_PREFIX, std::env::consts::DLL_SUFFIX);
        let path: PathBuf = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).with_file_name(if cfg!(debug_assertions) { "debug" } else { "release" }).join(file);
        // cargo test doesn't make this file, so an old one could be tested by mistake
        let made = std::fs::metadata(&path).and_then(|m| m.modified()).expect("run cargo build first");
        for f in std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).unwrap() {
            let f = f.unwrap();
            assert!(f.metadata().unwrap().modified().unwrap() <= made, "{:?} is newer than the plug-in: run cargo build first", f.file_name());
        }
        unsafe {
            // Kept loaded, as DAWs do
            let lib: &'static _ = Box::leak(Box::new(libloading::Library::new(&path).expect("build the plug-in first")));
            #[cfg(target_os = "linux")]
            assert!(lib.get::<unsafe extern "C" fn(*mut c_void) -> bool>(b"ModuleEntry").unwrap()(1 as *mut c_void));
            #[cfg(target_os = "windows")]
            assert!(lib.get::<unsafe extern "C" fn() -> bool>(b"InitDll").unwrap()());
            let get = lib.get::<unsafe extern "system" fn() -> *mut IPluginFactory>(b"GetPluginFactory").unwrap();
            let factory = ComPtr::from_raw(get()).unwrap();
            assert_eq!(factory.countClasses(), 2);
            let mut info: PClassInfo = std::mem::zeroed();
            assert_eq!(factory.getClassInfo(which, &mut info), kResultOk);
            let mut made = std::ptr::null_mut();
            assert_eq!(factory.createInstance(info.cid.as_ptr(), IComponent_iid.as_ptr(), &mut made), kResultOk);
            let part = ComPtr::from_raw(made as *mut IComponent).unwrap();
            assert_eq!(part.initialize(std::ptr::null_mut()), kResultOk);
            let audio: ComPtr<IAudioProcessor> = part.cast().unwrap();
            let edit: ComPtr<IEditController> = part.cast().expect("one object is both halves");
            let events = if which == 0 { 1 } else { 0 };
            assert_eq!(part.getBusCount(MediaTypes_::kEvent as i32, BusDirections_::kInput as i32), events);
            assert_eq!(part.getBusCount(MediaTypes_::kEvent as i32, BusDirections_::kOutput as i32), events);
            let edits = Edits::default();
            let handler = ComWrapper::new(edits.clone());
            assert_eq!(edit.setComponentHandler(handler.to_com_ptr::<IComponentHandler>().unwrap().as_ptr()), kResultOk);
            Self { part, audio, edit, edits, _handler: handler, _lib: lib }
        }
    }

    fn on(&self) {
        unsafe {
            let mut setup = ProcessSetup { processMode: 0, symbolicSampleSize: 0, maxSamplesPerBlock: BLOCK as i32, sampleRate: RATE };
            assert_eq!(self.audio.setupProcessing(&mut setup), kResultOk);
            for (kind, way) in [(MediaTypes_::kAudio, BusDirections_::kOutput), (MediaTypes_::kEvent, BusDirections_::kInput), (MediaTypes_::kEvent, BusDirections_::kOutput)] {
                self.part.activateBus(kind as i32, way as i32, 0, 1);
            }
            assert_eq!(self.part.setActive(1), kResultOk);
            self.audio.setProcessing(1);
        }
    }

    /// Plays from one beat to another and returns what came out. Checks the sound is silence.
    fn play(&self, song: &Line, from: f64, to: f64, playing: bool) -> Line {
        let per = BPM / 60.0 / RATE;
        let blocks = ((to - from) / per / BLOCK as f64).ceil() as usize;
        let mapping: ComPtr<IMidiMapping> = self.edit.cast().unwrap();
        let mut got = vec![];
        for b in 0..blocks {
            let start = from + (b * BLOCK) as f64 * per;
            let end = start + BLOCK as f64 * per;
            let (input, output) = (ComWrapper::new(Events::default()), ComWrapper::new(Events::default()));
            let mut queues: Vec<_> = self.edits.0.lock().unwrap().drain(..).map(|(id, v)| ComWrapper::new(Queue(id, 0, v)).to_com_ptr::<IParamValueQueue>().unwrap()).collect();
            for &(beat, channel, what) in song.iter().filter(|e| playing && e.0 >= start && e.0 < end) {
                let at = ((beat - start) / per) as i32;
                unsafe {
                    let mut e: Event = std::mem::zeroed();
                    e.sampleOffset = at;
                    match what {
                        Midi::On(pitch, v) => {
                            e.r#type = Event_::EventTypes_::kNoteOnEvent as u16;
                            e.__field0.noteOn = NoteOnEvent { channel, pitch, tuning: 0.0, velocity: v as f32 / 127.0, length: 0, noteId: -1 };
                        }
                        Midi::Off(pitch) => {
                            e.r#type = Event_::EventTypes_::kNoteOffEvent as u16;
                            e.__field0.noteOff = NoteOffEvent { channel, pitch, velocity: 0.0, noteId: -1, tuning: 0.0 };
                        }
                        Midi::Cc(n, v) => {
                            let mut id = 0;
                            assert_eq!(mapping.getMidiControllerAssignment(0, channel, n as i16, &mut id), kResultOk);
                            queues.push(ComWrapper::new(Queue(id, at, v as f64 / 127.0)).to_com_ptr::<IParamValueQueue>().unwrap());
                            continue;
                        }
                    }
                    input.0.borrow_mut().push(e);
                }
            }
            let changes = ComWrapper::new(Changes(queues));
            let mut sound = [[1.0f32; BLOCK]; 2];
            unsafe {
                let mut sides = [sound[0].as_mut_ptr(), sound[1].as_mut_ptr()];
                let mut bus = AudioBusBuffers { numChannels: 2, silenceFlags: 0, __field0: AudioBusBuffers__type0 { channelBuffers32: sides.as_mut_ptr() } };
                let mut time: ProcessContext = std::mem::zeroed();
                use ProcessContext_::StatesAndFlags_::*;
                time.state = (if playing { kPlaying } else { 0 }) as u32 | (kProjectTimeMusicValid | kTempoValid | kTimeSigValid) as u32;
                (time.sampleRate, time.projectTimeMusic, time.tempo, time.timeSigNumerator, time.timeSigDenominator) = (RATE, start, BPM, 4, 4);
                time.projectTimeSamples = (start / per) as i64;
                let (i, o, c) = (input.to_com_ptr::<IEventList>().unwrap(), output.to_com_ptr::<IEventList>().unwrap(), changes.to_com_ptr::<IParameterChanges>().unwrap());
                let mut data: ProcessData = std::mem::zeroed();
                (data.numSamples, data.numOutputs, data.outputs) = (BLOCK as i32, 1, &mut bus);
                (data.inputEvents, data.outputEvents, data.inputParameterChanges, data.processContext) = (i.as_ptr(), o.as_ptr(), c.as_ptr(), &mut time);
                assert_eq!(self.audio.process(&mut data), kResultOk);
            }
            assert!(sound.iter().flatten().all(|s| *s == 0.0), "makes no sound");
            for e in output.0.borrow().iter() {
                assert!(e.sampleOffset >= 0 && (e.sampleOffset as usize) < BLOCK);
                let at = start + e.sampleOffset as f64 * per;
                let kind = e.r#type as u32;
                got.push(unsafe {
                    if kind == Event_::EventTypes_::kNoteOnEvent as u32 {
                        (at, e.__field0.noteOn.channel, Midi::On(e.__field0.noteOn.pitch, (e.__field0.noteOn.velocity * 127.0).round() as i32))
                    } else if kind == Event_::EventTypes_::kNoteOffEvent as u32 {
                        (at, e.__field0.noteOff.channel, Midi::Off(e.__field0.noteOff.pitch))
                    } else {
                        assert_eq!(kind, Event_::EventTypes_::kLegacyMIDICCOutEvent as u32);
                        (at, e.__field0.midiCCOut.channel as i16, Midi::Cc(e.__field0.midiCCOut.controlNumber, e.__field0.midiCCOut.value as i32))
                    }
                });
            }
        }
        got
    }

    fn turn(&self, name: &str, to: f64) {
        unsafe {
            for i in 0..self.edit.getParameterCount() {
                let mut info: ParameterInfo = std::mem::zeroed();
                self.edit.getParameterInfo(i, &mut info);
                let title: String = char::decode_utf16(info.title.iter().map(|c| *c as u16).take_while(|c| *c != 0)).map(|c| c.unwrap()).collect();
                if title == name {
                    return self.edits.0.lock().unwrap().push((info.id, to));
                }
            }
        }
        panic!("no {name}");
    }

    fn state(&self) -> Vec<u8> {
        let s = ComWrapper::new(Stream::default());
        assert_eq!(unsafe { self.part.getState(s.to_com_ptr::<IBStream>().unwrap().as_ptr()) }, kResultOk);
        let bytes = s.0.borrow().clone();
        bytes
    }

    fn restore(&self, bytes: &[u8]) {
        let s = ComWrapper::new(Stream(RefCell::new(bytes.to_vec()), Cell::new(0)));
        assert_eq!(unsafe { self.part.setState(s.to_com_ptr::<IBStream>().unwrap().as_ptr()) }, kResultOk);
    }

    /// Waits for the repair, which the plug-in makes on its own thread
    fn wait(&self, parts: usize) {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            self.play(&vec![], 0.0, 0.1, false);
            let text = String::from_utf8_lossy(&self.state()).replace('\\', "");
            if text.matches("\"inst\":\"").count() == parts && !text.contains("\"inst\":\"\"") {
                break std::thread::sleep(Duration::from_millis(300));
            }
            assert!(Instant::now() < until, "never repaired");
            std::thread::sleep(Duration::from_millis(30));
        }
    }
}

impl Drop for Daw {
    fn drop(&mut self) {
        unsafe {
            self.audio.setProcessing(0);
            self.part.setActive(0);
            self.part.terminate();
        }
    }
}

/// Four bars of piano, bass and drums, each up to 30 ms off, with the piano's pedal left down
fn song() -> Line {
    let mut out = vec![(0.0, 0, Midi::Cc(64, 127))];
    for b in 0..16 {
        let chord = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]][b / 4];
        let at = |k: usize| (b as f64 + ((b * 37 + k * 53) % 100) as f64 / 1000.0 - 0.05).max(0.0);
        for p in chord {
            out.push((at(1), 0, Midi::On(p, 70)));
            out.push((at(1) + 0.8, 0, Midi::Off(p)));
        }
        out.push((at(2), 1, Midi::On(chord[0] - 24, 90)));
        out.push((at(2) + 0.7, 1, Midi::Off(chord[0] - 24)));
        let drum = if b % 2 == 0 { 36 } else { 38 };
        out.push((at(3), 9, Midi::On(drum, 100)));
        out.push((at(3) + 0.1, 9, Midi::Off(drum)));
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    out
}

fn check_nothing_hangs(line: &Line) {
    let mut down = BTreeMap::new();
    let mut pedal = 0;
    for &(at, channel, what) in line {
        match what {
            Midi::On(p, _) => assert!(down.insert((channel, p), at).is_none(), "{p} struck while down at {at}"),
            Midi::Off(p) => assert!(down.remove(&(channel, p)).is_some(), "{p} let go twice at {at}"),
            Midi::Cc(64, v) => pedal = v,
            _ => {}
        }
    }
    assert!(down.is_empty(), "left down: {down:?}");
    assert_eq!(pedal, 0, "pedal left down");
}

/// How far apart the first notes of the three players are on each beat, on average, in ms
fn apart(line: &Line) -> f64 {
    (0..16).map(|b| {
        let first = |c: i16| line.iter().filter(|e| e.1 == c && matches!(e.2, Midi::On(..)) && (e.0 - b as f64).abs() < 0.3).map(|e| e.0).fold(f64::MAX, f64::min);
        let at = [first(0), first(1), first(9)];
        at.iter().copied().fold(f64::MIN, f64::max) - at.iter().copied().fold(f64::MAX, f64::min)
    }).sum::<f64>() / 16.0 * 60000.0 / BPM
}

#[test]
fn hears_a_band_then_plays_it_back_tighter() {
    let h = Daw::new();
    h.on();
    let song = song();
    let notes = |l: &Line| l.iter().filter(|e| matches!(e.2, Midi::On(..))).count();

    let mut first = h.play(&song, 0.0, 16.5, true);
    assert_eq!(notes(&first), notes(&song), "the first time through, the song passes untouched");
    first.extend(h.play(&vec![], 0.0, 0.1, false));
    h.wait(3);

    let mut fixed = h.play(&song, 0.0, 16.5, true);
    fixed.extend(h.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&fixed);
    assert_eq!(notes(&fixed), notes(&song), "every note once: the original isn't heard as well");
    assert!(apart(&fixed) < apart(&song) * 0.5, "{} to {}", apart(&song), apart(&fixed));
    println!("apart: {:.1} ms to {:.1} ms", apart(&song), apart(&fixed));
    let pedals = |l: &Line| l.iter().filter(|e| e.1 == 0 && matches!(e.2, Midi::Cc(64, 0))).count();
    assert!(pedals(&first) == 0 && pedals(&fixed) >= 3, "the pedal is cleared with each chord");

    // Switched to Original, the song passes just as it was
    h.turn("Play", 0.0);
    let mut plain = h.play(&song, 0.0, 16.5, true);
    plain.extend(h.play(&vec![], 0.0, 0.1, false));
    assert_eq!(notes(&plain), notes(&song));
    assert!((apart(&plain) - apart(&song)).abs() < 0.1);
    h.turn("Play", 1.0);

    // Round a loop: every lap starts clean
    let mut loops: Line = vec![];
    for _ in 0..3 {
        loops.extend(h.play(&song, 4.0, 8.01, true));
    }
    loops.extend(h.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&loops);

    // A saved song opens with the repair in it, in a new copy of the plug-in
    let other = Daw::new();
    other.restore(&h.state());
    other.on();
    other.wait(3);
    let mut again = other.play(&vec![], 0.0, 16.5, true);
    again.extend(other.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&again);
    assert_eq!(notes(&again), notes(&song));
}

#[test]
fn plays_a_sketch_from_the_create_page() {
    use midigen_plugin::{brain::Engine, create::Sketch};
    let h = Daw::new();
    let e = Engine::new().unwrap();
    let mut tune = e.start("lateNight").unwrap();
    tune.chords.truncate(4);
    let made = e.make(&tune, BPM, 1, &[], &Default::default()).unwrap();
    let mut state: serde_json::Value = serde_json::from_slice(&h.state()).unwrap();
    let fields = state.as_object_mut().unwrap().values_mut().find(|v| v.get("sketch").is_some()).expect("the sketch is saved");
    fields["sketch"] = serde_json::to_string(&Sketch { tune: Some(tune), bar: 2, ..Default::default() }).unwrap().into();
    h.restore(state.to_string().as_bytes());
    h.on();
    // It learns the song's tempo, then makes the music on its own thread
    let until = Instant::now() + Duration::from_secs(20);
    let mut got = loop {
        h.play(&vec![], 0.0, 0.1, false);
        std::thread::sleep(Duration::from_millis(400));
        let got = h.play(&vec![], 0.0, 21.0, true);
        if !got.is_empty() {
            break got;
        }
        assert!(Instant::now() < until, "never played");
    };
    got.extend(h.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&got);
    let ons: Vec<_> = got.iter().filter(|e| matches!(e.2, Midi::On(..))).collect();
    assert_eq!(ons.len(), made.parts.iter().map(|p| p.notes.len()).sum::<usize>());
    assert!(ons[0].0 >= 3.99, "it waits for bar 2");
    assert_eq!(ons.iter().map(|e| e.1).collect::<std::collections::BTreeSet<_>>(), [0, 1, 2].into());
    assert!(got.iter().filter(|e| e.1 == 0 && matches!(e.2, Midi::Cc(64, 127))).count() >= 4, "the piano is pedalled");
    assert!(got.iter().filter(|e| e.1 == 2 && matches!(e.2, Midi::Cc(11, _))).count() > 20, "the pad swells");
}

#[test]
fn a_part_changed_by_hand_plays_instead_of_its_track() {
    use midigen_plugin::{edit::{Edit, Lane, Shape}, song::{Part, Song}};
    let h = Daw::new();
    let mut edit = Edit { notes: vec![[0, 900, 62, 80], [960, 900, 65, 90], [3840, 1900, 69, 100]], cc: vec![], on: true };
    edit.shape_each(Lane { number: 11, rest: 100, most: 127 }, &[(3840, 5740)], Shape::Arch, 1.0);
    edit.foot(Lane { number: 64, rest: 0, most: 127 }, 0, 1900, true);
    let mut song = Song::default();
    song.put(Part { inst: "strings".into(), edit: Some(edit), ..Part::new(1) }, BPM);
    let mut state: serde_json::Value = serde_json::from_slice(&h.state()).unwrap();
    let fields = state.as_object_mut().unwrap().values_mut().find(|v| v.get("song").is_some()).unwrap();
    fields["song"] = serde_json::to_string(&song).unwrap().into();
    h.restore(state.to_string().as_bytes());
    h.on();
    h.turn("Play", 0.0); // it plays even while the rest is Original
    // The track it came from plays too, and mustn't be heard as well
    let track: Line = vec![(0.0, 0, Midi::On(40, 90)), (2.0, 0, Midi::Off(40))];
    let until = Instant::now() + Duration::from_secs(20);
    let mut got = loop {
        std::thread::sleep(Duration::from_millis(300));
        h.play(&vec![], 0.0, 0.1, false);
        let got = h.play(&track, 0.0, 8.0, true);
        if got.iter().any(|e| matches!(e.2, Midi::On(62, _))) {
            break got;
        }
        assert!(Instant::now() < until, "never played");
    };
    got.extend(h.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&got);
    let ons: Vec<_> = got.iter().filter_map(|e| if let Midi::On(p, v) = e.2 { Some(((e.0 * 100.0).round() / 100.0, p, v)) } else { None }).collect();
    assert_eq!(ons, [(0.0, 62, 80), (1.0, 65, 90), (4.0, 69, 100)]);
    assert!(got.iter().any(|e| matches!(e.2, Midi::Cc(11, v) if v > 120)) && got.iter().any(|e| e.2 == Midi::Cc(64, 127)));
}

#[test]
fn closes_at_once_even_while_it_is_working() {
    use midigen_plugin::song::{Part, Song};
    let h = Daw::new();
    let notes = (0..30000).map(|i| [i * 240, 200, 40 + i % 40, 80]).collect();
    let song = Song { parts: vec![Part { notes, ..Part::new(1) }], heard: vec![(0, 7_200_000)], ..Default::default() };
    let mut state: serde_json::Value = serde_json::from_slice(&h.state()).unwrap();
    let fields = state.as_object_mut().unwrap().values_mut().find(|v| v.get("song").is_some()).unwrap();
    fields["song"] = serde_json::to_string(&song).unwrap().into();
    h.restore(state.to_string().as_bytes());
    std::thread::sleep(Duration::from_millis(300)); // now it's repairing half an hour of music
    let from = Instant::now();
    drop(h);
    assert!(from.elapsed() < Duration::from_secs(2), "took {:?}", from.elapsed());
}

#[test]
fn the_window_can_be_resized() {
    let h = Daw::new();
    unsafe {
        let view = ComPtr::from_raw(h.edit.createView(ViewType::kEditor)).unwrap();
        assert_eq!(view.canResize(), kResultOk);
        let mut r: ViewRect = std::mem::zeroed();
        assert_eq!(view.getSize(&mut r), kResultOk);
        assert_eq!((r.right - r.left, r.bottom - r.top), (760, 540));
    }
}

#[test]
fn writes_a_bass_to_go_with_a_track() {
    use midigen_plugin::{accompany::Recipe, edit::Edit, song::{Part, Song}};
    let h = Daw::new();
    // The piano has been heard already, and the user has just asked for a bass
    let mut piano = Part { inst: "piano".into(), ..Part::new(1) };
    for (b, chord) in [[48, 60, 64, 67], [45, 60, 64, 69], [41, 60, 65, 69], [43, 59, 62, 67]].iter().enumerate() {
        piano.notes.extend((0..4).flat_map(|k| chord.map(|p| [(b as i32 * 4 + k) * 960, 900, p, 75])));
    }
    let mut song = Song { parts: vec![piano], heard: vec![(0, 15360)], template: 1, ..Default::default() };
    song.put(Part { inst: "bass".into(), edit: Some(Edit { on: true, ..Default::default() }), recipe: Some(Recipe::new("bass")), ..Part::new(2) }, BPM);
    let mut state: serde_json::Value = serde_json::from_slice(&h.state()).unwrap();
    let fields = state.as_object_mut().unwrap().values_mut().find(|v| v.get("song").is_some()).unwrap();
    fields["song"] = serde_json::to_string(&song).unwrap().into();
    h.restore(state.to_string().as_bytes());
    h.on();
    let until = Instant::now() + Duration::from_secs(20);
    let mut got = loop {
        std::thread::sleep(Duration::from_millis(400));
        h.play(&vec![], 0.0, 0.1, false);
        let got = h.play(&vec![], 0.0, 16.0, true);
        if got.iter().any(|e| e.1 == 1 && matches!(e.2, Midi::On(..))) {
            break got;
        }
        assert!(Instant::now() < until, "never written");
    };
    got.extend(h.play(&vec![], 0.0, 0.1, false));
    check_nothing_hangs(&got);
    for (b, root) in [0, 9, 5, 7].iter().enumerate() {
        let first = got.iter().find_map(|e| if let (1, Midi::On(p, _)) = (e.1, e.2) { ((e.0 - b as f64 * 4.0).abs() < 0.2).then_some(p) } else { None });
        assert_eq!(first.map(|p| p % 12), Some(*root), "bar {}", b + 1);
    }
}

/// Studio One's side of a channel: a component handler that also answers questions about it
#[repr(C)]
struct Channel {
    table: *const [usize; 7],
    answers: *const [usize; 6],
    name: &'static str,
    main: bool,
    selected: bool,
    volume: f64,
    asked: AtomicU32,
}
mod channel {
    use super::*;
    /// The object, from either of its two faces
    unsafe fn me<'a>(p: *mut c_void) -> &'a Channel {
        unsafe {
            let first = &*(p as *const Channel);
            if first.table == &raw const TABLE.0 { first } else { &*((p as *const usize).sub(1) as *const Channel) }
        }
    }
    unsafe extern "system" fn query(p: *mut c_void, id: *const [u8; 16], out: *mut *mut c_void) -> i32 {
        unsafe {
            let c = me(p);
            let provider = [midigen_plugin::desk::PROVIDER, midigen_plugin::desk::PROVIDER2].contains(&*id);
            *out = if provider { &raw const c.answers as *mut c_void } else { c as *const _ as *mut c_void };
        }
        0
    }
    unsafe extern "system" fn count(_: *mut c_void) -> u32 {
        1
    }
    unsafe extern "system" fn yes(_: *mut c_void) -> i32 {
        0
    }
    unsafe extern "system" fn number(p: *mut c_void, v: *mut i32, what: *const std::ffi::c_char) -> i32 {
        let c = unsafe { me(p) };
        c.asked.fetch_add(1, Ordering::Relaxed);
        let got = match unsafe { std::ffi::CStr::from_ptr(what) }.to_str().unwrap() {
            "main" => c.main as i32,
            "selected" => c.selected as i32,
            "type" => if c.main { 5 } else { 0 },
            "mute" => 0,
            _ => return 1,
        };
        unsafe { *v = got };
        0
    }
    unsafe extern "system" fn text(p: *mut c_void, v: *mut u16, _: i32, what: *const std::ffi::c_char) -> i32 {
        if unsafe { std::ffi::CStr::from_ptr(what) } != c"name" {
            return 1;
        }
        for (i, x) in unsafe { me(p) }.name.encode_utf16().chain([0]).enumerate() {
            unsafe { *v.add(i) = x };
        }
        0
    }
    unsafe extern "system" fn real(p: *mut c_void, v: *mut f64, what: *const std::ffi::c_char) -> i32 {
        unsafe { *v = if std::ffi::CStr::from_ptr(what) == c"volume" { me(p).volume } else { 0.5 } };
        0
    }
    pub struct Tables(pub [usize; 7], pub [usize; 6]);
    pub static TABLE: std::sync::LazyLock<Tables> = std::sync::LazyLock::new(|| {
        let base = [query as *const () as usize, count as *const () as usize, count as *const () as usize];
        let yes = yes as *const () as usize;
        Tables([base[0], base[1], base[2], yes, yes, yes, yes], [base[0], base[1], base[2], number as *const () as usize, text as *const () as usize, real as *const () as usize])
    });
}

/// Puts a Midigen Mix on a channel
fn listen(name: &'static str, main: bool, selected: bool, volume: f64) -> (Daw, &'static Channel) {
    let c: &'static Channel = Box::leak(Box::new(Channel { table: &raw const channel::TABLE.0, answers: &raw const channel::TABLE.1, name, main, selected, volume, asked: AtomicU32::new(0) }));
    let d = Daw::open(1);
    assert_eq!(unsafe { d.edit.setComponentHandler(c as *const _ as *mut IComponentHandler) }, kResultOk);
    unsafe {
        let mut setup = ProcessSetup { processMode: 0, symbolicSampleSize: 0, maxSamplesPerBlock: BLOCK as i32, sampleRate: RATE };
        assert_eq!(d.audio.setupProcessing(&mut setup), kResultOk);
        for way in [BusDirections_::kInput, BusDirections_::kOutput] {
            d.part.activateBus(MediaTypes_::kAudio as i32, way as i32, 0, 1);
        }
        assert_eq!(d.part.setActive(1), kResultOk);
        d.audio.setProcessing(1);
    }
    (d, c)
}

impl Daw {
    /// Sends sound through from the start of the song, and checks it comes out untouched
    fn sound(&self, seconds: f64, wave: impl Fn(f64) -> f64) {
        for b in 0..(seconds * RATE) as usize / BLOCK {
            let mut one: Vec<f32> = (0..BLOCK).map(|i| wave((b * BLOCK + i) as f64 / RATE) as f32).collect();
            let (mut two, mut left, mut right) = (one.clone(), vec![9.0f32; BLOCK], vec![9.0f32; BLOCK]);
            unsafe {
                let (mut from, mut to) = ([one.as_mut_ptr(), two.as_mut_ptr()], [left.as_mut_ptr(), right.as_mut_ptr()]);
                let bus = |sides: *mut *mut f32| AudioBusBuffers { numChannels: 2, silenceFlags: 0, __field0: AudioBusBuffers__type0 { channelBuffers32: sides } };
                let (mut i, mut o) = (bus(from.as_mut_ptr()), bus(to.as_mut_ptr()));
                let mut time: ProcessContext = std::mem::zeroed();
                use ProcessContext_::StatesAndFlags_ as F;
                time.state = (F::kPlaying | F::kTempoValid | F::kProjectTimeMusicValid) as u32;
                (time.sampleRate, time.projectTimeSamples) = (RATE, (b * BLOCK) as i64);
                (time.tempo, time.projectTimeMusic) = (BPM, (b * BLOCK) as f64 / RATE * BPM / 60.0);
                let mut data: ProcessData = std::mem::zeroed();
                (data.numSamples, data.numInputs, data.numOutputs, data.inputs, data.outputs, data.processContext) = (BLOCK as i32, 1, 1, &mut i, &mut o, &mut time);
                assert_eq!(self.audio.process(&mut data), kResultOk);
            }
            assert!(left == one && right == two, "the sound is left alone");
            if b % 90 == 0 {
                std::thread::sleep(Duration::from_millis(150)); // a real song goes by slower than this
            }
        }
    }
}

#[test]
fn midigen_mix_passes_sound_through_and_asks_about_its_channel() {
    let (d, c) = listen("Lead Vocal", false, true, 1.0);
    assert!(c.asked.load(Ordering::Relaxed) >= 5, "it asks Studio One as soon as they meet");
    d.sound(2.0, |t| (t * 2000.0).sin() * 0.3);
    // What the user said is kept in the song
    let saved = String::from_utf8_lossy(&d.state()).into_owned();
    assert!(saved.contains("notes") && saved.contains("done"), "{saved}");
    let (other, _) = listen("Lead Vocal", false, true, 1.0);
    other.restore(&d.state());
    assert_eq!(other.state(), d.state());
}

/// A DAW's window on Windows: it takes the size the plug-in gives, and a new one only when asked
#[cfg(windows)]
mod desktop {
    use super::*;
    pub type Handle = *mut c_void;
    #[repr(C)]
    pub struct Message(pub Handle, pub u32, usize, isize, u32, [i32; 2], u32);
    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn SetProcessDPIAware() -> i32;
        pub fn GetDpiForSystem() -> u32;
        fn CreateWindowExW(ex: u32, class: *const u16, title: *const u16, style: u32, x: i32, y: i32, w: i32, h: i32, parent: Handle, menu: Handle, module: Handle, with: Handle) -> Handle;
        fn SetWindowPos(w: Handle, after: Handle, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
        fn GetClientRect(w: Handle, r: *mut [i32; 4]) -> i32;
        pub fn GetWindow(w: Handle, which: u32) -> Handle;
        fn PeekMessageW(m: *mut Message, w: Handle, from: u32, to: u32, remove: u32) -> i32;
        fn TranslateMessage(m: *const Message) -> i32;
        fn DispatchMessageW(m: *const Message) -> isize;
        fn PostMessageW(w: Handle, what: u32, keys: usize, at: isize) -> i32;
        pub fn DestroyWindow(w: Handle) -> i32;
    }

    pub fn open(w: i32, h: i32) -> Handle {
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let none = std::ptr::null_mut();
        // A plain visible popup that doesn't draw over what's inside it
        unsafe { CreateWindowExW(0, class.as_ptr(), class.as_ptr(), 0x9200_0000, 0, 0, w, h, none, none, none, none) }
    }
    pub fn size(w: Handle) -> (i32, i32) {
        let mut r = [0; 4];
        unsafe { GetClientRect(w, &mut r) };
        (r[2], r[3])
    }
    /// Runs the window for a while. Returns how often `child` drew, and how much of the time was spent on messages.
    pub fn run(child: Handle, seconds: f64) -> (u32, f64) {
        let (from, mut busy, mut drawn) = (Instant::now(), Duration::ZERO, 0);
        while from.elapsed().as_secs_f64() < seconds {
            let mut m: Message = unsafe { std::mem::zeroed() };
            if unsafe { PeekMessageW(&mut m, std::ptr::null_mut(), 0, 0, 1) } == 0 {
                std::thread::sleep(Duration::from_millis(1));
                continue;
            }
            let start = Instant::now();
            unsafe {
                TranslateMessage(&m);
                DispatchMessageW(&m);
            }
            busy += start.elapsed();
            drawn += (m.0 == child && m.1 == 0x000f) as u32;
        }
        (drawn, busy.as_secs_f64() / seconds)
    }

    /// Clicks a place in the window, given as if the display weren't scaled
    pub fn click(child: Handle, x: u32, y: u32) {
        let at = unsafe { (x * GetDpiForSystem() / 96) | ((y * GetDpiForSystem() / 96) << 16) } as isize;
        for (what, keys) in [(0x200, 0), (0x201, 1), (0x202, 0)] {
            unsafe { PostMessageW(child, what, keys, at) };
            run(child, 0.3);
        }
    }

    pub struct Frame(pub Handle);
    impl Class for Frame {
        type Interfaces = (IPlugFrame,);
    }
    impl IPlugFrameTrait for Frame {
        unsafe fn resizeView(&self, view: *mut IPlugView, r: *mut ViewRect) -> tresult {
            unsafe {
                SetWindowPos(self.0, std::ptr::null_mut(), 0, 0, (*r).right - (*r).left, (*r).bottom - (*r).top, 0x16);
                vst3::ComRef::from_raw(view).unwrap().onSize(r)
            }
        }
    }
}

/// Needs a real graphics driver, which build machines don't have. Set the display to 125% or so first.
#[cfg(windows)]
#[test]
#[ignore = "opens a window"]
fn fits_its_window_and_leaves_the_host_time() {
    use desktop::*;
    let h = Daw::new();
    unsafe {
        SetProcessDPIAware();
        for time in 0..2 {
            let view = ComPtr::from_raw(h.edit.createView(ViewType::kEditor)).unwrap();
            let mut r: ViewRect = std::mem::zeroed();
            view.getSize(&mut r);
            let window = open(r.right, r.bottom);
            let frame = ComWrapper::new(Frame(window)).to_com_ptr::<IPlugFrame>().unwrap();
            view.setFrame(frame.as_ptr());
            assert_eq!(view.attached(window, kPlatformTypeHWND), kResultOk);
            let child = GetWindow(window, 5);
            run(child, 3.0);
            let (outer, inner) = (size(window), size(child));
            let (drawn, busy) = run(child, 3.0);
            println!("opening {time}: scale {}%, first told {}x{}, host {outer:?}, plug-in {inner:?}, {:.0} frames/s, {:.0}% busy", GetDpiForSystem() * 100 / 96, r.right, r.bottom, drawn as f64 / 3.0, busy * 100.0);
            // The same with the chords box on the Create page in use, where a cursor could blink
            click(child, 200, 200);
            click(child, 300, 330);
            run(child, 1.0);
            let (typing, _) = run(child, 3.0);
            println!("with a text box in use, {:.0} frames/s", typing as f64 / 3.0);
            let from = Instant::now();
            view.setFrame(std::ptr::null_mut());
            view.removed();
            let closed = from.elapsed();
            DestroyWindow(window);
            println!("closed in {closed:?}, then the host's own window in {:?}", from.elapsed() - closed);
            if std::env::var("LOOK").is_err() {
                assert_eq!(outer, inner, "the host cuts the window off");
                assert!(drawn < 45, "drew {drawn} times in 3 seconds");
                assert!(typing < 45, "drew {typing} times in 3 seconds with a text box in use");
            }
        }
    }
}

/// A DAW's window on Linux: it resizes when asked, and lends the plug-in its main thread
#[cfg(target_os = "linux")]
struct Frame {
    x: x11rb::rust_connection::RustConnection,
    window: u32,
    handlers: RefCell<Vec<(ComPtr<Linux::IEventHandler>, i32)>>,
}
#[cfg(target_os = "linux")]
impl Class for Frame {
    type Interfaces = (IPlugFrame, Linux::IRunLoop);
}
#[cfg(target_os = "linux")]
impl IPlugFrameTrait for Frame {
    unsafe fn resizeView(&self, view: *mut IPlugView, r: *mut ViewRect) -> tresult {
        use x11rb::{connection::Connection, protocol::xproto::*};
        unsafe {
            let size = ConfigureWindowAux::new().width(((*r).right - (*r).left) as u32).height(((*r).bottom - (*r).top) as u32);
            self.x.configure_window(self.window, &size).unwrap();
            self.x.flush().unwrap();
            vst3::ComRef::from_raw(view).unwrap().onSize(r)
        }
    }
}
#[cfg(target_os = "linux")]
impl Linux::IRunLoopTrait for Frame {
    unsafe fn registerEventHandler(&self, h: *mut Linux::IEventHandler, fd: i32) -> tresult {
        self.handlers.borrow_mut().push((unsafe { vst3::ComRef::from_raw(h) }.unwrap().to_com_ptr(), fd));
        kResultOk
    }
    unsafe fn unregisterEventHandler(&self, h: *mut Linux::IEventHandler) -> tresult {
        self.handlers.borrow_mut().retain(|x| x.0.as_ptr() != h);
        kResultOk
    }
    unsafe fn registerTimer(&self, _: *mut Linux::ITimerHandler, _: u64) -> tresult {
        kResultFalse
    }
    unsafe fn unregisterTimer(&self, _: *mut Linux::ITimerHandler) -> tresult {
        kResultFalse
    }
}
#[cfg(target_os = "linux")]
impl Frame {
    fn open(view: &ComPtr<IPlugView>) -> ComWrapper<Self> {
        use x11rb::{connection::Connection, protocol::xproto::*, wrapper::ConnectionExt as _};
        let (x, n) = x11rb::connect(None).unwrap();
        let window = x.generate_id().unwrap();
        let mut r: ViewRect = unsafe { std::mem::zeroed() };
        unsafe { view.getSize(&mut r) };
        x.create_window(0, window, x.setup().roots[n].root, 0, 0, r.right as u16, r.bottom as u16, 0, WindowClass::INPUT_OUTPUT, 0, &CreateWindowAux::new()).unwrap();
        x.map_window(window).unwrap();
        x.sync().unwrap();
        let frame = ComWrapper::new(Self { x, window, handlers: RefCell::default() });
        unsafe {
            view.setFrame(frame.to_com_ptr::<IPlugFrame>().unwrap().as_ptr());
            assert_eq!(view.attached(window as usize as *mut c_void, kPlatformTypeX11EmbedWindowID), kResultOk);
        }
        frame
    }
    /// Sleeps, answering the plug-in meanwhile
    fn rest(&self, ms: u64) {
        use Linux::IEventHandlerTrait;
        let until = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < until {
            // The plug-in only looks whether there's anything to read, so it can be asked at any time
            for (h, fd) in self.handlers.borrow().clone() {
                unsafe { h.onFDIsSet(fd) };
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "opens a window"]
fn mix_window() {
    // A little band, with a few things wrong in it
    let noise = |t: f64| ((t * 91234.5).sin() * 43758.5453).fract();
    let hit = move |t: f64, every: f64, fall: f64| (-(t % every) * fall).exp();
    let vocal = move |t: f64| (0..12).map(|k| (t * 1382.0 * (k + 1) as f64).sin() / (k + 1) as f64).sum::<f64>() * 0.05 * if t % 8.0 < 4.0 { 1.0 } else { 0.2 } + noise(t) * 0.01;
    let guitar = move |t: f64| (0..10).map(|k| (t * 1240.0 * (k + 1) as f64).sin() / (k + 1) as f64).sum::<f64>() * 0.12 + (t * 1900.0).sin() * 0.12;
    let bass = move |t: f64| (t * 345.0).sin() * 0.45 + (t * 690.0).sin() * 0.1;
    let kick = move |t: f64| (t * 360.0).sin() * hit(t, 0.5, 14.0) * 0.9;
    let tracks: Vec<_> = [("Lead Vocal", true), ("Rhythm Gtr", true), ("Bass", false), ("Kick", false)].into_iter().map(|(n, s)| listen(n, false, s, 1.0).0).collect();
    let main = listen("Main", true, false, 1.0).0;
    let view = unsafe { ComPtr::from_raw(main.edit.createView(ViewType::kEditor)) }.unwrap();
    let frame = Frame::open(&view);
    let dir = std::env::var("SHOTS").unwrap_or(".".into());
    let shoot = |name: &str| {
        frame.rest(2500);
        assert!(std::process::Command::new("import").args(["-window", "root", &format!("{dir}/{name}.png")]).status().unwrap().success());
    };
    let click = |x: i32, y: i32| {
        std::process::Command::new("xdotool").args(["mousemove", &x.to_string(), &y.to_string(), "sleep", "0.2", "click", "1"]).status().unwrap();
    };
    unsafe {
        shoot("m1-menu");
        click(280, 240);
        shoot("m2-mix-empty");
        tracks[0].sound(24.0, vocal);
        tracks[1].sound(24.0, guitar);
        tracks[2].sound(24.0, bass);
        tracks[3].sound(24.0, kick);
        main.sound(24.0, move |t| (vocal(t) + guitar(t) + bass(t) + kick(t)) * 0.8);
        shoot("m3-mix");
        click(45, 30);
        frame.rest(500);
        click(490, 240);
        shoot("m4-master");
        click(32, 145);
        shoot("m5-master-ticked");
        view.removed();
    }
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "opens a window"]
fn vocal_window() {
    // A singer over the first sketch: eight bars at 100 BPM, with a clash or two
    let tune = [(0.0, 2.0, 65), (2.0, 1.5, 69), (4.0, 3.0, 72), (8.0, 1.0, 64), (9.0, 2.5, 65), (12.0, 3.5, 68), (16.0, 3.0, 69), (20.0, 3.0, 71), (24.0, 3.5, 67)];
    let sing = move |t: f64| {
        let beat = t * BPM / 60.0;
        let Some((from, long, key)) = tune.iter().find(|n| (n.0..n.0 + n.1).contains(&beat)) else { return 0.0 };
        let hz = 440.0 * 2f64.powf((*key as f64 - 69.0) / 12.0);
        let edge = ((beat - from).min(from + long - beat) * 20.0).min(1.0);
        // The pitch wavers, by its phase
        (1..16).map(|k| ((t * hz + 0.3 * (t * 34.0).sin()) * k as f64 * std::f64::consts::TAU).sin() / k as f64).sum::<f64>() * 0.15 * edge
    };
    let h = Daw::new();
    h.on();
    let vocal = listen("Lead Vocal", false, true, 1.0).0;
    let view = unsafe { ComPtr::from_raw(h.edit.createView(ViewType::kEditor)) }.unwrap();
    let frame = Frame::open(&view);
    let dir = std::env::var("SHOTS").unwrap_or(".".into());
    let shoot = |name: &str| {
        frame.rest(1500);
        assert!(std::process::Command::new("import").args(["-window", "root", &format!("{dir}/{name}.png")]).status().unwrap().success());
    };
    vocal.sound(18.0, sing);
    h.play(&vec![], 0.0, 0.1, false);
    // Where to click, as "x,y" and "x,y>x,y" for a drag
    for (i, at) in std::env::var("CLICKS").unwrap_or("280,170".into()).split_whitespace().enumerate() {
        let point = |p: &str| p.split_once(',').map(|(a, b)| (a.parse::<i32>().unwrap(), b.parse::<i32>().unwrap())).unwrap();
        let (a, b) = at.split_once('>').map_or_else(|| (point(at), None), |(a, b)| (point(a), Some(point(b))));
        let mut args = vec!["mousemove".to_string(), a.0.to_string(), a.1.to_string(), "sleep".into(), "0.2".into(), "mousedown".into(), "1".into(), "sleep".into(), "0.15".into()];
        if let Some(b) = b {
            for k in 1..=12 {
                args.extend(["mousemove".into(), (a.0 + (b.0 - a.0) * k / 12).to_string(), (a.1 + (b.1 - a.1) * k / 12).to_string(), "sleep".into(), "0.05".into()]);
            }
        }
        args.extend(["mouseup".into(), "1".into()]);
        std::process::Command::new("xdotool").args(&args).status().unwrap();
        shoot(&format!("v{i}"));
    }
    unsafe { view.removed() };
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "opens a window"]
fn window() {
    let h = Daw::new();
    h.on();
    let view = unsafe { ComPtr::from_raw(h.edit.createView(ViewType::kEditor)) }.unwrap();
    let frame = Frame::open(&view);
    let shoot = |name: &str| {
        frame.rest(1200);
        assert!(std::process::Command::new("import").args(["-window", "root", name]).status().unwrap().success());
    };
    let dir = std::env::var("SHOTS").unwrap_or(".".into());
    unsafe {
        shoot(&format!("{dir}/w1.png"));
        h.play(&song(), 0.0, 16.5, true);
        h.wait(3);
        shoot(&format!("{dir}/w2.png"));
        let click = |x: i32, y: i32| {
            std::process::Command::new("xdotool").args(["mousemove", &x.to_string(), &y.to_string(), "sleep", "0.2", "click", "1"]).status().unwrap();
        };
        for (i, at) in std::env::var("CLICKS").unwrap_or_default().split_whitespace().enumerate() {
            // "x,y" clicks, "x,y>x,y" drags, "=G/F#" types
            if let Some(keys) = at.strip_prefix('=') {
                std::process::Command::new("xdotool").args(["type", "--delay", "250", keys]).status().unwrap();
                shoot(&format!("{dir}/w{}.png", i + 3));
                continue;
            }
            let point = |p: &str| { let (a, b) = p.split_once(',').unwrap(); (a.parse::<i32>().unwrap(), b.parse::<i32>().unwrap()) };
            if let Some((a, b)) = at.split_once('>') {
                let ((x, y), (u, v)) = (point(a), point(b));
                let mut args = vec!["mousemove".to_string(), x.to_string(), y.to_string(), "sleep".into(), "0.2".into(), "mousedown".into(), "1".into()];
                for k in 1..=12 {
                    args.extend(["mousemove".into(), (x + (u - x) * k / 12).to_string(), (y + (v - y) * k / 12).to_string(), "sleep".into(), "0.05".into()]);
                }
                args.extend(["mouseup".into(), "1".into()]);
                std::process::Command::new("xdotool").args(&args).status().unwrap();
            } else {
                let (x, y) = point(at);
                click(x, y);
            }
            std::thread::sleep(Duration::from_millis(200));
            println!("{at}: {:?}", h.play(&vec![], 0.0, 1.0, false));
            shoot(&format!("{dir}/w{}.png", i + 3));
        }
        view.removed();
    }
    let _ = <IPlugView as vst3::Interface>::IID;
}
