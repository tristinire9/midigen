//! Every Midigen Mix in the song, side by side. The host loads them all into one process, so
//! any Midigen window can see them. Studio One also tells each one about the channel it's on:
//! name, fader, pan, and whether it's selected, through PreSonus's public plug-in extensions.
//! https://github.com/fenderdigital/presonus-plugin-extensions
use crate::meter::Take;
use crate::sing::Sung;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::ffi::{CStr, c_char, c_void};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::thread::ThreadId;

/// Whether a program's path is Studio One's. It became Fender Studio Pro in 2026.
pub fn is_studio_one(path: &str) -> bool {
    let path = path.to_lowercase();
    ["studio one", "fender studio", "studio pro"].iter().any(|n| path.contains(n)) && !path.contains("visual studio")
}

/// Whether this is Studio One. Mix and Master stay hidden anywhere else.
pub fn here() -> bool {
    static HERE: OnceLock<bool> = OnceLock::new();
    *HERE.get_or_init(|| {
        let host = std::env::var("MIDIGEN_HOST").ok(); // for tests
        is_studio_one(&host.unwrap_or_else(|| std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()))
    })
}

/// What the user has said about a channel. Saved in the song.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Notes {
    /// Empty until the user corrects the guess
    pub role: String,
    /// The user said this is the main output
    pub main: bool,
    pub goal: String,
    /// Master steps that are ticked
    pub done: Vec<String>,
}

/// What Studio One says about a channel. None where it didn't.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Info {
    pub name: String,
    channel: String,
    document: String,
    active: String,
    pub kind: Option<i32>,
    pub main: bool,
    pub index: Option<i32>,
    pub selected: Option<bool>,
    /// dB
    pub fader: Option<f64>,
    /// 0 is left, 1 is right
    pub pan: Option<f64>,
    pub muted: bool,
}

type Id = [u8; 16];
/// The start of every COM object: queryInterface, addRef, release
#[repr(C)]
struct Unknown {
    query: unsafe extern "system" fn(*mut c_void, *const Id, *mut *mut c_void) -> i32,
    add: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}
/// IContextInfoProvider
#[repr(C)]
struct Provider {
    base: Unknown,
    number: unsafe extern "system" fn(*mut c_void, *mut i32, *const c_char) -> i32,
    text: unsafe extern "system" fn(*mut c_void, *mut u16, i32, *const c_char) -> i32,
}
/// IContextInfoProvider2, as far as it's used here
#[repr(C)]
struct Provider2 {
    base: Provider,
    real: unsafe extern "system" fn(*mut c_void, *mut f64, *const c_char) -> i32,
}

const fn id(a: u32, b: u32, c: u32, d: u32) -> Id {
    let (a, c, d) = (if cfg!(windows) { a.to_le_bytes() } else { a.to_be_bytes() }, c.to_be_bytes(), d.to_be_bytes());
    let b = if cfg!(windows) { b.rotate_left(16).to_le_bytes() } else { b.to_be_bytes() };
    [a[0], a[1], a[2], a[3], b[0], b[1], b[2], b[3], c[0], c[1], c[2], c[3], d[0], d[1], d[2], d[3]]
}
pub const PROVIDER: Id = id(0x483e61ea, 0x17994494, 0x8199a35a, 0xebb35e3c);
pub const PROVIDER2: Id = id(0x61e45968, 0x3d364f39, 0xb15e1733, 0x4944172b);

/// A counted reference to a COM object of the host's
struct Held(*mut c_void);
impl Held {
    unsafe fn ask(object: *mut c_void, what: &Id) -> Option<Self> {
        let mut found = std::ptr::null_mut();
        let ok = unsafe { ((**(object as *mut *const Unknown)).query)(object, what, &mut found) } == 0;
        // Not then_some, which would make one to throw away, and release nothing at all
        if ok && !found.is_null() { Some(Self(found)) } else { None }
    }
}
impl Drop for Held {
    fn drop(&mut self) {
        unsafe { ((**(self.0 as *mut *const Unknown)).release)(self.0) };
    }
}

struct Link {
    one: Held,
    two: Option<Held>,
    /// The host wants its questions on the thread it introduced itself on
    thread: ThreadId,
}
// Only ever used on `thread`; the lock around it just carries it there
unsafe impl Send for Link {}

impl Link {
    fn number(&self, what: &CStr) -> Option<i32> {
        let mut v = 0;
        let p = self.one.0;
        (unsafe { ((**(p as *mut *const Provider)).number)(p, &mut v, what.as_ptr()) } == 0).then_some(v)
    }
    fn text(&self, what: &CStr) -> Option<String> {
        let mut v = [0u16; 256];
        let p = self.one.0;
        let ok = unsafe { ((**(p as *mut *const Provider)).text)(p, v.as_mut_ptr(), 255, what.as_ptr()) } == 0;
        ok.then(|| String::from_utf16_lossy(&v[..v.iter().position(|c| *c == 0).unwrap_or(0)]))
    }
    fn real(&self, what: &CStr) -> Option<f64> {
        let mut v = f64::NAN;
        let p = self.two.as_ref()?.0;
        (unsafe { ((**(p as *mut *const Provider2)).real)(p, &mut v, what.as_ptr()) } == 0 && v.is_finite()).then_some(v)
    }
    fn read(&self) -> Info {
        let flag = |what| self.number(what).map(|v| v != 0);
        Info {
            name: self.text(c"name").unwrap_or_default(),
            channel: self.text(c"id").unwrap_or_default(),
            document: self.text(c"documentID").unwrap_or_default(),
            active: self.text(c"activeDocumentID").unwrap_or_default(),
            kind: self.number(c"type"),
            main: flag(c"main") == Some(true),
            index: self.number(c"index"),
            selected: flag(c"selected"),
            fader: self.real(c"volume").map(|v| if v > 1e-6 { 20.0 * v.log10() } else { -120.0 }),
            pan: self.real(c"pan"),
            muted: flag(c"mute") == Some(true),
        }
    }
}

/// One channel with Midigen Mix on it
pub struct Strip {
    pub id: u64,
    pub take: Mutex<Take>,
    /// Its pitch, if it's a voice
    pub sung: Mutex<Sung>,
    /// Goes up with everything heard
    pub rev: AtomicU64,
    pub info: Mutex<Info>,
    pub notes: Arc<Mutex<Notes>>,
    link: Mutex<Option<Link>>,
}

static STRIPS: Mutex<Vec<Weak<Strip>>> = Mutex::new(vec![]);
thread_local! {
    /// The strip of the plug-in made last on this thread, for the entry point to pick up
    static NEWEST: RefCell<Option<Weak<Strip>>> = const { RefCell::new(None) };
}

pub fn newest() -> Option<Weak<Strip>> {
    NEWEST.with(|n| n.borrow_mut().take())
}

impl Strip {
    pub fn new() -> Arc<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let strip = Arc::new(Self {
            id: NEXT.fetch_add(1, Ordering::Relaxed), take: Mutex::default(), sung: Mutex::default(), rev: AtomicU64::new(0), info: Mutex::default(), notes: Arc::default(), link: Mutex::new(None),
        });
        STRIPS.lock().unwrap().push(Arc::downgrade(&strip));
        NEWEST.with(|n| *n.borrow_mut() = Some(Arc::downgrade(&strip)));
        strip
    }

    /// Takes the strip off the desk. The host may unload the plug-in next.
    pub fn close(&self) {
        STRIPS.lock().unwrap().retain(|s| s.upgrade().is_some_and(|s| s.id != self.id));
        *self.link.lock().unwrap() = None;
    }

    /// Meets the host. `handler` is its component handler, or null when it's leaving.
    ///
    /// # Safety
    /// `handler` must be null or a live COM object.
    pub unsafe fn meet(&self, handler: *mut c_void) {
        let link = (!handler.is_null()).then(|| unsafe {
            Some(Link { one: Held::ask(handler, &PROVIDER)?, two: Held::ask(handler, &PROVIDER2), thread: std::thread::current().id() })
        }).flatten();
        *self.link.lock().unwrap() = link;
        self.refresh();
    }

    /// Asks the host about the channel again
    pub fn refresh(&self) {
        if let Some(link) = self.link.lock().unwrap().as_ref().filter(|l| l.thread == std::thread::current().id()) {
            *self.info.lock().unwrap() = link.read();
        }
    }

    pub fn is_main(&self) -> bool {
        self.notes.lock().unwrap().main || self.info.lock().unwrap().main
    }

    pub fn name(&self) -> String {
        let name = self.info.lock().unwrap().name.clone();
        if name.is_empty() { format!("Track {}", self.id) } else { name }
    }

    pub fn forget(&self) {
        self.take.lock().unwrap().slices.clear();
        self.sung.lock().unwrap().list.clear();
        self.rev.fetch_add(1, Ordering::Relaxed);
    }
}

/// The strips of the song in front, in the order of its channels
pub fn strips() -> Vec<Arc<Strip>> {
    let all: Vec<_> = STRIPS.lock().unwrap().iter().filter_map(Weak::upgrade).collect();
    let mut kept: Vec<(Info, Arc<Strip>)> = vec![];
    for s in all {
        s.refresh();
        let info = s.info.lock().unwrap().clone();
        if !info.document.is_empty() && !info.active.is_empty() && info.document != info.active {
            continue;
        }
        // Two on one channel: listen to the one that's hearing the music
        match kept.iter_mut().find(|k| !info.channel.is_empty() && k.0.channel == info.channel && k.0.document == info.document) {
            Some(k) if k.1.rev.load(Ordering::Relaxed) < s.rev.load(Ordering::Relaxed) => *k = (info, s),
            Some(_) => {}
            None => kept.push((info, s)),
        }
    }
    kept.sort_by_key(|(i, s)| (i.index.unwrap_or(i32::MAX), s.id));
    kept.into_iter().map(|k| k.1).collect()
}

/// A stand-in for Studio One, for tests
#[cfg(test)]
pub mod pretend {
    use super::*;
    use std::sync::atomic::AtomicU32;

    #[repr(C)]
    pub struct Host {
        table: *const Provider2,
        pub held: AtomicU32,
        pub name: &'static str,
        pub main: i32,
        pub selected: i32,
        pub volume: f64,
    }
    unsafe fn me<'a>(p: *mut c_void) -> &'a Host {
        unsafe { &*(p as *const Host) }
    }
    unsafe extern "system" fn query(p: *mut c_void, what: *const Id, out: *mut *mut c_void) -> i32 {
        unsafe {
            if *what != PROVIDER && *what != PROVIDER2 {
                *out = std::ptr::null_mut();
                return -1;
            }
            *out = p;
            add(p);
        }
        0
    }
    unsafe extern "system" fn add(p: *mut c_void) -> u32 {
        unsafe { me(p) }.held.fetch_add(1, Ordering::Relaxed) + 1
    }
    unsafe extern "system" fn release(p: *mut c_void) -> u32 {
        unsafe { me(p) }.held.fetch_sub(1, Ordering::Relaxed) - 1
    }
    unsafe extern "system" fn number(p: *mut c_void, v: *mut i32, what: *const c_char) -> i32 {
        let h = unsafe { me(p) };
        let got = match unsafe { CStr::from_ptr(what) }.to_str().unwrap() {
            "main" => h.main,
            "selected" => h.selected,
            "type" => if h.main == 1 { 5 } else { 0 },
            "mute" => 0,
            _ => return 1,
        };
        unsafe { *v = got };
        0
    }
    unsafe extern "system" fn text(p: *mut c_void, v: *mut u16, most: i32, what: *const c_char) -> i32 {
        if unsafe { CStr::from_ptr(what) } != c"name" {
            return 1;
        }
        for (i, c) in unsafe { me(p) }.name.encode_utf16().chain([0]).take(most as usize).enumerate() {
            unsafe { *v.add(i) = c };
        }
        0
    }
    unsafe extern "system" fn real(p: *mut c_void, v: *mut f64, what: *const c_char) -> i32 {
        let got = match unsafe { CStr::from_ptr(what) }.to_str().unwrap() {
            "volume" => unsafe { me(p) }.volume,
            "pan" => 0.5,
            _ => return 1,
        };
        unsafe { *v = got };
        0
    }
    static TABLE: Provider2 = Provider2 { base: Provider { base: Unknown { query, add, release }, number, text }, real };

    unsafe extern "system" fn refuse(_: *mut c_void, _: *const Id, out: *mut *mut c_void) -> i32 {
        unsafe { *out = std::ptr::null_mut() };
        -1
    }
    static REFUSE: Unknown = Unknown { query: refuse, add, release };
    /// A host with nothing to say about channels, as most are
    pub fn quiet() -> *const c_void {
        &raw const REFUSE as *const c_void
    }

    pub fn host(name: &'static str, main: i32, selected: i32, volume: f64) -> Box<Host> {
        Box::new(Host { table: &TABLE, held: AtomicU32::new(1), name, main, selected, volume })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_studio_one_by_either_name() {
        for yes in [r"C:\Program Files\PreSonus\Studio One 7\Studio One.exe", "/Applications/Studio One 6.app/Contents/MacOS/Studio One", r"C:\Program Files\Fender\Studio Pro 8\Studio Pro.exe", "/Applications/Fender Studio Pro 8.app/Contents/MacOS/Fender Studio Pro"] {
            assert!(is_studio_one(yes), "{yes}");
        }
        for no in ["/Applications/Ableton Live 12.app/Contents/MacOS/Live", r"C:\Program Files\REAPER\reaper.exe", r"C:\Program Files\Microsoft Visual Studio\Professional\devenv.exe", ""] {
            assert!(!is_studio_one(no), "{no}");
        }
    }

    #[test]
    fn learns_about_its_channel_and_lets_the_host_go() {
        let host = pretend::host("Lead Vox ♪", 0, 1, 0.5);
        let p = &*host as *const _ as *mut c_void;
        let strip = Strip::new();
        assert_eq!(newest().unwrap().upgrade().unwrap().id, strip.id);
        unsafe { strip.meet(p) };
        assert_eq!(host.held.load(Ordering::Relaxed), 3);
        let info = strip.info.lock().unwrap().clone();
        assert_eq!((info.name.as_str(), info.selected, info.main, info.kind, info.index), ("Lead Vox ♪", Some(true), false, Some(0), None));
        assert!((info.fader.unwrap() + 6.02).abs() < 0.01);
        assert!(strips().iter().any(|s| s.id == strip.id));
        // From another thread it keeps what it knew
        std::thread::scope(|s| s.spawn(|| strip.refresh()).join().unwrap());
        assert_eq!(strip.name(), "Lead Vox ♪");
        strip.close();
        assert_eq!(host.held.load(Ordering::Relaxed), 1);
        assert!(!strips().iter().any(|s| s.id == strip.id));
    }

    #[test]
    fn manages_without_a_host_that_talks() {
        let strip = Strip::new();
        unsafe { strip.meet(std::ptr::null_mut()) };
        let quiet = pretend::quiet();
        unsafe { strip.meet(&quiet as *const _ as *mut c_void) };
        assert_eq!(strip.name(), format!("Track {}", strip.id));
        assert!(strip.info.lock().unwrap().selected.is_none() && !strip.is_main());
        strip.close();
    }
}
