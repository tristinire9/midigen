//! The Create page: chords into parts, played in time with the song.
use crate::Settings;
use crate::advice::Named;
use crate::brain::{Job, Shared, Voice};
use crate::create::{Chord, Choices, Made, Player, Sketch, Tune, Vocal};
use crate::desk;
use crate::mixpage::{BAR, choose, soft};
use crate::edit::Edit;
use crate::song::Part;
use crate::window::{FIELD, GREEN, Page, INK, LINE, PINK, RED, SOFT, bold, menu_button, pick};
use crossbeam::channel::Sender;
use egui::scroll_area::{DragScroll, ScrollSource};
use egui::{self, Align, Align2, Color32, ComboBox, CursorIcon, FontFamily, FontId, Label, Layout, Rect, RichText, ScrollArea, Sense, Slider, Stroke, TextEdit, Vec2, pos2};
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

/// The least width of a quarter note, in points. A song too long for the window at that scrolls
/// sideways, so a bar's chord always has room for its name.
const FARTHEST: f32 = 18.0;
const CLOSEST: f32 = 240.0;
/// Height of the row of chords
const ROW: f32 = 30.0;

#[derive(Clone, Copy, PartialEq)]
enum Tab {
    Chords,
    Parts,
    Vocal,
    Feel,
    Pedal,
    Song,
}
const TABS: [(Tab, &str); 6] = [(Tab::Chords, "Chords"), (Tab::Parts, "Parts"), (Tab::Vocal, "Vocal"), (Tab::Feel, "Feel"), (Tab::Pedal, "Pedal and fades"), (Tab::Song, "In your song")];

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

/// A chord whose end is being dragged
#[derive(Clone, Copy, Debug, PartialEq)]
struct Pull {
    i: usize,
    /// Where the mouse went down, and points to a quarter note then
    from: f32,
    scale: f32,
    /// Its length then, and what it's been dragged to, in quarter notes
    was: f64,
    len: f64,
}

impl Pull {
    /// Goes by steps of half a beat, and never to nothing
    fn to(&mut self, x: f32, unit: f64) {
        let step = (unit / 2.0).max(0.25);
        self.len = (((self.was + ((x - self.from) / self.scale) as f64) / step).round() * step).clamp(step, 64.0);
    }
}

/// Something the user did in the picture
#[derive(Clone, Copy, Debug, PartialEq)]
enum Touch {
    Click(usize),
    Length(usize, f64),
}

/// The picture above the tabs
struct View {
    /// How much closer than fitting the window, or as far as it goes. 1 is no closer.
    closer: f32,
    /// Points to a quarter note, and how far along it is
    zoom: f32,
    along: f32,
    head: f64,
    pull: Option<Pull>,
    /// One just let go of, shown until the music has been made again, and how long that was then
    settling: Option<(Pull, i32, Instant)>,
}

impl Default for View {
    fn default() -> Self {
        Self { closer: 1.0, zoom: FARTHEST, along: 0.0, head: -1.0, pull: None, settling: None }
    }
}

pub struct CreatePage {
    view: View,
    /// Ideas for chords to go with the vocal so far
    shuffles: u32,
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

/// Styles a held pedal would undo or smear, as in `src/engine.js`
const DRY: [&str; 2] = ["short", "fancy"];

fn restyle(c: &Choices, p: &mut Player, style: String) {
    // The foot comes off for these, and can be put back under More
    let dry = DRY.contains(&style.as_str());
    if dry != DRY.contains(&p.style.as_str()) {
        p.pedal = !dry && c.instruments.iter().any(|i| i.id == p.inst && i.pedal);
    }
    p.style = style;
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
        Self { view: View::default(), shuffles: 0, settings, shared, jobs, tab: Tab::Chords, asked: false, picked: Picked::default(), first: false, cursor: None, open: None, typed: None, takes: 0, past: vec![], future: vec![], last: None, last_picked: Picked::default(), at: None }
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
            let over = s.vocal.as_ref().map(|v| (v, start));
            match self.view.stage(ui, tune, m, &c, &self.picked, head, over) {
                Some(Touch::Click(i)) => {
                    let keys = ui.input(|i| i.modifiers);
                    self.picked.click(i, keys.shift, keys.command);
                    self.first = false;
                }
                Some(Touch::Length(i, len)) => {
                    tune.chords[i].len = len;
                    self.picked = Picked::from(i, 1);
                    self.first = false;
                }
                None => {}
            }
        }
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 4.0;
            tabs(ui, &mut self.tab, &TABS);
            if let Some(m) = &made {
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    for (name, by, hint) in [("+", 1.5, "Closer"), ("−", 1.0 / 1.5, "Further away")] {
                        if ui.add(egui::Button::new(bold(name, 15.0)).min_size(Vec2::new(34.0, 32.0))).on_hover_text(hint).clicked() {
                            self.view.zoom_by(by, ui.max_rect().width());
                        }
                    }
                    ui.add_space(6.0);
                    let bar = 3840 * m.meter.0 / m.meter.1.max(1);
                    let n = plain(m.length as f64 / bar as f64);
                    soft(ui, format!("{}, {n} bar{}", m.key, if n == "1" { "" } else { "s" }));
                });
            }
        });
        ScrollArea::vertical().id_salt("create").auto_shrink(false).show(ui, |ui| {
            ui.set_max_width(ui.available_width() - BAR);
            let told = |ui: &mut egui::Ui| if !says.is_empty() {
                ui.add(Label::new(RichText::new(&says).color(if ["Saved", "Read", "Changed", "The chords already"].iter().any(|x| says.starts_with(x)) { SOFT } else { PINK })).wrap());
            };
            // Under the buttons on the Vocal tab, so they stay put to be clicked again
            if self.tab != Tab::Vocal {
                told(ui);
            }
            match self.tab {
                Tab::Chords => self.chords(ui, tune, &c, made.as_deref()),
                Tab::Parts => {
                    let start = (s.bar - 1).max(0) * self.shared.bar();
                    if self.parts(ui, tune, &c, made.as_deref(), start) {
                        back = Some(Page::Edit);
                    }
                }
                Tab::Vocal => self.vocal(ui, tune.chords.len(), &mut s.vocal, made.as_deref(), told),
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
            ui.label("Style");
            style_box(ui, tune, c, &self.picked);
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
                    tune.chords.insert(at, Chord { n: n.clone(), len: bar, nudge: 0.0, style: String::new() });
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

    /// The Vocal tab: what's sung, and making the song go with it
    fn vocal(&mut self, ui: &mut egui::Ui, chords: usize, now: &mut Option<Vocal>, made: Option<&Made>, told: impl Fn(&mut egui::Ui)) {
        // Whatever could be a voice: sound from tracks with Midigen Mix, and parts that came as MIDI
        let mut from: Vec<(String, Voice)> = desk::strips().into_iter().filter(|s| !s.is_main()).map(|s| (s.name(), Voice::Sound(s))).collect();
        from.extend(self.settings.song.lock().unwrap().parts.iter().filter(|p| p.inst != "drums").map(|p| (p.name.clone(), Voice::Midi(p.channel))));
        let name = now.as_ref().map(|v| v.name.clone());
        let ask = |v: Option<Voice>| _ = self.jobs.send(Job::Vocal(v));
        ui.horizontal(|ui| {
            ui.label("Go with");
            ComboBox::from_id_salt("vocal").width(210.0).height(260.0).truncate().selected_text(name.as_deref().unwrap_or("No vocal")).show_ui(ui, |ui| {
                if ui.selectable_label(name.is_none(), "No vocal").clicked() && name.is_some() {
                    ask(None);
                }
                for (n, v) in &from {
                    if ui.selectable_label(name.as_ref() == Some(n), n).clicked() {
                        ask(Some(v.clone()));
                    }
                }
            });
            if let Some(v) = name.as_ref().and_then(|n| from.iter().find(|f| f.0 == *n)) && ui.button("Read it again").on_hover_text("After you’ve played it through again").clicked() {
                ask(Some(v.1.clone()));
            }
        });
        let Some(v) = now else {
            soft(ui, if from.is_empty() {
                "Put the Midigen Mix effect on your vocal track, play the song through once, then pick the track here. A melody works as MIDI too: set its track’s output to Midigen and play it."
            } else {
                "Pick the vocal once you’ve played the song through. The chords and parts can then be fitted around what’s sung."
            });
            told(ui);
            return;
        };
        soft(ui, &v.says);
        if v.notes.is_empty() {
            told(ui);
            return;
        }
        let rubs = made.map_or(0, |m| m.chords.iter().filter(|c| c.rubs).count());
        ui.label(match rubs {
            0 => RichText::new("None of the chords clash with it.").color(GREEN),
            1 => RichText::new("1 chord clashes with it, marked in the picture.").color(PINK),
            n => RichText::new(format!("{n} chords clash with it, marked in the picture.")).color(PINK),
        });
        let several = self.picked.all.len() > 1;
        let picked: Vec<usize> = if several { self.picked.all.iter().copied().collect() } else { vec![] };
        ui.horizontal(|ui| {
            if ui.add_enabled(rubs > 0, egui::Button::new("Fix clashes")).on_hover_text("Changes only the chords that clash").clicked() {
                let _ = self.jobs.send(Job::FitVocal(picked.clone(), 0));
            }
            if ui.button("Shuffle chords").on_hover_text("New chords that go with the vocal. Click again for another idea.").clicked() {
                self.shuffles = self.shuffles % 9999 + 1;
                let _ = self.jobs.send(Job::FitVocal(picked, self.shuffles));
            }
            soft(ui, if several && self.picked.all.len() < chords { "Only the selected chords change." } else { "Undo brings the old ones back." });
        });
        told(ui);
        ui.checkbox(&mut v.room, "Leave room for the vocal").on_hover_text("The bass and drums stay as they are.");
        soft(ui, "Parts move off notes that clash with it, play softer under it, and save their busy bits for the gaps.");
    }

    fn parts(&mut self, ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, made: Option<&Made>, start: i32) -> bool {
        let mut by_hand = None;
        let instruments = names(&c.instruments, |i| (&i.id, &i.name));
        let mut gone = None;
        for (i, p) in tune.parts.iter_mut().enumerate() {
            let Some(kind) = c.instruments.iter().find(|k| k.id == p.inst) else { continue };
            let open = self.open == Some(p.id);
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 7.0;
                let (area, _) = ui.allocate_exact_size(Vec2::splat(12.0), Sense::hover());
                ui.painter().rect_filled(area, 3.0, if p.mute { LINE } else { COLOURS[i % 6] });
                if let Some(inst) = choose(ui, ("inst", p.id), 185.0, &p.inst, &instruments) {
                    swap(c, p, &inst);
                }
                if let Some(style) = choose(ui, ("style", p.id), 225.0, &p.style, &kind.styles) {
                    restyle(c, p, style);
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
                    if ui.button("Remove").clicked() {
                        gone = Some(p.id);
                    }
                    if kind.fades {
                        soft(ui, "Held notes swell and fade like its players’ do.");
                    }
                });
            }
        }
        if let Some(id) = gone.filter(|_| tune.parts.len() > 1) {
            tune.parts.retain(|p| p.id != id);
        }
        ui.horizontal(|ui| {
            if tune.parts.len() < 12 && let Some(inst) = choose(ui, "add", 185.0, "", &instruments) {
                let id = tune.parts.iter().map(|p| p.id).max().unwrap_or(0) + 1;
                tune.parts.extend(fresh_part(c, &inst, id));
            }
            soft(ui, if tune.parts.len() < 12 { "Add a part" } else { "That’s as many parts as it can play" });
        });
        if let (Some(id), Some(m)) = (by_hand, made) {
            // The others stay on the channels their instruments are listening to
            for p in &mut tune.parts {
                if p.id == id {
                    (p.mute, p.channel) = (true, 0);
                } else if let Some(x) = m.parts.iter().find(|x| x.id == p.id) {
                    p.channel = x.channel;
                }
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

/// Gives the selected chords a style. Shows the one they share.
fn style_box(ui: &mut egui::Ui, tune: &mut Tune, c: &Choices, picked: &Picked) {
    let mut styles = picked.all.iter().filter_map(|i| tune.chords.get(*i)).map(|c| c.style.as_str());
    let now = styles.next().unwrap_or("").to_string();
    let same = styles.all(|s| s == now);
    let shown = c.starters.iter().find(|n| n.id == now).map_or("Same as the song", |n| n.name.as_str());
    let mut new = None;
    ComboBox::from_id_salt("chord style").width(140.0).height(320.0).truncate().selected_text(if same { shown } else { "Different styles" }).show_ui(ui, |ui| {
        if ui.selectable_label(same && now.is_empty(), "Same as the song").clicked() {
            new = Some(String::new());
        }
        for n in &c.starters {
            if ui.selectable_label(same && n.id == now, &n.name).clicked() {
                new = Some(n.id.clone());
            }
        }
    });
    if let Some(id) = new {
        for &i in &picked.all {
            if let Some(c) = tune.chords.get_mut(i) {
                c.style = id.clone();
            }
        }
    }
}

impl View {
    /// Goes closer or further, keeping the middle where it is
    fn zoom_by(&mut self, by: f32, wide: f32) {
        let was = self.zoom;
        let least = was / self.closer;
        self.closer = (self.closer * by).clamp(1.0, (CLOSEST / least).max(1.0));
        self.zoom = least * self.closer;
        self.along = (self.along + wide / 2.0) * self.zoom / was - wide / 2.0;
    }

    /// The chords, and the notes under them. `over` is a vocal, and the tick the sketch starts at.
    #[allow(clippy::too_many_arguments)]
    fn stage(&mut self, ui: &mut egui::Ui, tune: &Tune, m: &Made, c: &Choices, picked: &Picked, head: Option<f64>, over: Option<(&Vocal, i32)>) -> Option<Touch> {
        let tall = 158.0 + crate::window::spare() * 0.5;
        let wide = ui.available_width();
        let beats = m.length.max(1) as f32 / 960.0;
        // A short song fills the width. A long one stops shrinking, and scrolls.
        let least = (wide / beats).max(FARTHEST);
        let box_ = Rect::from_min_size(ui.cursor().min, Vec2::new(wide, tall));
        let pinch = ui.input(|i| if i.pointer.hover_pos().is_some_and(|p| box_.contains(p)) { i.zoom_delta() } else { 1.0 });
        if pinch != 1.0 {
            self.zoom_by(pinch, wide);
        }
        self.zoom = (least * self.closer).min(CLOSEST.max(least));
        // The scale holds still while a chord is being dragged
        let zoom = self.pull.map_or(self.zoom, |p| p.scale);
        let scale = zoom / 960.0;
        let unit = c.beats.iter().find(|b| b.id == tune.beat).map_or(1.0, |b| b.unit);
        self.settling = self.settling.filter(|(_, was, at)| *was == m.length && at.elapsed() < Duration::from_secs(2));
        let settling = self.settling.map(|x| x.0);
        // While a chord's end is dragged, it and all after it show where they would go
        let shift = |p: Option<Pull>| p.map_or((usize::MAX, 0), |p| (p.i, ((p.len - p.was) * 960.0).round() as i32));
        let whole = (m.length + shift(self.pull.or(settling)).1.max(0)) as f32 * scale;
        if let Some(t) = head.filter(|t| *t != self.head) {
            // Keeps up with the song as it plays
            self.head = t;
            let at = t as f32 * scale;
            if self.pull.is_none() && !(self.along..self.along + wide * 0.85).contains(&at) {
                self.along = at - 30.0;
            }
        }
        self.along = self.along.clamp(0.0, (whole - wide).max(0.0));
        let bar_room = if whole > wide + 1.0 { 12.0 } else { 0.0 };
        let pull = &mut self.pull;
        let (mut touch, mut held) = (None, None);
        let shown = ui.scope(|ui| {
            ui.style_mut().always_scroll_the_only_direction = true;
            let from = ScrollSource { drag: DragScroll::Never, ..ScrollSource::ALL };
            ScrollArea::horizontal().id_salt("made").max_height(tall).auto_shrink(false).scroll_source(from).horizontal_scroll_offset(self.along).show(ui, |ui| {
                let (area, _) = ui.allocate_exact_size(Vec2::new(whole.max(wide), tall - bar_room), Sense::hover());
                let sight = ui.clip_rect();
                let paint = ui.painter().with_clip_rect(sight.intersect(area));
                let seen = |a: f32, b: f32| b >= sight.left() && a <= sight.right();
                let x = |t: i32| area.left() + t as f32 * scale;
                let bold_font = |size| FontId::new(size, FontFamily::Name("bold".into()));

                // The notes
                let live = || m.parts.iter().enumerate().filter(|(_, p)| !p.mute);
                let tuned = || live().filter(|(_, p)| !p.drums);
                let once = |n: &&[i32; 4]| n[0] < m.length;
                let sung: Vec<[i32; 4]> = over.map_or(vec![], |(v, start)| v.notes.iter().map(|n| [n[0] - start, n[1], n[2], n[3]]).filter(|n| n[0] + n[1] > 0 && n[0] < m.length).collect());
                let all = || tuned().flat_map(|(_, p)| p.notes.iter().filter(once).map(|n| n[2])).chain(sung.iter().map(|n| n[2]));
                let (lo, hi) = (all().min().unwrap_or(48) - 1, all().max().unwrap_or(72) + 1);
                let drums = live().any(|(_, p)| p.drums);
                let feet = tuned().find(|(_, p)| !p.feet.is_empty());
                let floor = area.bottom() - if feet.is_some() { 16.0 } else { 0.0 };
                let roll = Rect::from_min_max(pos2(area.left(), area.top() + ROW + 5.0), pos2(area.right(), floor - if drums { 26.0 } else { 0.0 }));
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
                            let at = [51, 46, 42, 44, 39, 38, 37, 41, 36].iter().position(|k| *k == n[2]).unwrap_or(0) as f32;
                            Rect::from_min_size(pos2(from, roll.bottom() + 1.0 + at * 2.7), Vec2::new(3.0, 2.4))
                        } else {
                            let y = roll.top() + (hi - n[2]) as f32 * row;
                            Rect::from_min_max(pos2(from, y), pos2(to, y + (row - 0.5).max(3.0)))
                        };
                        paint.rect_filled(r, 1.0, bright(i, n[3]));
                    }
                }
                // The voice goes on top, in white
                for n in &sung {
                    let y = roll.top() + (hi - n[2]) as f32 * row;
                    paint.rect_filled(Rect::from_min_max(pos2(x(n[0]), y - 0.5), pos2(x(n[0] + n[1]).max(x(n[0]) + 2.0), y + (row - 0.5).max(3.0) + 0.5)), 2.0, INK);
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
                    paint.text(pos2(area.left().max(sight.left()) + 6.0, floor + 10.0), Align2::LEFT_CENTER, "Pedal", FontId::proportional(11.0), Color32::from_rgb(0x17, 0x14, 0x16));
                }

                // The chords
                let (at, by) = shift(pull.or(settling));
                let spots: Vec<Rect> = m.chords.iter().zip(&tune.chords).enumerate().map(|(i, (c, _))| {
                    let (from, to) = (c.from + if i > at { by } else { 0 }, c.to + if i >= at { by } else { 0 });
                    Rect::from_min_max(pos2(x(from), area.top()), pos2((x(to) - 2.0).max(x(from) + 1.0), area.top() + ROW))
                }).collect();
                for (i, (c_, n)) in m.chords.iter().zip(&tune.chords).enumerate() {
                    let r = spots[i];
                    if !seen(r.left(), r.right()) {
                        continue;
                    }
                    let hit = ui.interact(r, ui.scope_id().with(("chord", i)), Sense::click());
                    if hit.clicked() {
                        touch = Some(Touch::Click(i));
                    }
                    let style = c.starters.iter().find(|s| s.id == n.style);
                    let on = picked.all.contains(&i);
                    paint.rect_filled(r, 4.0, if on { RED } else if hit.hovered() { LINE } else { FIELD });
                    if style.is_some() {
                        // Marks a chord with a style of its own
                        paint.hline(r.left() + 3.0..=(r.right() - 3.0).max(r.left() + 3.0), r.bottom() - 3.0, Stroke::new(2.0, COLOURS[2]));
                    }
                    if c_.rubs {
                        paint.hline(r.left() + 3.0..=(r.right() - 3.0).max(r.left() + 3.0), r.top() + 3.0, Stroke::new(3.0, PINK));
                    }
                    if !c_.ok {
                        paint.rect_stroke(r, 4.0, Stroke::new(1.5, PINK), egui::StrokeKind::Inside);
                    }
                    if r.width() > 14.0 {
                        let small = r.width() < 40.0;
                        // Kept in sight along with a chord that starts before it
                        let left = r.left().max(sight.left().min(r.right() - 40.0)) + if small { 3.0 } else { 7.0 };
                        paint.with_clip_rect(r.shrink(1.0).intersect(sight)).text(pos2(left, r.center().y), Align2::LEFT_CENTER, &n.n, bold_font(if small { 12.0 } else { 15.0 }), if c_.ok { INK } else { PINK });
                    }
                    let mut tip = vec![];
                    if r.width() < 76.0 {
                        tip.push(n.n.as_str());
                    }
                    tip.extend(style.map(|s| s.name.as_str()));
                    if c_.rubs {
                        tip.push("Clashes with the vocal");
                    }
                    if !tip.is_empty() {
                        hit.on_hover_text(tip.join("\n"));
                    }
                }
                // Their ends, on top, to drag. They reach a little into the next chord, more so when there's little room.
                for (i, r) in spots.iter().enumerate() {
                    let mine = pull.is_some_and(|p| p.i == i);
                    if !mine && !seen(r.left(), r.right() + 4.0) {
                        continue;
                    }
                    let zone = Rect::from_min_max(pos2(r.right() - (r.width() * 0.4).clamp(2.0, 8.0), r.top()), pos2(r.right() + 4.0, r.bottom()));
                    let hit = ui.interact(zone, ui.scope_id().with(("end", i)), Sense::drag()).on_hover_text("Drag to change its length");
                    let now = hit.hovered() || mine;
                    if now {
                        ui.ctx().set_cursor_icon(CursorIcon::ResizeHorizontal);
                        paint.vline(r.right() + 1.0, area.top()..=roll.bottom(), Stroke::new(1.5, INK));
                    } else if r.width() > 24.0 {
                        // A little grip, so it can be found
                        paint.vline(r.right() - 4.0, r.top() + 10.0..=r.bottom() - 10.0, Stroke::new(1.5, if picked.all.contains(&i) { INK } else { SOFT.gamma_multiply(0.7) }));
                    }
                    if hit.drag_started() && let Some(p) = ui.input(|i| i.pointer.press_origin()) {
                        *pull = Some(Pull { i, from: p.x, scale: zoom, was: tune.chords[i].len, len: tune.chords[i].len });
                    }
                    if let Some(p) = pull.as_mut().filter(|p| p.i == i) {
                        if let Some(to) = hit.interact_pointer_pos() {
                            p.to(to.x, unit);
                        }
                        let n = plain(p.len / unit);
                        let text = format!("{n} {}{}", if unit == 0.5 { "eighth" } else { "beat" }, if n == "1" { "" } else { "s" });
                        let spot = paint.layout_no_wrap(text, bold_font(13.0), INK);
                        let place = Rect::from_min_size(pos2((r.right() + 8.0).min(sight.right() - spot.size().x - 14.0), r.bottom() + 6.0), spot.size() + Vec2::new(12.0, 6.0));
                        paint.rect_filled(place, 4.0, LINE);
                        paint.galley(place.min + Vec2::new(6.0, 3.0), spot, INK);
                        if hit.drag_stopped() {
                            if p.len != p.was {
                                held = Some(*p);
                                touch = Some(Touch::Length(i, p.len));
                            }
                            *pull = None;
                        }
                    }
                }
                if let Some(t) = head {
                    paint.vline(area.left() + t as f32 * scale, area.top()..=area.bottom(), Stroke::new(2.0, INK));
                }
            })
        });
        self.along = shown.inner.state.clamped_offset().x;
        if let (Some(Touch::Length(..)), Some(p)) = (touch, held) {
            self.settling = Some((p, m.length, Instant::now()));
        }
        // Chords that went meanwhile, or a button let go outside the window
        if !ui.input(|i| i.pointer.any_down()) || self.pull.is_some_and(|p| p.i >= tune.chords.len()) {
            self.pull = None;
        }
        touch
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::brain::Engine;

    /// A page with a sketch, drawn at the size the window opens at
    struct Desk {
        plugin: crate::Midigen,
        page: CreatePage,
        ctx: egui::Context,
        time: f64,
    }
    impl Desk {
        fn new(change: impl Fn(&mut Sketch)) -> Self {
            let plugin = crate::Midigen::default();
            let page = CreatePage::new(plugin.settings.clone(), plugin.shared.clone(), plugin.jobs.clone());
            {
                let mut s = plugin.settings.sketch.lock().unwrap();
                s.tune = Some(Engine::new().unwrap().start("lateNight").unwrap());
                change(&mut s);
                s.touch();
            }
            let ctx = egui::Context::default();
            crate::window::style(&ctx);
            let mut d = Self { plugin, page, ctx, time: 0.0 };
            d.settle();
            d.draw(vec![]);
            d
        }
        fn tune(&self) -> Tune {
            self.plugin.settings.sketch.lock().unwrap().tune.clone().unwrap()
        }
        /// Waits until the music is what the chords say
        fn settle(&self) {
            let end = Instant::now() + Duration::from_secs(15);
            let whole: f64 = self.tune().chords.iter().map(|c| c.len * 960.0).sum();
            while self.plugin.shared.view.lock().unwrap().made.as_ref().is_none_or(|m| m.length as f64 != whole.round()) {
                assert!(Instant::now() < end, "nothing was made");
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        fn draw(&mut self, events: Vec<egui::Event>) {
            self.time += 0.1;
            let input = egui::RawInput { screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), Vec2::new(760.0, 540.0))), time: Some(self.time), events, ..Default::default() };
            self.ctx.run_ui(input, |ui| { self.page.ui(ui); }).textures_delta.clear();
        }
        /// The height of the row of chords: where a click picks the first one
        fn row(&mut self) -> f32 {
            for y in (60..160).step_by(4).map(|y| y as f32) {
                self.page.picked = Picked::from(1, 1);
                self.press(pos2(20.0, y), true);
                self.press(pos2(20.0, y), false);
                if self.page.picked == Picked::from(0, 1) {
                    return y + 10.0;
                }
            }
            panic!("no chord could be clicked");
        }
        fn press(&mut self, pos: egui::Pos2, pressed: bool) {
            self.draw(vec![egui::Event::PointerMoved(pos), egui::Event::PointerButton { pos, button: egui::PointerButton::Primary, pressed, modifiers: Default::default() }]);
        }
        fn drag(&mut self, from: egui::Pos2, by: f32) {
            self.draw(vec![egui::Event::PointerMoved(from)]);
            self.press(from, true);
            for k in 1..=4 {
                self.draw(vec![egui::Event::PointerMoved(from + Vec2::new(by * k as f32 / 4.0, 0.0))]);
            }
            self.press(from + Vec2::new(by, 0.0), false);
            self.draw(vec![]);
        }
    }

    #[test]
    fn dragging_the_end_of_a_chord_changes_its_length() {
        let mut d = Desk::new(|_| {});
        let y = d.row();
        let was = d.tune();
        // Eight bars across the window
        let beat = d.page.view.zoom;
        assert!(beat > FARTHEST, "a short song fills the window");
        let end = |lens: f32, beat: f32| lens * beat - 3.0;
        // The third chord, from four beats to half a beat
        d.drag(pos2(end(12.0, beat), y), -3.5 * beat);
        let now = d.tune();
        assert_eq!(now.chords[2].len, 0.5);
        assert_eq!(d.page.picked, Picked::from(2, 1));
        let others = |t: &Tune| t.chords.iter().enumerate().filter(|(i, _)| *i != 2).map(|(_, c)| c.clone()).collect::<Vec<_>>();
        assert_eq!(others(&now), others(&was), "the rest keep their lengths");
        // And out again, from as short as that
        d.settle();
        d.draw(vec![]);
        d.draw(vec![]);
        let beat = d.page.view.zoom;
        d.drag(pos2(end(8.5, beat), y), 1.5 * beat);
        assert_eq!(d.tune().chords[2].len, 2.0);
        // Never to nothing, and one drag is one step to undo
        d.settle();
        d.draw(vec![]);
        d.draw(vec![]);
        let beat = d.page.view.zoom;
        d.page.at = None;
        let steps = d.page.past.len();
        d.drag(pos2(end(4.0, beat), y), -30.0 * beat);
        assert_eq!(d.tune().chords[0].len, 0.5);
        assert_eq!(d.page.past.len(), steps + 1);
        d.page.step(true);
        assert_eq!(d.tune().chords[0].len, 4.0);
    }

    #[test]
    fn a_long_song_scrolls_instead_of_shrinking() {
        let mut d = Desk::new(|s| {
            let t = s.tune.as_mut().unwrap();
            t.chords = t.chords.iter().cycle().take(36).cloned().collect();
        });
        assert_eq!(d.page.view.zoom, FARTHEST);
        let whole = 36.0 * 4.0 * FARTHEST;
        // Zooming goes closer, and no further out than this
        d.page.view.zoom_by(1.5, 700.0);
        d.draw(vec![]);
        assert_eq!(d.page.view.zoom, FARTHEST * 1.5);
        d.page.view.zoom_by(0.1, 700.0);
        d.draw(vec![]);
        assert_eq!(d.page.view.zoom, FARTHEST);
        // A song that grows shrinks to that first, wherever it was
        let mut grown = Desk::new(|s| s.tune.as_mut().unwrap().chords.truncate(2));
        assert!(grown.page.view.zoom > 80.0);
        {
            let mut s = grown.plugin.settings.sketch.lock().unwrap();
            s.tune = Some(d.tune());
            s.touch();
        }
        grown.settle();
        grown.draw(vec![]);
        assert_eq!(grown.page.view.zoom, FARTHEST);
        // The picture follows the song as it plays
        d.page.view.along = 0.0;
        d.plugin.shared.beat.store(130f64.to_bits(), Ordering::Relaxed);
        d.draw(vec![]);
        d.draw(vec![]);
        let along = d.page.view.along;
        assert!(along > 0.0 && (along..along + 760.0).contains(&(130.0 * FARTHEST)) && along <= whole, "{along}");
        // And stays where it's put once it stops
        d.page.view.along = 0.0;
        d.draw(vec![]);
        assert_eq!(d.page.view.along, 0.0);
    }

    #[test]
    fn a_melody_can_be_gone_with() {
        let mut d = Desk::new(|s| s.bar = 2);
        let line = |p: i32, i: i32| [3840 + i * 3840, 3600, p, 90];
        {
            // F over Dm9, C over G13 and F over Cmaj9: the last clashes
            let mut song = d.plugin.settings.song.lock().unwrap();
            song.put(Part { name: "Tune".into(), inst: "lead".into(), notes: vec![line(65, 0), line(62, 1), line(65, 2)], ..Part::new(4) }, 100.0);
        }
        let until = |d: &mut Desk, what: &str, ok: &dyn Fn(&Sketch, &Made) -> bool| {
            let end = Instant::now() + Duration::from_secs(15);
            loop {
                d.draw(vec![]);
                let (s, m) = (d.plugin.settings.sketch.lock().unwrap().clone(), d.plugin.shared.view.lock().unwrap().made.clone().unwrap());
                if ok(&s, &m) {
                    return (s, m);
                }
                assert!(Instant::now() < end, "{what}");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        let was = d.plugin.shared.view.lock().unwrap().made.clone().unwrap();
        d.page.tab = Tab::Vocal;
        d.page.jobs.send(Job::Vocal(Some(Voice::Midi(4)))).unwrap();
        let (s, m) = until(&mut d, "it's heard, and the clash is found", &|s, m| s.vocal.is_some() && m.chords.iter().any(|c| c.rubs));
        assert_eq!(s.vocal.as_ref().unwrap().says, "Heard 3 notes, from D4 to F4.");
        assert!(s.vocal.unwrap().room);
        assert_eq!(m.chords.iter().map(|c| c.rubs).collect::<Vec<_>>()[..4], [false, false, true, false]);
        assert_ne!(m.parts[0].notes, was.parts[0].notes, "room is left for it");
        assert_eq!(m.parts[1].notes, was.parts[1].notes, "the bass stays");
        d.page.jobs.send(Job::FitVocal(vec![], 0)).unwrap();
        let before = d.tune();
        let (s, _) = until(&mut d, "the clash is fixed", &|_, m| m.chords.iter().all(|c| !c.rubs));
        let now = s.tune.unwrap();
        assert_eq!(now.chords.iter().zip(&before.chords).filter(|(a, b)| a != b).count(), 1);
        // It's saved with the song, and can be let go of
        let s = d.plugin.settings.sketch.lock().unwrap().clone();
        assert!(serde_json::from_str::<Sketch>(&serde_json::to_string(&s).unwrap()).unwrap().same(&s));
        d.page.jobs.send(Job::Vocal(None)).unwrap();
        until(&mut d, "it's let go", &|s, _| s.vocal.is_none());
    }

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
        let mut chords: Vec<_> = ["A", "B", "C", "D", "E"].map(|n| Chord { n: n.into(), len: 4.0, nudge: 0.0, style: String::new() }).into();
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
        for style in DRY {
            restyle(&c, &mut p, style.into());
            assert!(!p.pedal, "{style} notes come with the foot off");
            restyle(&c, &mut p, "ballad".into());
            assert!(p.pedal);
        }
        swap(&c, &mut p, "strings");
        assert_eq!((p.id, p.style.as_str(), p.level, p.channel, p.pedal), (3, "hold", 80, 5, false));
        swap(&c, &mut p, "drums");
        assert_eq!((p.style.as_str(), p.channel), ("kit", 0));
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
        let chord = |n: &str, len, nudge| Chord { n: n.into(), len, nudge, style: String::new() };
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
}
