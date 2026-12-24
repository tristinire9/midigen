//! Midigen Mix: an effect that leaves the sound alone and listens. It goes on tracks and on
//! the main output, and shares what it hears with every Midigen window.
use crate::desk::{self, Notes, Strip};
use crate::meter::Meter;
use crate::sing::Tracker;
use crate::window;
use crossbeam::queue::ArrayQueue;
use nice_plug::prelude::*;
use nice_plug_egui::{EguiEditor, EguiEditorState, RepaintNotifier, create_egui_editor};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

const LONG: usize = 128;
/// A little sound, handed from the audio thread to the one that measures
struct Chunk {
    at: i64,
    /// Its place in beats, and how many go by with each sample. None if the host doesn't say.
    beat: Option<(f64, f64)>,
    long: usize,
    left: [f32; LONG],
    right: [f32; LONG],
}

struct Feed {
    chunks: ArrayQueue<Chunk>,
    rate: AtomicU32,
    mono: AtomicBool,
    quit: AtomicBool,
}

fn measure(feed: &Feed, strip: &Strip) {
    let mut meter = None;
    let mut tracker = None;
    let mut set = (0, false);
    while !feed.quit.load(Ordering::Relaxed) {
        let now = (feed.rate.load(Ordering::Relaxed), feed.mono.load(Ordering::Relaxed));
        if now != set && now.0 > 0 {
            set = now;
            meter = Some(Meter::new(now.0 as f64, now.1));
            tracker = Some(Tracker::new(now.0 as f64));
        }
        if let (Some(m), Some(t)) = (&mut meter, &mut tracker) {
            while let Some(c) = feed.chunks.pop() {
                m.hear(c.at, &c.left[..c.long], &c.right[..c.long], |place, slice| {
                    strip.take.lock().unwrap().keep(place, slice);
                    strip.rev.fetch_add(1, Ordering::Relaxed);
                });
                if let Some(beat) = c.beat {
                    t.hear(c.at, beat, &c.left[..c.long], &c.right[..c.long], |place, p| strip.sung.lock().unwrap().keep(place, p));
                }
            }
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[derive(Params)]
pub struct Settings {
    #[persist = "notes"]
    pub notes: Arc<Mutex<Notes>>,
}

pub struct Ear {
    settings: Arc<Settings>,
    strip: Arc<Strip>,
    feed: Arc<Feed>,
    worker: Option<JoinHandle<()>>,
}

impl Default for Ear {
    fn default() -> Self {
        let strip = Strip::new();
        // Room for three seconds of sound, in case the computer is busy
        let feed = Arc::new(Feed { chunks: ArrayQueue::new(1200), rate: AtomicU32::new(0), mono: AtomicBool::new(false), quit: AtomicBool::new(false) });
        let worker = desk::here().then(|| {
            let (feed, strip) = (feed.clone(), strip.clone());
            std::thread::Builder::new().name("midigen mix".into()).spawn(move || measure(&feed, &strip)).ok()
        }).flatten();
        Self { settings: Arc::new(Settings { notes: strip.notes.clone() }), strip, feed, worker }
    }
}

impl Drop for Ear {
    fn drop(&mut self) {
        self.strip.close();
        self.feed.quit.store(true, Ordering::Relaxed);
        if let Some(w) = self.worker.take() {
            crate::leave::part(w);
        }
    }
}

impl Plugin for Ear {
    const NAME: &'static str = "Midigen Mix";
    const VENDOR: &'static str = "Midigen";
    const URL: &'static str = "";
    const EMAIL: &'static str = "";
    const VERSION: &'static str = env!("CARGO_PKG_VERSION");
    const AUDIO_IO_LAYOUTS: &'static [AudioIOLayout] = &[
        AudioIOLayout { main_input_channels: NonZeroU32::new(2), main_output_channels: NonZeroU32::new(2), ..AudioIOLayout::const_default() },
        AudioIOLayout { main_input_channels: NonZeroU32::new(1), main_output_channels: NonZeroU32::new(1), ..AudioIOLayout::const_default() },
    ];

    type Editor = EguiEditor<window::Window>;
    type SysExMessage = ();
    type BackgroundTask = ();

    fn params(&self) -> Arc<dyn Params> {
        self.settings.clone()
    }

    fn editor(&mut self, _: AsyncExecutor<Self>) -> Option<Self::Editor> {
        let again = RepaintNotifier::new();
        create_egui_editor(
            EguiEditorState::from_size(nice_plug::editor::dpi::LogicalSize::new(window::SIZE.0, window::SIZE.1), 1.0),
            again.clone(),
            window::settings("Midigen Mix"),
            window::Window::new(None, again, Arc::new(Mutex::new(window::SIZE))),
        )
    }

    fn activate(&mut self, layout: &AudioIOLayout, config: &BufferConfig, _: &mut impl ActivateContext<Self>) -> bool {
        self.feed.mono.store(layout.main_input_channels == NonZeroU32::new(1), Ordering::Relaxed);
        self.feed.rate.store(config.sample_rate as u32, Ordering::Relaxed);
        true
    }

    fn process(&mut self, buffer: &mut Buffer, _: &mut AuxiliaryBuffers, context: &mut impl ProcessContext<Self>) -> ProcessStatus {
        let t = context.transport();
        if self.worker.is_some() && t.playing && let Some(at) = t.pos_samples() {
            let (left, right): (&[f32], &[f32]) = match &*buffer.as_slice() {
                [one] => (one, one),
                [left, right, ..] => (left, right),
                [] => return ProcessStatus::Normal,
            };
            let by = t.tempo.unwrap_or(120.0) / 60.0 / self.feed.rate.load(Ordering::Relaxed).max(1) as f64;
            let beat = t.pos_beats();
            for (i, (l, r)) in left.chunks(LONG).zip(right.chunks(LONG)).enumerate() {
                let mut c = Chunk { at: at + (i * LONG) as i64, beat: beat.map(|b| (b + (i * LONG) as f64 * by, by)), long: l.len(), left: [0.0; LONG], right: [0.0; LONG] };
                c.left[..l.len()].copy_from_slice(l);
                c.right[..r.len()].copy_from_slice(r);
                let _ = self.feed.chunks.push(c); // a gap is skipped, not measured wrongly
            }
        }
        ProcessStatus::Normal
    }
}

impl Vst3Plugin for Ear {
    const VST3_CLASS_ID: [u8; 16] = *b"MidigenMixListen";
    const VST3_SUBCATEGORIES: &'static [Vst3SubCategory] = &[Vst3SubCategory::Fx, Vst3SubCategory::Analyzer];
}
