//! Loads the built plug-in the way a DAW does, plays a song through it, and reads what comes out.
//! Run `cargo build` first. `cargo test --test host -- --ignored window` opens its window under X11, to look at.
#![allow(non_snake_case, non_upper_case_globals)]
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use vst3::Steinberg::Vst::*;
use vst3::Steinberg::*;
use vst3::{Class, ComPtr, ComWrapper, Interface};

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
    fn new() -> Self {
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
            assert_eq!(factory.countClasses(), 1);
            let mut info: PClassInfo = std::mem::zeroed();
            assert_eq!(factory.getClassInfo(0, &mut info), kResultOk);
            let mut made = std::ptr::null_mut();
            assert_eq!(factory.createInstance(info.cid.as_ptr(), IComponent_iid.as_ptr(), &mut made), kResultOk);
            let part = ComPtr::from_raw(made as *mut IComponent).unwrap();
            assert_eq!(part.initialize(std::ptr::null_mut()), kResultOk);
            let audio: ComPtr<IAudioProcessor> = part.cast().unwrap();
            let edit: ComPtr<IEditController> = part.cast().expect("one object is both halves");
            assert_eq!(part.getBusCount(MediaTypes_::kEvent as i32, BusDirections_::kInput as i32), 1);
            assert_eq!(part.getBusCount(MediaTypes_::kEvent as i32, BusDirections_::kOutput as i32), 1);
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

#[cfg(target_os = "linux")]
#[test]
#[ignore = "opens a window"]
fn window() {
    use x11rb::{connection::Connection, protocol::xproto::*, wrapper::ConnectionExt as _};
    let h = Daw::new();
    h.on();
    let (x, n) = x11rb::connect(None).unwrap();
    let screen = &x.setup().roots[n];
    let id = x.generate_id().unwrap();
    x.create_window(0, id, screen.root, 0, 0, 760, 540, 0, WindowClass::INPUT_OUTPUT, 0, &CreateWindowAux::new()).unwrap();
    x.map_window(id).unwrap();
    x.sync().unwrap();
    let shoot = |name: &str| {
        std::thread::sleep(Duration::from_millis(1200));
        assert!(std::process::Command::new("import").args(["-window", "root", name]).status().unwrap().success());
    };
    let dir = std::env::var("SHOTS").unwrap_or(".".into());
    unsafe {
        let view = ComPtr::from_raw(h.edit.createView(ViewType::kEditor)).unwrap();
        let mut r: ViewRect = std::mem::zeroed();
        view.getSize(&mut r);
        println!("size {} x {}", r.right - r.left, r.bottom - r.top);
        assert_eq!(view.attached(id as usize as *mut c_void, kPlatformTypeX11EmbedWindowID), kResultOk);
        shoot(&format!("{dir}/w1.png"));
        h.play(&song(), 0.0, 16.5, true);
        h.wait(3);
        shoot(&format!("{dir}/w2.png"));
        let click = |x: i32, y: i32| {
            std::process::Command::new("xdotool").args(["mousemove", &x.to_string(), &y.to_string(), "sleep", "0.2", "click", "1"]).status().unwrap();
        };
        for (i, at) in std::env::var("CLICKS").unwrap_or_default().split_whitespace().enumerate() {
            let (a, b) = at.split_once(',').unwrap();
            click(a.parse().unwrap(), b.parse().unwrap());
            std::thread::sleep(Duration::from_millis(200));
            h.play(&vec![], 0.0, 0.1, false);
            shoot(&format!("{dir}/w{}.png", i + 3));
        }
        view.removed();
    }
    let _ = <IPlugView as Interface>::IID;
}
