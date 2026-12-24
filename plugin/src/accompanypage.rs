//! The Accompany page: point it at a track, and it writes others to go with it.
use crate::Settings;
use crate::accompany::{Accompanist, Band, Reading, Recipe, by_hand};
use crate::advice::Named;
use crate::brain::{Job, Repaired, Shared};
use crate::createpage::{COLOURS, Picked, split_bass, suit_buttons, tabs};
use crate::edit::Edit;
use crate::fixpage::fixed_or_original;
use crate::laid::{self, Laid};
use crate::mixpage::{BAR, choose, soft};
use crate::desk;
use crate::song::{Part, SUNG, Song, Vocal, fresh};
use crate::window::{FIELD, INK, LINE, PINK, Page, RED, SOFT, bold, menu_button, pick, spare};
use crossbeam::channel::Sender;
use egui::scroll_area::ScrollSource;
use egui::{self, Align, Align2, ComboBox, CursorIcon, FontFamily, FontId, Key, Label, Layout, Rect, RichText, ScrollArea, Sense, Stroke, StrokeKind, TextEdit, Vec2, pos2};
use nice_plug::context::gui::GuiContext;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

const BUSY: [(u8, &str); 3] = [(0, "Sparse"), (1, "Medium"), (2, "Busy")];
const OCTAVES: [(i32, &str); 3] = [(-1, "−1"), (0, "Normal"), (1, "+1")];
/// Points to a beat, at most
const CLOSEST: f32 = 200.0;
/// Height of the row of chords
const ROW: f32 = 30.0;

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Parts,
    Chords,
}
const TABS: [(Tab, &str); 2] = [(Tab::Parts, "Parts and styles"), (Tab::Chords, "Chords")];

/// How things were, for Undo
struct Was {
    template: u8,
    vocal: Option<Vocal>,
    chords: String,
    own: Vec<Laid>,
    /// The parts that were written
    parts: Vec<Part>,
    picked: Picked,
}

/// The track and the new parts, as the picture shows them
struct Picture {
    key: (u64, u64, bool, u8),
    fixed: Arc<Vec<(u8, Repaired)>>,
    /// Notes in order, with the colour of a new part, or none for the track
    lanes: Vec<(Option<usize>, Vec<[i32; 4]>)>,
    /// What's sung, if they go with that
    sung: Vec<[i32; 4]>,
    /// The longest note, so the ones in view are quick to find
    longest: i32,
    lo: i32,
    hi: i32,
    end: i32,
}

impl Picture {
    fn of(song: &Song, fixed: Arc<Vec<(u8, Repaired)>>, original: bool) -> Self {
        let mut lanes = vec![];
        let mut colour = 0;
        for p in &song.parts {
            let edited = p.edit.as_ref().filter(|e| e.on);
            let mut notes = match edited {
                Some(e) => e.notes.clone(),
                None if original => p.notes.clone(),
                None => fixed.iter().find(|f| f.0 == p.channel).map_or_else(|| p.notes.clone(), |f| f.1.notes.clone()),
            };
            notes.sort_unstable();
            if p.recipe.is_some() {
                lanes.push((Some(colour), notes));
                colour += 1;
            } else if p.inst != "drums" && (song.template == 0 || song.template == p.channel) {
                lanes.push((None, notes));
            }
        }
        lanes.sort_by_key(|l| l.0.is_some()); // new parts on top
        let sung = song.vocal.as_ref().filter(|v| song.tune().is_some() || song.template == 0 && v.channel == 0).map_or(vec![], |v| v.notes.clone());
        let all = || lanes.iter().flat_map(|l| &l.1).chain(&sung);
        let (longest, end) = (all().map(|n| n[1]).max().unwrap_or(0), all().map(|n| n[0] + n[1]).max().unwrap_or(0));
        let (lo, hi) = (all().map(|n| n[2]).min().unwrap_or(48) - 1, all().map(|n| n[2]).max().unwrap_or(72) + 1);
        Self { key: Self::key(song, original), fixed, longest, lo, hi, end, lanes, sung }
    }
    fn key(song: &Song, original: bool) -> (u64, u64, bool, u8) {
        (song.rev, song.hand, original, song.template)
    }
}

pub struct AccompanyPage {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    pub host: Option<GuiContext>,
    tab: Tab,
    /// The part whose details are open
    open: Option<u8>,
    picked: Picked,
    /// All the chords as text, while they're being typed, and whether that box is shown
    typed: Option<String>,
    typing: bool,
    /// One chord's name while it's being typed, and which chord
    name: Option<(usize, String)>,
    /// The edge being dragged, and where to
    edge: Option<(usize, i32)>,
    /// Ideas for chords to go with the vocal so far
    shuffles: u32,
    past: Vec<Was>,
    future: Vec<Was>,
    /// When a number was last changed by dragging it
    dragged: Option<Instant>,
    /// Which music all this is about
    born: u64,
    picture: Option<Picture>,
    /// The chords as they were heard, and in which music, so going back to them needs no wait
    heard: Option<(u64, Arc<Reading>)>,
    /// Points to a beat, and how far along the picture is
    zoom: f32,
    along: f32,
    head: f32,
}

/// Something the user did to one part
enum Change {
    Recipe(u8, Recipe),
    Edit(u8),
    Remove(u8),
}

/// Something the user did to the chords in the picture
enum Touch {
    Click(usize),
    Edge(usize, i32),
}

/// Length of the beat you'd count, in ticks: an eighth in 6/8 and its like
fn unit(meter: (i32, i32)) -> i32 {
    (3840 / meter.1.max(1)).max(1)
}

impl AccompanyPage {
    pub fn new(settings: Arc<Settings>, shared: Arc<Shared>, jobs: Sender<Job>) -> Self {
        Self {
            settings, shared, jobs, host: None, tab: Tab::Parts, open: None, picked: Picked::default(), typed: None, typing: false, name: None, edge: None, shuffles: 0,
            past: vec![], future: vec![], dragged: None, born: 0, picture: None, heard: None, zoom: 44.0, along: 0.0, head: 0.0,
        }
    }

    fn open_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid", "midi"]).pick_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Open(f.path().into()))));
    }

    fn save_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid"]).set_file_name("midigen-accompaniment.mid").save_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::SaveWritten(f.path().into()))));
    }

    fn was(&self, s: &Song) -> Was {
        Was { template: s.template, vocal: s.vocal.clone(), chords: s.chords.clone(), own: s.own.clone(), parts: s.parts.iter().filter(|p| p.recipe.is_some()).cloned().collect(), picked: self.picked.clone() }
    }

    /// Changes the song so it can be undone. While `dragging` a number, changes in quick succession are one step.
    fn change(&mut self, dragging: bool, with: impl FnOnce(&mut Song)) {
        let settings = self.settings.clone();
        let mut s = settings.song.lock().unwrap();
        if !dragging || self.dragged.is_none_or(|t| t.elapsed() > Duration::from_millis(800)) {
            self.past.push(self.was(&s));
            if self.past.len() > 100 {
                self.past.remove(0);
            }
        }
        self.dragged = dragging.then(Instant::now);
        self.future.clear();
        with(&mut s);
        s.hand = fresh();
    }

    fn step(&mut self, back: bool) {
        let settings = self.settings.clone();
        let mut s = settings.song.lock().unwrap();
        let Some(to) = (if back { self.past.pop() } else { self.future.pop() }) else { return };
        let now = self.was(&s);
        if back { self.future.push(now) } else { self.past.push(now) }
        (s.template, s.vocal, s.chords, s.own, self.picked) = (to.template, to.vocal, to.chords, to.own, to.picked);
        let mut current = vec![];
        s.parts.retain(|p| p.recipe.is_none() || (current.push(p.clone()), false).1);
        for p in to.parts {
            // One whose settings are the same keeps what's been done to it on the Edit page since
            let same = |q: &&Part| q.channel == p.channel && q.recipe.as_ref().zip(p.recipe.as_ref()).is_some_and(|(a, b)| a.asks(b));
            let p = current.iter().find(same).cloned().unwrap_or(p);
            // A track heard on that channel meanwhile stays
            if s.parts.iter().all(|q| q.channel != p.channel) {
                let i = s.parts.partition_point(|q| q.channel < p.channel);
                s.parts.insert(i, p);
            }
        }
        // Nothing needs repairing again unless a part came, went or changed instrument
        let kinds = |list: &[Part]| list.iter().filter(|p| p.recipe.is_some()).map(|p| (p.channel, p.inst.clone())).collect::<Vec<_>>();
        if kinds(&s.parts) != kinds(&current) {
            s.touch();
        }
        s.hand = fresh();
        (self.dragged, self.typed, self.name) = (None, None, None);
    }

    /// Changes the chords, starting from the ones on show
    fn relay(&mut self, dragging: bool, mut list: Vec<Laid>, with: impl FnOnce(&mut Vec<Laid>)) {
        with(&mut list);
        self.typed = None;
        self.change(dragging, |s| (s.own, s.chords) = (list, String::new()));
    }

    /// Draws the page. Returns the page to go to, if any.
    pub fn ui(&mut self, ui: &mut egui::Ui) -> Option<Page> {
        let mut go = None;
        self.shared.accompanying.store(true, Ordering::Relaxed); // the worker does the rest
        let (band, mut reading, says, listening, instruments, fixed, suited) = {
            let mut v = self.shared.view.lock().unwrap();
            (v.band.clone(), v.reading.clone(), v.band_says.clone(), v.listening, v.instruments.clone(), v.fixed.clone(), v.suited.take())
        };
        let original = self.shared.original.load(Ordering::Relaxed);
        // Work on a copy, so the lock isn't held while drawing
        let (mut template, vocal, tune, chords, own, meter, tracks, written, born, current) = {
            let s = self.settings.song.lock().unwrap();
            // A track that never said its name goes by its instrument
            let called = |p: &Part| {
                let kind = instruments.iter().find(|i| i.id == p.inst).map(|i| i.name.as_str());
                match kind.filter(|_| p.name.starts_with("Channel ")) {
                    Some(k) => format!("{k}, Ch {}", p.channel),
                    None => p.name.clone(),
                }
            };
            let (new, old): (Vec<_>, Vec<_>) = s.parts.iter().partition(|p| p.recipe.is_some());
            let tracks: Vec<(u8, String)> = old.iter().filter(|p| p.inst != "drums").map(|p| (p.channel, called(p))).collect();
            let written: Vec<(u8, Recipe, bool)> = new.iter().filter_map(|p| p.recipe.clone().map(|r| (p.channel, r, by_hand(p)))).collect();
            if self.picture.as_ref().is_none_or(|p| p.key != Picture::key(&s, original) || !Arc::ptr_eq(&p.fixed, &fixed)) {
                self.picture = Some(Picture::of(&s, fixed, original));
            }
            let mut current = reading.as_ref().is_some_and(|r| r.current(&s));
            if s.own.is_empty() && s.chords.is_empty() {
                if let Some(r) = reading.as_ref().filter(|_| current) {
                    self.heard = Some((s.rev, r.clone()));
                } else if let Some((_, r)) = self.heard.as_ref().filter(|(rev, r)| *rev == s.rev && r.current(&s)) {
                    (reading, current) = (Some(r.clone()), true);
                }
            }
            let vocal = s.vocal.as_ref().map(|v| (v.name.clone(), v.channel, v.says.clone()));
            (s.template, vocal, s.tune().is_some(), s.chords.clone(), s.own.clone(), s.meter, tracks, written, s.born, current)
        };
        if born != self.born {
            // Other music: nothing done to the last goes for this
            (self.born, self.dragged, self.typed, self.name, self.edge) = (born, None, None, None, None);
            (self.picked, self.along) = (Picked::default(), 0.0);
            self.past.clear();
            self.future.clear();
        }

        // Only if they're still about the chords that are there
        if let Some(s) = suited.filter(|_| tune) {
            let spans = |l: &[Laid]| l.iter().map(|c| (c.from, c.to)).collect::<Vec<_>>();
            let now = if own.is_empty() { reading.as_ref().map_or(vec![], |r| r.chords.clone()) } else { own.clone() };
            let differ = s.chords.iter().zip(&now).any(|(a, b)| a.n != b.n);
            if differ && spans(&s.chords) == spans(&now) {
                self.relay(false, s.chords, |_| {});
            } else if !s.says.is_empty() {
                self.shared.view.lock().unwrap().band_says = s.says;
            }
        }
        // Any track with Midigen Mix on it could be a singer
        let singers: Vec<_> = desk::strips().into_iter().filter(|s| !s.is_main()).collect();

        let mut step = None;
        ui.horizontal(|ui| {
            go = menu_button(ui).then_some(Page::Menu);
            ui.label(bold("Accompany", 20.0));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let save = ui.add_enabled(!written.is_empty(), egui::Button::new(bold("Save MIDI", 15.0)));
                if save.on_hover_text("The new parts in one file, to drag in at the start of your song").clicked() {
                    self.save_file();
                }
                if ui.add_enabled(!self.future.is_empty(), egui::Button::new("Redo")).clicked() {
                    step = Some(false);
                }
                if ui.add_enabled(!self.past.is_empty(), egui::Button::new("Undo")).clicked() {
                    step = Some(true);
                }
            });
        });
        if tracks.is_empty() && singers.is_empty() && vocal.is_none() {
            ui.add_space(ui.available_height() * 0.2);
            ui.vertical_centered(|ui| {
                ui.label(bold(if listening { "Listening…" } else { "Bring in the track to go with" }, 26.0));
                ui.add_space(6.0);
                ui.label(RichText::new(if listening { "Stop when it’s been through the part you want." } else { "Set its output to Midigen and play it once, or open a MIDI file.\nFor a vocal, put the Midigen Mix effect on its track and play the song through.\nThen choose what to add: a bass, strings, and so on." }).color(SOFT));
                ui.add_space(14.0);
                if ui.button("Open a MIDI file").clicked() {
                    self.open_file();
                }
            });
            return go;
        }
        ui.horizontal(|ui| {
            ui.label("Go with");
            let sung = vocal.as_ref().filter(|v| v.1 == 0);
            let shown = match template {
                SUNG => sung.map_or("Pick a track", |v| v.0.as_str()),
                0 if !tracks.is_empty() => "Everything",
                _ => tracks.iter().find(|t| t.0 == template).map_or("Pick a track", |t| t.1.as_str()),
            };
            let mut hear = None;
            let was = template;
            ComboBox::from_id_salt("template").width(210.0).truncate().selected_text(shown).show_ui(ui, |ui| {
                for (channel, name) in &tracks {
                    ui.selectable_value(&mut template, *channel, name.as_str());
                }
                if tracks.len() > 1 || (!tracks.is_empty() && sung.is_some()) {
                    ui.selectable_value(&mut template, 0, "Everything");
                }
                if !singers.is_empty() {
                    soft(ui, "Vocals, from Midigen Mix");
                }
                for s in &singers {
                    let name = s.name();
                    if ui.selectable_label(template == SUNG && sung.is_some_and(|v| v.0 == name), &name).clicked() {
                        template = SUNG;
                        hear = Some(s.clone());
                    }
                }
            });
            if template != was || hear.as_ref().is_some_and(|s| sung.is_none_or(|v| v.0 != s.name())) {
                // Chords put right for one track say nothing about another
                self.change(false, |s| (s.template, s.chords, s.own) = (template, String::new(), vec![]));
                (self.typed, self.name, self.picked) = (None, None, Picked::default());
            }
            if let Some(s) = hear {
                let _ = self.jobs.send(Job::Vocal(s));
            }
            if template == SUNG {
                if let Some((name, _, says)) = sung {
                    if let Some(s) = singers.iter().find(|s| s.name() == *name) && ui.button("Read it again").on_hover_text("After you’ve played it through again").clicked() {
                        let _ = self.jobs.send(Job::Vocal(s.clone()));
                    }
                    soft(ui, says);
                }
                return;
            }
            if let Some(host) = self.host.as_ref().filter(|_| !tracks.is_empty()) {
                ui.add_space(8.0);
                fixed_or_original(ui, host, &self.settings);
            }
            if let Some((channel, name)) = tracks.iter().find(|t| t.0 == template) {
                let mut melody = tune;
                if ui.checkbox(&mut melody, "Just a melody").on_hover_text("For a vocal line or a tune with no chords: gives it chords that suit it").changed() {
                    let new = melody.then(|| Vocal { name: name.clone(), channel: *channel, notes: vec![], says: String::new(), on: true });
                    self.change(false, |s| (s.vocal, s.chords, s.own) = (new, String::new(), vec![]));
                    (self.typed, self.name, self.picked) = (None, None, Picked::default());
                }
            }
        });

        // Once it's been read again there may be more than was laid out, where more of the track was heard
        let list = match &reading {
            Some(r) if current || own.is_empty() => r.chords.clone(),
            _ => own.clone(),
        };
        // Chords it heard before can't be changed while it works out what's there now
        let ready = current || !own.is_empty();
        if ready {
            self.picked.fit(list.len());
        }
        if let Some(touch) = self.stage(ui, &list, reading.as_deref(), meter, ready) {
            match touch {
                Touch::Click(i) => {
                    let keys = ui.input(|i| i.modifiers);
                    self.picked.click(i, keys.shift, keys.command);
                    self.tab = Tab::Chords;
                }
                Touch::Edge(i, at) => self.relay(false, list.clone(), |l| laid::move_edge(l, i, at)),
            }
        }
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            tabs(ui, &mut self.tab, &TABS);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                for (name, by, hint) in [("+", 1.5, "Closer"), ("−", 1.0 / 1.5, "Further away")] {
                    if ui.add(egui::Button::new(bold(name, 15.0)).min_size(Vec2::new(34.0, 32.0))).on_hover_text(hint).clicked() {
                        self.zoom_by(by, ui.max_rect().width());
                    }
                }
                if let Some(r) = &reading {
                    let n = list.iter().filter(|c| !c.rest()).count();
                    ui.add_space(6.0);
                    soft(ui, format!("{}, {n} chord{}", r.key, if n == 1 { "" } else { "s" }));
                }
            });
        });
        let mut named = false;
        ScrollArea::vertical().id_salt("accompany").auto_shrink(false).show(ui, |ui| {
            ui.set_max_width(ui.available_width() - BAR);
            if !says.is_empty() {
                ui.add(Label::new(RichText::new(&says).color(if ["Saved", "Listening", "Pick your vocal", "The chords already"].iter().any(|x| says.starts_with(x)) { SOFT } else { PINK })).wrap());
            }
            match self.tab {
                Tab::Chords => {
                    if let Some(r) = &reading {
                        named = true;
                        self.chords(ui, r, list.clone(), band.as_deref(), meter, ready, &chords, !own.is_empty(), tune);
                    } else if says.is_empty() {
                        soft(ui, "Working out the chords…");
                    }
                }
                Tab::Parts => {
                    if let Some(band) = &band {
                        go = self.parts(ui, band, &written, reading.as_ref().map_or(0, |r| r.heard)).or(go);
                    }
                    if let Some(r) = &reading {
                        soft(ui, r.says.join(" "));
                    }
                }
            }
        });
        // A name still being typed when its box goes away is kept
        if !named && let Some((i, text)) = self.name.take() && ready {
            self.relay(false, list, |l| rename(l, i, &text));
        }
        if let Some(back) = step {
            self.step(back);
        }
        go
    }

    /// Goes closer or further, keeping the middle where it is
    fn zoom_by(&mut self, by: f32, wide: f32) {
        let was = self.zoom;
        self.zoom = (was * by).clamp(0.5, CLOSEST);
        self.along = (self.along + wide / 2.0) * self.zoom / was - wide / 2.0;
    }

    /// The chords, and the notes under them: the track in grey, and each new part in its colour
    fn stage(&mut self, ui: &mut egui::Ui, list: &[Laid], reading: Option<&Reading>, meter: (i32, i32), ready: bool) -> Option<Touch> {
        let tall = 168.0 + spare() * 0.5;
        let wide = ui.available_width();
        let Some(pic) = &self.picture else { return None };
        if pic.end == 0 && list.is_empty() {
            // Nothing to see yet, and nothing to zoom to
            ui.allocate_exact_size(Vec2::new(wide, tall), Sense::hover());
            return None;
        }
        let end = pic.end.max(list.last().map_or(0, |c| c.to)).max(3840);
        // The whole song fills the width at the least
        let whole = wide / (end as f32 / 960.0);
        let over = Rect::from_min_size(ui.cursor().min, Vec2::new(wide, tall));
        let pinch = ui.input(|i| if i.pointer.hover_pos().is_some_and(|p| over.contains(p)) { i.zoom_delta() } else { 1.0 });
        if pinch != 1.0 {
            self.zoom_by(pinch, wide);
        }
        self.zoom = self.zoom.clamp(whole, CLOSEST.max(whole));
        let scale = self.zoom / 960.0;
        let head = f64::from_bits(self.shared.beat.load(Ordering::Relaxed)) as f32 * 960.0;
        let playing = std::mem::replace(&mut self.head, head) != head;
        // Keeps up with the song as it plays
        let at = head * scale;
        if playing && head < end as f32 && !(self.along..self.along + wide * 0.85).contains(&at) {
            self.along = at - 30.0;
        }
        self.along = self.along.clamp(0.0, (end as f32 * scale - wide).max(0.0));
        let Some(pic) = &self.picture else { return None };
        let edge = &mut self.edge;
        let picked = &self.picked;
        let mut touch = None;
        let shown = ui.scope(|ui| {
            ui.style_mut().always_scroll_the_only_direction = true;
            let from = ScrollSource { drag: egui::scroll_area::DragScroll::Never, ..ScrollSource::ALL };
            ScrollArea::horizontal().id_salt("stage").max_height(tall).auto_shrink(false).scroll_source(from).horizontal_scroll_offset(self.along).show(ui, |ui| {
                let (area, _) = ui.allocate_exact_size(Vec2::new((end as f32 * scale).max(wide), tall - 12.0), Sense::hover());
                let view = ui.clip_rect();
                let paint = ui.painter().with_clip_rect(view.intersect(area));
                let x = |t: i32| area.left() + t as f32 * scale;
                let seen = |a: f32, b: f32| b >= view.left() && a <= view.right();
                let roll = Rect::from_min_max(pos2(area.left(), area.top() + ROW + 5.0), pos2(area.right(), area.bottom() - 15.0));

                let bar = (3840 * meter.0 / meter.1.max(1)).max(1);
                // Bars are numbered as closely as there's room for
                let each = [1, 2, 4, 8, 16, 32, 64].into_iter().find(|n| (bar * n) as f32 * scale > 34.0).unwrap_or(128);
                let first = ((view.left() - area.left()) / scale).max(0.0) as i32 / bar;
                for b in first.. {
                    let x = x(b * bar);
                    if b * bar > end || x > view.right() {
                        break;
                    }
                    if b % each == 0 {
                        paint.vline(x, roll.top()..=area.bottom(), Stroke::new(1.0, LINE));
                        paint.text(pos2(x + 4.0, area.bottom() - 6.0), Align2::LEFT_CENTER, b + 1, FontId::proportional(11.0), SOFT);
                    }
                }
                let row = roll.height() / (pic.hi - pic.lo + 1).max(24) as f32;
                let (from, to) = (((view.left() - area.left()) / scale) as i32, ((view.right() - area.left()) / scale) as i32);
                for (colour, notes) in &pic.lanes {
                    let start = notes.partition_point(|n| n[0] < from - pic.longest);
                    for n in notes[start..].iter().take_while(|n| n[0] <= to) {
                        let (a, b) = (x(n[0]), (x(n[0] + n[1]) - 1.0).max(x(n[0]) + 2.0));
                        if !seen(a, b) {
                            continue;
                        }
                        let y = roll.top() + (pic.hi - n[2]) as f32 * row;
                        let fill = match colour {
                            Some(i) => COLOURS[i % 6].gamma_multiply(0.5 + 0.5 * n[3] as f32 / 127.0),
                            None => SOFT.gamma_multiply(0.45),
                        };
                        paint.rect_filled(Rect::from_min_max(pos2(a, y), pos2(b, y + (row - 0.5).max(3.0))), 1.0, fill);
                    }
                }

                for n in pic.sung.iter().filter(|n| seen(x(n[0]), x(n[0] + n[1]))) {
                    let y = roll.top() + (pic.hi - n[2]) as f32 * row;
                    paint.rect_filled(Rect::from_min_max(pos2(x(n[0]), y - 0.5), pos2((x(n[0] + n[1]) - 1.0).max(x(n[0]) + 2.0), y + (row - 0.5).max(3.0) + 0.5)), 2.0, INK);
                }

                // While an edge is dragged, the chords either side show where it would go
                let mut list = std::borrow::Cow::Borrowed(list);
                if let Some((i, at)) = *edge {
                    laid::move_edge(list.to_mut(), i, at);
                }
                for (i, c) in list.iter().enumerate() {
                    let r = Rect::from_min_max(pos2(x(c.from), area.top()), pos2((x(c.to) - 2.0).max(x(c.from) + 1.0), area.top() + ROW));
                    if !seen(r.left(), r.right()) {
                        continue;
                    }
                    let hit = ui.interact(r, ui.scope_id().with(("chord", i)), Sense::click());
                    if hit.clicked() {
                        touch = Some(Touch::Click(i));
                    }
                    let fill = if picked.all.contains(&i) { RED } else if hit.hovered() { LINE } else if c.rest() { FIELD.gamma_multiply(0.4) } else { FIELD };
                    paint.rect_filled(r, 4.0, fill);
                    if !c.style.is_empty() {
                        paint.hline((r.left() + 3.0)..=(r.right() - 3.0).max(r.left() + 3.0), r.bottom() - 3.0, Stroke::new(2.0, COLOURS[2]));
                    }
                    if c.rubs {
                        paint.hline((r.left() + 3.0)..=(r.right() - 3.0).max(r.left() + 3.0), r.top() + 1.5, Stroke::new(3.0, PINK));
                    }
                    if !c.ok {
                        paint.rect_stroke(r, 4.0, Stroke::new(1.5, PINK), StrokeKind::Inside);
                    }
                    if r.width() > 14.0 {
                        let ink = if !c.ok { PINK } else if c.rest() && !picked.all.contains(&i) { SOFT } else { INK };
                        // Kept in view along with a chord that starts before it
                        let left = r.left().max(view.left().min(r.right() - 40.0)) + if r.width() < 34.0 { 3.0 } else { 7.0 };
                        paint.with_clip_rect(r.shrink(1.0).intersect(view)).text(pos2(left, r.center().y), Align2::LEFT_CENTER, &c.n, FontId::new(if r.width() < 34.0 { 12.0 } else { 15.0 }, FontFamily::Name("bold".into())), ink);
                    }
                    if r.width() < 60.0 {
                        hit.on_hover_text(&c.n);
                    }
                }
                // The edges, on top of the chords they part
                for i in 1..list.len() {
                    let at = x(list[i].from) - 1.0;
                    if !ready || !seen(at - 4.0, at + 4.0) || (edge.is_none() && x(list[i].to).min(at + 40.0) - x(list[i - 1].from).max(at - 40.0) < 24.0) {
                        continue;
                    }
                    let r = Rect::from_center_size(pos2(at, area.top() + ROW / 2.0), Vec2::new(8.0, ROW));
                    let hit = ui.interact(r, ui.scope_id().with(("edge", i)), Sense::drag());
                    if hit.hovered() || hit.dragged() {
                        ui.ctx().set_cursor_icon(CursorIcon::ResizeHorizontal);
                        paint.vline(at, area.top()..=roll.bottom(), Stroke::new(1.5, INK));
                    }
                    if let Some(p) = hit.interact_pointer_pos().filter(|_| hit.dragged()) {
                        let to = ((p.x - area.left()) / scale) as i32;
                        *edge = Some((i, laid::snap(to, reading.map_or(&[], |r| &r.strikes), unit(meter) / 2)));
                    } else if hit.drag_stopped() && let Some((i, to)) = edge.take() {
                        touch = Some(Touch::Edge(i, to));
                    }
                }
                if head >= 0.0 && head < end as f32 {
                    paint.vline(area.left() + head * scale, area.top()..=area.bottom(), Stroke::new(2.0, INK));
                }
            })
        });
        self.along = shown.inner.state.clamped_offset().x;
        if !ui.input(|i| i.pointer.any_down()) {
            self.edge = None;
        }
        touch
    }

    /// The Chords tab: what to do with the ones picked
    #[allow(clippy::too_many_arguments)]
    fn chords(&mut self, ui: &mut egui::Ui, r: &Reading, mut list: Vec<Laid>, band: Option<&Band>, meter: (i32, i32), ready: bool, chords: &str, changed: bool, tune: bool) {
        let Some(chord) = list.get(self.picked.at).cloned() else { return };
        let picked = self.picked.clone();
        let (many, several) = (picked.all.len(), picked.all.len() > 1);
        let unit = unit(meter);
        let step = unit / 2;
        let snap = |t: i32| laid::snap(t, &r.strikes, step);
        ui.add_enabled_ui(ready, |ui| {
            ui.horizontal(|ui| {
                ui.label("Chord");
                let mut text = self.name.as_ref().map_or_else(|| chord.n.clone(), |n| n.1.clone());
                let shown = ui.add_enabled(!several || self.name.is_some(), TextEdit::singleline(&mut text).id(egui::Id::unique("heard chord")).desired_width(100.0).margin(egui::Margin::symmetric(8, 6)));
                if shown.changed() {
                    let i = self.name.as_ref().map_or(picked.at, |n| n.0);
                    self.name = Some((i, text));
                }
                // Clicking another chord ends the typing, but it's still about the one it was for
                if !shown.has_focus() && let Some((i, text)) = self.name.take() {
                    if list.get(i).is_some_and(|c| c.n != text.trim()) {
                        rename(&mut list, i, &text);
                        self.relay(false, list.clone(), |_| {});
                    }
                }
                ui.label("Bass");
                let bass = split_bass(&chord.n).1.to_string();
                let mut new_bass = None;
                ComboBox::from_id_salt("heard bass").width(64.0).height(260.0).selected_text(if bass.is_empty() { "Root" } else { &bass }).show_ui(ui, |ui| {
                    if ui.selectable_label(bass.is_empty(), "Root").clicked() {
                        new_bass = Some(String::new());
                    }
                    for b in &r.basses {
                        if ui.selectable_label(*b == bass, b).clicked() {
                            new_bass = Some(b.clone());
                        }
                    }
                }).response.on_hover_text("The note at the bottom of the chord, as in G/F#");
                if let Some(b) = new_bass {
                    self.relay(false, list.clone(), |l| {
                        // Silence has no bass
                        for (_, c) in l.iter_mut().enumerate().filter(|(i, c)| picked.all.contains(i) && !c.rest()) {
                            let plain = split_bass(&c.n).0;
                            c.n = if b.is_empty() { plain.into() } else { format!("{plain}/{b}") };
                        }
                    });
                }
                ui.label(if meter.1 == 8 { "Eighths" } else { "Beats" });
                let mut len = (chord.to - chord.from) as f64 / unit as f64;
                let next = picked.at + 1 < list.len();
                let drag = egui::DragValue::new(&mut len).range(0.25..=64.0).speed(0.05).max_decimals(2);
                if ui.add_enabled(!several && next, drag).on_hover_text("How long it lasts. The next chord gives or takes the time. You can drag the edges in the picture too.").changed() {
                    self.relay(true, list.clone(), |l| laid::move_edge(l, picked.at + 1, chord.from + (len * unit as f64).round() as i32));
                }
                ui.label("Style");
                if let Some(band) = band {
                    self.style(ui, band, &list);
                }
            });
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 7.0;
                let all = many >= list.len();
                let delete = ui.add_enabled(!all, egui::Button::new("Delete")).on_hover_text("The chord before carries on instead, so nothing after it moves");
                let key = ready && !all && !ui.ctx().egui_wants_keyboard_input() && ui.input(|i| i.key_pressed(Key::Delete) || i.key_pressed(Key::Backspace));
                if delete.clicked() || key {
                    let mut at = 0;
                    self.relay(false, list.clone(), |l| at = laid::remove(l, &picked.all));
                    self.picked = Picked::from(at, 1);
                } else if ui.button("Silence").on_hover_text("No chord here, so the new parts rest").clicked() {
                    self.relay(false, list.clone(), |l| picked.all.iter().for_each(|i| rename(l, *i, "NC")));
                } else if ui.add_enabled(!several && chord.to - chord.from >= laid::LEAST * 2, egui::Button::new("Split")).on_hover_text("Makes two of it, to change one").clicked() {
                    self.relay(false, list.clone(), |l| _ = laid::split(l, picked.at, snap));
                    self.picked = Picked::from(picked.at + 1, 1);
                } else if ui.add_enabled(several, egui::Button::new("Join")).on_hover_text("Makes one chord of all from the first selected to the last").clicked() {
                    self.relay(false, list.clone(), |l| laid::join(l, &picked.all));
                    self.picked = Picked::from(picked.all.first().copied().unwrap_or(0), 1);
                }
                if ui.add_enabled(!all, egui::Button::new("Select all")).clicked() {
                    self.picked.all = (0..list.len()).collect();
                }
                soft(ui, if many > 1 { format!("{many} selected") } else { "Shift-click for more".into() });
            });
            ui.horizontal_wrapped(|ui| {
                ui.spacing_mut().item_spacing.x = 6.0;
                soft(ui, "Change to");
                for n in &r.palette {
                    if ui.button(n).clicked() {
                        self.relay(false, list.clone(), |l| picked.all.iter().for_each(|i| rename(l, *i, n)));
                    }
                }
            });
        });
        if tune {
            ui.horizontal(|ui| {
                if let Some(take) = suit_buttons(ui, list.iter().filter(|c| c.rubs).count(), &mut self.shuffles) {
                    let only = if several { picked.all.iter().copied().collect() } else { vec![] };
                    let _ = self.jobs.send(Job::Suit(list.clone(), only, take));
                }
            });
        }
        ui.horizontal(|ui| {
            if ui.button(if self.typing { "Hide the text" } else { "Type them all" }).clicked() {
                self.typing = !self.typing;
                self.typed = None;
            }
            if (changed || !chords.is_empty()) && ui.button(if tune { "Back to the first ones" } else { "Use what it heard" }).on_hover_text("Drops your changes to the chords").clicked() {
                self.change(false, |s| (s.own, s.chords) = (vec![], String::new()));
                self.typed = None;
            }
            if !list.iter().all(|c| c.ok) {
                ui.label(RichText::new("Can’t read the ones outlined, so they’re silent").color(PINK));
            } else if !r.wrong.is_empty() {
                ui.add(Label::new(RichText::new(&r.wrong).color(PINK)).wrap());
            }
        });
        if self.typing {
            let now = if chords.is_empty() { &r.text } else { chords };
            let mut text = self.typed.clone().unwrap_or_else(|| now.into());
            let shown = ui.add(TextEdit::multiline(&mut text).id(egui::Id::unique("heard chords")).desired_rows(2).desired_width(f32::INFINITY).margin(egui::Margin::symmetric(10, 6)).font(FontId::proportional(16.0)));
            if shown.lost_focus() && text != *now {
                self.change(false, |s| (s.chords, s.own) = (text.clone(), vec![]));
            }
            self.typed = shown.has_focus().then_some(text);
            shown.on_hover_text(format!("From bar {}. Bars split by |   C:3 lasts 3 beats   NC is silence", r.first));
        }
    }

    /// Gives the picked chords a style. Shows the one they share.
    fn style(&mut self, ui: &mut egui::Ui, band: &Band, list: &[Laid]) {
        let mut styles = self.picked.all.iter().filter_map(|i| list.get(*i)).map(|c| c.style.as_str());
        let now = styles.next().unwrap_or("").to_string();
        let same = styles.all(|s| s == now);
        let shown = band.styles.iter().find(|n| n.id == now).map_or("Each part’s own", |n| n.name.as_str());
        let mut new = None;
        ComboBox::from_id_salt("heard style").width(136.0).height(320.0).truncate().selected_text(if same { shown } else { "Different styles" }).show_ui(ui, |ui| {
            if ui.selectable_label(same && now.is_empty(), "Each part’s own").clicked() {
                new = Some(String::new());
            }
            for n in &band.styles {
                if ui.selectable_label(same && n.id == now, &n.name).clicked() {
                    new = Some(n.id.clone());
                }
            }
        }).response.on_hover_text("Has every part play just these chords in another style");
        if let Some(id) = new {
            let all = self.picked.all.clone();
            self.relay(false, list.to_vec(), |l| all.iter().for_each(|i| if let Some(c) = l.get_mut(*i) { c.style = id.clone() }));
        }
    }

    /// The Parts tab: what's been added, and how each plays
    fn parts(&mut self, ui: &mut egui::Ui, band: &Band, written: &[(u8, Recipe, bool)], heard: u32) -> Option<Page> {
        let mut go = None;
        let mut change = None;
        for (i, (channel, recipe, hand)) in written.iter().enumerate() {
            if let Some(c) = self.part(ui, band, *channel, recipe, *hand, (i, recipe.heard == heard)) {
                change = Some(c);
            }
        }
        ui.horizontal(|ui| {
            let names: Vec<Named> = band.instruments.iter().map(|i| Named { id: i.id.clone(), name: i.name.clone() }).collect();
            if let Some(inst) = choose(ui, "add", 185.0, "", &names) {
                self.add(band, &inst);
            }
            soft(ui, if written.is_empty() { "Add a part. Start with a bass or strings." } else { "Add another part" });
        });
        if !written.is_empty() {
            soft(ui, "To hear them, add an instrument track for each, set its input to Midigen on the channel shown, and turn on its monitor button. Record there to keep the part, or use Save MIDI.");
        }
        match change {
            Some(Change::Recipe(channel, mut r)) => {
                r.heard = 0; // to be written afresh
                self.change(false, |s| {
                    let swapped = s.parts.iter_mut().find(|p| p.channel == channel).is_some_and(|p| {
                        let other = p.inst != r.inst;
                        if other {
                            p.inst = r.inst.clone();
                            p.name = name_of(band, &r.inst);
                        }
                        p.recipe = Some(r);
                        other
                    });
                    if swapped {
                        s.touch();
                    }
                });
            }
            Some(Change::Edit(channel)) => {
                self.shared.open_on.store(channel as u32, Ordering::Relaxed);
                go = Some(Page::Edit);
            }
            Some(Change::Remove(channel)) => {
                self.change(false, |s| {
                    s.parts.retain(|p| p.channel != channel);
                    s.touch();
                });
            }
            None => {}
        }
        go
    }

    fn add(&mut self, band: &Band, inst: &str) {
        let on = self.shared.made_on();
        let Some(channel) = self.settings.song.lock().unwrap().free_channel(&on) else {
            self.shared.view.lock().unwrap().band_says = "Every channel is in use, so there’s no room for another part.".into();
            return;
        };
        let part = Part { name: name_of(band, inst), inst: inst.into(), edit: Some(Edit { on: true, ..Default::default() }), recipe: Some(Recipe::new(inst)), ..Part::new(channel) };
        let bpm = self.shared.bpm().unwrap_or(120.0);
        self.change(false, |s| s.put(part, bpm));
    }

    /// Draws one part. Returns what the user did to it, if anything.
    fn part(&mut self, ui: &mut egui::Ui, band: &Band, channel: u8, was: &Recipe, hand: bool, (colour, done): (usize, bool)) -> Option<Change> {
        let kind = band.instruments.iter().find(|i| i.id == was.inst)?;
        let mut r = was.clone();
        let mut change = None;
        let open = self.open == Some(channel);
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 7.0;
            let (area, _) = ui.allocate_exact_size(Vec2::splat(12.0), Sense::hover());
            ui.painter().rect_filled(area, 3.0, COLOURS[colour % 6]);
            let names: Vec<Named> = band.instruments.iter().map(|i| Named { id: i.id.clone(), name: i.name.clone() }).collect();
            // Shared out so the row fits, whatever is picked. The rest is for the channel and More.
            let room = (ui.available_width() - 28.0 - 108.0).min(760.0);
            let fit = |ui: &mut egui::Ui, id: &str, share: f32, now: &str, list: &[Named]| {
                let size = Vec2::new(room * share, 32.0);
                ui.allocate_ui(size, |ui| {
                    ui.set_max_width(size.x);
                    choose(ui, (id, channel), size.x, now, list)
                }).inner
            };
            if let Some(inst) = fit(ui, "inst", 0.21, &r.inst, &names) {
                let lines = |k: Option<&Accompanist>| k.is_some_and(|k| k.lines.iter().any(|l| l.id == r.line));
                if !lines(band.instruments.iter().find(|i| i.id == inst)) {
                    r.line = "auto".into();
                }
                r.inst = inst;
            }
            for (id, now, list, share) in [("mood", &mut r.mood, &band.moods, 0.23), ("style", &mut r.style, &band.styles, 0.26), ("line", &mut r.line, &kind.lines, 0.3)] {
                if let Some(x) = fit(ui, id, share, now, list) {
                    *now = x;
                }
            }
            ui.label(format!("Ch {channel}"));
            if ui.button(if open { "Less" } else { "More" }).clicked() {
                self.open = if open { None } else { Some(channel) };
            }
        });
        if open {
            ui.horizontal(|ui| {
                pick(ui, ("density", channel), 84.0, &mut r.density, &BUSY);
                ui.label("Octave");
                pick(ui, ("octave", channel), 84.0, &mut r.octave, &OCTAVES);
                if ui.button("New take").on_hover_text("Writes it again, a little differently").clicked() {
                    r.seed = r.seed.wrapping_add(1) % 1_000_000;
                }
                if ui.button("Edit by hand").clicked() {
                    change = Some(Change::Edit(channel));
                }
                if ui.button("Remove").clicked() {
                    change = Some(Change::Remove(channel));
                }
            });
        }
        soft(ui, if hand { "You’ve changed this one by hand. Changing its settings here writes it afresh.".into() } else if !done { "Writing…".into() } else { was.says.join(" ") });
        ui.allocate_space(Vec2::new(1.0, 2.0));
        if r != *was {
            change = Some(Change::Recipe(channel, r));
        }
        change
    }
}

fn name_of(band: &Band, inst: &str) -> String {
    band.instruments.iter().find(|i| i.id == inst).map_or(inst.into(), |i| i.name.clone())
}

/// Calls a chord something else
fn rename(list: &mut [Laid], i: usize, to: &str) {
    let to = to.trim();
    if let Some(c) = list.get_mut(i).filter(|_| !to.is_empty()) {
        let silent = ["nc", "n.c.", "rest"].contains(&to.to_lowercase().as_str());
        (c.n, c.ok) = (if silent { "NC".into() } else { to.into() }, true); // until it's been read
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::song::Tempo;
    use egui::{Event, Modifiers, PointerButton, Pos2};

    /// The page over four bars of piano, C Am F G, with a bass written to it
    struct Desk {
        plugin: crate::Midigen,
        page: AccompanyPage,
        ctx: egui::Context,
    }

    impl Desk {
        fn new() -> Self {
            let plugin = crate::Midigen::default();
            let mut p = Part { inst: "piano".into(), ..Part::new(1) };
            for (b, chord) in [[48, 60, 64, 67], [45, 60, 64, 69], [41, 60, 65, 69], [43, 59, 62, 67]].iter().enumerate() {
                p.notes.extend((0..4).flat_map(|k| chord.map(|n| [(b as i32 * 4 + k) * 960, 900, n, 75])));
            }
            *plugin.settings.song.lock().unwrap() = Song { parts: vec![p], tempos: vec![Tempo::new(0, 90.0)], heard: vec![(0, 15360)], ..Default::default() };
            let page = AccompanyPage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
            let ctx = egui::Context::default();
            crate::window::style(&ctx);
            let mut desk = Self { plugin, page, ctx };
            desk.settle();
            let band = desk.plugin.shared.view.lock().unwrap().band.clone().unwrap();
            desk.page.add(&band, "bass");
            desk.settle();
            desk
        }
        fn draw(&mut self, events: Vec<Event>) {
            let input = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), Vec2::new(760.0, 540.0))), events, ..Default::default() };
            let page = &mut self.page;
            self.ctx.run_ui(input, |ui| { page.ui(ui); }).textures_delta.clear();
        }
        /// Draws until everything asked for has been worked out
        fn settle(&mut self) {
            let end = Instant::now() + Duration::from_secs(20);
            loop {
                self.draw(vec![]);
                let song = self.song();
                let view = self.plugin.shared.view.lock().unwrap();
                assert_eq!(view.band_says, "");
                if view.reading.as_ref().is_some_and(|r| r.current(&song)) && song.parts.iter().filter_map(|p| p.recipe.as_ref()).all(|r| view.reading.as_ref().unwrap().heard == r.heard) {
                    return;
                }
                drop(view);
                assert!(Instant::now() < end, "never settled");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        fn song(&self) -> Song {
            self.plugin.settings.song.lock().unwrap().clone()
        }
        fn reading(&self) -> Arc<Reading> {
            self.plugin.shared.view.lock().unwrap().reading.clone().unwrap()
        }
        fn told(&self) -> String {
            self.reading().text.clone()
        }
        fn button(&mut self, at: Pos2, pressed: bool, modifiers: Modifiers) {
            self.draw(vec![Event::PointerMoved(at), Event::ModifiersChanged(modifiers), Event::PointerButton { pos: at, button: PointerButton::Primary, pressed, modifiers }]);
        }
        fn click(&mut self, at: Pos2, modifiers: Modifiers) {
            self.draw(vec![Event::PointerMoved(at)]);
            self.button(at, true, modifiers);
            self.button(at, false, modifiers);
        }
        /// A point in the row of chords
        fn chord(&self, tick: i32) -> Pos2 {
            pos2(tick as f32 / 960.0 * self.page.zoom - self.page.along, self.row())
        }
        fn row(&self) -> f32 {
            // Two rows of controls, and half of the chords' own
            2.0 * (34.0 + 8.0) + ROW / 2.0
        }
        fn key(&mut self, key: Key) {
            self.draw(vec![Event::Key { key, physical_key: None, pressed: true, repeat: false, modifiers: Modifiers::NONE }]);
        }
        fn bass(&self) -> Vec<[i32; 4]> {
            self.song().parts.iter().find(|p| p.recipe.is_some()).unwrap().edit.clone().unwrap().notes
        }
    }

    #[test]
    fn chords_are_picked_and_deleted_in_the_picture_and_it_can_be_undone() {
        let mut d = Desk::new();
        assert_eq!(d.told(), "C | Am | F | G");
        let before = d.bass();
        d.click(d.chord(5000), Modifiers::NONE);
        assert_eq!((d.page.picked.clone(), d.page.tab == Tab::Chords), (Picked::from(1, 1), true));
        d.click(d.chord(9000), Modifiers::SHIFT);
        assert_eq!(d.page.picked.all, [1, 2].into());
        d.key(Key::Delete);
        d.settle();
        assert_eq!(d.told(), "C | C | C | G", "nothing after them moves");
        assert_ne!(d.bass(), before, "and the bass follows");
        d.page.step(true);
        d.settle();
        assert_eq!((d.told().as_str(), d.bass(), d.song().own.is_empty()), ("C | Am | F | G", before, true));
        assert_eq!(d.page.picked.all, [1, 2].into());
        let from = d.chord(1000);
        d.click(from, Modifiers::NONE);
        d.page.step(false);
        d.settle();
        assert_eq!(d.told(), "C | C | C | G");
        // Kept with the song
        let kept: Song = serde_json::from_str(&serde_json::to_string(&d.song()).unwrap()).unwrap();
        assert_eq!(kept.own, d.song().own);
    }

    #[test]
    fn an_edge_is_dragged_to_a_beat() {
        let mut d = Desk::new();
        let from = d.chord(3840) - Vec2::new(1.0, 0.0);
        d.draw(vec![Event::PointerMoved(from)]);
        d.button(from, true, Modifiers::NONE);
        for tick in [4200, 4600, 4850] {
            d.draw(vec![Event::PointerMoved(d.chord(tick))]);
        }
        assert!(d.song().own.is_empty(), "nothing changes until it's let go");
        d.button(d.chord(4850), false, Modifiers::NONE);
        d.settle();
        assert_eq!(d.told(), "C | C:1 Am:3 | F | G");
        assert_eq!(d.page.past.len(), 2, "one step for the part, and one for the drag");
    }

    #[test]
    fn a_typed_name_goes_to_the_chord_it_was_for() {
        let mut d = Desk::new();
        d.click(d.chord(5000), Modifiers::NONE);
        d.ctx.memory_mut(|m| m.request_focus(egui::Id::unique("heard chord")));
        d.draw(vec![]);
        d.key(Key::End);
        d.draw(vec![Event::Text("7".into())]);
        d.key(Key::Delete);
        assert_eq!(d.song().own.len(), 0, "a key pressed while typing deletes no chord");
        d.click(d.chord(9000), Modifiers::NONE);
        d.draw(vec![]);
        d.settle();
        assert_eq!((d.told().as_str(), d.page.picked.at), ("C | Am7 | F | G", 2));
        // One it can't read is silent, and says so
        let list = d.song().own;
        d.page.relay(false, list, |l| rename(l, 0, "H9"));
        d.settle();
        assert_eq!(d.reading().chords.iter().map(|c| c.ok).collect::<Vec<_>>(), [false, true, true, true]);
        assert!(d.bass().iter().all(|n| n[0] > 3000));
    }

    #[test]
    fn a_chord_can_have_a_style_and_undo_keeps_what_was_done_by_hand() {
        let mut d = Desk::new();
        let list = d.reading().chords.clone();
        let count = |d: &Desk| d.bass().iter().filter(|n| (3700..7500).contains(&n[0])).count();
        d.page.relay(false, list, |l| l[1].style = "jazz".into());
        d.settle();
        assert_eq!(count(&d), 4, "it walks under that chord");
        // A note changed on the Edit page since stays when something else is undone
        d.plugin.settings.song.lock().unwrap().parts.iter_mut().find(|p| p.recipe.is_some()).unwrap().edit.as_mut().unwrap().notes[0][2] = 30;
        d.page.step(true);
        assert_eq!((d.bass()[0][2], d.song().own.len()), (30, 0));
        // Another file has nothing to undo
        d.plugin.settings.song.lock().unwrap().born = fresh();
        d.draw(vec![]);
        assert!(d.page.past.is_empty() && d.page.future.is_empty());
    }

    #[test]
    fn a_vocal_gets_chords_that_suit_it_and_the_parts_follow() {
        let mut d = Desk::new();
        // It's sung through Midigen Mix, over the bar after the piano's first
        let line: Vec<_> = [64, 69, 68, 67].iter().enumerate().map(|(i, p)| [(i as i32 + 1) * 3840 + 50, 3300, *p, 90]).collect();
        let (piano, played) = (d.told(), d.bass());
        d.page.change(false, |s| {
            s.template = SUNG;
            s.vocal = Some(Vocal { name: "Lead Vocal".into(), channel: 0, notes: line.clone(), says: "Heard 4 notes.".into(), on: true });
        });
        d.settle();
        let first = d.reading();
        assert!(first.chords[0].rest() && first.chords[0].to == 3840 && first.chords.iter().all(|c| c.ok && !c.rubs), "{}", first.text);
        assert!(d.bass().iter().all(|n| n[0] > 3700) && d.bass() != played);
        // A chord that clashes is marked, and mended by itself
        d.page.relay(false, first.chords.clone(), |l| rename(l, 1, "Eb"));
        d.settle();
        assert_eq!(d.reading().chords.iter().map(|c| c.rubs).collect::<Vec<_>>(), first.chords.iter().enumerate().map(|(i, _)| i == 1).collect::<Vec<_>>());
        let fit = |d: &mut Desk, take: u32| {
            let was = d.song().own;
            d.page.jobs.send(Job::Suit(was.clone(), vec![], take)).unwrap();
            let end = Instant::now() + Duration::from_secs(10);
            while d.song().own == was {
                assert!(Instant::now() < end, "nothing changed");
                d.draw(vec![]);
                std::thread::sleep(Duration::from_millis(10));
            }
            d.settle();
            was.iter().zip(&d.song().own).filter(|(a, b)| a.n != b.n).count()
        };
        assert_eq!(fit(&mut d, 0), 1);
        assert!(d.reading().chords.iter().all(|c| !c.rubs));
        let steps = d.page.past.len();
        assert!(fit(&mut d, 1) > 1, "a shuffle changes more");
        assert!(d.reading().chords.iter().all(|c| !c.rubs));
        assert_eq!(d.page.past.len(), steps + 1);
        // All the way back to the piano, though not past the bass being added
        while d.page.past.len() > 1 {
            d.page.step(true);
        }
        d.settle();
        assert_eq!((d.told(), d.bass(), d.song().vocal), (piano, played, None));
    }

    #[test]
    fn a_track_that_is_only_a_tune_gets_chords_and_keeps_up_with_it() {
        let mut d = Desk::new();
        let mut tune = Part { name: "Tune".into(), inst: "lead".into(), ..Part::new(4) };
        tune.notes = [64, 69, 68, 67].iter().enumerate().map(|(i, p)| [i as i32 * 3840, 3300, *p, 90]).collect();
        d.plugin.settings.song.lock().unwrap().put(tune, 90.0);
        d.page.change(false, |s| {
            s.template = 4;
            s.vocal = Some(Vocal { name: "Tune".into(), channel: 4, notes: vec![], says: String::new(), on: true });
        });
        let wait = |d: &mut Desk, n: usize| {
            let end = Instant::now() + Duration::from_secs(10);
            while d.song().vocal.unwrap().notes.len() != n {
                assert!(Instant::now() < end, "it wasn't heard");
                d.draw(vec![]);
                std::thread::sleep(Duration::from_millis(10));
            }
            // The page may still have what it was told before
            let told = |d: &Desk| d.plugin.shared.view.lock().unwrap().reading.as_ref().is_some_and(|r| r.length == n as i32 * 3840);
            while !told(&d) {
                assert!(Instant::now() < end, "the page wasn't told");
                std::thread::sleep(Duration::from_millis(10));
            }
            d.settle();
        };
        wait(&mut d, 4);
        assert!(d.reading().chords.iter().all(|c| c.ok && !c.rubs && !c.rest()), "{}", d.told());
        // Played in again, a bar longer
        let mut s = d.plugin.settings.song.lock().unwrap();
        s.parts.iter_mut().find(|p| p.channel == 4).unwrap().notes.push([4 * 3840, 3300, 65, 90]);
        s.touch();
        drop(s);
        wait(&mut d, 5);
    }
}
