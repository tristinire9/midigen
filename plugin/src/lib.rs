//! Midigen as a VST3 instrument. It makes no sound: it hears the MIDI parts sent to it,
//! repairs them in the light of each other, and sends them on to the instruments. It also makes
//! parts of its own from chords, and plays them in time with the song.
//! Midigen Mix, in the same file, listens to the sound of each track: see `ear.rs`.
pub mod accompany;
mod accompanypage;
pub mod advice;
pub mod brain;
pub mod create;
mod createpage;
pub mod desk;
pub mod ear;
pub mod edit;
mod editpage;
mod export;
mod fixpage;
pub mod meter;
mod mixpage;
pub mod player;
pub mod song;
pub mod window;

use accompanypage::AccompanyPage;
use brain::{Job, Shared};
use create::Sketch;
use createpage::CreatePage;
use crossbeam::channel::Sender;
use editpage::EditPage;
use fixpage::FixPage;
use nice_plug::context::process::SendEventError;
use nice_plug::midi::{Channel, Key, VoiceID};
use nice_plug::prelude::*;
use nice_plug_egui::{EguiEditor, EguiEditorState, EguiNiceSettings, RepaintNotifier, create_egui_editor};
use player::{Clock, Event, Kind, Player};
use song::{BEND, PRESSURE, Song};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

#[derive(Params)]
pub struct Settings {
    #[id = "repaired"]
    pub repaired: BoolParam,
    #[id = "amount"]
    pub amount: IntParam,
    #[persist = "song"]
    pub song: Arc<Mutex<Song>>,
    #[persist = "sketch"]
    pub sketch: Arc<Mutex<Sketch>>,
    /// The window's width and height
    #[persist = "window"]
    pub window: Arc<Mutex<(f32, f32)>>,
}

pub struct Midigen {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    player: Player,
    incoming: Vec<Event>,
    outgoing: Vec<Event>,
    late: Vec<Event>,
    /// Notes sounding because they were clicked, and how many samples each has left
    taps: Vec<(u8, u8, i64)>,
    rate: f64,
    jobs: Sender<Job>,
    worker: Option<JoinHandle<()>>,
}

impl Default for Midigen {
    fn default() -> Self {
        let song = Arc::new(Mutex::new(Song::default()));
        let sketch = Arc::new(Mutex::new(Sketch::default()));
        let settings = Arc::new(Settings {
            repaired: BoolParam::new("Play", true).with_value_to_string(Arc::new(|on| if on { "Fixed" } else { "Original" }.into())),
            amount: IntParam::new("Timing fix", 80, IntRange::Linear { min: 0, max: 100 }).with_unit("%"),
            song: song.clone(),
            sketch: sketch.clone(),
            window: Arc::new(Mutex::new(window::SIZE)),
        });
        let shared = Arc::new(Shared::default());
        let (jobs, inbox) = crossbeam::channel::unbounded();
        let worker = std::thread::Builder::new().name("midigen".into()).stack_size(8 << 20).spawn({
            let shared = shared.clone();
            move || brain::run(inbox, song, sketch, shared)
        });
        Self {
            settings, shared, player: Player::default(), incoming: Vec::with_capacity(2048), outgoing: Vec::with_capacity(8192), late: Vec::with_capacity(8192), taps: Vec::with_capacity(32),
            rate: 48000.0, jobs, worker: worker.ok(),
        }
    }
}

impl Drop for Midigen {
    fn drop(&mut self) {
        // The host may unload the plug-in next, so its thread has to be gone
        let _ = self.jobs.send(Job::Quit);
        if let Some(w) = self.worker.take() {
            let _ = w.join();
        }
    }
}

fn hear(e: NoteEvent<()>) -> Option<Event> {
    let seven = |v: f32| (v * 127.0).round() as i32;
    let one = |c: Channel| c.number().unwrap_or(0) + 1;
    Some(match e {
        NoteEvent::NoteOn { timing, channel, key, velocity, .. } => {
            let pitch = key.number()?;
            // Some hosts still end a note by striking it at nothing
            let kind = if velocity <= 0.0 { Kind::Off { pitch } } else { Kind::On { pitch, velocity: seven(velocity).max(1) as u8 } };
            Event { at: timing, channel: one(channel), kind }
        }
        NoteEvent::NoteOff { timing, channel, key, .. } => Event { at: timing, channel: one(channel), kind: Kind::Off { pitch: key.number()? } },
        NoteEvent::MidiCC { timing, channel, cc, value } => Event { at: timing, channel: channel + 1, kind: Kind::Control { number: cc as i32, value: seven(value) } },
        NoteEvent::MidiPitchBend { timing, channel, value } => Event { at: timing, channel: channel + 1, kind: Kind::Control { number: BEND, value: ((value * 16384.0).round() as i32).min(16383) } },
        NoteEvent::MidiChannelPressure { timing, channel, pressure } => Event { at: timing, channel: channel + 1, kind: Kind::Control { number: PRESSURE, value: seven(pressure) } },
        _ => return None,
    })
}

fn tell(e: Event) -> NoteEvent<()> {
    let (timing, channel) = (e.at, e.channel - 1);
    let (voice_id, ch) = (VoiceID::Wildcard, Channel::Number(channel));
    match e.kind {
        Kind::On { pitch, velocity } => NoteEvent::NoteOn { timing, voice_id, channel: ch, key: Key::Number(pitch), velocity: velocity as f32 / 127.0 },
        Kind::Off { pitch } => NoteEvent::NoteOff { timing, voice_id, channel: ch, key: Key::Number(pitch), velocity: 0.0 },
        Kind::Control { number: BEND, value } => NoteEvent::MidiPitchBend { timing, channel, value: value as f32 / 16384.0 },
        Kind::Control { number: PRESSURE, value } => NoteEvent::MidiChannelPressure { timing, channel, pressure: value as f32 / 127.0 },
        Kind::Control { number, value } => NoteEvent::MidiCC { timing, channel, cc: number as u8, value: value as f32 / 127.0 },
    }
}

impl Plugin for Midigen {
    const NAME: &'static str = "Midigen";
    const VENDOR: &'static str = "Midigen";
    const URL: &'static str = "";
    const EMAIL: &'static str = "";
    const VERSION: &'static str = env!("CARGO_PKG_VERSION");
    const AUDIO_IO_LAYOUTS: &'static [AudioIOLayout] = &[AudioIOLayout { main_output_channels: NonZeroU32::new(2), ..AudioIOLayout::const_default() }];
    const MIDI_INPUT: MidiConfig = MidiConfig::MidiCCs;
    const MIDI_OUTPUT: MidiConfig = MidiConfig::MidiCCs;

    type Editor = EguiEditor<window::Window>;
    type SysExMessage = ();
    type BackgroundTask = ();

    fn params(&self) -> Arc<dyn Params> {
        self.settings.clone()
    }

    fn editor(&mut self, _: AsyncExecutor<Self>) -> Option<Self::Editor> {
        create_egui_editor(
            EguiEditorState::from_size(nice_plug::editor::dpi::LogicalSize::new(window::SIZE.0, window::SIZE.1), 1.0),
            RepaintNotifier::new(),
            EguiNiceSettings { title: "Midigen".into(), resize_hint: window::resizing(), ..Default::default() },
            window::Window::new(Some((
                CreatePage::new(self.settings.clone(), self.shared.clone(), self.jobs.clone()),
                AccompanyPage::new(self.settings.clone(), self.shared.clone(), self.jobs.clone()),
                EditPage::new(self.settings.clone(), self.shared.clone(), self.jobs.clone()),
                FixPage::new(self.settings.clone(), self.shared.clone(), self.jobs.clone()),
            )), self.settings.window.clone()),
        )
    }

    fn activate(&mut self, _: &AudioIOLayout, config: &BufferConfig, _: &mut impl ActivateContext<Self>) -> bool {
        self.rate = config.sample_rate as f64;
        true
    }

    fn process(&mut self, buffer: &mut Buffer, _: &mut AuxiliaryBuffers, context: &mut impl ProcessContext<Self>) -> ProcessStatus {
        for channel in buffer.as_slice() {
            channel.fill(0.0);
        }
        let Self { settings, shared, player, incoming, outgoing, late, taps, .. } = self;
        shared.blocks.fetch_add(1, Ordering::Relaxed);
        shared.amount.store(settings.amount.value() as u32, Ordering::Relaxed);
        shared.original.store(!settings.repaired.value(), Ordering::Relaxed);
        incoming.clear();
        outgoing.clear();
        outgoing.append(late);

        if shared.score_waiting.load(Ordering::Acquire) && let Ok(mut waiting) = shared.score.try_lock() {
            shared.score_waiting.store(false, Ordering::Relaxed);
            if let Some(old) = waiting.take().and_then(|s| player.load(s, outgoing)) {
                let _ = shared.spent.push(old); // the worker frees it
            }
        }
        while incoming.len() < incoming.capacity() && let Some(e) = context.next_event() {
            incoming.extend(hear(e));
        }
        let t = context.transport();
        let clock = Clock {
            playing: t.playing, beat: t.pos_beats(), bpm: t.tempo.unwrap_or(120.0),
            meter: (t.time_sig_numerator.unwrap_or(4), t.time_sig_denominator.unwrap_or(4)), rate: self.rate, samples: buffer.samples() as u32,
        };
        if let Some(bpm) = t.tempo {
            shared.bpm.store(bpm.to_bits(), Ordering::Relaxed);
        }
        if let Some(beat) = clock.beat {
            shared.beat.store(beat.to_bits(), Ordering::Relaxed);
        }
        shared.meter.store((clock.meter.0.clamp(1, 255) as u32) << 8 | clock.meter.1.clamp(1, 255) as u32, Ordering::Relaxed);
        player.block(clock, settings.repaired.value(), incoming, outgoing, &mut |h| {
            let _ = shared.heard.push(h);
        });
        // Clicked notes sound only while the song is stopped, where nothing else is on their keys
        taps.retain_mut(|(channel, pitch, left)| {
            *left -= clock.samples as i64;
            let stays = *left > 0 && !clock.playing;
            if !stays {
                outgoing.push(Event { at: 0, channel: *channel, kind: Kind::Off { pitch: *pitch } });
            }
            stays
        });
        while let Some(e) = shared.taps.pop() {
            if let Kind::On { pitch, .. } = e.kind && !clock.playing && taps.len() < taps.capacity() && !taps.iter().any(|t| (t.0, t.1) == (e.channel, pitch)) {
                outgoing.push(e);
                taps.push((e.channel, pitch, (self.rate * 0.35) as i64));
            }
        }
        // What the host had no room for goes first next time, so no key is ever left down
        for i in 0..outgoing.len() {
            if let Err((_, SendEventError::HostBufferFull)) = context.try_send_event(tell(outgoing[i])) {
                late.extend(outgoing[i..].iter().take(late.capacity()).map(|e| Event { at: 0, ..*e }));
                break;
            }
        }
        // Keep being called, so notes go on when the inputs fall quiet
        ProcessStatus::KeepAlive
    }
}

impl Vst3Plugin for Midigen {
    const VST3_CLASS_ID: [u8; 16] = *b"MidigenBandFixer";
    const VST3_SUBCATEGORIES: &'static [Vst3SubCategory] = &[Vst3SubCategory::Instrument, Vst3SubCategory::Tools];
}
