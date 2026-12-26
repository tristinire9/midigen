//! The Create page: chords into parts, played in time with the song.
use crate::Settings;
use crate::advice::Named;
use crate::brain::{Job, Shared};
use crate::create::{common_asks, Chord, Choices, Made, Player, Sketch, Tune};
use crate::mixpage::{BAR, choose, soft};
use crate::edit::Edit;
use crate::song::Part;
use crate::view::{UNDER, View};
use crate::window::{FIELD, Page, INK, LINE, PINK, RED, SOFT, bold, menu_button, pick};
use crossbeam::channel::Sender;
use egui::{self, Align, Align2, Color32, ComboBox, FontFamily, FontId, Label, Layout, Rect, RichText, ScrollArea, Sense, Slider, Stroke, TextEdit, Vec2, pos2};
use std::collections::BTreeSet;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const COLOURS: [Color32; 6] = [
    Color32::from_rgb(0xff, 0x61, 0x76), Color32::from_rgb(0x7a, 0xa9, 0xff), Color32::from_rgb(0xf0, 0xae, 0x48),
    Color32::from_rgb(0xb7, 0x97, 0xf5), Color32::from_rgb(0x4c, 0xc7, 0xcc), Color32::from_rgb(0xc9, 0xbf, 0xc3),
];
const STRENGTH: [(f32, &str); 4] = [(0.0, "Off"), (0.5, "Light"), (1.0, "Natural"), (1.5, "Strong")];
const BUSY: [(u8, &str); 3] = [(0, "Sparse"), (1, "Medium"), (2, "Busy")];
const OCTAVES: [(i32, &str); 5] = [(-2, "−2"), (-1, "−1"), (0, "Normal"), (1, "+1"), (2, "+2")];
const GAPS: [(u32, &str); 4] = [(40, "40 ms, quick"), (90, "90 ms, connected"), (140, "140 ms, natural"), (220, "220 ms, dry")];
const CHANGES: [(&str, &str); 3] = [("chord", "With each chord"), ("bar", "Every bar too"), ("half", "Every half bar too")];
const SENDS: [(&str, &str); 2] = [("cc", "Pedal data"), ("notes", "Longer notes instead")];

// Text boxes are known by name. By their place on the page, a message appearing above one would make
// it another box, and what's being typed would be lost.
const TEXT: &str = "chords";

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Chords,
    Parts,
    Feel,
    Pedal,
    Song,
}
/// One channel each, with drums on 10
const MOST_PARTS: usize = 15;
const TABS: [(Tab, &str); 5] = [(Tab::Chords, "Chords"), (Tab::Parts, "Parts"), (Tab::Feel, "Feel"), (Tab::Pedal, "Pedal and fades"), (Tab::Song, "In your song")];

/// The selected chords. There's always at least one.
#[derive(Clone, Debug, PartialEq)]
pub struct Picked {
    /// The one clicked last
    pub at: usize,
    /// All of them, that one included
    pub all: BTreeSet<usize>,
}

impl Default for Picked {
    fn default() -> Self {
        Self::from(0, 1)
    }
}

impl Picked {
    pub fn from(at: usize, count: usize) -> Self {
        Self { at, all: (at..at + count.max(1)).collect() }
    }
    fn first(&self) -> usize {
        self.all.first().copied().unwrap_or(self.at)
    }
    fn last(&self) -> usize {
        self.all.last().copied().unwrap_or(self.at)
    }
    /// Drops any that have gone
    pub fn fit(&mut self, count: usize) {
        self.all.retain(|i| *i < count);
        if !self.all.contains(&self.at) {
            *self = Self::from(self.all.first().copied().unwrap_or(self.at.min(count.saturating_sub(1))), 1);
        }
    }
    /// Shift takes everything from the last one clicked, and Ctrl or Cmd adds or drops one
    pub fn click(&mut self, i: usize, shift: bool, command: bool) {
        if shift {
            self.all = (self.at.min(i)..=self.at.max(i)).collect();
        } else if !command {
            *self = Self::from(i, 1);
        } else if self.all.insert(i) {
            self.at = i;
        } else if self.all.len() > 1 {
            self.all.remove(&i);
            if self.at == i {
                self.at = self.first();
            }
        }
    }
    /// Moves the selected chords one place
    fn shift(&mut self, chords: &mut [Chord], left: bool) {
        let to = |i: usize| if left { i - 1 } else { i + 1 };
        // The one in front goes first, so none is stepped over twice
        let mut order: Vec<_> = self.all.iter().copied().collect();
        if !left {
            order.reverse();
        }
        for i in order {
            chords.swap(i, to(i));
        }
        *self = Self { at: to(self.at), all: self.all.iter().map(|i| to(*i)).collect() };
    }
}

pub struct CreatePage {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    tab: Tab,
    asked: bool,
    /// The chords being edited
    picked: Picked,
    /// The text cursor is ahead of every chord, so the next one added goes there
    first: bool,
    /// How many chords start before the text cursor, and how many there are, while there is a cursor
    cursor: Option<(usize, usize)>,
    /// The Chords tab shows what each instrument plays, instead of the chords as text
    playing: bool,
    /// The part whose details are open
    open: Option<u32>,
    /// Chords as they're being typed
    typed: Option<String>,
    takes: u32,
    /// Each with the chords that were selected then
    past: Vec<(Sketch, Picked)>,
    future: Vec<(Sketch, Picked)>,
    /// The sketch as last drawn, and when it last changed
    last: Option<Sketch>,
    last_picked: Picked,
    at: Option<Instant>,
    view: View,
    /// The chord the picture last went to, and where that was
    seen: Option<(usize, i32, i32)>,
}

fn names<T>(list: &[T], of: impl Fn(&T) -> (&String, &String)) -> Vec<Named> {
    list.iter().map(|x| { let (id, name) = of(x); Named { id: id.clone(), name: name.clone() } }).collect()
}

/// A row of tabs
pub fn tabs<T: PartialEq + Copy>(ui: &mut egui::Ui, now: &mut T, list: &[(T, &str)]) {
    for (tab, name) in list {
        let on = *now == *tab;
        let b = egui::Button::new(RichText::new(*name).color(if on { INK } else { SOFT })).fill(if on { FIELD } else { Color32::TRANSPARENT }).stroke(Stroke::new(1.0, if on { SOFT } else { Color32::TRANSPARENT }));
        if ui.add(b).clicked() {
            *now = *tab;
        }
    }
}

/// `pick`, for choices kept as text
fn pick_text(ui: &mut egui::Ui, id: &str, width: f32, now: &mut String, list: &[(&'static str, &str)]) {
    let mut n = list.iter().position(|x| x.0 == now.as_str()).unwrap_or(0);
    let shown: Vec<_> = list.iter().enumerate().map(|(i, x)| (i, x.1)).collect();
    pick(ui, id, width, &mut n, &shown);
    if *now != list[n].0 {
        *now = list[n].0.into();
    }
}

fn plain(n: f64) -> String {
    format!("{}", (n * 100.0).round() / 100.0)
}

/// A part with its instrument's usual settings
fn fresh_part(c: &Choices, inst: &str, id: u32) -> Option<Player> {
    let i = c.instruments.iter().find(|i| i.id == inst)?;
    Some(Player { id, inst: i.id.clone(), style: i.style.clone(), density: 1, octave: 0, level: 100, pedal: i.pedal, mute: false, channel: 0 })
}

/// Swaps a part's instrument, keeping what still makes sense
fn swap(c: &Choices, p: &mut Player, inst: &str) {
    if let Some(new) = fresh_part(c, inst, p.id) {
        let drums = |id: &str| c.instruments.iter().any(|i| i.id == id && i.drums);
        let channel = if drums(&p.inst) == drums(inst) { p.channel } else { 0 };
        *p = Player { level: p.level, density: p.density, mute: p.mute, channel, ..new };
    }
}

/// Keeps every part on the channel it's playing on now, which its instrument is listening to
fn settle(tune: &mut Tune, made: &Made) {
    for p in &mut tune.parts {
        if let Some(x) = made.parts.iter().find(|x| x.id == p.id) {
            p.channel = x.channel;
        }
    }
}

/// Deletes a part. Without settling first, those after it would move up a channel.
fn remove(tune: &mut Tune, made: Option<&Made>, id: u32) {
    if let Some(m) = made {
        settle(tune, m);
    }
    tune.parts.retain(|p| p.id != id);
    // Its number may go to a new part, which shouldn't inherit what this one was asked
    for c in &mut tune.chords {
        c.parts.remove(&id);
    }
}

/// A chord's name and the bass note written after it, if any: G/F# is G and F#, and C6/9 has none
pub fn split_bass(name: &str) -> (&str, &str) {
    match name.rsplit_once('/') {
        Some((chord, bass)) if bass.trim().starts_with(|c: char| matches!(c, 'A'..='G' | 'a'..='g')) => (chord.trim(), bass.trim()),
        _ => (name.trim().trim_end_matches('/').trim_end(), ""),
    }
}

/// How many of the chords in a text start before the cursor, as `chordsBefore` in `src/theory.js`
fn chords_before(text: &str, cursor: usize) -> usize {
    let text: Vec<char> = text.chars().collect();
    let gap = |c: char| c.is_whitespace() || c == '|';
    // Whether what's written from here is only a note, as a chord's bass is
    let note = |at: usize| {
        let end = at + 1 + text.get(at + 1).is_some_and(|c| "#b♯♭".contains(*c)) as usize;
        text.get(end).is_none_or(|c| gap(*c) || *c == ':')
    };
    let (mut n, mut inside, mut slash) = (0, false, false);
    for (at, &c) in text.iter().enumerate().take(cursor) {
        if gap(c) {
            inside = false;
            // A slash with a space after it still waits for its bass note
            slash &= c == ' ';
            continue;
        }
        // Anything that can't begin a chord is skipped when the text is read
        if !inside && !(slash && note(at)) && matches!(c, 'A'..='G' | 'a'..='g' | '%' | 'N' | 'n' | 'R' | 'r') {
            n += 1;
        }
        inside = true;
        slash = c == '/';
    }
    n
}

impl CreatePage {
    pub fn new(settings: Arc<Settings>, shared: Arc<Shared>, jobs: Sender<Job>) -> Self {
        Self { settings, shared, jobs, tab: Tab::Chords, asked: false, picked: Picked::default(), first: false, cursor: None, playing: false, open: None, typed: None, takes: 0, past: vec![], future: vec![], last: None, last_picked: Picked::default(), at: None, view: View::default(), seen: None }
    }

    /// Notices changes, whoever made them, so they can be undone. One drag of a slider is one step.
    fn remember(&mut self, now: &Sketch) {
        match &self.last {
            Some(last) if last.same(now) => {
                self.last_picked = self.picked.clone();
                return;
            }
            Some(last) if last.tune.is_some() => {
                if self.at.is_none_or(|t| t.elapsed() > Duration::from_millis(800)) {
                    self.past.push((last.clone(), self.last_picked.clone()));
                    if self.past.len() > 100 {
                        self.past.remove(0);
                    }
                }
                self.future.clear();
                self.at = Some(Instant::now());
            }
            _ => {}
        }
        self.last = Some(now.clone());
        self.last_picked = self.picked.clone();
    }

    fn step(&mut self, back: bool) {
        let (from, to) = if back { (&mut self.past, &mut self.future) } else { (&mut self.future, &mut self.past) };
        if let (Some((s, picked)), Some(last)) = (from.pop(), self.last.take()) {
            to.push((last, std::mem::replace(&mut self.picked, picked)));
            self.last_picked = self.picked.clone();
            let mut real = self.settings.sketch.lock().unwrap();
            *real = s;
            real.touch();
            self.last = Some(real.clone());
            self.at = None;
            self.typed = None;
        }
    }

    fn ask_save(&self, title: &str, each: bool, only: Option<u32>) {
        // Made here because Mac wants its windows started from this thread; waited for on another
        let jobs = self.jobs.clone();
        if each {
            let chosen = rfd::AsyncFileDialog::new().pick_folder();
            std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::SaveEach(f.path().into()))));
        } else {
            let name = title.chars().filter(|c| c.is_alphanumeric() || " -_".contains(*c)).collect::<String>().trim().replace(' ', "-").to_lowercase();
            let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid"]).set_file_name(format!("{}.mid", if name.is_empty() { "midigen" } else { &name })).save_file();
            std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::SaveMade(f.path().into(), only))));
        }
    }

    /// Draws the page. Returns the page to go to, if any.
    pub fn ui(&mut self, ui: &mut egui::Ui) -> Option<Page> {
        let (mut back, mut step) = (None, None);
        // Work on a copy, so the lock isn't held while drawing
        let mut s = self.settings.sketch.lock().unwrap().clone();
        self.remember(&s);
        let was = s.clone();
        let (choices, made, says, added) = {
            let mut v = self.shared.view.lock().unwrap();
            // Only once the sketch read above has them
            let here = v.added.is_some_and(|(from, count)| s.tune.as_ref().is_some_and(|t| t.chords.len() >= from + count));
            (v.choices.clone(), v.made.clone(), v.create_says.clone(), if here { v.added.take() } else { None })
        };
        if let Some((from, count)) = added {
            self.picked = Picked::from(from, count);
            self.first = false;
        }
        ui.horizontal(|ui| {
            back = menu_button(ui).then_some(Page::Menu);
            ui.label(bold("Create", 20.0));
            ui.add_space(8.0);
            ui.checkbox(&mut s.plays, "Play in the song").on_hover_text("Each part goes out on its own MIDI channel. See In your song.");
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.menu_button(bold("Save MIDI", 15.0), |ui| {
                    let title = s.tune.as_ref().map_or("", |t| t.title.as_str());
                    if ui.button("One file, a track per part").clicked() {
                        self.ask_save(title, false, None);
                        ui.close();
                    }
                    if ui.button("A file for each part").clicked() {
                        self.ask_save(title, true, None);
                        ui.close();
                    }
                });
                if ui.add_enabled(!self.future.is_empty(), egui::Button::new("Redo")).clicked() {
                    step = Some(false);
                }
                if ui.add_enabled(!self.past.is_empty(), egui::Button::new("Undo")).clicked() {
                    step = Some(true);
                }
            });
        });
        let (Some(c), Some(tune)) = (choices, &mut s.tune) else {
            if !self.asked && s.tune.is_none() {
                self.asked = true;
                let _ = self.jobs.send(Job::Start("lateNight".into()));
            }
            return back;
        };
        self.picked.fit(tune.chords.len());

        ui.horizontal(|ui| {
            ui.label("Mood");
            if let Some(m) = choose(ui, "mood", 110.0, &tune.mood, &c.moods) {
                tune.mood = m;
                self.takes = 0;
            }
            ui.label("Groove");
            if let Some(g) = choose(ui, "groove", 140.0, &tune.groove, &names(&c.grooves, |g| (&g.id, &g.name))) {
                tune.swing = c.grooves.iter().find(|x| x.id == g).map_or(50, |x| x.swing);
                tune.groove = g;
            }
            ui.label("Beat");
            if let Some(b) = choose(ui, "beat", 150.0, &tune.beat, &names(&c.beats, |b| (&b.id, &b.name))) {
                // Chords keep their number of bars, and still change on beats
                let _ = self.jobs.send(Job::Beat(b));
            }
            if ui.button("New take").on_hover_text("Plays the same song a little differently").clicked() {
                tune.seed = tune.seed.wrapping_add(1) % 1_000_000;
            }
        });
        if let Some(m) = &made {
            let start = (s.bar - 1).max(0) * self.shared.bar();
            let now = f64::from_bits(self.shared.beat.load(Ordering::Relaxed)) * 960.0 - start as f64;
            let head = (s.plays && now >= 0.0 && now < m.whole as f64).then(|| now % m.length.max(1) as f64);
            // Goes to a chord that's added, moved or brought back, once it's in the picture
            let place = |at: usize| m.chords.get(at).filter(|_| m.chords.len() == tune.chords.len()).map(|c| (at, c.from, c.to));
            if let Some(now) = place(self.picked.at).filter(|now| self.seen != Some(*now)) {
                self.seen = Some(now);
                self.view.reveal(now.1, now.2);
            }
            if stage(ui, &mut self.view, tune, m, &c, &mut self.picked, head) {
                self.first = false;
                self.seen = place(self.picked.at); // clicked, so it's in sight
            }
        }
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            tabs(ui, &mut self.tab, &TABS);
            if let Some(m) = &made {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    self.view.buttons(ui);
                    ui.add_space(6.0);
                    let bar = 3840 * m.meter.0 / m.meter.1.max(1);
                    let n = plain(m.length as f64 / bar as f64);
                    soft(ui, format!("{}, {n} bar{}", m.key, if n == "1" { "" } else { "s" }));
                });
            }
        });
        ScrollArea::vertical().id_salt("create").auto_shrink(false).show(ui, |ui| {
            ui.set_max_width(ui.available_width() - BAR);
            if !says.is_empty() {
                ui.add(Label::new(RichText::new(&says).color(if says.starts_with("Saved") || says.starts_with("Read") { SOFT } else { PINK })).wrap());
            }
            match self.tab {
                Tab::Chords => self.chords(ui, tune, &c, made.as_deref()),
                Tab::Parts => {
                    let start = (s.bar - 1).max(0) * self.shared.bar();
                    if self.parts(ui, tune, &c, made.as_deref(), start) {
                        back = Some(Page::Edit);
                    }
                }
                Tab::Feel => feel(ui, tune, &c),
                Tab::Pedal => pedal(ui, tune, &c, made.as_deref()),
                Tab::Song => song(ui, tune, &mut s.bar, &mut s.repeat, &self.shared, made.as_deref()),
            }
        });

        if let Some(undo) = step {
            self.step(undo);
        } else if !s.same(&was) {
            let real: &Mutex<Sketch> = &self.settings.sketch;
            let mut real = real.lock().unwrap();
            // Something else was asked for in the meantime, such as new chords: that stands
            if real.rev == was.rev {
                *real = s;
                real.touch();
            }
        }
        back
    }

    fn chords(&mut self, ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, made: Option<&Made>) {
        let beat = c.beats.iter().find(|b| b.id == tune.beat);
        let (bar, unit) = beat.map_or((4.0, 1.0), |b| (b.bar, b.unit));
        ui.horizontal(|ui| {
            tabs(ui, &mut self.playing, &[(false, "Write the chords"), (true, "What each instrument plays")]);
            if self.playing && ui.add_enabled(self.picked.all.len() < tune.chords.len(), egui::Button::new("Select all")).clicked() {
                self.picked.all = (0..tune.chords.len()).collect();
            }
        });
        if self.playing {
            (self.typed, self.cursor) = (None, None);
            return asks(ui, tune, c, made, &self.picked);
        }
        let mut text = self.typed.clone().or(made.map(|m| m.text.clone())).unwrap_or_default();
        let out = TextEdit::multiline(&mut text).id(egui::Id::unique(TEXT)).desired_rows(2).desired_width(f32::INFINITY).margin(egui::Margin::symmetric(10, 6)).font(FontId::proportional(16.0)).show(ui);
        let r = out.response.response;
        r.clone().on_hover_text("Bars split by |   % repeats   C:3 lasts 3 beats   NC is silence");
        if r.changed() {
            let _ = self.jobs.send(Job::Read(text.clone()));
        }
        if let Some(cursor) = out.cursor_range.filter(|_| r.has_focus()) {
            // The chord the cursor is in or after is the selected one, so a chord added goes in at the cursor
            let n = chords_before(&text, cursor.primary.index.0);
            // Only when it moves, or what's typed has become chords, or several couldn't stay selected
            let now = (n, tune.chords.len());
            if self.cursor.replace(now) != Some(now) {
                self.first = n == 0;
                self.picked = Picked::from(n.saturating_sub(1).min(tune.chords.len().saturating_sub(1)), 1);
            }
        } else {
            self.cursor = None;
        }
        self.typed = r.has_focus().then_some(text);
        ui.horizontal_wrapped(|ui| {
            if ui.button("Suggest some").on_hover_text("Adds chords after the selected one that go with your progression. Undo, then click again for another idea.").clicked() {
                let _ = self.jobs.send(Job::Suggest(self.picked.all.iter().copied().collect(), self.takes));
                self.takes = self.takes.wrapping_add(1);
            }
            if ui.add_enabled(self.picked.all.len() < tune.chords.len(), egui::Button::new("Select all")).clicked() {
                self.picked.all = (0..tune.chords.len()).collect();
            }
            ui.menu_button("Start over", |ui| {
                soft(ui, "Replaces everything with a sketch");
                for n in &c.starters {
                    if ui.button(&n.name).clicked() {
                        let _ = self.jobs.send(Job::Start(n.id.clone()));
                        self.picked = Picked::default();
                        ui.close();
                    }
                }
            });
            let many = self.picked.all.len();
            soft(ui, if many > 1 { format!("{many} selected") } else if tune.chords.len() > 1 { "Shift-click for more".into() } else { String::new() });
        });
        let Some(m) = made else { return };
        ui.horizontal_wrapped(|ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            soft(ui, "Add");
            for n in &m.palette {
                if ui.button(n).clicked() {
                    let at = if self.first { 0 } else { (self.picked.last() + 1).min(tune.chords.len()) };
                    let usual = common_asks(&tune.chords);
                    tune.chords.insert(at, Chord { n: n.clone(), len: bar, ..usual });
                    self.picked = Picked::from(at, 1);
                    self.first = false;
                }
            }
        });
        ui.separator();
        // The buttons above may have changed what's there
        self.picked.fit(tune.chords.len());
        let several = self.picked.all.len() > 1;
        let all = self.picked.all.clone();
        // The first chord is always on the beat, so timing is for the others
        let timed = Some(self.picked.at).filter(|i| *i > 0).or(all.iter().copied().find(|i| *i > 0));
        let mut nudge = timed.and_then(|i| tune.chords.get(i)).map_or(0, |c| (c.nudge * 8.0).round() as i32);
        let (mut new_len, mut new_nudge, mut new_bass) = (None, None, None::<String>);
        let Some(chord) = tune.chords.get_mut(self.picked.at) else { return };
        ui.horizontal(|ui| {
            ui.label("Chord");
            ui.add_enabled(!several, TextEdit::singleline(&mut chord.n).id(egui::Id::unique("chord name")).desired_width(110.0).margin(egui::Margin::symmetric(8, 6)));
            ui.label("Bass");
            let bass = split_bass(&chord.n).1.to_string();
            ComboBox::from_id_salt("bass").width(64.0).height(260.0).selected_text(if bass.is_empty() { "Root" } else { &bass }).show_ui(ui, |ui| {
                if ui.selectable_label(bass.is_empty(), "Root").clicked() {
                    new_bass = Some(String::new());
                }
                for b in &m.basses {
                    if ui.selectable_label(*b == bass, b).clicked() {
                        new_bass = Some(b.clone());
                    }
                }
            }).response.on_hover_text("The note at the bottom of the chord, as in G/F#");
            ui.label(if unit == 0.5 { "Eighths" } else { "Beats" });
            let mut len = chord.len / unit;
            if ui.add(egui::DragValue::new(&mut len).range(0.5..=64.0).speed(0.05).max_decimals(2)).changed() {
                new_len = Some(((len * 2.0).round() / 2.0 * unit).clamp(0.25, 64.0));
            }
            ui.label("Timing");
            let n = &mut nudge;
            ui.spacing_mut().slider_width = 90.0;
            if ui.add_enabled(timed.is_some(), Slider::new(n, -4..=4).show_value(false)).changed() {
                new_nudge = Some(*n as f64 / 8.0);
            }
            let by = ["a 32nd", "a 16th", "a dotted 16th", "an eighth"];
            let n = nudge;
            soft(ui, if timed.is_none() { "Always on the beat".into() } else if n == 0 { "On the beat".to_string() } else { format!("{} {}", by[n.unsigned_abs() as usize - 1], if n < 0 { "early" } else { "late" }) });
        });
        for &i in &all {
            let c = &mut tune.chords[i];
            c.len = new_len.unwrap_or(c.len);
            // Silence has no bass
            if let Some(b) = new_bass.as_ref().filter(|_| c.n.trim().starts_with(|x: char| matches!(x, 'A'..='G' | 'a'..='g'))) {
                let plain = split_bass(&c.n).0;
                c.n = if b.is_empty() { plain.into() } else { format!("{plain}/{b}") };
            }
            if i > 0 {
                c.nudge = new_nudge.unwrap_or(c.nudge);
            }
        }
        ui.horizontal(|ui| {
            let many = tune.chords.len();
            let (left, right) = (self.picked.first() > 0, self.picked.last() + 1 < many);
            let mut done = false; // one change at a time
            if ui.add_enabled(left, egui::Button::new("Move left")).clicked() {
                self.picked.shift(&mut tune.chords, true);
                done = true;
                self.first = false;
            }
            if ui.add_enabled(right, egui::Button::new("Move right")).clicked() && !done {
                self.picked.shift(&mut tune.chords, false);
                done = true;
            }
            if ui.button("Duplicate").clicked() && !done {
                let at = self.picked.last() + 1;
                let copies: Vec<_> = all.iter().map(|i| tune.chords[*i].clone()).collect();
                self.picked = Picked::from(at, copies.len());
                tune.chords.splice(at..at, copies);
                done = true;
            }
            if ui.add_enabled(all.len() < many, egui::Button::new("Delete")).clicked() && !done {
                let mut i = 0;
                tune.chords.retain(|_| (!all.contains(&i), i += 1).0);
                self.picked = Picked::from(self.picked.first().min(tune.chords.len() - 1), 1);
            }
            if all.iter().any(|i| m.chords.get(*i).is_some_and(|c| !c.ok)) {
                ui.label(RichText::new("Can’t read it, so it’s silent").color(PINK));
            }
        });
    }

    fn parts(&mut self, ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, made: Option<&Made>, start: i32) -> bool {
        let mut by_hand = None;
        let instruments = names(&c.instruments, |i| (&i.id, &i.name));
        let mut gone = None;
        let several = tune.parts.len() > 1;
        for (i, p) in tune.parts.iter_mut().enumerate() {
            let Some(kind) = c.instruments.iter().find(|k| k.id == p.inst) else { continue };
            let open = self.open == Some(p.id);
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 7.0;
                let (area, _) = ui.allocate_exact_size(Vec2::splat(12.0), Sense::hover());
                ui.painter().rect_filled(area, 3.0, if p.mute { LINE } else { COLOURS[i % 6] });
                if let Some(inst) = choose(ui, ("inst", p.id), 175.0, &p.inst, &instruments) {
                    swap(c, p, &inst);
                }
                let usual = made.and_then(|m| m.parts.iter().find(|x| x.id == p.id)).map_or(0, |x| x.channel);
                ComboBox::from_id_salt(("channel", p.id)).width(74.0).height(240.0).selected_text(format!("Ch {}", if p.channel > 0 { p.channel } else { usual })).show_ui(ui, |ui| {
                    ui.selectable_value(&mut p.channel, 0, "Usual");
                    for n in 1..=16 {
                        ui.selectable_value(&mut p.channel, n, format!("Ch {n}"));
                    }
                });
                let mute = egui::Button::new("Mute").fill(if p.mute { RED } else { FIELD });
                if ui.add(mute).clicked() {
                    p.mute = !p.mute;
                }
                if ui.button(if open { "Less" } else { "More" }).clicked() {
                    self.open = if open { None } else { Some(p.id) };
                }
                if ui.add_enabled(several, egui::Button::new("Delete")).on_hover_text("Takes this part out. Undo brings it back.").on_disabled_hover_text("A song needs at least one part").clicked() {
                    gone = Some(p.id);
                }
            });
            if open {
                ui.horizontal(|ui| {
                    ui.add_space(20.0);
                    pick(ui, ("density", p.id), 84.0, &mut p.density, &BUSY);
                    if !kind.drums {
                        ui.label("Octave");
                        pick(ui, ("octave", p.id), 84.0, &mut p.octave, &OCTAVES);
                    }
                    ui.label("Level");
                    ui.spacing_mut().slider_width = 80.0;
                    ui.add(Slider::new(&mut p.level, 30..=140).step_by(5.0).suffix("%"));
                    if !kind.drums {
                        ui.checkbox(&mut p.pedal, "Pedal").on_hover_text("The sustain pedal, played with each chord");
                    }
                });
                ui.horizontal(|ui| {
                    ui.add_space(20.0);
                    if ui.button("Save this part").clicked() {
                        self.ask_save(&kind.name, false, Some(p.id));
                    }
                    let heard = made.and_then(|m| m.parts.iter().find(|x| x.id == p.id)).filter(|x| !x.mute);
                    if ui.add_enabled(heard.is_some(), egui::Button::new("Edit by hand")).on_hover_text("Moves it to the Edit page, to change its notes and curves").clicked() && let Some(x) = heard {
                        if self.hand_over(x, &p.inst, start) {
                            by_hand = Some(p.id);
                        }
                    }
                    if kind.fades {
                        soft(ui, "Held notes swell and fade like its players’ do.");
                    }
                });
            }
        }
        if let Some(id) = gone.filter(|_| several) {
            remove(tune, made, id);
        }
        ui.horizontal(|ui| {
            if tune.parts.len() >= MOST_PARTS {
                soft(ui, "That’s as many parts as it can play");
                return;
            }
            // Listed apart, or the orchestra is a long scroll away
            let (orchestra, band): (Vec<_>, Vec<_>) = c.instruments.iter().cloned().partition(|i| i.family == "Orchestra");
            for (says, list) in [("Add a part", band), ("Add from the orchestra", orchestra)] {
                soft(ui, says);
                if let Some(inst) = choose(ui, says, 175.0, "", &names(&list, |i| (&i.id, &i.name))) {
                    let id = tune.parts.iter().map(|p| p.id).max().unwrap_or(0) + 1;
                    tune.parts.extend(fresh_part(c, &inst, id));
                }
            }
        });
        if let (Some(id), Some(m)) = (by_hand, made) {
            // The others stay on the channels their instruments are listening to
            settle(tune, m);
            if let Some(p) = tune.parts.iter_mut().find(|p| p.id == id) {
                (p.mute, p.channel) = (true, 0);
            }
        }
        by_hand.is_some()
    }

    /// Gives a made part to the Edit page, where it plays from now on
    fn hand_over(&self, x: &crate::create::MadePart, inst: &str, start: i32) -> bool {
        let on = self.shared.made_on();
        let mut song = self.settings.song.lock().unwrap();
        let taken = song.parts.iter().any(|p| p.channel == x.channel);
        let Some(channel) = (if taken { song.free_channel(&on) } else { Some(x.channel) }) else { return false };
        let notes = x.notes.iter().map(|n| [n[0] + start, n[1], n[2], n[3]]).collect();
        let cc = x.cc.iter().map(|e| [e[0] + start, e[1], e[2]]).collect();
        let part = Part { name: x.name.clone(), inst: inst.into(), edit: Some(Edit { notes, cc, on: true }), ..Part::new(channel) };
        let bpm = self.shared.bpm().unwrap_or(120.0);
        song.put(part, bpm);
        self.shared.open_on.store(channel as u32, Ordering::Relaxed);
        true
    }
}

fn feel(ui: &mut egui::Ui, tune: &mut Tune, c: &Choices) {
    let six = c.beats.iter().any(|b| b.id == tune.beat && b.meter.1 == 8);
    ui.spacing_mut().slider_width = 200.0;
    egui::Grid::new("feel").num_columns(3).spacing(Vec2::new(14.0, 10.0)).show(ui, |ui| {
        ui.label("Human feel");
        ui.add(Slider::new(&mut tune.human, 0..=100).step_by(5.0));
        soft(ui, match tune.human { 0 => "On the grid", 1..50 => "Tighter than real players", 50 => "Like the players it was measured from", _ => "Looser than real players" });
        ui.end_row();
        ui.label("Swing");
        ui.add_enabled(!six, Slider::new(&mut tune.swing, 50..=72).suffix("%"));
        soft(ui, if six { "Not in 6/8" } else if tune.swing == 50 { "Straight" } else { "Off-beats come late" });
        ui.end_row();
        ui.label("Key");
        if let Some(k) = choose(ui, "key", 200.0, &tune.key, &c.keys) {
            tune.key = k;
        }
        soft(ui, "For melodies, walking bass and suggestions");
        ui.end_row();
    });
    ui.checkbox(&mut tune.colour, "Enrich plain chords to suit the mood");
}

fn number(ui: &mut egui::Ui, v: &mut u8, most: u8) {
    ui.add(egui::DragValue::new(v).range(0..=most));
}

fn pedal(ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, made: Option<&Made>) {
    let p = &mut tune.pedal;
    egui::Grid::new("pedal").num_columns(4).spacing(Vec2::new(14.0, 8.0)).show(ui, |ui| {
        ui.label("Sustain pedal");
        pick_text(ui, "out", 185.0, &mut p.out, &SENDS);
        ui.label("Changes");
        pick_text(ui, "change", 160.0, &mut p.change, &CHANGES);
        ui.end_row();
        let on = p.out == "cc";
        ui.label("Goes out on (CC)");
        ui.horizontal(|ui| {
            ui.add_enabled_ui(on, |ui| {
                number(ui, &mut p.cc, 119);
                if let Some(cc) = choose(ui, "ccPick", 130.0, &p.cc.to_string(), &c.pedals) {
                    p.cc = cc.parse().unwrap_or(64);
                }
            });
        });
        ui.label("Back down after");
        pick(ui, "gap", 160.0, &mut p.gap, &GAPS);
        ui.end_row();
        ui.label("Down and up values");
        ui.horizontal(|ui| {
            ui.add_enabled_ui(on, |ui| {
                number(ui, &mut p.on, 127);
                number(ui, &mut p.off, 127);
            });
        });
        ui.label("");
        ui.add_enabled_ui(on, |ui| ui.checkbox(&mut p.smooth, "Gradual movement"));
        ui.end_row();
        ui.label("Swells and fades");
        pick(ui, "strength", 185.0, &mut tune.fades.amount, &STRENGTH);
        ui.label("Go out on");
        if let Some(cc) = choose(ui, "fadeCc", 160.0, &tune.fades.cc.to_string(), &c.fades) {
            tune.fades.cc = cc.parse().unwrap_or(11);
        }
        ui.end_row();
    });
    if let Some(m) = made {
        soft(ui, &m.pedal);
    }
    soft(ui, "Strings, brass, winds, pads and organ swell like their players. If you hear no change, try the mod wheel.");
}

fn song(ui: &mut egui::Ui, tune: &mut Tune, bar: &mut i32, repeat: &mut u32, shared: &Shared, made: Option<&Made>) {
    ui.horizontal(|ui| {
        ui.label("Starts at bar");
        ui.add(egui::DragValue::new(bar).range(1..=999));
        if ui.button("Use the playhead").clicked() {
            let beat = f64::from_bits(shared.beat.load(Ordering::Relaxed));
            *bar = ((beat * 960.0 / shared.bar() as f64 + 0.001).floor() as i32 + 1).clamp(1, 999);
        }
        ui.add_space(8.0);
        ui.label("Goes round");
        let times = if *repeat == 1 { " time" } else { " times" };
        ui.add(egui::DragValue::new(repeat).range(1..=64).suffix(times)).on_hover_text("Each time round is played a little differently.");
        ui.add_space(8.0);
        ui.label("Name");
        ui.add(TextEdit::singleline(&mut tune.title).id(egui::Id::unique("sketch title")).desired_width(150.0).margin(egui::Margin::symmetric(8, 6)));
    });
    let bpm = shared.bpm();
    soft(ui, match bpm {
        Some(b) if (b - tune.bpm).abs() > 12.0 => format!("It plays at your song’s {} BPM. This sketch was written for about {}.", plain(b), plain(tune.bpm)),
        Some(b) => format!("It plays at your song’s {} BPM.", plain(b)),
        None => "It plays at your song’s tempo.".into(),
    });
    if let Some(m) = made.filter(|m| m.meter != shared.meter()) {
        let (a, b) = shared.meter();
        ui.add(Label::new(RichText::new(format!("The beat is in {}/{} and your song is in {a}/{b}, so bars won’t line up. Pick another beat.", m.meter.0, m.meter.1)).color(PINK)).wrap());
    }
    ui.separator();
    ui.label(bold("To hear it", 15.0));
    soft(ui, "Midigen makes no sound itself. For each part, add an instrument track with the sound you want, set its input to Midigen on the part’s channel, and turn on its monitor button. Then press play.");
    soft(ui, "To keep it, record onto those tracks and untick Play in the song. Or use Save MIDI and drag the file in.");
    ui.checkbox(&mut tune.programs, "Suggest sounds in saved files");
}

/// A row for each instrument, with what it plays on the selected chords and how
fn asks(ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, made: Option<&Made>, picked: &Picked) {
    let mut new = None;
    let chosen: Vec<&Chord> = picked.all.iter().filter_map(|i| tune.chords.get(*i)).collect();
    let how_all = chosen.iter().any(|c| !c.how.is_empty());
    egui::Grid::new("asks").num_columns(3).spacing(Vec2::new(12.0, 6.0)).show(ui, |ui| {
        soft(ui, match chosen.as_slice() {
            many if many.len() == tune.chords.len() => "On every chord".into(),
            [one] => format!("On just {}", one.n),
            many => format!("On {} chords", many.len()),
        });
        soft(ui, "Plays");
        soft(ui, "How");
        ui.end_row();
        for n in 0..=tune.parts.len() {
            let part = n.checked_sub(1).map(|i| &tune.parts[i]);
            let kind = part.and_then(|p| c.instruments.iter().find(|i| i.id == p.inst));
            let of = part.map(|p| p.id);
            ui.horizontal(|ui| {
                if let (Some(p), Some(kind)) = (part, kind) {
                    let (area, _) = ui.allocate_exact_size(Vec2::splat(12.0), Sense::hover());
                    ui.painter().rect_filled(area, 3.0, if p.mute { LINE } else { COLOURS[(n - 1) % 6] });
                    ui.label(&kind.name);
                } else {
                    ui.label(bold("All", 15.0));
                }
            });
            let manner = if of.is_some() && how_all { "Same as all" } else { "To suit the mood" };
            let plays = kind.map_or(&c.whole, |k| &k.styles);
            for (how, width, usual, list) in [(false, 235.0, if of.is_some() { "" } else { "Each its own" }, plays), (true, 175.0, manner, &c.hows)] {
                // What an instrument really plays there, wherever that was chosen
                let real = |i: usize, c: &'_ Chord| -> String {
                    match part.filter(|_| !how) {
                        Some(p) if c.asks(of, false).is_empty() || !list.iter().any(|n| n.id == c.asks(of, false)) => {
                            let heard = made.and_then(|m| m.chords.get(i)?.plays.get(&p.id));
                            if c.style.is_empty() { p.style.clone() } else { heard.unwrap_or(&p.style).clone() }
                        }
                        _ => c.asks(of, how).into(),
                    }
                };
                let mut all = picked.all.iter().filter_map(|i| Some((*i, tune.chords.get(*i)?))).map(|(i, c)| { let id = real(i, c); list.iter().find(|n| n.id == id) });
                let first = all.next().flatten();
                let same = all.all(|n| n.map(|n| &n.id) == first.map(|n| &n.id));
                let shown = if same { first.map_or(usual, |n| n.name.as_str()) } else { "Different on each" };
                ComboBox::from_id_salt(("ask", of, how)).width(width).height(300.0).truncate().selected_text(shown).show_ui(ui, |ui| {
                    if !usual.is_empty() && ui.selectable_label(same && first.is_none(), usual).clicked() {
                        new = Some((of, how, String::new()));
                    }
                    for n in list {
                        if ui.selectable_label(same && first.is_some_and(|f| f.id == n.id), &n.name).clicked() {
                            new = Some((of, how, n.id.clone()));
                        }
                    }
                });
            }
            ui.end_row();
        }
    });
    if let Some((of, how, id)) = new {
        for &i in &picked.all {
            if let Some(c) = tune.chords.get_mut(i) {
                c.ask(of, how, &id);
            }
        }
    }
}

/// In a few words, what a chord asks for that isn't usual
fn asked(chord: &Chord, c: &Choices) -> String {
    let name = |list: &[Named], id: &str| list.iter().find(|n| n.id == id).map(|n| n.name.clone());
    let mut says: Vec<_> = [name(&c.whole, &chord.style), name(&c.hows, &chord.how)].into_iter().flatten().collect();
    if !chord.parts.is_empty() {
        says.push(if chord.parts.len() == 1 { "1 part set".into() } else { format!("{} parts set", chord.parts.len()) });
    }
    says.join(", ")
}

/// The chords, and the notes under them. Returns whether a chord was picked.
fn stage(ui: &mut egui::Ui, view: &mut View, tune: &Tune, m: &Made, c: &Choices, picked: &mut Picked, head: Option<f64>) -> bool {
    let mut chose = false;
    let tall = 158.0 + UNDER + crate::window::spare() * 0.5;
    view.show(ui, tall, m.length, head.map(|t| t as f32), |ui, area, scale| {
        let sight = ui.clip_rect();
        let paint = ui.painter().with_clip_rect(sight.intersect(area));
        let x = |t: i32| area.left() + t as f32 * scale;
        let seen = |a: f32, b: f32| b >= sight.left() && a <= sight.right();
        let styles = c;
        for (i, (c, n)) in m.chords.iter().zip(&tune.chords).enumerate() {
            let r = Rect::from_min_max(pos2(x(c.from), area.top()), pos2((x(c.to) - 2.0).max(x(c.from) + 1.0), area.top() + 30.0));
            if !seen(r.left(), r.right()) {
                continue;
            }
            let hit = ui.interact(r, ui.scope_id().with(("chord", i)), Sense::click());
            if hit.clicked() {
                let keys = ui.input(|i| i.modifiers);
                picked.click(i, keys.shift, keys.command);
                chose = true;
            }
            let style = asked(n, styles);
            let fill = if picked.all.contains(&i) { RED } else if hit.hovered() { LINE } else { FIELD };
            paint.rect_filled(r, 4.0, fill);
            if !style.is_empty() {
                // Marks a chord that asks for something of its own
                paint.hline(r.left() + 4.0..=r.right() - 4.0, r.bottom() - 3.0, Stroke::new(2.0, COLOURS[2]));
            }
            // Its name too, when there's no room for it
            let says = [if r.width() < 60.0 { n.n.as_str() } else { "" }, &style].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(": ");
            if !says.is_empty() {
                hit.on_hover_text(says);
            }
            if !c.ok {
                paint.rect_stroke(r, 4.0, Stroke::new(1.5, PINK), egui::StrokeKind::Inside);
            }
            // Kept in sight along with a chord that starts before it
            let left = r.left().max(sight.left().min(r.right() - 40.0)) + 7.0;
            paint.with_clip_rect(r.shrink(2.0).intersect(sight)).text(pos2(left, r.center().y), Align2::LEFT_CENTER, &n.n, FontId::new(15.0, FontFamily::Name("bold".into())), if c.ok { INK } else { PINK });
        }
        let live = || m.parts.iter().enumerate().filter(|(_, p)| !p.mute);
        let tuned = || live().filter(|(_, p)| !p.drums);
        let once = |n: &&[i32; 4]| n[0] < m.length;
        let all = || tuned().flat_map(|(_, p)| p.notes.iter().filter(once).map(|n| n[2]));
        let (lo, hi) = (all().min().unwrap_or(48) - 1, all().max().unwrap_or(72) + 1);
        let drums = live().any(|(_, p)| p.drums);
        let feet = tuned().find(|(_, p)| !p.feet.is_empty());
        let floor = area.bottom() - if feet.is_some() { 16.0 } else { 0.0 };
        let roll = Rect::from_min_max(pos2(area.left(), area.top() + 35.0), pos2(area.right(), floor - if drums { 26.0 } else { 0.0 }));
        let bar = (3840 * m.meter.0 / m.meter.1.max(1)).max(1);
        for t in (0..m.length).step_by(bar as usize) {
            paint.vline(x(t), roll.top()..=floor, Stroke::new(1.0, LINE));
        }
        let row = roll.height() / (hi - lo + 1).max(24) as f32;
        let bright = |i: usize, v: i32| COLOURS[i % 6].gamma_multiply(0.4 + 0.6 * v as f32 / 127.0);
        for (i, p) in live() {
            for n in p.notes.iter().filter(once) {
                let (from, to) = (x(n[0]), x(n[0] + n[1]).max(x(n[0]) + 2.0));
                if !seen(from, to) {
                    continue;
                }
                let r = if p.drums {
                    let at = [51, 46, 42, 44, 39, 38, 37, 36].iter().position(|k| *k == n[2]).unwrap_or(0) as f32;
                    Rect::from_min_size(pos2(from, roll.bottom() + 2.0 + at * 2.9), Vec2::new(3.0, 2.6))
                } else {
                    let y = roll.top() + (hi - n[2]) as f32 * row;
                    Rect::from_min_max(pos2(from, y), pos2(to, y + (row - 0.5).max(3.0)))
                };
                paint.rect_filled(r, 1.0, bright(i, n[3]));
            }
        }
        if let Some((_, p)) = feet {
            // One foot: every pedalled part moves together, so one lane shows them all
            let mut down = None;
            for &[t, d] in p.feet.iter() {
                if d == 1 {
                    down = Some(t);
                } else if let Some(from) = down.take().filter(|f| *f < m.length) {
                    paint.rect_filled(Rect::from_min_max(pos2(x(from), floor + 3.0), pos2(x(t), area.bottom())), 2.0, SOFT);
                }
            }
            paint.text(pos2(sight.left() + 6.0, floor + 10.0), Align2::LEFT_CENTER, "Pedal", FontId::proportional(11.0), Color32::from_rgb(0x17, 0x14, 0x16));
        }
        if let Some(t) = head {
            paint.vline(area.left() + t as f32 * scale, area.top()..=area.bottom(), Stroke::new(2.0, INK));
        }
    });
    chose
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::brain::Engine;

    #[test]
    fn typing_goes_on_when_a_message_appears() {
        let plugin = crate::Midigen::default();
        let mut page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
        {
            let mut s = plugin.settings.sketch.lock().unwrap();
            s.tune = Some(Engine::new().unwrap().start("lateNight").unwrap());
            s.touch();
        }
        let end = Instant::now() + Duration::from_secs(15);
        while { let v = plugin.shared.view.lock().unwrap(); v.choices.is_none() || v.made.is_none() } {
            assert!(Instant::now() < end, "nothing was made");
            std::thread::sleep(Duration::from_millis(10));
        }
        let ctx = egui::Context::default();
        crate::window::style(&ctx);
        let mut draw = |typed: &str| {
            let events = if typed.is_empty() { vec![] } else { vec![egui::Event::Text(typed.into())] };
            let input = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), Vec2::new(760.0, 540.0))), events, ..Default::default() };
            ctx.run_ui(input, |ui| { page.ui(ui); }).textures_delta.clear();
            page.typed.clone()
        };
        draw("");
        ctx.memory_mut(|m| m.request_focus(egui::Id::unique(TEXT)));
        draw("");
        let before = draw("|").expect("the box is in use");
        for (key, says) in [("G", ""), ("/", "Can’t read G/"), ("F", ""), ("#", "Something else")] {
            draw(key);
            plugin.shared.view.lock().unwrap().create_says = says.into();
            draw("");
        }
        assert_eq!(draw("").unwrap().len(), before.len() + 4);
        assert!(draw("").unwrap().contains("G/F#"));
    }

    #[test]
    fn several_chords_can_be_picked_and_moved() {
        let mut p = Picked::default();
        p.click(2, false, false);
        p.click(4, true, false);
        assert_eq!(p.all, [2, 3, 4].into());
        p.click(3, false, true);
        p.click(0, false, true);
        assert_eq!((p.at, p.all.clone()), (0, [0, 2, 4].into()));
        p.click(0, false, true);
        assert_eq!((p.at, p.all.clone()), (2, [2, 4].into()));
        let mut chords: Vec<_> = ["A", "B", "C", "D", "E"].map(|n| Chord { n: n.into(), len: 4.0, ..Default::default() }).into();
        p.shift(&mut chords, true);
        assert_eq!(chords.iter().map(|c| c.n.as_str()).collect::<String>(), "ACBED");
        assert_eq!((p.at, p.all.clone()), (1, [1, 3].into()));
        p.fit(2);
        assert_eq!(p, Picked::from(1, 1));
        p.click(1, false, true);
        assert_eq!(p, Picked::from(1, 1), "one always stays picked");
        p.fit(1);
        assert_eq!(p, Picked::from(0, 1));
    }

    #[test]
    fn knows_the_chord_at_the_cursor() {
        let text = "G | G / F# Em7/D | NC";
        for (cursor, n) in [(0, 0), (1, 1), (4, 1), (5, 2), (10, 2), (11, 2), (12, 3), (16, 3), (21, 4), (99, 4)] {
            assert_eq!(chords_before(text, cursor), n, "at {cursor}");
        }
        assert_eq!(chords_before("G/ Am", 5), 2, "a bass note still to come");
    }

    #[test]
    fn splits_off_the_bass_note() {
        for (name, want) in [("G/F#", ("G", "F#")), ("G / F#", ("G", "F#")), ("C6/9", ("C6/9", "")), ("C6/9/E", ("C6/9", "E")), ("Am7", ("Am7", "")), ("G/", ("G", ""))] {
            assert_eq!(split_bass(name), want);
        }
    }

    #[test]
    fn parts_keep_what_makes_sense_when_they_change() {
        let c = Engine::new().unwrap().choices().unwrap();
        let mut p = fresh_part(&c, "piano", 3).unwrap();
        (p.level, p.channel) = (80, 5);
        assert!(p.pedal);
        swap(&c, &mut p, "strings");
        assert_eq!((p.id, p.style.as_str(), p.level, p.channel, p.pedal), (3, "hold", 80, 5, false));
        swap(&c, &mut p, "drums");
        assert_eq!((p.style.as_str(), p.channel), ("kit", 0));
    }

    #[test]
    fn an_added_chord_joins_in_with_what_the_rest_all_do() {
        let mut chords = vec![Chord::default(), Chord::default()];
        for c in &mut chords {
            c.ask(None, false, "arps");
            c.ask(Some(2), true, "warm");
        }
        chords[0].ask(None, true, "growing");
        let c = common_asks(&chords);
        assert_eq!((c.asks(None, false), c.asks(None, true), c.asks(Some(2), true)), ("arps", "", ""), "the last word to everyone went for part 2 as well");
        chords[0].ask(Some(2), true, "warm");
        assert_eq!(common_asks(&chords).asks(Some(2), true), "warm");
    }

    #[test]
    fn chords_ask_everyone_or_one_part() {
        let mut c = Chord::default();
        c.ask(Some(2), false, "arpUp");
        c.ask(Some(2), true, "softShort");
        c.ask(None, true, "sweeping");
        assert_eq!((c.asks(Some(2), false), c.asks(Some(2), true), c.asks(None, true)), ("arpUp", "", "sweeping"), "the last word to everyone goes for everyone");
        let back: Chord = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
        assert_eq!(back, c);
        c.ask(None, false, "simple");
        assert!(c.parts.is_empty());
        let old: Chord = serde_json::from_str(r#"{"n":"C","len":4.0,"style":"lofi"}"#).unwrap();
        assert_eq!(old.asks(None, false), "lofi");
    }

    #[test]
    fn deleting_a_part_leaves_the_others_on_their_channels() {
        let e = Engine::new().unwrap();
        let mut t = e.start("orchestra").unwrap();
        let before = e.make(&t, 76.0, 1, &[]).unwrap();
        let (gone, last) = (t.parts[1].id, t.parts.last().unwrap().id);
        remove(&mut t, Some(&before), gone);
        let after = e.make(&t, 76.0, 1, &[]).unwrap();
        assert_eq!(after.parts.len(), before.parts.len() - 1);
        let on = |m: &Made, id| m.parts.iter().find(|p| p.id == id).map(|p| p.channel);
        assert_eq!((on(&after, gone), on(&after, last)), (None, on(&before, last)));
        assert!(after.parts.iter().all(|p| on(&before, p.id) == Some(p.channel)));
    }

    #[test]
    fn suggestions_join_the_chords_and_an_undo_brings_back_what_was_selected() {
        let plugin = crate::Midigen::default();
        let mut page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
        let tune = Engine::new().unwrap().start("bossa").unwrap();
        {
            let mut s = plugin.settings.sketch.lock().unwrap();
            s.tune = Some(tune.clone());
            s.touch();
        }
        let now = || plugin.settings.sketch.lock().unwrap().tune.clone().unwrap();
        page.remember(&plugin.settings.sketch.lock().unwrap().clone());
        page.picked = Picked::from(1, 2);
        page.remember(&plugin.settings.sketch.lock().unwrap().clone());
        page.jobs.send(Job::Suggest(vec![1, 2], 0)).unwrap();
        let end = Instant::now() + Duration::from_secs(15);
        while plugin.shared.view.lock().unwrap().added.is_none() {
            assert!(Instant::now() < end);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(now().chords.len(), tune.chords.len() + 4);
        assert_eq!((&now().chords[..3], &now().chords[7..]), tune.chords.split_at(3));
        page.remember(&plugin.settings.sketch.lock().unwrap().clone());
        page.picked = Picked::from(3, 4);
        page.step(true);
        assert_eq!((now(), page.picked.clone()), (tune, Picked::from(1, 2)));
        page.step(false);
        assert_eq!((now().chords.len(), page.picked), (12, Picked::from(3, 4)));
    }

    #[test]
    fn a_new_beat_keeps_chords_on_beats_and_is_undone_at_once() {
        let plugin = crate::Midigen::default();
        let mut page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
        let mut tune = Engine::new().unwrap().start("lateNight").unwrap();
        let chord = |n: &str, len, nudge| Chord { n: n.into(), len, nudge, ..Default::default() };
        tune.beat = "pop".into();
        tune.chords = vec![chord("Dm9", 2.0, 0.0), chord("G13", 2.0, -0.25), chord("Cmaj9", 4.0, 0.125)];
        let now = || plugin.settings.sketch.lock().unwrap().clone();
        {
            let mut s = plugin.settings.sketch.lock().unwrap();
            s.tune = Some(tune.clone());
            s.touch();
        }
        for (beat, lens) in [("waltz", [2.0, 1.0, 3.0]), ("sixeight", [1.5, 1.5, 3.0])] {
            page.remember(&now());
            let steps = page.past.len();
            page.jobs.send(Job::Beat(beat.into())).unwrap();
            let end = Instant::now() + Duration::from_secs(15);
            while now().tune == Some(tune.clone()) {
                assert!(Instant::now() < end, "{beat}");
                std::thread::sleep(Duration::from_millis(10));
            }
            let mut want = Tune { beat: beat.into(), ..tune.clone() };
            want.chords.iter_mut().zip(lens).for_each(|(c, len)| c.len = len);
            assert_eq!(now().tune, Some(want));
            page.remember(&now());
            assert_eq!(page.past.len(), steps + 1);
            page.step(true);
            assert_eq!(now().tune, Some(tune.clone()), "one undo brings back the beat and the chords");
        }
    }

    #[test]
    fn a_long_song_scrolls_along_and_goes_to_what_is_picked() {
        let plugin = crate::Midigen::default();
        let mut page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
        let mut tune = Engine::new().unwrap().start("lateNight").unwrap();
        tune.beat = "pop".into();
        tune.chords = (0..80).map(|i| Chord { n: ["G", "G/F#"][i % 2].into(), len: 2.0, ..Default::default() }).collect();
        {
            let mut s = plugin.settings.sketch.lock().unwrap();
            s.tune = Some(tune);
            s.touch();
        }
        let end = Instant::now() + Duration::from_secs(15);
        while { let v = plugin.shared.view.lock().unwrap(); v.choices.is_none() || v.made.as_ref().is_none_or(|m| m.chords.len() != 80) } {
            assert!(Instant::now() < end, "nothing was made");
            std::thread::sleep(Duration::from_millis(10));
        }
        let ctx = egui::Context::default();
        crate::window::style(&ctx);
        let time = std::cell::Cell::new(0.0);
        let draw = |page: &mut CreatePage, events: Vec<egui::Event>| {
            time.set(time.get() + 0.1);
            let input = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), Vec2::new(760.0, 540.0))), time: Some(time.get()), events, ..Default::default() };
            ctx.run_ui(input, |ui| { page.ui(ui); }).textures_delta.clear();
        };
        draw(&mut page, vec![]);
        assert!(page.view.shown * 2.0 > 60.0, "there's room for a chord's name");
        assert_eq!(page.view.along, 0.0);
        // The mouse wheel, over the picture
        let over = pos2(300.0, 160.0);
        draw(&mut page, vec![egui::Event::PointerMoved(over)]);
        let wheel = egui::Event::MouseWheel { unit: egui::MouseWheelUnit::Point, delta: Vec2::new(0.0, -200.0), phase: egui::TouchPhase::Move, source: egui::MouseWheelSource::Unknown, modifiers: Default::default() };
        draw(&mut page, vec![wheel]);
        for _ in 0..10 {
            draw(&mut page, vec![]);
        }
        let along = page.view.along;
        assert!(along > 100.0, "{along}");
        // A click goes to the chord that's there now, and doesn't move the picture
        let at = pos2(300.0, 2.0 * (34.0 + 8.0) + 15.0);
        for pressed in [true, false] {
            draw(&mut page, vec![egui::Event::PointerMoved(at), egui::Event::PointerButton { pos: at, button: egui::PointerButton::Primary, pressed, modifiers: Default::default() }]);
        }
        draw(&mut page, vec![]);
        assert_eq!((page.picked.at, page.view.along), (((along + 300.0) / page.view.shown / 2.0) as usize, along));
        // One picked in another way is brought into sight
        page.picked = Picked::from(79, 1);
        draw(&mut page, vec![]);
        assert!(page.view.along > 160.0 * page.view.shown - 761.0);
        // The song starts playing at the beginning, and the picture goes there
        plugin.settings.sketch.lock().unwrap().plays = true;
        plugin.shared.beat.store(4.0f64.to_bits(), Ordering::Relaxed);
        draw(&mut page, vec![]);
        assert!(page.view.along <= 4.0 * page.view.shown);
        plugin.shared.beat.store(100.0f64.to_bits(), Ordering::Relaxed);
        draw(&mut page, vec![]);
        assert!((page.view.along..page.view.along + 760.0).contains(&(100.0 * page.view.shown)));
    }

    #[test]
    fn a_chord_being_written_stays_in_sight() {
        let plugin = crate::Midigen::default();
        let mut page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
        let mut tune = Engine::new().unwrap().start("lateNight").unwrap();
        tune.beat = "pop".into();
        tune.chords = vec![Chord { n: "G".into(), len: 4.0, ..Default::default() }; 8];
        let ctx = egui::Context::default();
        crate::window::style(&ctx);
        // It grows by a short chord, which then becomes a long one
        for (count, len) in [(8, 4.0), (9, 4.0), (10, 0.5), (10, 4.0)] {
            tune.chords.resize(count, Chord { n: "C".into(), ..Default::default() });
            tune.chords[count - 1].len = len;
            {
                let mut s = plugin.settings.sketch.lock().unwrap();
                s.tune = Some(tune.clone());
                s.touch();
            }
            page.picked = Picked::from(count - 1, 1);
            let whole = (tune.chords.iter().map(|c| c.len).sum::<f64>() * 960.0) as i32;
            let end = Instant::now() + Duration::from_secs(15);
            let mut more = 3;
            while more > 0 {
                let input = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), Vec2::new(760.0, 540.0))), ..Default::default() };
                ctx.run_ui(input, |ui| { page.ui(ui); }).textures_delta.clear();
                let v = plugin.shared.view.lock().unwrap();
                if v.choices.is_some() && v.made.as_ref().is_some_and(|m| m.chords.len() == count && m.chords[count - 1].to == whole) {
                    more -= 1;
                }
                drop(v);
                assert!(Instant::now() < end, "nothing was made");
                std::thread::sleep(Duration::from_millis(10));
            }
            let right = whole as f32 / 960.0 * page.view.shown;
            assert!(page.view.along >= right - 761.0, "{count} chords, the last {len} long: {} of {right}", page.view.along);
        }
    }
}
