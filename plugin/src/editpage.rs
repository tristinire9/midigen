//! The Edit page: one part's notes, and graphs of how they sound, to change by hand.
use crate::Settings;
use crate::brain::{Job, Shared};
use crate::edit::{Edit, Lane, Shape, pitch_name, snap};
use crate::mixpage::soft;
use crate::player::{Event, Kind};
use crate::song::{BEND, Part, fresh};
use crate::window::{BACK, FIELD, INK, LINE, Page, RED, SOFT, bold, menu_button, pick};
use crossbeam::channel::Sender;
use egui::{self, Align, Align2, Color32, ComboBox, CursorIcon, FontId, Key, Label, Layout, Pos2, Rect, RichText, Sense, Slider, Stroke, StrokeKind, Vec2, pos2};
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;

const GRIDS: [(i32, &str); 6] = [(960, "Beats"), (480, "Eighths"), (240, "Sixteenths"), (320, "Triplets"), (120, "32nds"), (1, "No grid")];
const KEYS: f32 = 34.0; // the names beside the notes
const RULER: f32 = 15.0;
const BLUE: Color32 = Color32::from_rgb(0x7a, 0xa9, 0xff);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Graph {
    Loudness,
    Swell,
    Vibrato,
    Pitch,
    Pedal,
}
const GRAPHS: [(Graph, &str, &str); 5] = [
    (Graph::Loudness, "Loudness", "How hard each note is struck"),
    (Graph::Swell, "Swell", "How loud held notes are as they go on"),
    (Graph::Vibrato, "Vibrato", "The mod wheel, which is vibrato on most sounds"),
    (Graph::Pitch, "Pitch bend", "Slides away from the note and back"),
    (Graph::Pedal, "Pedal", "When the sustain pedal is down"),
];

enum Drag {
    /// Everything is worked out from how it was when the drag began
    Move { was: Edit, first: usize, pitch: i32 },
    Stretch { was: Edit },
    New { at: usize, from: i32 },
    Box,
    Strike { last: Pos2 },
    Curve { last: (i32, i32) },
    Foot { was: Edit, from: i32, down: bool },
}

pub struct EditPage {
    settings: Arc<Settings>,
    shared: Arc<Shared>,
    jobs: Sender<Job>,
    channel: Option<u8>,
    /// The first tick in view, and how many are
    from: f64,
    across: f64,
    /// The highest pitch in view
    top: i32,
    picked: BTreeSet<usize>,
    graph: Graph,
    grid: i32,
    pen: bool,
    each: bool,
    much: f64,
    drag: Option<Drag>,
    /// The part in the middle of a drag, before it's settled
    draft: Option<Edit>,
    past: Vec<(u8, Option<Edit>)>,
    future: Vec<(u8, Option<Edit>)>,
    head: f64,
}

impl EditPage {
    pub fn new(settings: Arc<Settings>, shared: Arc<Shared>, jobs: Sender<Job>) -> Self {
        Self {
            settings, shared, jobs, channel: None, from: 0.0, across: 3840.0 * 4.0, top: 84, picked: BTreeSet::new(), graph: Graph::Loudness, grid: 240, pen: false, each: true, much: 0.6,
            drag: None, draft: None, past: vec![], future: vec![], head: 0.0,
        }
    }

    /// Goes to a part, with its music in view
    fn show(&mut self, channel: u8, e: &Edit) {
        self.channel = Some(channel);
        self.picked.clear();
        (self.drag, self.draft) = (None, None);
        let bar = self.shared.bar().max(1);
        self.from = (e.notes.iter().map(|n| n[0]).min().unwrap_or(0) / bar * bar) as f64;
        let mut p: Vec<i32> = e.notes.iter().map(|n| n[2]).collect();
        p.sort_unstable();
        self.top = p.get(p.len() / 2).map_or(72, |m| m + 13);
    }

    fn settle(&mut self, channel: u8, new: Option<Edit>, remember: bool) {
        let mut song = self.settings.song.lock().unwrap();
        let Some(part) = song.parts.iter_mut().find(|p| p.channel == channel) else { return };
        let old = std::mem::replace(&mut part.edit, new);
        song.hand = fresh();
        if remember {
            self.past.push((channel, old));
            if self.past.len() > 100 {
                self.past.remove(0);
            }
            self.future.clear();
        }
    }

    fn step(&mut self, back: bool) {
        let Some((channel, to)) = (if back { self.past.pop() } else { self.future.pop() }) else { return };
        let now = self.settings.song.lock().unwrap().parts.iter().find(|p| p.channel == channel).map(|p| p.edit.clone());
        let Some(now) = now else { return }; // that part is gone
        if back { self.future.push((channel, now)) } else { self.past.push((channel, now)) }
        self.settle(channel, to, false);
        self.channel = Some(channel);
        self.picked.clear();
    }

    fn tap(&self, channel: u8, pitch: i32, velocity: i32) {
        let _ = self.shared.taps.push(Event { at: 0, channel, kind: Kind::On { pitch: pitch.clamp(0, 127) as u8, velocity: velocity.clamp(1, 127) as u8 } });
    }

    fn open_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid", "midi"]).pick_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Open(f.path().into()))));
    }

    fn save_file(&self) {
        let chosen = rfd::AsyncFileDialog::new().add_filter("MIDI", &["mid"]).set_file_name("midigen-edited.mid").save_file();
        let jobs = self.jobs.clone();
        std::thread::spawn(move || pollster::block_on(chosen).map(|f| jobs.send(Job::Save(f.path().into()))));
    }

    fn new_part(&mut self, ui: &mut egui::Ui) {
        let instruments = self.shared.view.lock().unwrap().instruments.clone();
        let mut chosen = None;
        ComboBox::from_id_salt("new part").width(100.0).height(260.0).selected_text("New part").show_ui(ui, |ui| {
            for i in &instruments {
                if ui.selectable_label(false, &i.name).clicked() {
                    chosen = Some((i.id.clone(), i.name.clone()));
                }
            }
        });
        let Some((inst, name)) = chosen else { return };
        let on = self.shared.made_on();
        let mut song = self.settings.song.lock().unwrap();
        let drums = inst == "drums" && !on.contains(&10) && song.parts.iter().all(|p| p.channel != 10);
        let Some(channel) = (if drums { Some(10) } else { song.free_channel(&on) }) else { return };
        let part = Part { name, inst, edit: Some(Edit { on: true, ..Default::default() }), ..Part::new(channel) };
        song.put(part, self.shared.bpm().unwrap_or(120.0));
        drop(song);
        self.show(channel, &Edit::default());
        self.top = if drums { 54 } else { 78 };
        self.pen = true;
    }

    /// Draws the page. Returns the page to go to, if any.
    pub fn ui(&mut self, ui: &mut egui::Ui) -> Option<Page> {
        let mut go = None;
        let (parts, pedal, fade) = {
            let s = self.settings.song.lock().unwrap();
            // A track that never said its name goes by its instrument
            let v = self.shared.view.lock().unwrap();
            let called = |p: &Part| if p.name.starts_with("Channel ") { v.instruments.iter().find(|i| i.id == p.inst).map_or(p.name.clone(), |i| i.name.clone()) } else { p.name.clone() };
            let plain: Vec<_> = s.parts.iter().map(|p| (p.channel, called(p))).collect();
            let twice = |name: &str| plain.iter().filter(|n| n.1 == name).count() > 1;
            let names: Vec<_> = plain.iter().map(|(c, n)| (*c, if twice(n) { format!("{n}, Ch {c}") } else { n.clone() })).collect();
            (names, s.pedal_out as i32, s.fade_cc as i32)
        };
        let part = |c: u8| self.settings.song.lock().unwrap().parts.iter().find(|p| p.channel == c).cloned();
        let fixed = self.shared.view.lock().unwrap().fixed.clone();
        // An untouched part starts from what's playing: fixed, or as it was
        let heard = |p: &Part| {
            let f = fixed.iter().find(|f| f.0 == p.channel).filter(|_| self.settings.repaired.value());
            let (notes, cc) = f.map_or((p.notes.clone(), p.cc.clone()), |(_, r)| (r.notes.clone(), r.cc.clone()));
            Edit { notes, cc, on: true }
        };
        let shown = |p: &Part| p.edit.clone().filter(|e| e.on).unwrap_or_else(|| heard(p));
        let sent = self.shared.open_on.swap(0, Ordering::Relaxed) as u8;
        let sent = part(sent);
        if sent.is_some() {
            self.channel = None; // so it's brought into view
        }
        let mut now = sent.or_else(|| self.channel.and_then(part)).or_else(|| parts.first().and_then(|p| part(p.0)));
        let base = now.as_ref().map(shown);
        if let (Some(p), Some(e)) = (&now, &base) && self.channel != Some(p.channel) {
            let (c, e) = (p.channel, e.clone());
            self.show(c, &e);
        }

        let mut step = None;
        ui.horizontal(|ui| {
            go = menu_button(ui).then_some(Page::Menu);
            ui.label(bold("Edit", 20.0));
            if let Some(p) = &now {
                let mut c = p.channel;
                ComboBox::from_id_salt("part").width(170.0).truncate().selected_text(parts.iter().find(|x| x.0 == p.channel).map_or("", |x| x.1.as_str())).show_ui(ui, |ui| {
                    for (channel, name) in &parts {
                        ui.selectable_value(&mut c, *channel, name.as_str());
                    }
                });
                if c != p.channel {
                    now = self.settings.song.lock().unwrap().parts.iter().find(|p| p.channel == c).cloned();
                    self.channel = None; // shown afresh next time
                }
            }
            self.new_part(ui);
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if !parts.is_empty() && ui.button(bold("Save MIDI", 15.0)).on_hover_text("One file with a track per part, just as they play").clicked() {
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
        let Some(p) = now else {
            ui.add_space(ui.available_height() * 0.2);
            ui.vertical_centered(|ui| {
                ui.label(bold("Bring in some MIDI", 26.0));
                ui.add_space(6.0);
                ui.label(RichText::new("Set a MIDI track’s output to Midigen and play it once, or open a file.\nYou can also start a new part above, or send one here from Create.").color(SOFT));
                ui.add_space(14.0);
                if ui.button("Open a MIDI file").clicked() {
                    self.open_file();
                }
            });
            return go;
        };
        let Some(base) = base.filter(|_| self.channel.is_some()) else { return go };
        let mut work = self.draft.clone().unwrap_or_else(|| base.clone());
        self.picked.retain(|i| *i < work.notes.len());
        let locked = p.edit.as_ref().is_some_and(|e| !e.on);
        let mut live = false; // whether a slider is being dragged

        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 7.0;
            // Always there, so nothing moves under the mouse at the first change
            let mine = p.edit.clone();
            ui.add_enabled_ui(mine.is_some(), |ui| {
                let e = mine.unwrap_or_else(|| Edit { on: false, ..Default::default() });
                for (on, name, about) in [(true, "Edited", "Plays your version"), (false, "Before", "Plays the part as it came")] {
                    if ui.add(egui::Button::new(name).fill(if p.edit.is_some() && e.on == on { RED } else { FIELD })).on_hover_text(about).clicked() && e.on != on {
                        self.settle(p.channel, Some(Edit { on, ..e.clone() }), false);
                        self.picked.clear();
                    }
                }
                if ui.button("Start again").on_hover_text("Drops your changes to this part. Undo brings them back.").clicked() {
                    self.settle(p.channel, None, true);
                    self.picked.clear();
                }
            });
            ui.checkbox(&mut self.pen, "Draw notes").on_hover_text("Drag on an empty spot to draw a note. Without this, double-click to add one.");
            pick(ui, "grid", 100.0, &mut self.grid, &GRIDS);
            for (name, by) in [("−", 1.5), ("+", 1.0 / 1.5)] {
                if ui.button(name).on_hover_text("Zoom").clicked() {
                    self.zoom(by, 0.5);
                }
            }
            if ui.button("Add parts that fit").on_hover_text("Reads the chords of the parts you have, and opens Create with them").clicked() {
                let _ = self.jobs.send(Job::Fit);
                go = Some(Page::Create);
            }
        });

        let lane = |g: Graph| match g {
            Graph::Swell => Lane { number: fade, rest: 100, most: 127 },
            Graph::Vibrato => Lane { number: 1, rest: 0, most: 127 },
            Graph::Pitch => Lane { number: BEND, rest: 8192, most: 16383 },
            _ => Lane { number: pedal, rest: 0, most: 127 },
        };
        let settled = work.clone();
        ui.add_enabled_ui(!locked, |ui| {
            self.roll(ui, &mut work, p.channel);
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 4.0;
                ui.spacing_mut().interact_size.y = 26.0;
                ui.spacing_mut().button_padding.y = 3.0;
                for (g, name, about) in GRAPHS {
                    let on = self.graph == g;
                    let b = egui::Button::new(RichText::new(name).color(if on { INK } else { SOFT })).fill(if on { FIELD } else { Color32::TRANSPARENT }).stroke(Stroke::new(1.0, if on { SOFT } else { Color32::TRANSPARENT }));
                    if ui.add(b).on_hover_text(about).clicked() {
                        self.graph = g;
                    }
                }
                let hint = match self.graph {
                    Graph::Loudness => "Drag the bars",
                    Graph::Pedal => "Drag to press or lift it",
                    _ => "Drag to draw",
                };
                soft(ui, hint);
            });
            self.chart(ui, &mut work, lane(self.graph));
            live |= self.notes_row(ui, &mut work, p.channel);
            self.shapes_row(ui, &mut work, lane(self.graph));
        });

        if ui.input(|i| i.key_pressed(Key::Delete) || i.key_pressed(Key::Backspace)) && ui.ctx().memory(|m| m.focused().is_none()) && !self.picked.is_empty() && !locked {
            work.remove(&self.list());
            self.picked.clear();
        }
        if let Some(undo) = step {
            (self.drag, self.draft) = (None, None);
            self.step(undo);
        } else if live || self.drag.is_some() {
            if work != settled {
                self.draft = Some(work);
            }
        } else {
            self.draft = None;
            if work != base {
                work.on = true;
                self.settle(p.channel, Some(work), true);
            }
        }
        go
    }

    fn list(&self) -> Vec<usize> {
        self.picked.iter().copied().collect()
    }
    /// The picked notes, or all of them
    fn list_or_all(&self, e: &Edit) -> Vec<usize> {
        if self.picked.is_empty() { (0..e.notes.len()).collect() } else { self.list() }
    }

    fn zoom(&mut self, by: f64, around: f64) {
        let wide = (self.across * by).clamp(960.0, 3840.0 * 64.0);
        self.from = (self.from + (self.across - wide) * around).max(0.0);
        self.across = wide;
    }

    fn roll(&mut self, ui: &mut egui::Ui, e: &mut Edit, channel: u8) {
        let (area, _) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 190.0 + crate::window::spare() * 0.6), Sense::hover());
        let face = Rect::from_min_max(pos2(area.left() + KEYS, area.top() + RULER), area.max);
        let r = ui.interact(face, ui.scope_id().with("roll"), Sense::click_and_drag());
        let mouse = ui.input(|i| i.pointer.hover_pos());

        // Wheels and pads: along, up and down, and zoom
        if self.drag.is_none() && mouse.is_some_and(|m| area.contains(m)) {
            let (wheel, zoom, shift) = ui.input(|i| (i.smooth_scroll_delta(), i.zoom_delta(), i.modifiers.shift));
            let (dx, dy) = if shift && wheel.x == 0.0 { (wheel.y, 0.0) } else { (wheel.x, wheel.y) };
            self.from = (self.from - dx as f64 / face.width() as f64 * self.across).max(0.0);
            if dy.abs() > 0.5 {
                self.top = (self.top + (dy / 8.0).round() as i32).clamp(20, 127);
            }
            if zoom != 1.0 {
                self.zoom(1.0 / zoom as f64, mouse.map_or(0.5, |m| ((m.x - face.left()) / face.width()) as f64));
            }
        }
        // Follow the song while it plays
        let head = f64::from_bits(self.shared.beat.load(Ordering::Relaxed)) * 960.0;
        if head != self.head && self.drag.is_none() && !(self.from..self.from + self.across).contains(&head) && (head - self.head).abs() < 3840.0 {
            let bar = self.shared.bar().max(1) as f64;
            self.from = (head / bar).floor() * bar;
        }
        self.head = head;

        let row = 8.0;
        let (from, per, top) = (self.from, self.across / face.width() as f64, self.top);
        let x = move |t: f64| face.left() + ((t - from) / per) as f32;
        let tick = move |at: f32| (from + (at - face.left()) as f64 * per).max(0.0) as i32;
        let y = move |p: i32| face.top() + (top - p) as f32 * row;
        let pitch = move |at: f32| (top - ((at - face.top()) / row).floor() as i32).clamp(0, 127);
        let place = |n: &[i32; 4]| Rect::from_min_max(pos2(x(n[0] as f64), y(n[2])), pos2(x((n[0] + n[1]) as f64).max(x(n[0] as f64) + 4.0), y(n[2]) + row));
        let hit = |e: &Edit, m: Pos2| e.notes.iter().rposition(|n| place(n).expand2(Vec2::new(1.0, 1.0)).contains(m));
        let edge = |e: &Edit, i: usize, m: Pos2| { let b = place(&e.notes[i]); b.width() > 12.0 && m.x > b.right() - 6.0 };
        let more = ui.input(|i| i.modifiers.shift || i.modifiers.command);

        if let Some(m) = mouse.filter(|m| face.contains(*m) && self.drag.is_none()) && let Some(i) = hit(e, m) {
            ui.ctx().set_cursor_icon(if edge(e, i, m) { CursorIcon::ResizeHorizontal } else { CursorIcon::Grab });
        }
        if r.double_clicked() && let Some(m) = r.interact_pointer_pos() && hit(e, m).is_none() {
            let start = if self.grid > 1 { tick(m.x) / self.grid * self.grid } else { tick(m.x) };
            e.notes.push([start, self.grid.max(240), pitch(m.y), 84]);
            self.picked = [e.notes.len() - 1].into();
            self.tap(channel, pitch(m.y), 84);
        } else if r.clicked() && let Some(m) = r.interact_pointer_pos() {
            match hit(e, m) {
                Some(i) => {
                    if !more {
                        self.picked.clear();
                    }
                    if !self.picked.remove(&i) {
                        self.picked.insert(i);
                    }
                    self.tap(channel, e.notes[i][2], e.notes[i][3]);
                }
                None if !more => self.picked.clear(),
                None => {}
            }
        }
        let origin = ui.input(|i| i.pointer.press_origin());
        if r.drag_started() && let Some(m) = origin {
            self.drag = Some(match hit(e, m) {
                Some(i) => {
                    if !self.picked.contains(&i) {
                        self.picked = [i].into();
                    }
                    if edge(e, i, m) { Drag::Stretch { was: e.clone() } } else { Drag::Move { was: e.clone(), first: i, pitch: e.notes[i][2] } }
                }
                None if self.pen => {
                    let start = if self.grid > 1 { tick(m.x) / self.grid * self.grid } else { tick(m.x) };
                    e.notes.push([start, self.grid.max(60), pitch(m.y), 84]);
                    self.picked = [e.notes.len() - 1].into();
                    self.tap(channel, pitch(m.y), 84);
                    Drag::New { at: e.notes.len() - 1, from: start }
                }
                None => Drag::Box,
            });
        }
        if r.dragged() && let (Some(m), Some(o)) = (r.interact_pointer_pos(), origin) {
            let list = self.list();
            // Notes move by whole steps, so what makes them sound played is kept
            let by = snap(((m.x - o.x) as f64 * per) as i32, if ui.input(|i| i.modifiers.alt) { 1 } else { self.grid });
            let mut sound = None;
            match &mut self.drag {
                Some(Drag::Move { was, first, pitch: last }) => {
                    *e = was.clone();
                    e.shift(&list, by, -((m.y - o.y) / row).round() as i32);
                    let n = e.notes[*first];
                    if n[2] != *last {
                        *last = n[2];
                        sound = Some(n);
                    }
                }
                Some(Drag::Stretch { was }) => {
                    *e = was.clone();
                    e.stretch(&list, by);
                }
                Some(Drag::New { at, from }) => {
                    if let Some(n) = e.notes.get_mut(*at) {
                        n[1] = (snap(tick(m.x) - *from, self.grid)).max(self.grid.max(60));
                    }
                }
                Some(Drag::Box) => {
                    let b = Rect::from_two_pos(o, m);
                    self.picked = e.notes.iter().enumerate().filter(|(_, n)| place(n).intersects(b)).map(|(i, _)| i).collect();
                }
                _ => {}
            }
            if let Some(n) = sound {
                self.tap(channel, n[2], n[3]);
            }
        }

        // The picture
        let all = ui.painter().with_clip_rect(area);
        let paint = ui.painter().with_clip_rect(face);
        paint.rect_filled(face, 0.0, Color32::from_rgb(0x1f, 0x1b, 0x1d));
        for p in pitch(face.bottom() - 1.0)..=top {
            if [1, 3, 6, 8, 10].contains(&p.rem_euclid(12)) {
                paint.rect_filled(Rect::from_min_size(pos2(face.left(), y(p)), Vec2::new(face.width(), row)), 0.0, BACK);
            }
            if p.rem_euclid(12) == 0 {
                paint.hline(face.x_range(), y(p) + row, Stroke::new(1.0, LINE));
                all.text(pos2(area.left() + KEYS - 5.0, y(p) + row / 2.0), Align2::RIGHT_CENTER, pitch_name(p), FontId::proportional(11.0), SOFT);
            }
        }
        self.lines(&paint, face, Some(&all));
        for (i, n) in e.notes.iter().enumerate() {
            let b = place(n);
            if !b.intersects(face) {
                continue;
            }
            let on = self.picked.contains(&i);
            paint.rect_filled(b.shrink2(Vec2::new(0.0, 0.5)), 2.0, BLUE.gamma_multiply(0.35 + 0.65 * n[3] as f32 / 127.0));
            if on {
                paint.rect_stroke(b, 2.0, Stroke::new(1.5, INK), StrokeKind::Inside);
            }
        }
        // Notes that are out of sight
        let hidden = |f: &dyn Fn(&Rect) -> bool| e.notes.iter().any(|n| { let b = place(n); b.right() > face.left() && b.left() < face.right() && f(&b) });
        if hidden(&|b| b.bottom() <= face.top()) {
            paint.text(face.center_top() + Vec2::new(0.0, 2.0), Align2::CENTER_TOP, "More above", FontId::proportional(11.0), SOFT);
        }
        if hidden(&|b| b.top() >= face.bottom()) {
            paint.text(face.center_bottom(), Align2::CENTER_BOTTOM, "More below", FontId::proportional(11.0), SOFT);
        }
        if e.notes.is_empty() {
            paint.text(face.center(), Align2::CENTER_CENTER, "Double-click to add a note, or turn on Draw notes and drag", FontId::proportional(14.0), SOFT);
        }
        if let (Some(Drag::Box), Some(o), Some(m)) = (&self.drag, origin, r.interact_pointer_pos()) {
            paint.rect_stroke(Rect::from_two_pos(o, m), 0.0, Stroke::new(1.0, INK), StrokeKind::Inside);
        }
        if r.drag_stopped() {
            self.drag = None;
        }
    }

    /// Bars, beats and the playhead
    fn lines(&self, paint: &egui::Painter, face: Rect, names: Option<&egui::Painter>) {
        let bar = self.shared.bar().max(1);
        let x = |t: i32| face.left() + ((t as f64 - self.from) / self.across) as f32 * face.width();
        let wide = bar as f64 / self.across * face.width() as f64;
        let step = if wide > 90.0 { 960 } else if wide > 14.0 { bar } else { bar * 4 };
        let mut t = self.from as i32 / step * step;
        while (t as f64) < self.from + self.across {
            let main = t % bar == 0;
            paint.vline(x(t), face.y_range(), Stroke::new(if main { 1.5 } else { 0.5 }, LINE));
            if let Some(n) = names.filter(|_| main && x(t) >= face.left() - 1.0) {
                n.text(pos2(x(t) + 3.0, face.top() - 1.0), Align2::LEFT_BOTTOM, format!("{}", t / bar + 1), FontId::proportional(11.0), SOFT);
            }
            t += step;
        }
        paint.vline(x(self.head as i32), face.y_range(), Stroke::new(1.5, INK));
    }

    fn chart(&mut self, ui: &mut egui::Ui, e: &mut Edit, lane: Lane) {
        let (area, _) = ui.allocate_exact_size(Vec2::new(ui.available_width(), 92.0 + crate::window::spare() * 0.25), Sense::hover());
        let face = Rect::from_min_max(pos2(area.left() + KEYS, area.top()), area.max);
        let r = ui.interact(face, ui.scope_id().with("chart"), Sense::click_and_drag());
        let (from, per) = (self.from, self.across / face.width() as f64);
        let x = move |t: i32| face.left() + ((t as f64 - from) / per) as f32;
        let tick = move |at: f32| (from + (at - face.left()) as f64 * per).max(0.0) as i32;
        let inner = face.shrink2(Vec2::new(0.0, 4.0));
        let most = if self.graph == Graph::Loudness { 127 } else { lane.most };
        let y = move |v: i32| inner.bottom() - v as f32 / most as f32 * inner.height();
        let value = move |at: f32| (((inner.bottom() - at) / inner.height()).clamp(0.0, 1.0) * most as f32).round() as i32;
        let origin = ui.input(|i| i.pointer.press_origin());

        if r.drag_started() && let Some(o) = origin {
            let t = tick(o.x);
            self.drag = Some(match self.graph {
                Graph::Loudness => Drag::Strike { last: o },
                Graph::Pedal => Drag::Foot { was: e.clone(), from: t, down: e.value(lane, t) < 64 },
                _ => Drag::Curve { last: (t, value(o.y)) },
            });
        }
        if r.clicked() && self.graph == Graph::Pedal && let Some(m) = r.interact_pointer_pos() {
            let t = tick(m.x);
            if let Some((a, b)) = e.feet(lane).into_iter().find(|f| f.0 <= t && t < f.1) {
                e.foot(lane, a, b, false);
            }
        }
        let clicked = r.clicked() && self.graph == Graph::Loudness;
        if (r.dragged() || clicked) && let Some(m) = r.interact_pointer_pos() {
            let last = if let Some(Drag::Strike { last }) = &self.drag { *last } else { m };
            match &mut self.drag {
                Some(Drag::Curve { last }) => {
                    let to = (tick(m.x), value(m.y));
                    if to != *last {
                        e.line(lane, *last, to);
                        *last = to;
                    }
                }
                Some(Drag::Foot { was, from, down }) => {
                    *e = was.clone();
                    let t = tick(m.x);
                    if (t - *from).abs() > 10 {
                        e.foot(lane, t.min(*from), t.max(*from), *down);
                    }
                }
                Some(Drag::Strike { .. }) | None if self.graph == Graph::Loudness => {
                    // Every bar the mouse went past, at the height it passed
                    let (a, b) = if last.x <= m.x { (last, m) } else { (m, last) };
                    let list = self.list_or_all(e);
                    e.each(&list, |n| {
                        let at = x(n[0]) + 2.0;
                        if at >= a.x - 5.0 && at <= b.x + 5.0 {
                            let k = if b.x - a.x < 1.0 { 1.0 } else { ((at - a.x) / (b.x - a.x)).clamp(0.0, 1.0) };
                            n[3] = value(if b.x - a.x < 1.0 { m.y } else { a.y + (b.y - a.y) * k });
                        }
                    });
                    if let Some(Drag::Strike { last }) = &mut self.drag {
                        *last = m;
                    }
                }
                _ => {}
            }
        }
        if r.drag_stopped() {
            self.drag = None;
        }

        let paint = ui.painter().with_clip_rect(face);
        paint.rect_filled(face, 0.0, Color32::from_rgb(0x1f, 0x1b, 0x1d));
        self.lines(&paint, face, None);
        let faint = BLUE.gamma_multiply(0.25);
        match self.graph {
            Graph::Loudness => {
                for (i, n) in e.notes.iter().enumerate() {
                    let on = self.picked.is_empty() || self.picked.contains(&i);
                    paint.rect_filled(Rect::from_min_max(pos2(x(n[0]), y(n[3])), pos2(x(n[0]) + 4.0, face.bottom())), 1.0, if on { BLUE } else { faint });
                    paint.circle_filled(pos2(x(n[0]) + 2.0, y(n[3])), 3.5, if on { INK } else { SOFT.gamma_multiply(0.5) });
                }
            }
            Graph::Pedal => {
                for (a, b) in e.feet(lane) {
                    paint.rect_filled(Rect::from_min_max(pos2(x(a), inner.top() + 22.0), pos2(x(b) - 1.0, inner.bottom() - 8.0)), 3.0, BLUE.gamma_multiply(0.75));
                }
            }
            _ => {
                // Where the notes are, so a curve can be lined up with them
                for i in &self.picked {
                    let n = e.notes[*i];
                    paint.rect_filled(Rect::from_min_max(pos2(x(n[0]), face.top()), pos2(x(n[0] + n[1]), face.bottom())), 0.0, INK.gamma_multiply(0.05));
                }
                paint.hline(face.x_range(), y(lane.rest), Stroke::new(1.0, SOFT.gamma_multiply(0.4)));
                let mut at = (face.left(), y(e.value(lane, self.from as i32)));
                let mut points = vec![pos2(at.0, at.1)];
                for (t, v) in e.curve(lane).into_iter().filter(|c| c.0 as f64 > self.from && (c.0 as f64) < self.from + self.across) {
                    let to = (x(t), y(v));
                    if to.0 - at.0 > 4.0 {
                        points.push(pos2(to.0, at.1)); // it holds until the next one
                    }
                    points.push(pos2(to.0, to.1));
                    at = to;
                }
                points.push(pos2(face.right(), at.1));
                // One mesh, so there are no seams between its pieces
                let floor = y(if self.graph == Graph::Pitch { lane.rest } else { 0 });
                let mut fill = egui::Mesh::default();
                for (i, p) in points.iter().enumerate() {
                    fill.colored_vertex(*p, faint);
                    fill.colored_vertex(pos2(p.x, floor), faint);
                    if i > 0 {
                        let k = i as u32 * 2;
                        fill.add_triangle(k - 2, k - 1, k);
                        fill.add_triangle(k - 1, k, k + 1);
                    }
                }
                paint.add(egui::Shape::mesh(fill));
                paint.add(egui::Shape::line(points, Stroke::new(2.0, BLUE)));
            }
        }
        let (high, low) = match self.graph {
            Graph::Loudness | Graph::Swell => ("Loud", "Soft"),
            Graph::Vibrato => ("Full", "None"),
            Graph::Pitch => ("Up", "Down"),
            Graph::Pedal => ("", ""),
        };
        let left = ui.painter();
        left.text(pos2(area.left() + KEYS - 5.0, area.top() + 2.0), Align2::RIGHT_TOP, high, FontId::proportional(11.0), SOFT);
        left.text(pos2(area.left() + KEYS - 5.0, area.bottom() - 2.0), Align2::RIGHT_BOTTOM, low, FontId::proportional(11.0), SOFT);
    }

    /// Exact changes to the picked notes. Returns whether a number is being dragged.
    fn notes_row(&mut self, ui: &mut egui::Ui, e: &mut Edit, channel: u8) -> bool {
        let mut live = false;
        let list = self.list();
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            ui.spacing_mut().button_padding.x = 8.0;
            let Some(&first) = list.first() else {
                soft(ui, "Click a note, or drag round several, to change them.");
                if ui.button("Select all").clicked() {
                    self.picked = (0..e.notes.len()).collect();
                }
                return;
            };
            let name = if list.len() == 1 { pitch_name(e.notes[first][2]) } else { format!("{} notes", list.len()) };
            ui.add(Label::new(bold(name, 14.0)));
            let mean = |i: usize| (list.iter().map(|n| e.notes[*n][i] as f64).sum::<f64>() / list.len() as f64).round();
            let (loud, long) = (mean(3), mean(1) / 960.0);
            let (mut a, mut b) = (loud, long);
            ui.label("Loudness");
            let r = ui.add(egui::DragValue::new(&mut a).range(1.0..=127.0).max_decimals(0));
            live |= r.dragged();
            ui.label("Length");
            let s = ui.add(egui::DragValue::new(&mut b).range(0.03..=64.0).speed(0.02).max_decimals(2).suffix(" beats"));
            live |= s.dragged();
            if r.changed() {
                e.each(&list, |n| n[3] += (a - loud).round() as i32);
            }
            if s.changed() {
                e.stretch(&list, ((b - long) * 960.0).round() as i32);
            }
            let ten = (self.shared.bpm().unwrap_or(120.0) * 960.0 / 60000.0 * 10.0).round() as i32;
            for (name, time, pitch, about) in [("Earlier", -ten, 0, "10 ms earlier"), ("Later", ten, 0, "10 ms later"), ("Oct −", 0, -12, "An octave down"), ("Oct +", 0, 12, "An octave up")] {
                if ui.button(name).on_hover_text(about).clicked() {
                    e.shift(&list, time, pitch);
                    if pitch != 0 {
                        self.tap(channel, e.notes[first][2], e.notes[first][3]);
                    }
                }
            }
            if ui.button("Repeat").on_hover_text("Copies them to straight after").clicked() {
                self.picked = e.repeat(&list, self.shared.bar().max(1) / 4).into_iter().collect();
            }
            if ui.button("Delete").clicked() {
                e.remove(&list);
                self.picked.clear();
            }
        });
        live
    }

    /// Ready-made shapes for the graph on show
    fn shapes_row(&mut self, ui: &mut egui::Ui, e: &mut Edit, lane: Lane) {
        ui.horizontal(|ui| {
            ui.spacing_mut().item_spacing.x = 6.0;
            ui.spacing_mut().button_padding.x = 9.0;
            let shapes: &[(&str, Shape)] = match self.graph {
                Graph::Loudness => {
                    let list = self.list_or_all(e);
                    if ui.button("Softer").clicked() { e.each(&list, |n| n[3] -= 6); }
                    if ui.button("Louder").clicked() { e.each(&list, |n| n[3] += 6); }
                    if ui.button("Build up").clicked() { e.build(&list, 30); }
                    if ui.button("Die away").clicked() { e.build(&list, -30); }
                    if ui.button("More even").clicked() { e.contrast(&list, 0.7); }
                    if ui.button("More contrast").clicked() { e.contrast(&list, 1.35); }
                    soft(ui, if self.picked.is_empty() { "Changes the whole part" } else { "Changes the selected notes" });
                    return;
                }
                Graph::Pedal => {
                    let list = self.list_or_all(e);
                    let Some((from, to)) = e.span(&list) else { return };
                    if ui.button("With each chord").on_hover_text("Lifts as each new chord lands, then catches it").clicked() {
                        let all = e.changes(&list);
                        e.foot(lane, from, to, false);
                        for (i, m) in all.iter().enumerate() {
                            let end = all.get(i + 1).map_or(to, |n| n.0 + 25);
                            let down = m.0 + if i == 0 { 0 } else { 150 };
                            if end > down {
                                e.foot(lane, down, end, true);
                            }
                        }
                    }
                    if ui.button("Hold down").clicked() { e.foot(lane, from, to, true); }
                    if ui.button("Lift").clicked() { e.foot(lane, from, to, false); }
                    soft(ui, if self.picked.is_empty() { "Changes the whole part" } else { "Changes the selected notes" });
                    return;
                }
                Graph::Swell => &[("Rise", Shape::Rise), ("Fade", Shape::Fade), ("Rise and fall", Shape::Arch), ("Dip", Shape::Dip), ("Level", Shape::Rest)],
                Graph::Vibrato => &[("Comes in late", Shape::Late), ("All through", Shape::Steady), ("None", Shape::Rest)],
                Graph::Pitch => &[("Scoop up", Shape::Scoop), ("Fall off", Shape::Fall), ("In tune", Shape::Rest)],
            };
            let list = self.list();
            ui.add_enabled_ui(!list.is_empty(), |ui| {
                for (name, shape) in shapes {
                    if ui.button(*name).on_disabled_hover_text("Select some notes first").clicked() {
                        let spans = if self.each { e.moments(&list) } else { e.span(&list).into_iter().collect() };
                        e.shape_each(lane, &spans, *shape, self.much);
                    }
                }
            });
            ui.label("Amount");
            ui.spacing_mut().slider_width = 70.0;
            ui.add(Slider::new(&mut self.much, 0.1..=1.0).show_value(false));
            ui.checkbox(&mut self.each, "Each note").on_hover_text("Shapes every note on its own, instead of all of them as one phrase");
        });
    }
}
